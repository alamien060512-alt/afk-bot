// The body: keeps the world and inventory up to date and can walk, dig, place and use chests.
'use strict';
const EventEmitter = require('events');
const { key, FACES, sleep } = require('./vec');
const { Blocks, short, isAir, isLiquid, isContainer, height, replaceable, isSupport } = require('./blocks');
const { World, decodeSubChunk } = require('./world');
const { findPath } = require('./nav');
const physics = require('./physics');
const { createClient } = require('./net');

const EYE = 1.62, REACH = 4.5, MIN_SUB = -4, MAX_SUB = 19;
// What the bot will eat, best first. Nothing poisonous, and no golden apples.
const FOODS = ['cooked_beef', 'cooked_porkchop', 'golden_carrot', 'cooked_mutton', 'cooked_salmon', 'cooked_chicken', 'cooked_rabbit', 'cooked_cod',
  'bread', 'baked_potato', 'pumpkin_pie', 'beetroot_soup', 'mushroom_stew', 'rabbit_stew', 'carrot', 'apple', 'melon_slice', 'sweet_berries', 'cookie', 'dried_kelp'];
// How we describe an item we hold when sending it. The server goes by the slot number, so leave out the
// stack id: Geyser (Java servers) expects it in a different shape from the official server and kicks otherwise.
const held = (item) => {
  if (!item) return AIR_ITEM;
  const { stack_id, ...raw } = item.raw;
  return { ...raw, has_stack_id: false };
};
const AIR_ITEM = { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { has_nbt: false, can_place_on: [], can_destroy: [] } };
class Stopped extends Error { constructor() { super('stopped'); } }

class Agent extends EventEmitter {
  constructor(cfg, log = console.log) {
    super();
    this.cfg = cfg; this.log = log;
    this.blocks = new Blocks(cfg.version || require('bedrock-protocol/src/options').CURRENT_VERSION);
    this.world = new World(this.blocks);
    this.items = new Map();                  // network id -> name
    this.inv = new Array(36).fill(null);     // inventory slots, 0-8 are the hotbar
    this.held = 0;
    this.hunger = 20;
    this.pos = { x: 0, y: 0, z: 0, vy: 0, onGround: false };
    this.yaw = 0; this.pitch = 0; this.tick = 0n;
    this.want = {}; this.flags = new Set(); this.actions = [];
    this.players = new Map();
    this.spawned = false; this.stopRequested = false;
    this.requestId = -1;
    this.container = null;
    this.scaffold = new Set();               // temporary blocks we placed
    this.reserved = new Set();               // items not to be used as temporary blocks
    this.digZone = null;                     // set by jobs: the only place walking may break blocks
    this.keep = () => false;                 // positions already built
  }

  debug(m) { if (this.cfg.debug) this.log('debug: ' + m); }

