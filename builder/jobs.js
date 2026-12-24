// The work: restock from chests, drain liquids, dig areas, build schematics.
'use strict';
const { FOODS } = require('./agent');
const { key, FACES } = require('./vec');
const { isAir, isLiquid, isContainer, isSupport, replaceable } = require('./blocks');
const { placements, itemFor, stage, matches } = require('./orient');

const dist = (a, b) => Math.hypot(a.x - b.x, (a.y - b.y) * 1.5, a.z - b.z);
const UNDIGGABLE = /^(bedrock|barrier|end_portal_frame|end_portal|command_block|reinforced_deepslate)$/;
const boxOf = (a, b) => ({
  min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) },
  max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) },
});
const grow = (box, n) => ({ min: { x: box.min.x - n, y: box.min.y - n, z: box.min.z - n }, max: { x: box.max.x + n, y: box.max.y + n, z: box.max.z + n } });
const inside = (box, p) => p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y && p.z >= box.min.z && p.z <= box.max.z;
function* cells(box) {
  for (let y = box.min.y; y <= box.max.y; y++) for (let x = box.min.x; x <= box.max.x; x++) for (let z = box.min.z; z <= box.max.z; z++) yield { x, y, z };
}
const volume = (b) => (b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1);

class Jobs {
  constructor(agent, report = agent.log, progress = agent.log) {
    this.a = agent; this.report = report; this.progress = progress;
    this.chests = new Map();                 // key -> { pos, items: {name: count} } as last seen
  }

  world(p) { return this.a.world.get(p.x, p.y, p.z); }

  // ---------- supplies ----------
  // Visit chests until we carry what `need` ({item: count}) asks for. Returns true if we got anything.
  async restock(need, around, exclude) {
    const a = this.a;
    const missing = () => Object.entries(need).filter(([n, c]) => a.count(n) < c);
    if (!missing().length) return true;
    const found = a.findContainers(around, a.cfg.chestRadius).filter((p) => !(exclude && inside(exclude, p)));
    const useful = (p) => { const m = this.chests.get(key(p.x, p.y, p.z)); return !m || missing().some(([n]) => m.items[n] > 0); };
    let got = false;
    const todo = found.sort((p, q) => {
      const known = (c) => (this.chests.has(key(c.x, c.y, c.z)) ? 0 : 1);
      return known(p) - known(q) || dist(p, a.feet()) - dist(q, a.feet());
    });
    for (const p of todo) {
      a.check();
      if (!missing().length || !a.freeSlots()) break;
      if (!useful(p)) continue;
      if (!(await a.openContainer(p))) { this.report(`could not open the chest at ${p.x} ${p.y} ${p.z}`); continue; }
      a.debug(`chest ${p.x} ${p.y} ${p.z} has ${a.container.slots.filter(Boolean).map((x) => x.count + ' ' + x.name).join(', ') || 'nothing'}`);
      for (const [name, count] of Object.entries(need)) {
        for (let i = 0; i < a.container.slots.length && a.count(name) < count; i++) {
          const s = a.container.slots[i];
          if (s && s.name === name && (await a.take(i, count - a.count(name))) > 0) { got = true; i--; }
        }
      }
      const items = {};
      for (const s of a.container.slots) if (s) items[s.name] = (items[s.name] || 0) + s.count;
      this.chests.set(key(p.x, p.y, p.z), { pos: p, items });
      await a.closeContainer();
    }
    return got;
  }

  async ensureScaffold(around, exclude, wanted = 32) {
    const a = this.a;
    if (await this._fetchScaffold(around, exclude, wanted)) return true;
    if (!this.warnedFiller) this.report(`I need temporary blocks: put ${a.scaffoldList().join(' or ') || 'dirt'} in a nearby chest`);
    this.warnedFiller = true;
    return false;
  }

  async _fetchScaffold(around, exclude, wanted) {
    const a = this.a;
    if (a._scaffoldCount() >= 8) return true;
    for (const name of a.scaffoldList()) {
      await this.restock({ [name]: wanted }, around, exclude);
      if (a._scaffoldCount() >= 8) return true;
    }
    return a._scaffoldCount() > 0;
  }

