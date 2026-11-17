// Holds up to MAX_ACCOUNTS bots, saves them to accounts.json and routes commands to the right ones.
const fs = require('fs');
const path = require('path');
const { Account } = require('./account');

const MAX_ACCOUNTS = 5;
const NAME_RE = /^[A-Za-z0-9_-]{1,24}$/;

class Manager {
  constructor(file = process.env.ACCOUNTS_FILE || 'accounts.json', opts = {}) {
    this.file = path.resolve(file);
    this.onLine = opts.onLine || null;           // (account, {t, m}) for every log line, e.g. to print it
    this.accountOpts = { dataDir: opts.dataDir };
    this.accounts = [];
    this.events = [];            // global activity feed (all bots)
    this.seq = 0;
    this.load();
  }

  load() {
    let cfg = { defaults: {}, accounts: [] };
    try { cfg = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') console.log('accounts.json unreadable: ' + e.message); }
    this.defaults = cfg.defaults || {};
    for (const a of (cfg.accounts || []).slice(0, MAX_ACCOUNTS)) { try { this._add(a); } catch (e) { console.log('skipped account: ' + e.message); } }
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ defaults: this.defaults, accounts: this.accounts.map((a) => a.cfg) }, null, 2));
    fs.renameSync(tmp, this.file);
  }

  _add(cfg) {
    if (!cfg || !NAME_RE.test(cfg.name || '')) throw new Error('name must be 1-24 letters, digits, _ or -');
    if (this.get(cfg.name)) throw new Error(`account "${cfg.name}" already exists`);
    if (this.accounts.length >= MAX_ACCOUNTS) throw new Error(`maximum ${MAX_ACCOUNTS} accounts`);
    cfg = Object.fromEntries(Object.entries(cfg).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    if (cfg.port !== undefined) { cfg.port = +cfg.port; if (!(cfg.port > 0 && cfg.port < 65536)) throw new Error('bad port'); }
    const acc = new Account(cfg, { defaults: this.defaults, ...this.accountOpts });
    acc.onLog = (a, line) => {
      this.events.push({ id: ++this.seq, t: line.t, bot: a.name, m: line.m });
      if (this.events.length > 500) this.events.shift();
      if (this.onLine) this.onLine(a, line);
    };
    this.accounts.push(acc);
    return acc;
  }

  add(cfg) {
    const acc = this._add(cfg); this.save();
    if (acc.cfg.autoConnect) acc.start();
    return acc;
  }

  remove(name) {
    const a = this.get(name);
    if (!a) throw new Error(`no account "${name}"`);
    a.stop();
    this.accounts = this.accounts.filter((x) => x !== a);
    this.save();
  }

  get(name) { return this.accounts.find((a) => a.name.toLowerCase() === String(name).toLowerCase()); }

  // "all", "2", "alt1", or a list like "1,3,alt2" -> account objects
  resolve(target) {
    const t = String(target).trim();
    if (!t) throw new Error('no target');
    if (t.toLowerCase() === 'all') return [...this.accounts];
    const out = [];
    for (const part of t.split(',').map((s) => s.trim()).filter(Boolean)) {
      const a = (/^\d+$/.test(part) && this.accounts[+part - 1]) || this.get(part);
      if (!a) throw new Error(`unknown bot "${part}" (use a number 1-${this.accounts.length}, a name, or all)`);
      if (!out.includes(a)) out.push(a);
    }
    return out;
  }

  startAll() { this.accounts.filter((a) => a.cfg.autoConnect).forEach((a, i) => setTimeout(() => a.start(), i * 3000)); }

  // Run text on the targets. Returns [{bot, ok, result|error}]
  exec(target, text) {
    return this.resolve(target).map((a) => {
      try { return { bot: a.name, ok: true, result: this.runOn(a, text) }; } catch (e) { return { bot: a.name, ok: false, error: e.message }; }
    });
  }

  // "connect" / "disconnect" / "reconnect" control the bot itself; anything else is sent to the server.
  runOn(a, text) {
    const w = text.trim().toLowerCase();
    if (w === 'connect') return a.start();
    if (w === 'disconnect') return a.stop();
    if (w === 'reconnect') { a.stop(); return a.start(); }
    return a.send(text);
  }

  // Console / web line: "<target> <command>" or a built-in.
  run(line) {
    line = line.trim();
    if (!line) return '';
    const sp = line.indexOf(' ');
    const head = (sp < 0 ? line : line.slice(0, sp)).toLowerCase(), rest = sp < 0 ? '' : line.slice(sp + 1).trim();
    if (head === 'help') return HELP;
    if (head === 'list' || head === 'status') return this.table();
    if (head === 'add') {
      const [name, host, port] = rest.split(/\s+/);
      const a = this.add({ name, ...(host ? { host } : {}), ...(port ? { port: +port } : {}) });
      return `added ${a.name} (${a.cfg.host}:${a.cfg.port})`;
    }
    if (head === 'remove') { this.remove(rest); return `removed ${rest}`; }
    if (head === 'set') {                      // set <bot> host|port <value>
      const [t, key, ...v] = rest.split(/\s+/);
      if (!['host', 'port', 'statsEvery', 'balanceCommand', 'shardsCommand'].includes(key)) throw new Error('can set: host, port, statsEvery, balanceCommand, shardsCommand');
      for (const a of this.resolve(t)) { a.cfg[key] = key === 'port' || key === 'statsEvery' ? +v.join(' ') : v.join(' '); }
      this.save();
      return `${key} updated; run "reconnect ${t}" to apply the new address`;
    }
    if (!rest) throw new Error('usage: <bot|all|1,2> <command>   (type help)');
    return this.exec(line.slice(0, sp), rest)
      .map((r) => `[${r.bot}] ${r.ok ? r.result : 'ERROR ' + r.error}`).join('\n');
  }

  table() {
    if (!this.accounts.length) return 'no accounts yet. Use: add <name> [host] [port]';
    return this.accounts.map((a, i) => {
      const s = a.snapshot();
      return `${i + 1}. ${s.name.padEnd(14)} ${s.status.padEnd(10)} ${(s.host + ':' + s.port).padEnd(26)} money=${s.money ?? '-'} shards=${s.shards ?? '-'}`;
    }).join('\n');
  }

  snapshot() { return this.accounts.map((a) => a.snapshot()); }
}

const HELP = `Commands (console and website):
  list                           show every bot, its server, money and shards
  <bot> <command>                run on one bot:      1 /bal     alt1 /pay Steve 100
  1,3 <command>                  run on several bots:  1,3 /shards
  all <command>                  run on every bot:     all /home
      (starting with / = server command; anything else = chat message)
  <bot> connect|disconnect|reconnect
  add <name> [host] [port]       add an account (max ${MAX_ACCOUNTS}); default server ${require('./account').DEFAULTS.host}
  set <bot> host <ip-or-domain>  give a bot its own server address (then: reconnect <bot>)
  set <bot> port <number>
  remove <name>
  help`;

module.exports = { Manager, MAX_ACCOUNTS, HELP };