  async connect() {
    const c = this.client = await createClient(this.cfg, this.log);
    c.on('start_game', (p) => {
      this.runtimeId = p.runtime_entity_id;
      const custom = (p.block_properties || []).map((b) => ({ name: b.name, count: stateCount(b.state) }));
      const added = this.blocks.setNumbering(!!p.block_network_ids_are_hashes, custom);
      this.debug(`block ids are ${p.block_network_ids_are_hashes ? 'hashes' : 'palette positions'}`);
      if (added) this.log(`this server has ${added} add-on blocks${p.block_network_ids_are_hashes ? '' : '; check that block names look right before digging'}`);
      this.creative = /creative/.test(String(p.player_gamemode));
      this.tick = toBig(p.current_tick);
      this._teleport(p.player_position);
    });
    c.on('item_registry', (p) => { for (const i of p.itemstates) this.items.set(i.runtime_id, short(i.name)); });
    c.on('spawn', () => {
      // without "loading screen closed" the server ignores all our movement
      c.queue('serverbound_loading_screen', { type: 1 }); c.queue('serverbound_loading_screen', { type: 2 });
      this.spawned = true; this._startTicking(); this.emit('ready');
    });
    c.on('update_player_game_type', (p) => { if (String(p.player_unique_id) === String(this.runtimeId)) this.creative = /creative/.test(String(p.gamemode)); });
    c.on('set_player_game_type', (p) => { this.creative = /creative/.test(String(p.gamemode)); });
    c.on('level_chunk', (p) => this._onChunk(p));
    c.on('subchunk', (p) => this._onSubChunks(p));
    c.on('update_block', (p) => this._setBlock(p.position, p.block_runtime_id, p.layer));
    c.on('update_subchunk_blocks', (p) => {
      for (const u of p.blocks || []) this._setBlock(u.position, u.runtime_id, 0);
      for (const u of p.extra || []) this._setBlock(u.position, u.runtime_id, 1);
    });
    c.on('change_dimension', () => this.world.clear());
    c.on('move_player', (p) => { if (String(p.runtime_id) === String(this.runtimeId)) { this._teleport(p.position); this.flags.add('handled_teleport'); } else this._movePlayer(p.runtime_id, p.position); });
    c.on('correct_player_move_prediction', (p) => { this._teleport(p.position); this.pos.vy = p.delta ? p.delta.y : 0; this.pos.onGround = !!p.on_ground; });
    c.on('update_attributes', (p) => {
      if (String(p.runtime_entity_id) !== String(this.runtimeId)) return;
      const hunger = p.attributes.find((x) => x.name === 'minecraft:player.hunger');
      if (hunger) this.hunger = hunger.current;
    });
    c.on('respawn', (p) => {
      if (p.state === 0) { this.dead = true; c.queue('respawn', { position: p.position, state: 2, runtime_entity_id: this.runtimeId }); }
      if (p.state === 1) {
        this._teleport(p.position);
        if (this.dead) { this.dead = false; c.queue('player_action', { runtime_entity_id: this.runtimeId, action: 'respawn', position: zero(), result_position: zero(), face: 0 }); }
      }
    });
    c.on('add_player', (p) => this.players.set(p.username, { id: p.runtime_id, pos: p.position }));
    c.on('inventory_content', (p) => {
      if (p.window_id === 'inventory') p.input.forEach((it, i) => { if (i < 36) this.inv[i] = this._item(it); });
      else if (this.container && p.window_id === this.container.window) { this.container.slots = p.input.map((it) => this._item(it)); this.container.filled = true; }
    });
    c.on('inventory_slot', (p) => {
      if (p.window_id === 'inventory' && p.slot < 36) this.inv[p.slot] = this._item(p.item);
      else if (this.container && p.window_id === this.container.window) this.container.slots[p.slot] = this._item(p.item);
    });
    c.on('player_hotbar', (p) => { if (p.window_id === 'inventory' && p.selected_slot < 9) this.held = p.selected_slot; });
    c.on('container_open', (p) => {
      // record the window now: its contents can arrive in the same batch of packets
      if (this.container && this.container.window === null && p.window_type !== 'inventory') { this.container.window = p.window_id; this.container.type = p.window_type; }
      this.emit('opened', p);
    });
    c.on('item_stack_response', (p) => { for (const r of p.responses) this.emit('stack:' + r.request_id, r); });
    c.on('text', (p) => {
      const from = plain(p.source_name), message = plain(p.message);
      if (from && from !== this.cfg.name && message) this.emit('chat', from, message);
    });
    c.on('kick', (p) => this.log('KICKED: ' + (p.message || p.reason || JSON.stringify(p))));
    this._reportUnreadable(c);
    this._recordSent(c);
    c.on('error', (e) => {
      if (/^Read error/.test(e.message)) return;          // reported once per packet type by _reportUnreadable
      this.log('client error: ' + e.message);
    });
    c.on('close', () => { this.spawned = false; clearInterval(this.ticker); this.stopRequested = true; this.emit('closed'); });
  }

  // If the server rejects something we sent, say what it was and what we had just sent.
  _recordSent(c) {
    const recent = [], queue = c.queue.bind(c);
    c.queue = (name, params) => {
      let what = name;
      if (name === 'player_auth_input') what = params.block_action ? 'auth_input:' + params.block_action[0].action : null;
      else if (name === 'inventory_transaction') what = 'click:face' + params.transaction.transaction_data.face;
      else if (name === 'item_stack_request') what = 'move_items:' + params.requests[0].actions[0].type_id;
      else if (name === 'subchunk_request') what = null;
      if (what) { recent.push(what); if (recent.length > 12) recent.shift(); }
      queue(name, params);
    };
    const report = () => this.log('last messages sent: ' + (recent.join(', ') || 'none'));
    c.on('packet_violation_warning', (p) => { this.log(`SERVER REJECTED packet ${p.packet_id}: ${p.reason || p.violation_type}`); report(); });
    c.on('kick', report);
  }