  // ---------- food ----------
  // Called between blocks: eat when hungry, fetching food from chests if we carry none.
  async feed(exclude) {
    const a = this.a;
    if (!a.hungry() || Date.now() < (this.noFoodUntil || 0)) return;
    for (const name of a.cfg.food || FOODS) {
      if (a.foodName()) break;
      await this.restock({ [name]: 16 }, a.feet(), exclude);
    }
    if (!a.foodName()) {
      this.noFoodUntil = Date.now() + 5 * 60000;
      return this.report(`I am hungry (${a.hunger}/20): put food in a chest within ${a.cfg.chestRadius} blocks, or give me some`);
    }
    await a.eat();
  }

  // ---------- liquids ----------
  // Replace liquid in the box with filler. Sources first; flowing liquid dries up by itself.
  async drain(box, around = box.min) {
    const a = this.a;
    let filled = 0, idle = 0;
    const failed = new Set();
    for (;;) {
      a.check();
      const wet = [...cells(box)].filter((p) => isLiquid(this.world(p).name));
      if (!wet.length) return { filled, left: 0 };
      let targets = wet.filter((p) => !this.world(p).states.liquid_depth);
      if (!targets.length) {
        if (idle++ < 8) { await a.ticks(20); continue; }
        targets = wet;
      }
      targets = targets.filter((p) => !failed.has(key(p.x, p.y, p.z)) && a.supportFaces(p).length);
      if (!targets.length) return { filled, left: wet.length };
      await this.feed(box);
      if (!(await this.ensureScaffold(around, box))) throw new Error(`no filler blocks (${a.scaffoldList().join(', ')}) to drain with`);
      // lowest layer first, then nearest
      const here = a.feet();
      targets.sort((p, q) => p.y - q.y || dist(p, here) - dist(q, here));
      const p = targets[0];
      if (await this.plug(p)) { filled++; idle = 0; } else failed.add(key(p.x, p.y, p.z));
    }
  }

  // Put a filler block into a liquid cell.
  async plug(p) {
    const a = this.a;
    const faces = a.supportFaces(p);
    const name = a.scaffoldName();
    if (!faces.length || !name) return false;
    if (!(await a.goNear(p))) return false;
    if (!(await a.equip(name))) return false;
    for (const face of faces.slice(0, 2)) if (await a.useOn(p, face)) return true;
    return false;
  }

  // ---------- digging ----------
  async digBlock(p, around, exclude) {
    const a = this.a;
    await this.feed(exclude);
    for (const f of FACES) {                                   // never let liquid into the hole
      const n = { x: p.x + f[0], y: p.y + f[1], z: p.z + f[2] };
      if (isLiquid(this.world(n).name)) { await this.ensureScaffold(around, exclude); await this.plug(n); }
    }
    if (!(await a.goNear(p, { clear: false }))) return false;
    return a.dig(p, { path: false });
  }

  async dig(corner1, corner2) {
    const a = this.a, box = boxOf(corner1, corner2);
    if (volume(box) > 100000) throw new Error('area too big (max 100000 blocks)');
    const d = await this.drain(grow(box, 1), box.min);
    if (d.left) this.report(`warning: ${d.left} liquid blocks could not be reached`);
    let dug = 0; const failed = [];
    a.scaffold.clear();
    a.digZone = (x, y, z) => inside(box, { x, y, z });
    for (let y = box.max.y; y >= box.min.y; y--) {
      const todo = [...cells({ min: { ...box.min, y }, max: { ...box.max, y } })].filter((p) => this.diggable(p));
      while (todo.length) {
        a.check();
        const here = a.feet();
        let best = 0;
        for (let i = 1; i < todo.length; i++) if (dist(todo[i], here) < dist(todo[best], here)) best = i;
        const [p] = todo.splice(best, 1);
        if (!this.diggable(p)) continue;
        if (await this.digBlock(p, box.min, box)) { if (++dug % 50 === 0) this.progress(`dug ${dug} blocks, now on layer y=${y}`); } else failed.push(p);
      }
    }
    for (const p of failed.splice(0)) if (this.diggable(p) && !(await this.digBlock(p, box.min, box))) failed.push(p); else dug++;
    await this.cleanScaffold();
    a.digZone = null;
    this.report(`dig finished: ${dug} blocks removed${failed.length ? `, ${failed.length} unreachable` : ''}${d.filled ? `, ${d.filled} liquid blocks plugged` : ''}`);
    return { dug, failed: failed.length };
  }

