// Offline tests: no network, no Minecraft server.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { parseAmount, extract } = require('./stats');
const { Manager } = require('./manager');
const { startServer } = require('./server');

assert.strictEqual(parseAmount('$1,478,100'), 1478100);
assert.strictEqual(parseAmount('2.5k'), 2500);
assert.strictEqual(parseAmount('1.2M'), 1.2e6);
assert.ok(Number.isNaN(parseAmount('abc')));

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bots-')), 'accounts.json');
const m = new Manager(file, { dataDir: path.dirname(file) });
for (let i = 1; i <= 5; i++) m.add({ name: 'b' + i, autoConnect: false });
assert.throws(() => m.add({ name: 'b6', autoConnect: false }), /maximum 5/);
assert.throws(() => m.add({ name: 'b1' }), /already exists/);
assert.throws(() => m.add({ name: 'bad name!' }), /name must be/);
assert.strictEqual(m.accounts[0].cfg.host, 'bagelsmp.com');
assert.strictEqual(JSON.parse(fs.readFileSync(file)).accounts.length, 5);

// stats parsing, and that other players' chat can't spoof it
const a = m.get('b1');
a.handleMessage('§aYou have $ 1,478,100'); assert.strictEqual(a.stats.money, 1478100);
a.handleMessage('Balance: $2.5k'); assert.strictEqual(a.stats.money, 2500);
a.handleMessage('Shards: 42'); assert.strictEqual(a.stats.shards, 42);
a.handleMessage('You have 1,200 shards'); assert.strictEqual(a.stats.shards, 1200);

// targeting
assert.deepStrictEqual(m.resolve('all').length, 5);
assert.deepStrictEqual(m.resolve('2,b4').map((x) => x.name), ['b2', 'b4']);
assert.throws(() => m.resolve('9'), /unknown bot/);
const sent = [];
m.accounts.forEach((x) => { x.status = 'online'; x.client = { queue: (t, p) => sent.push([x.name, t, p.command || p.message]) }; });
m.run('1 /bal'); m.run('3,5 hello'); m.run('all /shards');
assert.deepStrictEqual(sent.slice(0, 3), [['b1', 'command_request', '/bal'], ['b3', 'text', 'hello'], ['b5', 'text', 'hello']]);
assert.strictEqual(sent.length, 3 + 5);
m.accounts[1].status = 'offline';
assert.match(m.run('2 /bal'), /not online/);
m.run('set 4 host other.example.com'); assert.strictEqual(m.get('b4').cfg.host, 'other.example.com');
assert.strictEqual(m.get('b1').cfg.host, 'bagelsmp.com');   // per-bot server address
m.remove('b5'); assert.strictEqual(m.accounts.length, 4);

// HTTP API
const srv = startServer(m, { port: 0, host: '127.0.0.1' });
srv.on('listening', async () => {
  const port = srv.address().port;
  const call = (method, p, body, headers = {}) => new Promise((ok) => {
    const r = http.request({ port, method, path: p, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => ok({ code: res.statusCode, body: d })); });
    r.end(body ? JSON.stringify(body) : undefined);
  });
  try {
    const st = JSON.parse((await call('GET', '/api/state')).body);
    assert.strictEqual(st.bots.length, 4); assert.strictEqual(st.max, 5);
    const r = JSON.parse((await call('POST', '/api/command', { target: '1,3', command: '/pay x 5' })).body);
    assert.strictEqual(r.results.length, 2); assert.ok(r.results.every((x) => x.ok));
    assert.strictEqual((await call('POST', '/api/command', { target: 'all', command: '/x' }, { Origin: 'http://evil.example' })).code, 403);
    assert.strictEqual((await call('GET', '/')).code, 200);
    console.log('all tests passed');
    srv.close(); process.exit(0);
  } catch (e) { console.error(e); process.exit(1); }
});