  // Say which packets cannot be decoded (once each), instead of one error per packet.
  _reportUnreadable(c) {
    const seen = new Set();
    const wrap = () => {
      if (!c.deserializer || c.deserializer.reporting) return;
      const parse = c.deserializer.parsePacketBuffer.bind(c.deserializer);
      c.deserializer.reporting = true;
      c.deserializer.parsePacketBuffer = (buffer) => {
        try { return parse(buffer); } catch (e) {
          let id = 0, shift = 0, i = 0, byte;
          do { byte = buffer[i++]; id |= (byte & 0x7f) << shift; shift += 7; } while (byte & 0x80);
          id &= 0x3ff;
          if (!seen.has(id)) {
            seen.add(id);
            // 0x148 only draws add-on debug shapes on screen, which a bot does not have
            (id === 0x148 ? this.debug.bind(this) : this.log)(`cannot read packet 0x${id.toString(16)} (${buffer.length} bytes): ${String(e.message).slice(0, 100)}`);
            this.debug('first bytes: ' + buffer.subarray(0, 96).toString('hex'));
          }
          throw e;
        }
      };
    };
    wrap();
    c.once('connect_allowed', wrap);
    c.once('session', wrap);
  }

  close() { clearInterval(this.ticker); this.stopRequested = true; if (this.client) try { this.client.close(); } catch {} }

  // ---------- world ----------
  _setBlock(p, id, layer = 0) {
    this.world.set(p.x, p.y, p.z, id, layer);
    if (!layer) this.emit('block:' + key(p.x, p.y, p.z), this.blocks.get(id));
  }

  _onChunk(p) {
    if (p.dimension !== 0 && p.dimension !== this.dimension) this.dimension = p.dimension;
    this.world.columns.add(p.x + ',' + p.z);
    if (p.highest_subchunk_count !== undefined && p.highest_subchunk_count !== null) {
      // request mode: ask for every section that has something in it
      const requests = [];
      for (let y = MIN_SUB; y < MIN_SUB + p.highest_subchunk_count && y <= MAX_SUB; y++) { this.world.pending.add(key(p.x, y, p.z)); requests.push({ x: 0, y, z: 0 }); }
      if (requests.length) this.client.queue('subchunk_request', { dimension: p.dimension, requests, origin: { x: p.x, y: 0, z: p.z } });
      return;
    }
    try {
      const o = { i: 0 };
      for (let i = 0; i < p.sub_chunk_count; i++) {
        const sub = decodeSubChunk(p.payload, o);
        this.world.setSub(p.x, sub.y === null ? MIN_SUB + i : sub.y, p.z, sub.layers);
      }
    } catch (e) { this.log('chunk decode failed: ' + e.message); this.world.columns.delete(p.x + ',' + p.z); }
  }

  _onSubChunks(p) {
    for (const e of p.entries) {
      const x = p.origin.x + e.dx, y = p.origin.y + e.dy, z = p.origin.z + e.dz;
      if (e.result === 'success_all_air') this.world.setSub(x, y, z, null);
      else if (e.result === 'success') {
        try { this.world.setSub(x, y, z, decodeSubChunk(e.payload, { i: 0 }).layers); } catch (err) { this.log('sub chunk decode failed: ' + err.message); }
      }
    }
  }

  // Loaded containers within `radius` blocks of a point.
  findContainers(around, radius) {
    const out = [];
    const r = Math.ceil(radius);
    const ids = new Set();
    for (const s of this.blocks.byId.values()) if (isContainer(s.name)) ids.add(s.id);
    for (const [k, layers] of this.world.subs) {
      if (!layers || !layers[0]) continue;
      const [cx, cy, cz] = k.split(',').map(Number);
      if (Math.abs(cx * 16 + 8 - around.x) > r + 16 || Math.abs(cy * 16 + 8 - around.y) > r + 16 || Math.abs(cz * 16 + 8 - around.z) > r + 16) continue;
      const data = layers[0];
      for (let i = 0; i < 4096; i++) {
        if (!ids.has(data[i])) continue;
        const p = { x: cx * 16 + (i >> 8), y: cy * 16 + (i & 15), z: cz * 16 + ((i >> 4) & 15) };
        if (Math.hypot(p.x - around.x, p.y - around.y, p.z - around.z) <= radius) out.push(p);
      }
    }
    return out;
  }

  // ---------- movement ----------
  _teleport(p) { this.pos.x = p.x; this.pos.y = p.y - EYE; this.pos.z = p.z; this.pos.vy = 0; }
  _movePlayer(id, position) { for (const pl of this.players.values()) if (String(pl.id) === String(id)) pl.pos = position; }
  eye() { return { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z }; }
  feet() { return { x: Math.floor(this.pos.x), y: Math.floor(this.pos.y + 0.2), z: Math.floor(this.pos.z) }; }