  diggable(p) { const n = this.world(p).name; return !isAir(n) && !isLiquid(n) && n !== 'unknown' && !isContainer(n) && !UNDIGGABLE.test(n); }

  // ---------- building ----------
  plan(schematic, origin) {
    const tasks = [], skipped = {};
    for (const b of schematic.blocks) {
      const it = itemFor(b.state);
      if (!it) { if (!b.state.java.states.half && !b.state.java.states.part) skipped[b.state.java.name] = (skipped[b.state.java.name] || 0) + 1; continue; }
      tasks.push({ x: origin.x + b.x, y: origin.y + b.y, z: origin.z + b.z, state: b.state, item: it.item, count: it.count, stage: stage(b.state) });
    }
    return { tasks, skipped };
  }

  materials(schematic) {
    const need = {};
    for (const t of this.plan(schematic, { x: 0, y: 0, z: 0 }).tasks) need[t.item] = (need[t.item] || 0) + t.count;
    return need;
  }

  done(t) {
    const have = this.world(t);
    if (!matches(have, t.state)) return false;
    return !(t.count === 2 && !/double/.test(have.name));
  }

  async build(schematic, origin, { clear = false } = {}) {
    const a = this.a;
    const { tasks, skipped } = this.plan(schematic, origin);
    const box = { min: origin, max: { x: origin.x + schematic.size.x - 1, y: origin.y + schematic.size.y - 1, z: origin.z + schematic.size.z - 1 } };
    this.report(`building "${schematic.name}" ${schematic.size.x}x${schematic.size.y}x${schematic.size.z}, ${tasks.length} blocks at ${origin.x} ${origin.y} ${origin.z}`);
    if (Object.keys(skipped).length) this.report('cannot place (skipped): ' + Object.entries(skipped).map(([n, c]) => `${c} ${n}`).join(', '));
    for (let y = box.min.y; y <= box.max.y; y += 8) if (a.world.getId(box.min.x, y, box.min.z) === null || a.world.getId(box.max.x, y, box.max.z) === null) throw new Error('that area is not loaded; bring me closer first (goto)');

    const wanted = new Map(tasks.map((t) => [key(t.x, t.y, t.z), t]));
    a.scaffold.clear();
    this.warnedFiller = false;
    a.reserved = new Set(tasks.map((t) => t.item));
    a.digZone = (x, y, z) => inside(box, { x, y, z });
    a.keep = (x, y, z) => { const t = wanted.get(key(x, y, z)); return !!t && this.done(t); };

    try {
      // 1. make the site safe and empty
      const d = await this.drain(grow(box, 1), origin);
      if (d.filled) this.progress(`plugged ${d.filled} water/lava blocks around the site`);
      const inWay = [...cells(box)].filter((p) => {
        const t = wanted.get(key(p.x, p.y, p.z));
        if (!this.diggable(p)) return false;
        if (t) return !this.done(t) && !replaceable(this.world(p)) && !(t.count === 2 && this.world(p).name === t.item);
        return clear || a.scaffold.has(key(p.x, p.y, p.z));
      }).sort((p, q) => q.y - p.y);
      for (const p of inWay) if (this.diggable(p)) await this.digBlock(p, origin, box);

      // 2. place, checking the world after each pass
      let left = tasks.filter((t) => !this.done(t));
      const lacking = new Set();
      for (let pass = 1; pass <= 3 && left.length; pass++) {
        if (pass > 1) this.progress(`pass ${pass}: ${left.length} blocks to fix`);
        await this.placeAll(left, tasks, box, lacking);
        await a.ticks(20);
        left = tasks.filter((t) => !this.done(t));
        if (left.every((t) => lacking.has(t.item))) break;
      }
      await this.cleanScaffold();
      left = tasks.filter((t) => !this.done(t));
      if (!left.length) this.report('build finished, every block checked');
      else {
        const by = {};
        for (const t of left) by[t.item] = (by[t.item] || 0) + 1;
        this.report(`build finished with ${left.length} blocks missing or wrong: ` + Object.entries(by).map(([n, c]) => `${c} ${n}${lacking.has(n) ? ' (none in chests)' : ''}`).join(', '));
      }
      return { total: tasks.length, missing: left.length, left };
    } finally {
      a.keep = () => false;
      a.digZone = null;
      a.reserved = new Set();
    }
  }

