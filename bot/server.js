// Web dashboard + JSON API (default http://127.0.0.1:8000).
// Listens on this computer only unless HOST is set; a non-local HOST requires DASH_PASSWORD (HTTP basic auth).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const isLoopback = (h) => /^(127\.|localhost$|::1$)/i.test(h);
const same = (a, b) => { const h = (s) => crypto.createHash('sha256').update(String(s)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };

function startServer(mgr, { port = +process.env.PORT || 8000, host = process.env.HOST || '127.0.0.1', password = process.env.DASH_PASSWORD || '' } = {}) {
  if (!isLoopback(host) && password.length < 8) {
    console.log(`HOST=${host} needs DASH_PASSWORD (8+ characters). Staying on 127.0.0.1.`);
    host = '127.0.0.1';
  }
  const page = () => fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'));
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const body = (req) => new Promise((ok, no) => {
    let d = ''; req.on('data', (c) => { d += c; if (d.length > 1e5) { no(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { no(new Error('bad JSON')); } });
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (password) {
        const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
        const pass = m ? Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':') : null;
        if (pass === null || !same(pass, password)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="bots"' }); return res.end('password required'); }
      }
      const url = new URL(req.url, 'http://x');
      if (req.method === 'POST' || req.method === 'DELETE') {
        // only the dashboard itself may send commands (blocks other websites from driving the bots)
        const o = req.headers.origin;
        if (o) { let ok = false; try { ok = new URL(o).host === req.headers.host; } catch {} if (!ok) return json(res, 403, { error: 'bad origin' }); }
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page()); }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const since = +url.searchParams.get('since') || 0;
        return json(res, 200, { bots: mgr.snapshot(), max: require('./manager').MAX_ACCOUNTS, events: mgr.events.filter((e) => e.id > since).slice(-200), seq: mgr.seq });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/log/')) {
        const a = mgr.get(decodeURIComponent(url.pathname.slice(9)));
        return a ? json(res, 200, { log: a.logs.slice(-200) }) : json(res, 404, { error: 'no such bot' });
      }
      if (req.method === 'POST' && url.pathname === '/api/command') {      // { target, command }
        const b = await body(req);
        if (!b.target || !b.command) return json(res, 400, { error: 'target and command required' });
        return json(res, 200, { results: mgr.exec(b.target, String(b.command)) });
      }
      if (req.method === 'POST' && url.pathname === '/api/accounts') {     // { name, host?, port? }
        const b = await body(req);
        const a = mgr.add({ name: b.name, ...(b.host ? { host: String(b.host).trim() } : {}), ...(b.port ? { port: +b.port } : {}) });
        return json(res, 200, a.snapshot());
      }
      if (req.method === 'POST' && url.pathname === '/api/server') {       // { target, host, port } per-bot server address
        const b = await body(req);
        for (const a of mgr.resolve(b.target)) { if (b.host) a.cfg.host = String(b.host).trim(); if (b.port) a.cfg.port = +b.port; }
        mgr.save();
        return json(res, 200, { ok: true });
      }
      if (req.method === 'DELETE' && url.pathname.startsWith('/api/accounts/')) {
        mgr.remove(decodeURIComponent(url.pathname.slice(14)));
        return json(res, 200, { ok: true });
      }
      json(res, 404, { error: 'not found' });
    } catch (e) { json(res, 400, { error: e.message }); }
  });
  server.listen(port, host, () => console.log(`dashboard: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`));
  server.on('error', (e) => console.log('dashboard failed to start: ' + e.message));
  return server;
}

module.exports = { startServer };