  lookAt(p) {
    const e = this.eye(), dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z;
    this.yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
    this.pitch = -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI;
  }

  _startTicking() {
    clearInterval(this.ticker);
    this.ticker = setInterval(() => { try { this._tick(); } catch (e) { this.log('tick error: ' + e.message); } }, 50);
  }

  _tick() {
    if (!this.spawned || this.dead) return;
    this.tick++;
    const col = (Math.floor(this.pos.x) >> 4) + ',' + (Math.floor(this.pos.z) >> 4);
    const jumping = this.want.jump && this.pos.onGround;
    const moved = this.world.columns.has(col) ? physics.step(this.world, this.pos, this.want) : { x: 0, y: 0, z: 0 };
    const moving = this.want.x !== undefined && (Math.abs(moved.x) > 1e-4 || Math.abs(moved.z) > 1e-4);
    if (moving) this.yaw = Math.atan2(-moved.x, moved.z) * 180 / Math.PI;
    const input = new Set(this.flags); this.flags.clear();
    if (moving) input.add('up');
    if (this.want.jump) { input.add('jumping'); input.add('want_up'); input.add('jump_current_raw'); }
    if (jumping) { input.add('start_jumping'); input.add('jump_pressed_raw'); }
    if (this.pos.onGround) input.add('vertical_collision');
    const action = this.actions.shift();
    if (action) input.add('block_action');
    const move = { x: 0, z: moving ? 1 : 0 };
    this.client.queue('player_auth_input', {
      pitch: this.pitch, yaw: this.yaw, position: this.eye(), move_vector: move, head_yaw: this.yaw,
      input_data: [...input], input_mode: 'mouse', play_mode: 'screen', interaction_model: 'crosshair',
      interact_rotation: { x: this.pitch, z: this.yaw }, tick: this.tick, delta: { x: moved.x, y: this.pos.vy, z: moved.z },
      block_action: action ? [action] : undefined, analogue_move_vector: move, camera_orientation: this._forward(), raw_move_vector: move,
    });
  }

  _forward() {
    const y = this.yaw * Math.PI / 180, p = this.pitch * Math.PI / 180;
    return { x: -Math.sin(y) * Math.cos(p), y: -Math.sin(p), z: Math.cos(y) * Math.cos(p) };
  }

  check() { if (this.stopRequested) throw new Stopped(); }
  async ticks(n) { await sleep(n * 50); this.check(); }

  // Walk until within reach of a block, without standing inside it.
  async goNear(target, opts = {}) {
    const reach = opts.reach || REACH - 0.6;
    const isGoal = (n) => {
      if (opts.clear !== false && n.x === target.x && n.z === target.z && (n.y === target.y || n.y + 1 === target.y)) return false;
      return Math.hypot(target.x + 0.5 - (n.x + 0.5), target.y + 0.5 - (n.y + EYE), target.z + 0.5 - (n.z + 0.5)) <= reach;
    };
    const h = (n) => Math.max(0, Math.hypot(target.x - n.x, target.y - n.y - 1, target.z - n.z) - reach + 1);
    return this.goTo(isGoal, h, opts);
  }

  async goTo(isGoal, heuristic, opts = {}) {
    for (let attempt = 0; attempt < 6; attempt++) {
      this.check();
      await this._settle();
      const start = this.feet();
      if (isGoal(start)) return true;
      const scaffold = this._scaffoldCount();
      const path = findPath(this.world, start, isGoal, heuristic, {
        canDig: opts.dig !== false, canPlace: opts.place === false ? 0 : scaffold, protect: (x, y, z) => !this.mayBreak(x, y, z),
      });
      if (!path) return false;
      if (await this._follow(path)) return true;
    }
    return false;
  }

  // While walking, only our own temporary blocks and unfinished parts of the work area may be broken.
  mayBreak(x, y, z) {
    if (this.scaffold.has(key(x, y, z))) return true;
    return !!this.digZone && this.digZone(x, y, z) && !this.keep(x, y, z);
  }

  async _settle() {
    this.want = {};
    for (let i = 0; i < 40 && !this.pos.onGround; i++) await this.ticks(1);
  }

  async _follow(path) {
    for (const n of path) {
      this.check();
      for (const d of n.digs) if (!(await this.dig(d, { path: false }))) return false;
      if (n.move === 'bridge') { if (!(await this._placeScaffold(n.place))) return false; }
      if (n.move === 'pillar') { if (!(await this._pillar(n))) return false; continue; }
      if (!(await this._step(n))) return false;
    }
    this.want = {};
    return true;
  }