  async placeAll(todo, all, box, lacking) {
    const a = this.a;
    const queue = [...todo].sort((p, q) => p.stage - q.stage || p.y - q.y || p.x - q.x || p.z - q.z);
    let placed = 0;
    while (queue.length) {
      a.check();
      // nearest block of the lowest layer that has something to stick to
      const { stage: s, y } = queue[0], here = a.feet();
      let pick = -1, fallback = -1;
      for (let i = 0; i < queue.length && queue[i].stage === s && queue[i].y === y; i++) {
        if (fallback < 0 || dist(queue[i], here) < dist(queue[fallback], here)) fallback = i;
        if (a.supportFaces(queue[i]).length && (pick < 0 || dist(queue[i], here) < dist(queue[pick], here))) pick = i;
      }
      const [t] = queue.splice(pick >= 0 ? pick : fallback, 1);
      if (this.done(t) || lacking.has(t.item)) continue;
      if (a.count(t.item) < t.count && !a.creative) {
        await this.makeRoom(queue, t);
        await this.restock(this.shoppingList([t, ...queue], lacking), t, box);
        if (a.count(t.item) < t.count) { lacking.add(t.item); this.report(`no ${t.item} in the chests within ${a.cfg.chestRadius} blocks`); continue; }
      }
      const ok = await this.placeOne(t, box);
      if (!ok) a.debug(`could not place ${t.item} at ${t.x} ${t.y} ${t.z}: ${this.why}`);
      if (ok) { if (++placed % 25 === 0) this.progress(`placed ${placed}, ${queue.length} to go`); }
    }
  }

  // What to fetch in one trip: the next items in build order, a stack at most of each, as many kinds as fit.
  shoppingList(queue, lacking) {
    const need = {};
    let slots = this.a.freeSlots() - 2;                       // keep room for filler and drops
    for (const t of queue) {
      if (lacking.has(t.item)) continue;
      if (need[t.item] === undefined) { if (slots <= 0) continue; slots--; need[t.item] = 0; }
      need[t.item] = Math.min(64, need[t.item] + t.count);
    }
    return need;
  }

  // If the inventory is full of things we do not need soon, put them back in a chest.
  async makeRoom(queue, current) {
    const a = this.a;
    if (a.freeSlots() > 1) return;
    const keep = new Set([current.item, ...queue.slice(0, 200).map((t) => t.item), ...a.cfg.scaffold]);
    const junk = a.inv.map((s, i) => (s && !keep.has(s.name) && !/_(pickaxe|axe|shovel|hoe)$/.test(s.name) ? i : -1)).filter((i) => i >= 0);
    if (!junk.length) return;
    for (const p of a.findContainers(a.feet(), a.cfg.chestRadius)) {
      if (!(await a.openContainer(p))) continue;
      for (const slot of junk) {
        const s = a.inv[slot], to = a.container.slots.findIndex((x) => !x);
        if (!s || to < 0) continue;
        const type = a.container.name === 'barrel' ? 'barrel' : /shulker/.test(a.container.name) ? 'shulker' : 'container';
        if (await a._stackRequest([{ type_id: 'place', count: s.count, source: a._slotRef('hotbar_and_inventory', slot, s), destination: a._slotRef(type, to, null) }])) { a.container.slots[to] = s; a.inv[slot] = null; }
      }
      await a.closeContainer();
      if (a.freeSlots() > 2) return;
    }
  }

  fail(why) { this.why = why; return false; }

  // Pistons, barrels, observers... facing up or down: the game looks at whether you are above or below.
  async approach(t) {
    const a = this.a, f = t.state.java.states.facing;
    const vertical = (f === 'up' || f === 'down') && /barrel|piston|observer|dispenser|dropper|command/.test(t.state.name);
    if (!vertical) return a.goNear(t);
    const up = /observer/.test(t.state.name) ? f === 'down' : f === 'up';       // an observer looks back at you
    const good = (n) => Math.hypot(n.x - t.x, n.z - t.z) <= 1.5 && (n.x !== t.x || n.z !== t.z) && (up ? n.y >= t.y + 1 && n.y <= t.y + 2 : n.y <= t.y - 2 && n.y >= t.y - 3);
    return a.goTo(good, (n) => Math.hypot(n.x - t.x, n.y - t.y - (up ? 1 : -2), n.z - t.z));
  }

