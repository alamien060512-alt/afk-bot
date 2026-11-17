// One bot = one Microsoft/Xbox account connected to one Bedrock server.
const path = require('path');
const { clean, extract } = require('./stats');

const AMT = '([\\d,]*\\.?\\d+\\s*[kmbt]?)';
const DEFAULTS = {
  host: 'bagelsmp.com',
  port: 19132,
  balanceCommand: '/bal',                         // asked every statsEvery seconds
  shardsCommand: '/shards',
  balanceRegex: `(?:you have|balance|money)[^\\d\\n]{0,12}${AMT}`,   // first capture = the amount
  shardsRegex: `(?:shards?)[^\\d\\n]{0,12}${AMT}|${AMT}\\s*shards?`,
  statsEvery: 60,                                 // seconds between stat refreshes
  autoConnect: true,
  onJoin: [],                                     // commands to run after spawning, e.g. ["/server survival"]
};

class Account {
  constructor(cfg, opts = {}) {
    this.cfg = { ...DEFAULTS, ...opts.defaults, ...cfg };
    this.name = this.cfg.name;
    this.authDir = path.resolve(opts.dataDir || 'data', 'auth', this.name);
    this.status = 'offline';          // offline | connecting | login (waiting for microsoft.com/link) | online | error
    this.stats = { money: NaN, shards: NaN, moneyAt: 0, shardsAt: 0 };
    this.loginCode = null;            // { code, url } while waiting for the Microsoft sign-in
    this.joinedAt = 0;
    this.logs = [];
    this.client = null;
    this.timers = new Set();
    this.wantOnline = false;
    this.retries = 0;
    this._compile();
  }

  _compile() {
    this.balRe = new RegExp(this.cfg.balanceRegex, 'i');
    this.shardRe = new RegExp(this.cfg.shardsRegex, 'i');
  }

  log(m) {
    const line = { t: Date.now(), m: String(m) };
    this.logs.push(line); if (this.logs.length > 300) this.logs.shift();
    if (this.onLog) this.onLog(this, line);
  }

  snapshot() {
    return {
      name: this.name, host: this.cfg.host, port: this.cfg.port, status: this.status,
      money: Number.isFinite(this.stats.money) ? this.stats.money : null,
      shards: Number.isFinite(this.stats.shards) ? this.stats.shards : null,
      moneyAt: this.stats.moneyAt, shardsAt: this.stats.shardsAt,
      uptime: this.status === 'online' ? Date.now() - this.joinedAt : 0,
      loginCode: this.loginCode, autoConnect: !!this.cfg.autoConnect,
    };
  }

  // Parse a line the server sent us and update stats if it carries money or shards.
  handleMessage(msg) {
    msg = clean(msg);
    if (!msg) return;
    const money = extract(this.balRe, msg);
    if (Number.isFinite(money)) { this.stats.money = money; this.stats.moneyAt = Date.now(); }
    const shards = extract(this.shardRe, msg);
    if (Number.isFinite(shards)) { this.stats.shards = shards; this.stats.shardsAt = Date.now(); }
  }

  start() {
    this.wantOnline = true;
    if (this.client || this.status === 'connecting') return 'already running';
    this.connect().catch((e) => this._fail(e));
    return 'connecting...';
  }

  stop() {
    this.wantOnline = false;
    this._clearTimers();
    const c = this.client; this.client = null;
    if (c) { try { c.close(); } catch {} }
    this.status = 'offline'; this.loginCode = null;
    this.log('stopped');
    return 'stopped';
  }