  async _step(n) {
    const tx = n.x + 0.5, tz = n.z + 0.5;
    for (let i = 0; i < 60; i++) {
      this.check();
      const d = Math.hypot(tx - this.pos.x, tz - this.pos.z);
      const inWater = /water/.test(this.world.get(n.x, this.feet().y, n.z).name);
      if (d < 0.15 && Math.abs(this.pos.y - n.y) < 1.01 && (this.pos.onGround || inWater) && this.feet().y === n.y) { this.want = {}; return true; }
      const jump = (n.y > this.pos.y + 0.6 && d < 1.3) || (inWater && n.y >= this.feet().y);
      this.want = { x: tx, z: tz, jump };
      await this.ticks(1);
    }
    this.want = {};
    return false;                                    // stuck: plan again from where we are
  }

  async _pillar(n) {
    if (!(await this._step({ x: n.place.x, y: n.place.y, z: n.place.z }))) return false;
    this.want = { jump: true };
    for (let i = 0; i < 20 && this.pos.y < n.place.y + 1.05; i++) await this.ticks(1);
    this.want = {};
    const ok = await this._placeScaffold(n.place);
    for (let i = 0; i < 20 && !this.pos.onGround; i++) await this.ticks(1);
    return ok && this.feet().y === n.y;
  }

  // ---------- inventory ----------
  _item(it) {
    if (!it || !it.network_id || !it.count) return null;
    return { name: this.items.get(it.network_id) || 'unknown', count: it.count, stackId: it.has_stack_id ? it.stack_id : 0, raw: it };
  }
  count(name) { return this.inv.reduce((a, s) => a + (s && s.name === name ? s.count : 0), 0); }
  freeSlots() { return this.inv.filter((s) => !s).length; }
  // Temporary blocks: never ones the current build needs.
  scaffoldList() { return this.cfg.scaffold.filter((n) => !this.reserved.has(n)); }
  scaffoldName() { return this.scaffoldList().find((n) => this.count(n) > 0); }
  _scaffoldCount() { return this.scaffoldList().reduce((a, n) => a + this.count(n), 0); }

  async _stackRequest(actions) {
    const id = this.requestId; this.requestId -= 2;
    const response = new Promise((ok) => {
      const t = setTimeout(() => { this.removeAllListeners('stack:' + id); ok(null); }, 3000);
      this.once('stack:' + id, (r) => { clearTimeout(t); ok(r); });
    });
    // the action type is sent twice on current versions
    const typed = actions.map((a) => ({ ...a, legacy_type_id: { take: 0, place: 1, swap: 2 }[a.type_id] }));
    this.client.queue('item_stack_request', { requests: [{ request_id: id, actions: typed, custom_names: [], cause: 'chat_public' }] });
    const r = await response;
    return r && r.status === 'ok' ? r : null;
  }

  _slotRef(container, slot, item) { return { slot_type: { container_id: container }, slot, stack_id: item ? item.stackId : 0 }; }

  // Put the named item in the hand. Returns false if we have none.
  async equip(name) {
    let slot = this.inv[this.held] && this.inv[this.held].name === name ? this.held : this.inv.findIndex((s) => s && s.name === name);
    if (slot < 0) return false;
    if (slot > 8) {
      const to = this.inv.slice(0, 9).findIndex((x) => !x);
      const dest = to >= 0 ? to : 8;
      if (!(await this._moveSlot(slot, dest))) return false;
      slot = dest;
    }
    this._select(slot);
    return true;
  }

  // Swap or move between our own slots. The server only allows this with the inventory screen open.
  async _moveSlot(from, to) {
    const a = this.inv[from], b = this.inv[to];
    const screen = await this._openScreen(() => this.client.queue('interact', { action_id: 'open_inventory', target_entity_id: this.runtimeId, has_position: false }));
    if (!screen) return false;
    const name = (i) => (i < 9 ? 'hotbar' : 'inventory');
    const source = this._slotRef(name(from), from, a), destination = this._slotRef(name(to), to, b);
    const r = await this._stackRequest([b ? { type_id: 'swap', source, destination } : { type_id: 'place', count: a.count, source, destination }]);
    this.client.queue('container_close', { window_id: screen.window_id, window_type: screen.window_type, server: false });
    if (r) {
      this.inv[to] = a; this.inv[from] = b;
      for (const c of r.containers || []) for (const x of c.slots) if (this.inv[x.slot] && x.item_stack_id !== undefined) { this.inv[x.slot].stackId = x.item_stack_id; this.inv[x.slot].raw = { ...this.inv[x.slot].raw, has_stack_id: true, stack_id: x.item_stack_id }; }
    }
    await this.ticks(3);
    return !!r;
  }

