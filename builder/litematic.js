// Read a .litematic (gzipped Java NBT) and turn its Java block states into Bedrock ones.
'use strict';
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const nbt = require('prismarine-nbt');
const { short, isAir } = require('./blocks');

let J2B;
function j2bTable() {
  if (J2B) return J2B;
  const dir = path.join(require.resolve('minecraft-data'), '..', 'minecraft-data/data/bedrock');
  const file = fs.readdirSync(dir).filter((v) => fs.existsSync(path.join(dir, v, 'blocksJ2B.json')))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  const raw = JSON.parse(fs.readFileSync(path.join(dir, file, 'blocksJ2B.json')));
  J2B = new Map(); const first = new Map();
  for (const [j, b] of Object.entries(raw)) {
    const a = parseState(j);
    J2B.set(canon(a.name, a.states), b);
    if (!first.has(a.name)) first.set(a.name, { java: a.states, bedrock: b });
  }
  J2B.first = first;
  return J2B;
}

function parseState(s) {
  const m = /^([^[]+)(?:\[(.*)\])?$/.exec(s);
  const states = {};
  for (const kv of (m[2] || '').split(',').filter(Boolean)) {
    const [k, v] = kv.split('=');
    states[k] = v === 'true' ? true : v === 'false' ? false : /^-?\d+$/.test(v) ? Number(v) : v;
  }
  return { name: short(m[1]), states };
}
const canon = (name, states) => name + '[' + Object.keys(states).sort().map((k) => `${k}=${states[k]}`).join(',') + ']';

// Returns { name, states } in Bedrock terms (java properties kept in .java), or null for air.
function toBedrock(javaName, props = {}) {
  const name = short(javaName);
  if (isAir(name)) return null;
  const table = j2bTable();
  const states = {};
  for (const [k, v] of Object.entries(props)) states[k] = v === 'true' ? true : v === 'false' ? false : /^-?\d+$/.test(v) ? Number(v) : v;
  let out = table.get(canon(name, states));
  if (!out) {                                  // newer/missing properties: use this block's defaults for them
    const f = table.first.get(name);
    if (f) out = table.get(canon(name, { ...f.java, ...pick(states, f.java) })) || f.bedrock;
  }
  const b = out ? parseState(out) : { name, states: {} };
  return { name: b.name, states: b.states, java: { name, states }, mapped: !!out };
}
const pick = (o, like) => Object.fromEntries(Object.entries(o).filter(([k]) => k in like));

// Unpack the index'th value of `bits` bits from Java's long array (values may straddle two longs).
function unpack(longs, bits, index) {
  const start = BigInt(index) * BigInt(bits), i = Number(start >> 6n), off = start & 63n;
  let v = longs[i] >> off;
  if (off + BigInt(bits) > 64n) v |= longs[i + 1] << (64n - off);
  return Number(v & ((1n << BigInt(bits)) - 1n));
}

// { name, size:{x,y,z}, blocks:[{x,y,z,state}] } with coordinates starting at 0
function parseLitematic(root) {
  const regions = root.Regions;
  if (!regions) throw new Error('not a .litematic file (no Regions)');
  const cells = new Map();
  for (const r of Object.values(regions)) {
    const sx = Math.abs(r.Size.x), sy = Math.abs(r.Size.y), sz = Math.abs(r.Size.z), volume = sx * sy * sz;
    if (volume > 4_000_000) throw new Error('schematic too big');
    // A negative size means the region extends the other way from its position.
    const ox = r.Position.x + (r.Size.x < 0 ? r.Size.x + 1 : 0);
    const oy = r.Position.y + (r.Size.y < 0 ? r.Size.y + 1 : 0);
    const oz = r.Position.z + (r.Size.z < 0 ? r.Size.z + 1 : 0);
    const palette = r.BlockStatePalette.map((p) => toBedrock(p.Name, p.Properties));
    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    const longs = r.BlockStates.map((l) => (typeof l === 'bigint' ? BigInt.asUintN(64, l) : (BigInt(l[0] >>> 0) << 32n) | BigInt(l[1] >>> 0)));
    for (let i = 0; i < volume; i++) {
      const state = palette[unpack(longs, bits, i)];
      if (!state) continue;
      const x = ox + (i % sx), z = oz + (Math.floor(i / sx) % sz), y = oy + Math.floor(i / (sx * sz));
      cells.set(x + ',' + y + ',' + z, { x, y, z, state });
    }
  }
  const blocks = [...cells.values()];
  if (!blocks.length) throw new Error('schematic is empty');
  const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const b of blocks) for (const a of ['x', 'y', 'z']) { min[a] = Math.min(min[a], b[a]); max[a] = Math.max(max[a], b[a]); }
  for (const b of blocks) for (const a of ['x', 'y', 'z']) b[a] -= min[a];
  return {
    name: (root.Metadata && root.Metadata.Name) || 'schematic',
    size: { x: max.x - min.x + 1, y: max.y - min.y + 1, z: max.z - min.z + 1 },
    blocks,
  };
}

async function loadLitematic(file) {
  let data = fs.readFileSync(file);
  if (data[0] === 0x1f && data[1] === 0x8b) data = zlib.gunzipSync(data);
  const parsed = nbt.parseUncompressed(data, 'big');
  return parseLitematic(nbt.simplify(parsed));
}

module.exports = { loadLitematic, parseLitematic, toBedrock, unpack, parseState };
