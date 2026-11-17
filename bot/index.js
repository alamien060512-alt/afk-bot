// Multi-account Bedrock bot.   npm start      -> dashboard on http://127.0.0.1:8000 and a "bot>" console
process.on('uncaughtException', (e) => console.log('uncaught: ' + (e && e.message)));
process.on('unhandledRejection', (e) => console.log('unhandled: ' + (e && e.message)));
const readline = require('readline');
const { Manager, HELP } = require('./manager');
const { startServer } = require('./server');

const stamp = () => new Date().toISOString().slice(11, 19);
let rl;
const mgr = new Manager(undefined, {
  onLine: (a, l) => {
    if (process.env.QUIET === '1') return;
    readline.clearLine(process.stdout, 0); readline.cursorTo(process.stdout, 0);
    console.log(`${stamp()} [${a.name}] ${l.m}`);
    if (rl) rl.prompt(true);
  },
});

startServer(mgr);
console.log(HELP + '\n');
if (!mgr.accounts.length) console.log('No accounts yet. Add one with:  add <name>   (or use the website)\n');
mgr.startAll();

rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'bot> ' });
rl.prompt();
rl.on('line', (l) => { try { const r = mgr.run(l); if (r) console.log(r); } catch (e) { console.log('error: ' + e.message); } rl.prompt(); });
// Ctrl+C / Ctrl+D at a real terminal quits. With no terminal (service, docker) the bots and website keep running.
rl.on('close', () => { if (process.stdin.isTTY) { mgr.accounts.forEach((a) => a.stop()); process.exit(0); } });
process.on('SIGINT', () => { mgr.accounts.forEach((a) => a.stop()); process.exit(0); });