  _openScreen(trigger) {
    return new Promise((ok) => {
      const got = (p) => { clearTimeout(t); ok(p); };
      const t = setTimeout(() => { this.off('opened', got); ok(null); }, 2000);
      this.once('opened', got);
      trigger();
    });
  }

  async emptyHand() {
    if (!this.inv[this.held]) return;
    const slot = this.inv.slice(0, 9).findIndex((s) => !s);
    this._select(slot >= 0 ? slot : this.held);
  }

  // Like the game, only tell the server when the slot really changes.
  _select(slot, always = false) {
    if (slot === this.held && !always) return;
    this.held = slot;
    this.client.queue('mob_equipment', { runtime_entity_id: this.runtimeId, item: held(this.inv[slot]), slot, selected_slot: slot, window_id: 'inventory' });
  }

  // ---------- eating ----------
  hungry() { return !this.creative && this.hunger <= this.cfg.eatAt; }
  foodName() { return (this.cfg.food || FOODS).find((n) => this.count(n) > 0); }

  // Eat what we carry until nearly full. Each helping is "use item" and then standing still while chewing.
  async eat() {
    this.want = {};
    for (let i = 0; i < 8 && this.hunger < 18; i++) {
      const name = this.foodName();
      if (!name || !(await this.equip(name))) break;
      const before = this.hunger;
      await this.ticks(3);
      this.client.queue('inventory_transaction', { transaction: {
        legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [],
        transaction_data: {
          action_type: 'click_air', trigger_type: 'player_input', block_position: zero(), face: 255, hotbar_slot: this.held, hand: 'main_hand',
          held_item: held(this.inv[this.held]), player_pos: this.eye(), click_pos: zero(), block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off',
        },
      } });
      for (let t = 0; t < 60 && this.hunger <= before; t++) await this.ticks(1);
      if (this.hunger <= before) return this.log(`I could not eat the ${name}`);
      this.debug(`ate ${name}, hunger ${this.hunger}/20`);
      await this.ticks(3);
    }
  }

  // ---------- using blocks ----------
  // Click face `face` of the block at `ref` with what is in the hand.
  _click(ref, face, click) {
    const item = this.inv[this.held];
    const target = this.world.getId(ref.x, ref.y, ref.z);
    const result = { x: ref.x + FACES[face][0], y: ref.y + FACES[face][1], z: ref.z + FACES[face][2] };
    const action = (name) => this.client.queue('player_action', { runtime_entity_id: this.runtimeId, action: name, position: ref, result_position: result, face });
    action('start_item_use_on');
    this.client.queue('inventory_transaction', { transaction: {
      legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [],
      transaction_data: {
        action_type: 'click_block', trigger_type: 'player_input', block_position: ref, face, hotbar_slot: this.held, hand: 'main_hand',
        held_item: held(item), player_pos: this.eye(), click_pos: click, block_runtime_id: target, client_prediction: 'success', client_cooldown_state: 'off',
      },
    } });
    action('stop_item_use_on');
  }

  _waitBlock(p, test, ms) {
    return new Promise((done) => {
      const name = 'block:' + key(p.x, p.y, p.z);
      const finish = (v) => { clearTimeout(t); this.off(name, on); done(v); };
      const on = (b) => { if (test(b)) finish(true); };
      const t = setTimeout(() => finish(test(this.world.get(p.x, p.y, p.z))), ms);
      this.on(name, on);
    });
  }

  // Place the held block at p by clicking the neighbour on the given face. Returns true once the server shows it.
  async useOn(p, face, { hit = null, yaw = null, pitch = null } = {}) {
    const f = FACES[face], ref = { x: p.x - f[0], y: p.y - f[1], z: p.z - f[2] };
    const click = { x: 0.5 + f[0] * 0.5, y: 0.5 + f[1] * 0.5, z: 0.5 + f[2] * 0.5 };
    if (hit !== null && f[1] === 0) click.y = hit;
    this.lookAt({ x: ref.x + click.x, y: ref.y + click.y, z: ref.z + click.z });
    if (yaw !== null) this.yaw = yaw;
    if (pitch !== null) this.pitch = pitch;
    await this.ticks(3);                              // the server must see where we look before the click
    const before = this.world.getId(p.x, p.y, p.z);
    const done = this._waitBlock(p, (b) => b.id >>> 0 !== before >>> 0, 1500);
    this._click(ref, face, click);
    const ok = await done;
    await this.ticks(3);                              // placement cooldown
    return ok;
  }

