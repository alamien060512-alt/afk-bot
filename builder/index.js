// Builder bot.   npm run builder    -> console, and "!commands" in game chat from the owners.
'use strict';
const fs = require('fs'), path = require('path'), readline = require('readline');
const { Agent, Stopped } = require('./agent');
const { Jobs } = require('./jobs');
const { loadLitematic } = require('./litematic');

const DEFAULTS = {
  eatAt: 15,               // eat when hunger (out of 20) is this low
  host: '127.0.0.1', port: 19132, name: 'BuilderBot', offline: false, transport: 'auto', owners: [],
  chestRadius: 32, schematics: 'schematics', scaffold: ['dirt', 'cobblestone', 'netherrack', 'cobbled_deepslate'], chatReplies: true,
};

const HELP = `Commands (console, or in game as !command from an owner):
  build <file> <x> <y> <z> [clear]   build a .litematic; x y z = its lowest north-west corner
                                     (clear = also empty everything else inside its box)
  build <file> here [clear]          same, starting one block south-east of where you (or the bot) stand
  materials <file>                   list the blocks a schematic needs
  dig <x1> <y1> <z1> <x2> <y2> <z2>  dig out an area (plugs water and lava first)
  drain <x1> <y1> <z1> <x2> <y2> <z2>
  goto <x> <y> <z>  |  come          walk there / to you
  chests                             list chests in range
  test [step]                        find which digging message a server rejects (breaks nothing)
  status | inv | stop | help | quit`;

function loadConfig(file) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`${file}: ${e.message}`); }
  return { ...DEFAULTS, ...cfg };
}

function coords(args, n) {
  const v = args.slice(0, n).map(Number);
  if (v.length < n || v.some((x) => !Number.isFinite(x))) throw new Error('need ' + n + ' numbers');
  return v.map(Math.floor);
}

function schematicPath(cfg, name) {
  if (!name) throw new Error('which file?');
  const dir = path.resolve(cfg.schematics);
  const file = path.resolve(dir, name.endsWith('.litematic') ? name : name + '.litematic');
  if (!file.startsWith(dir + path.sep)) throw new Error('schematics must be inside ' + dir);
  if (!fs.existsSync(file)) throw new Error(`no ${path.basename(file)} in ${dir}. Have: ${(fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.litematic')) : []).join(', ') || 'nothing'}`);
  return file;
}