  async connect() {
    this.status = 'connecting';
    this.log(`connecting to ${this.cfg.host}:${this.cfg.port}`);
    let backend = process.env.RAKNET || 'raknet-native';
    try { if (global.__rakStub) throw 0; require('raknet-native'); } catch {
      backend = 'jsp-raknet';
      require('./raknet-patch');
      if (!global.__rakStub) {
        global.__rakStub = true;
        const Module = require('module'), load = Module._load;
        Module._load = function (req, ...r) { return req === 'raknet-native' ? {} : load.call(this, req, ...r); };
      }
    }
    require('./msa-patch'); require('./crypto-patch');
    // jsp-raknet needs an IP, not a hostname
    const ip = (await require('dns').promises.lookup(this.cfg.host, { family: 4 })).address;
    this.log(`resolved ${this.cfg.host} -> ${ip}`);
    const bedrock = require('bedrock-protocol');
    const T = require('prismarine-auth').Titles;
    const client = bedrock.createClient({
      host: ip, port: this.cfg.port, username: this.name,
      profilesFolder: this.authDir, offline: false, raknetBackend: backend, skipPing: backend === 'jsp-raknet',
      version: process.env.BEDROCK_VERSION || require('bedrock-protocol/src/options').CURRENT_VERSION,
      flow: process.env.AUTH_FLOW || 'sisu', authTitle: T.MinecraftAndroid, deviceType: 'Android',
      connectTimeout: 20000,
      onMsaCode: (d) => {
        this.status = 'login';
        this.loginCode = { code: d.user_code, url: d.verification_uri || 'https://www.microsoft.com/link', expires: Date.now() + (d.expires_in || 900) * 1000 };
        this.log(`SIGN-IN NEEDED: open ${this.loginCode.url} and enter code ${d.user_code}`);
      },
      conLog: (m) => this.log('net: ' + m),
    });
    this.client = client;
    client.on('session', () => { this.loginCode = null; this.log('authenticated with Xbox'); });
    client.on('loggingIn', () => this.log('sent login'));
    client.on('join', () => this.log('joined server'));
    client.on('spawn', () => this._onSpawn());
    client.on('kick', (p) => this.log('KICKED: ' + clean(p.message || JSON.stringify(p))));
    client.on('error', (e) => { this.log('client error: ' + e.message); try { client.close(); } catch {} });
    client.on('close', () => this._onClose(client));
    client.on('text', (p) => {
      const msg = clean(p.message);
      if (!msg) return;
      this.log(`chat: ${msg}${p.parameters && p.parameters.length ? ' ' + JSON.stringify(p.parameters) : ''}`);
      // Skip lines other players typed, so a player saying "I have 5 shards" can't change our numbers.
      if (p.type === 'chat' && p.source_name && p.source_name !== this.name) return;
      this.handleMessage([msg, ...(p.parameters || [])].join(' '));
    });
    client.on('command_output', (p) => (p.output || []).forEach((o) => {
      const line = clean([o.message_id, ...(o.parameters || [])].join(' '));
      this.log(`cmd result (${o.success ? 'ok' : 'fail'}): ${line}`);
      this.handleMessage(line);
    }));
    client.on('set_title', (p) => { if (p.text) this.log(`${p.type}: ${clean(p.text)}`); });
  }

  _onSpawn() {
    this.status = 'online'; this.joinedAt = Date.now(); this.retries = 0; this.loginCode = null;
    this.log('spawned');
    (this.cfg.onJoin || []).forEach((c, i) => this._later(() => this.send(c), 3000 + i * 1500));
    const refresh = () => { this.send(this.cfg.balanceCommand); this._later(() => this.send(this.cfg.shardsCommand), 2000); };
    this._later(refresh, 5000);
    const iv = setInterval(refresh, Math.max(15, +this.cfg.statsEvery || 60) * 1000);
    this.timers.add(iv);
  }

  _onClose(client) {
    if (this.client !== client) return;              // an old connection closing after stop()/restart
    this.client = null; this._clearTimers();
    this.status = 'offline';
    this.log('disconnected');
    this._retry();
  }

  _fail(e) {
    this.client = null;
    this.status = 'error';
    this.log('connect failed: ' + (e && e.message));
    this._retry();
  }

  _retry() {
    if (!this.wantOnline) return;
    this.retries++;
    const wait = Math.min(300, 15 * this.retries);
    this.log(`reconnecting in ${wait}s`);
    this._later(() => { if (this.wantOnline && !this.client) this.connect().catch((e) => this._fail(e)); }, wait * 1000);
  }

  _later(fn, ms) { const t = setTimeout(() => { this.timers.delete(t); try { fn(); } catch (e) { this.log('error: ' + e.message); } }, ms); this.timers.add(t); }
  _clearTimers() { for (const t of this.timers) { clearTimeout(t); clearInterval(t); } this.timers.clear(); }

  // "/something" runs as a command, anything else is typed as chat.
  send(text) {
    text = String(text || '').trim();
    if (!text) throw new Error('empty command');
    if (!this.client || this.status !== 'online') throw new Error(`${this.name} is not online (${this.status})`);
    if (text.startsWith('/')) {
      this.client.queue('command_request', {
        command: text,
        origin: { type: 'player', uuid: '00000000-0000-0000-0000-000000000000', request_id: '', player_entity_id: 0n },
        internal: false, version: '52',
      });
    } else {
      this.client.queue('text', {
        type: 'chat', needs_translation: false, source_name: this.name, xuid: '', platform_chat_id: '', filtered_message: '', message: text,
      });
    }
    this.log('> ' + text);
    return 'sent: ' + text;
  }
}

module.exports = { Account, DEFAULTS };