  // Which faces of p have something to place against.
  supportFaces(p) {
    return [1, 2, 3, 4, 5, 0].filter((face) => { const f = FACES[face]; return isSupport(this.world.get(p.x - f[0], p.y - f[1], p.z - f[2])); });
  }

  async _placeScaffold(p) {
    const b = this.world.get(p.x, p.y, p.z);
    if (isSupport(b) && height(b) >= 0.9) return true;
    const name = this.scaffoldName();
    if (!name || !(await this.equip(name))) return false;
    const faces = this.supportFaces(p);
    for (const face of faces.slice(0, 2)) if (await this.useOn(p, face)) { this.scaffold.add(key(p.x, p.y, p.z)); return true; }
    return false;
  }

  // ---------- digging ----------
  _digTicks(block) {
    const info = this.blocks.info.get(block.name);
    if (this.creative) return 1;
    const hardness = info && info.hardness !== undefined ? info.hardness : 2;
    if (hardness < 0) return null;
    const material = (info && info.material) || '';
    const kind = /pickaxe/.test(material) ? 'pickaxe' : /axe/.test(material) ? 'axe' : /shovel/.test(material) ? 'shovel' : /hoe/.test(material) ? 'hoe' : null;
    const speeds = { wooden: 2, golden: 12, stone: 4, copper: 5, iron: 6, diamond: 8, netherite: 9 };
    let tool = null, speed = 1;
    if (kind) for (const s of this.inv) {
      const m = s && new RegExp('^([a-z]+)_' + kind + '$').exec(s.name);
      if (m && speeds[m[1]] > speed) { speed = speeds[m[1]]; tool = s.name; }
    }
    const needsTool = info && info.harvestTools;
    const seconds = hardness * (needsTool && !tool ? 5 : 1.5) / speed;
    return { ticks: Math.max(1, Math.ceil(seconds * 20)), tool };
  }