function createBot(cfg, log = (m) => console.log(new Date().toISOString().slice(11, 19), m)) {
  const bot = { cfg, agent: null, jobs: null, busy: null };
  let retry = 0;

  const say = (m) => {
    log(m);
    const a = bot.agent;
    if (cfg.chatReplies && a && a.spawned) a.client.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: cfg.name, message: String(m).slice(0, 400), xuid: '', platform_chat_id: '', has_filtered_message: false });
  };

  bot.connect = async () => {
    const a = bot.agent = new Agent(cfg, log);
    bot.jobs = new Jobs(a, say, log);       // progress stays on the console, out of game chat
    a.once('ready', () => { retry = 0; log('spawned and ready'); });
    a.on('chat', (from, text) => {
      if (!text.startsWith('!')) return;
      if (!cfg.owners.some((o) => o.toLowerCase() === from.toLowerCase())) return log(`ignored command from ${from} (not in "owners")`);
      bot.run(text.slice(1), from).then((r) => r && say(r)).catch((e) => say('error: ' + e.message));
    });
    a.once('closed', () => {
      if (bot.quitting) return;
      const wait = Math.min(300, 15 * ++retry);
      log(`disconnected; reconnecting in ${wait}s`);
      setTimeout(() => bot.connect().catch((e) => log('connect failed: ' + e.message)), wait * 1000);
    });
    try { await a.connect(); } catch (e) { a.emit('closed'); throw e; }
  };

  // Long jobs run one at a time; "stop" ends the current one.
  const start = (name, fn) => {
    if (bot.busy) throw new Error(`busy with ${bot.busy} (use stop)`);
    const a = bot.agent;
    bot.busy = name; a.stopRequested = false;
    fn().catch((e) => say(e instanceof Stopped ? `${name} stopped` : `${name} failed: ${e.message}`))
      .finally(async () => { bot.busy = null; a.want = {}; a.stopRequested = false; try { await a.closeContainer(); } catch {} });
  };

  bot.run = async (line, from) => {
    const [cmd, ...args] = line.trim().split(/\s+/);
    if (!cmd) return '';
    if (cmd === 'help') return HELP;
    if (cmd === 'quit') { bot.quitting = true; bot.agent.close(); setTimeout(() => process.exit(0), 300); return 'bye'; }
    if (cmd === 'materials') {
      const s = await loadLitematic(schematicPath(cfg, args[0]));
      return Object.entries(bot.jobs.materials(s)).sort((a, b) => b[1] - a[1]).map(([n, c]) => `${c} ${n}`).join(', ');
    }
    const a = bot.agent, j = bot.jobs;
    if (!a || !a.spawned) throw new Error('not connected yet');
    const who = from && a.players.get(from);
    const whoPos = () => { if (!who) throw new Error('I cannot see you'); return { x: Math.floor(who.pos.x), y: Math.floor(who.pos.y - 1.62 + 0.1), z: Math.floor(who.pos.z) }; };
    if (cmd === 'stop') { if (!bot.busy) return 'nothing to stop'; a.stopRequested = true; return 'stopping ' + bot.busy; }
    if (cmd === 'status') { const p = a.feet(); return `${bot.busy || 'idle'} at ${p.x} ${p.y} ${p.z}, hunger ${a.hunger}/20, standing on ${a.world.get(p.x, p.y - 1, p.z).name}, ${36 - a.freeSlots()}/36 slots used`; }
    if (cmd === 'inv') return a.inv.map((s, i) => s && `slot ${i + 1}${i === a.held ? ' (in hand)' : ''}: ${s.count} ${s.name}`).filter(Boolean).join(', ') || 'empty';
    if (cmd === 'chests') return a.findContainers(a.feet(), cfg.chestRadius).map((p) => `${p.x} ${p.y} ${p.z}`).join(' | ') || 'none in range';
    if (cmd === 'test') { const from = Math.min(5, Math.max(1, Math.floor(+args[0]) || 1)); start('test', () => a.selfTest(log, from)); return 'testing, up to 15 seconds'; }
    if (cmd === 'goto' || cmd === 'come') {
      const t = cmd === 'come' ? whoPos() : (([x, y, z]) => ({ x, y, z }))(coords(args, 3));
      start(cmd, async () => {
        const ok = await a.goTo((n) => Math.abs(n.x - t.x) <= 1 && Math.abs(n.z - t.z) <= 1 && Math.abs(n.y - t.y) <= 1, (n) => Math.hypot(n.x - t.x, n.y - t.y, n.z - t.z), { dig: false });
        say(ok ? 'arrived' : 'I cannot find a way there');
      });
      return 'on my way';
    }
    if (cmd === 'dig' || cmd === 'drain') {
      const [x1, y1, z1, x2, y2, z2] = coords(args, 6);
      const p = { x: x1, y: y1, z: z1 }, q = { x: x2, y: y2, z: z2 };
      start(cmd, async () => {
        if (cmd === 'dig') return j.dig(p, q);
        const { boxOf } = require('./jobs');
        const r = await j.drain(boxOf(p, q));
        say(`drain finished: ${r.filled} plugged${r.left ? `, ${r.left} out of reach` : ''}`);
      });
      return cmd + ' started';
    }
    if (cmd === 'build') {
      const schematic = await loadLitematic(schematicPath(cfg, args[0]));
      let origin;
      if (args[1] === 'here') { const b = who ? whoPos() : a.feet(); origin = { x: b.x + 1, y: b.y, z: b.z + 1 }; } else { const [x, y, z] = coords(args.slice(1), 3); origin = { x, y, z }; }
      start('build', () => j.build(schematic, origin, { clear: args.includes('clear') }));
      return 'build started';
    }
    throw new Error(`unknown command "${cmd}" (try help)`);
  };
  return bot;
}

if (require.main === module) {
  process.on('uncaughtException', (e) => console.log('uncaught: ' + (e && e.message)));
  process.on('unhandledRejection', (e) => console.log('unhandled: ' + (e && e.message)));
  const cfg = loadConfig(process.env.BUILDER_CONFIG || 'builder.json');
  const bot = createBot(cfg);
  fs.mkdirSync(path.resolve(cfg.schematics), { recursive: true });
  console.log(HELP + `\n\nConnecting ${cfg.name} to ${cfg.host}:${cfg.port}. Put .litematic files in ${path.resolve(cfg.schematics)}`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'builder> ' });
  bot.connect().catch((e) => console.log('connect failed: ' + e.message));
  rl.on('line', (l) => bot.run(l).then((r) => r && console.log(r)).catch((e) => console.log('error: ' + e.message)).finally(() => rl.prompt()));
  rl.on('close', () => { if (process.stdin.isTTY) bot.run('quit'); });
}

module.exports = { createBot, loadConfig, DEFAULTS };