  async placeOne(t, box) {
    const a = this.a;
    await this.feed(box);
    const k = key(t.x, t.y, t.z);
    let have = this.world(t);
    const slabHalf = t.count === 2 && have.name === t.item;
    this.why = 'the server refused it';
    if (!replaceable(have) && !slabHalf) {
      if (!this.diggable(t)) return this.fail(`there is a ${have.name} there that I will not break`);
      if (!(await this.digBlock(t, t, box))) return this.fail('cannot clear the spot');
    }
    if (!a.supportFaces(t).length && !slabHalf && !(await this.support(t, box))) return this.fail('nothing to place it against');
    if (!(await this.approach(t))) return this.fail('cannot get within reach');

    const tried = new Set();
    const options = placements(t.state).filter((o) => a.supportFaces(t).includes(o.face));
    if (!options.length && !(await this.addHelper(t, box, options))) return this.fail('cannot build a helper block');
    for (let i = 0; i < options.length && tried.size < 3; i++) {
      const o = options[i];
      const id = `${o.face}/${o.yaw}`;
      if (tried.has(id)) continue;
      tried.add(id);
      for (let n = 0; n < t.count; n++) {
        if (this.done(t)) break;
        if (!(await a.equip(t.item)) && !a.creative) return this.fail('cannot take it in hand');
        have = this.world(t);
        if (t.count === 2 && have.name === t.item) {           // second half of a double slab
          const top = have.states['minecraft:vertical_half'] === 'top';
          await this.useHalf(t, top ? 0 : 1);
        } else if (!(await a.useOn(t, o.face, o))) break;
      }
      a.scaffold.delete(k);
      if (this.done(t)) return true;
      have = this.world(t);
      if (replaceable(have)) continue;                         // nothing appeared, try another face
      if (i === options.length - 1 || tried.size >= 3) break;
      if (!(await a.dig(t, { path: false }))) break;            // wrong way round: take it back and try again
      await a.ticks(12);                                       // time to pick the item up
    }
    return this.done(t);
  }

  // Nothing to click on the wanted side: put a temporary block there.
  async addHelper(t, box, options) {
    const a = this.a;
    for (const o of placements(t.state)) {
      const f = FACES[o.face], ref = { x: t.x - f[0], y: t.y - f[1], z: t.z - f[2] };
      if (!replaceable(this.world(ref)) || !a.supportFaces(ref).length) continue;
      if (!(await this.ensureScaffold(t, box)) || !(await a.goNear(ref)) || !(await a._placeScaffold(ref))) continue;
      if (!(await a.goNear(t))) return false;
      options.push(o);
      return true;
    }
    return false;
  }

  // Click the flat face of a half slab to make it double.
  async useHalf(t, face) {
    const a = this.a;
    a.lookAt({ x: t.x + 0.5, y: t.y + 0.5, z: t.z + 0.5 });
    await a.ticks(3);
    const done = a._waitBlock(t, (b) => /double/.test(b.name), 1500);
    a._click({ x: t.x, y: t.y, z: t.z }, face, { x: 0.5, y: 0.5, z: 0.5 });
    await done;
    await a.ticks(3);
  }

  // A block with nothing around it: stack filler up from the ground (removed afterwards).
  async support(t, box) {
    const a = this.a;
    let y = t.y - 1;
    while (y > t.y - 24 && !isSupport(a.world.get(t.x, y, t.z))) y--;
    if (!isSupport(a.world.get(t.x, y, t.z))) return false;
    for (let yy = y + 1; yy < t.y; yy++) {
      const p = { x: t.x, y: yy, z: t.z };
      if (!(await this.ensureScaffold(t, box)) || !(await a.goNear(p)) || !(await a._placeScaffold(p))) return false;
    }
    return a.supportFaces(t).length > 0;
  }

  async cleanScaffold() {
    const a = this.a;
    const list = [...a.scaffold].map((k) => { const [x, y, z] = k.split(',').map(Number); return { x, y, z }; }).sort((p, q) => q.y - p.y);
    if (list.length) this.progress(`removing ${list.length} temporary blocks`);
    for (const p of list) {
      if (!a.scaffold.has(key(p.x, p.y, p.z))) continue;
      if (a.cfg.scaffold.includes(this.world(p).name) && !a.keep(p.x, p.y, p.z)) await this.digBlock(p, p);
      a.scaffold.delete(key(p.x, p.y, p.z));
    }
  }
}

module.exports = { Jobs, boxOf };