  async dig(p, opts = {}) {
    const solid = () => { const b = this.world.get(p.x, p.y, p.z); return !isAir(b.name) && !isLiquid(b.name) && b.name !== 'unknown'; };
    if (!solid()) return true;
    if (opts.path !== false) {
      const e = this.eye();
      if (Math.hypot(p.x + 0.5 - e.x, p.y + 0.5 - e.y, p.z + 0.5 - e.z) > REACH && !(await this.goNear(p, { clear: false }))) return false;
    }
    const d = this._digTicks(this.world.get(p.x, p.y, p.z));
    if (d === null) return false;
    const plan = d === 1 ? { ticks: 1, tool: null } : d;
    if (plan.tool) await this.equip(plan.tool);             // otherwise dig with whatever is in hand
    this.want = {};
    this.lookAt({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 });
    await this.ticks(2);
    const e = this.eye(), dx = e.x - p.x - 0.5, dy = e.y - p.y - 0.5, dz = e.z - p.z - 0.5;
    const face = Math.abs(dy) >= Math.abs(dx) && Math.abs(dy) >= Math.abs(dz) ? (dy > 0 ? 1 : 0) : Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 5 : 4) : (dz > 0 ? 3 : 2);
    const position = { x: p.x, y: p.y, z: p.z };
    // One action per tick, and nothing more once the block is gone: a late "predict_break" would
    // destroy whatever we put there next.
    for (const extra of [1, 20]) {                        // try again, slower, if the server says not yet
      this.actions.length = 0;
      this.actions.push({ action: 'start_break', position, face });
      for (let i = 0; i < plan.ticks + extra && solid(); i++) {
        await this.ticks(1);
        if (!solid()) break;
        this.swing();
        this.actions.push({ action: 'continue_break', position, face });
      }
      // "I have broken it" exactly once: Geyser objects to it being said again
      if (solid()) { await this.ticks(1); this.actions.push({ action: 'predict_break', position, face }); }
      const gone = !solid() || await this._waitBlock(p, (b) => isAir(b.name) || isLiquid(b.name), 600);
      this.actions.length = 0;
      // Nothing more to say after a break: Geyser (Java servers) kicks for 'stop_break'.
      if (!gone) this.actions.push({ action: 'abort_break', position, face });
      await this.ticks(2);
      if (gone) { this.scaffold.delete(key(p.x, p.y, p.z)); return true; }
    }
    return false;
  }

  swing() { this.client.queue('animate', { action_id: 'swing_arm', runtime_entity_id: this.runtimeId, data: 0, has_swing_source: false }); }

  // Send the parts of digging one at a time, to find which one a fussy server rejects. Breaks nothing.
  async selfTest(report, from = 1) {
    const f = this.feet(), position = { x: f.x, y: f.y - 1, z: f.z };
    const act = async (action) => { this.actions.push({ action, position, face: 1 }); await this.ticks(1); };
    const steps = [
      ['select the held item', () => {
        const item = this.inv[this.held];
        report(`  slot ${this.held + 1}: ${item ? item.name : 'empty'} ${JSON.stringify(held(item), (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 700)}`);
        this._select(this.held, true);
      }],
      ['look down', () => this.lookAt({ x: position.x + 0.5, y: position.y + 1, z: position.z + 0.5 })],
      ['swing the arm', () => this.swing()],
      ['start breaking, then give up', async () => { await act('start_break'); await act('abort_break'); }],
      ['keep breaking for a moment', async () => { await act('start_break'); await act('continue_break'); await act('continue_break'); await act('abort_break'); }],
    ];
    for (let i = from - 1; i < steps.length; i++) {
      report(`test ${i + 1}/${steps.length}: ${steps[i][0]}`);
      await steps[i][1]();
      await this.ticks(60);
    }
    report('test passed: the server accepted every step');
  }

  // ---------- containers ----------
  async openContainer(p) {
    if (!(await this.goNear(p, { clear: false, reach: 3.5 }))) return false;
    await this.emptyHand();
    this.lookAt({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 });
    await this.ticks(3);
    this.container = { window: null, slots: [], pos: p, name: this.world.get(p.x, p.y, p.z).name };
    const opened = await this._openScreen(() => this._click(p, 1, { x: 0.5, y: 1, z: 0.5 }));
    if (!opened) { this.container = null; return false; }
    for (let i = 0; i < 40 && !this.container.filled; i++) await this.ticks(1);
    if (!this.container.filled) { await this.closeContainer(); return false; }
    await this.ticks(2);
    return true;
  }

  // Move up to `want` items from slot `slot` of the open container into our inventory. Returns how many came.
  async take(slot, want) {
    const item = this.container.slots[slot];
    if (!item) return 0;
    const max = item.raw.count > 1 ? 64 : 1;
    let dest = this.inv.findIndex((s) => s && s.name === item.name && s.count < max && s.raw.metadata === item.raw.metadata);
    if (dest < 0) dest = this.inv.findIndex((s) => !s);
    if (dest < 0) return 0;
    const have = this.inv[dest];
    const count = Math.min(want, item.count, 64 - (have ? have.count : 0));
    const type = /shulker/.test(this.container.name) ? 'shulker' : this.container.name === 'barrel' ? 'barrel' : 'container';
    const r = await this._stackRequest([{ type_id: 'place', count, source: this._slotRef(type, slot, item), destination: this._slotRef('hotbar_and_inventory', dest, have) }]);
    if (!r) return 0;
    let stackId = have ? have.stackId : 0;
    for (const c of r.containers || []) for (const s of c.slots) if (c.slot_type.container_id === 'hotbar_and_inventory' && s.slot === dest) stackId = s.item_stack_id;
    const total = (have ? have.count : 0) + count;
    this.inv[dest] = { name: item.name, count: total, stackId, raw: { ...item.raw, count: total, has_stack_id: true, stack_id: stackId } };
    item.count -= count;
    for (const c of r.containers || []) for (const s of c.slots) if (c.slot_type.container_id === type && s.slot === slot) item.stackId = s.item_stack_id || item.stackId;
    if (!item.count) this.container.slots[slot] = null;
    return count;
  }

  async closeContainer() {
    if (!this.container) return;
    this.client.queue('container_close', { window_id: this.container.window, window_type: this.container.type, server: false });
    this.container = null;
    await this.ticks(5);
  }
}

const plain = (s) => String(s || '').replace(/§./g, '').trim();   // drop colour codes
// How many states an add-on block has, from its property definitions.
function stateCount(nbtState) {
  const props = nbtState && nbtState.value && nbtState.value.properties;
  const list = (props && props.value && props.value.value) || [];
  return list.reduce((n, pr) => n * Math.max(1, ((pr.enum && pr.enum.value && pr.enum.value.value) || []).length), 1);
}
const zero = () => ({ x: 0, y: 0, z: 0 });
const toBig = (v) => (typeof v === 'bigint' ? v : Array.isArray(v) ? (BigInt(v[0]) << 32n) | BigInt(v[1] >>> 0) : BigInt(v || 0));

module.exports = { FOODS, Agent, Stopped, REACH, EYE };
