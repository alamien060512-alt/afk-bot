// A* over standing positions. Walks, jumps, drops and, when allowed, digs, bridges and pillars.
'use strict';
const { key } = require('./vec');
const { height, isLava, isWater, isContainer, replaceable, HAZARD } = require('./blocks');

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(n) { const a = this.a; a.push(n); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= n.f) break; a[i] = a[p]; i = p; } a[i] = n; }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1].f < a[c].f) c++;
        if (a[c].f >= last.f) break;
        a[i] = a[c]; i = c;
      }
      a[i] = last;
    }
    return top;
  }
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

// opts: canDig, canPlace (number of scaffold blocks), protect(x,y,z) => true if it must not be dug
// (protect does not stop temporary blocks being placed there: they only ever go into empty space)
function findPath(world, start, isGoal, heuristic, opts = {}) {
  const protect = opts.protect || (() => false);
  const b = (x, y, z) => world.get(x, y, z);
  const nearLava = (x, y, z) => {
    for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]]) if (isLava(b(x + dx, y + dy, z + dz).name)) return true;
    return false;
  };
  // cost to occupy a cell with the body; null = impossible
  const clear = (x, y, z) => {
    const bl = b(x, y, z);
    if (bl.name === 'unknown' || isLava(bl.name) || HAZARD.test(bl.name)) return null;
    if (isWater(bl.name)) return { cost: 6, dig: null };
    const h = height(bl);
    if (h <= 0.1) return { cost: 0, dig: null };
    if (!opts.canDig || isContainer(bl.name) || /^(bedrock|barrier|obsidian|reinforced_deepslate)$/.test(bl.name) || protect(x, y, z)) return null;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const nn = b(x + dx, y + dy, z + dz).name;
      if (isLava(nn) || isWater(nn)) return null;                  // never open a wall that holds liquid back
    }
    return { cost: 8, dig: { x, y, z } };
  };
  const floor = (x, y, z) => { const h = height(b(x, y, z)); return h >= 0.4 && h <= 1 && !HAZARD.test(b(x, y, z).name); };

  const open = new Heap(), best = new Map(), closed = new Set();
  const first = { x: start.x, y: start.y, z: start.z, g: 0, f: 0, parent: null, move: 'start', digs: [], place: null };
  open.push(first); best.set(key(start.x, start.y, start.z), 0);
  let expanded = 0;
  const max = opts.maxNodes || 30000;

  while (open.size && expanded < max) {
    const n = open.pop(), k = key(n.x, n.y, n.z);
    if (closed.has(k)) continue;
    closed.add(k); expanded++;
    if (isGoal(n)) { const path = []; for (let c = n; c.parent; c = c.parent) path.push(c); return path.reverse(); }

    const add = (x, y, z, cost, move, cells, place) => {
      const digs = [];
      for (const c of cells) { const r = clear(c[0], c[1], c[2]); if (!r) return; cost += r.cost; if (r.dig) digs.push(r.dig); }
      if (nearLava(x, y, z)) return;
      const kk = key(x, y, z), g = n.g + cost;
      if (closed.has(kk) || (best.has(kk) && best.get(kk) <= g)) return;
      best.set(kk, g);
      open.push({ x, y, z, g, f: g + heuristic({ x, y, z }), parent: n, move, digs, place });
    };
    const placeable = (x, y, z) => opts.canPlace > 0 && replaceable(b(x, y, z)) && !isLava(b(x, y, z).name);
    // a block we stand on may be one this path placed (bridge / pillar)
    const onPlaced = n.place && n.place.y === n.y - 1;

    for (const [dx, dz] of DIRS) {
      const x = n.x + dx, z = n.z + dz, y = n.y;
      if (floor(x, y - 1, z)) add(x, y, z, 1, 'walk', [[x, y + 1, z], [x, y, z]]);
      else if (isWater(b(x, y, z).name)) add(x, y, z, 1, 'walk', [[x, y + 1, z], [x, y, z]]);
      else if (placeable(x, y - 1, z)) add(x, y, z, 12, 'bridge', [[x, y + 1, z], [x, y, z]], { x, y: y - 1, z });
      // jump up one
      if (floor(x, y, z) && height(b(x, y, z)) <= 1) add(x, y + 1, z, 2, 'jump', [[n.x, n.y + 2, n.z], [x, y + 2, z], [x, y + 1, z]]);
      // drop down
      for (let d = 1; d <= 3; d++) {
        if (height(b(x, y - d, z)) > 0.1) break;
        if (floor(x, y - d - 1, z) || isWater(b(x, y - d, z).name)) {
          const cells = []; for (let yy = y + 1; yy >= y - d; yy--) cells.push([x, yy, z]);
          if (cells.every((c) => height(b(c[0], c[1], c[2])) <= 0.1)) add(x, y - d, z, 1 + d * 0.8, 'drop', cells);
          break;
        }
      }
    }
    for (const [dx, dz] of DIAG) {
      const x = n.x + dx, z = n.z + dz, y = n.y;
      const free = (cx, cz) => height(b(cx, y, cz)) <= 0.1 && height(b(cx, y + 1, cz)) <= 0.1 && !isLava(b(cx, y, cz).name) && !HAZARD.test(b(cx, y, cz).name);
      if (floor(x, y - 1, z) && free(x, n.z) && free(n.x, z) && free(x, z)) add(x, y, z, 1.41, 'walk', []);
    }
    // straight up (pillar) and straight down (dig)
    if (placeable(n.x, n.y, n.z) && (floor(n.x, n.y - 1, n.z) || onPlaced)) add(n.x, n.y + 1, n.z, 10, 'pillar', [[n.x, n.y + 2, n.z]], { x: n.x, y: n.y, z: n.z });
    if (opts.canDig && floor(n.x, n.y - 2, n.z) && height(b(n.x, n.y - 1, n.z)) > 0.1) add(n.x, n.y - 1, n.z, 2, 'down', [[n.x, n.y - 1, n.z]]);
  }
  return null;
}

module.exports = { findPath, Heap };
