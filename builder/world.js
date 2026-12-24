// What the server has told us about blocks. Sub chunks are 16x16x16 arrays of network ids.
'use strict';
const { key } = require('./vec');

function readVarInt(buf, o) {
  let v = 0, shift = 0, b;
  do { b = buf[o.i++]; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
  return v >>> 0;
}
const readZigZag = (buf, o) => { const v = readVarInt(buf, o); return ((v >>> 1) ^ -(v & 1)) >>> 0; };   // network id as uint32

// Returns { y, layers: [Uint32Array(4096)] } and advances o.i
function decodeSubChunk(buf, o) {
  const version = buf[o.i++];
  if (version !== 1 && version !== 8 && version !== 9) throw new Error('sub chunk version ' + version);
  const count = version === 1 ? 1 : buf[o.i++];
  let y = null;
  if (version === 9) y = (buf[o.i++] << 24) >> 24;
  const layers = [];
  for (let l = 0; l < count; l++) {
    const bits = buf[o.i++] >> 1;
    if (bits === 127) { layers.push(layers[l - 1]); continue; }
    const data = new Uint32Array(4096);
    if (bits === 0) { data.fill(readZigZag(buf, o)); layers.push(data); continue; }
    const per = Math.floor(32 / bits), words = Math.ceil(4096 / per), mask = (1 << bits) - 1;
    const start = o.i; o.i += words * 4;
    const size = readZigZag(buf, o) | 0;
    const palette = new Array(size);
    for (let i = 0; i < palette.length; i++) palette[i] = readZigZag(buf, o);
    for (let i = 0; i < 4096; i++) {
      const w = buf.readUInt32LE(start + Math.floor(i / per) * 4);
      data[i] = palette[(w >>> ((i % per) * bits)) & mask];
    }
    layers.push(data);
  }
  return { y, layers };
}
const index = (x, y, z) => ((x & 15) << 8) | ((z & 15) << 4) | (y & 15);

class World {
  constructor(blocks) {
    this.blocks = blocks;
    this.columns = new Set();   // "cx,cz" we were sent
    this.subs = new Map();      // "cx,cy,cz" -> layers, or null for all air
    this.pending = new Set();
  }

  clear() { this.columns.clear(); this.subs.clear(); this.pending.clear(); }

  setSub(cx, cy, cz, layers) { this.pending.delete(key(cx, cy, cz)); this.subs.set(key(cx, cy, cz), layers); }

  // null = not loaded yet
  getId(x, y, z, layer = 0) {
    const cx = x >> 4, cy = y >> 4, cz = z >> 4, k = key(cx, cy, cz);
    const s = this.subs.get(k);
    if (s === undefined) return this.columns.has(cx + ',' + cz) && !this.pending.has(k) ? this.blocks.air : null;
    if (s === null || !s[layer]) return this.blocks.air;
    return s[layer][index(x, y, z)];
  }

  get(x, y, z) { const id = this.getId(x, y, z); return id === null ? this.blocks.unknown : this.blocks.get(id); }
  waterAt(x, y, z) { const id = this.getId(x, y, z, 1); return id !== null && /water/.test(this.blocks.get(id).name); }

  set(x, y, z, id, layer = 0) {
    const cx = x >> 4, cy = y >> 4, cz = z >> 4, k = key(cx, cy, cz);
    let s = this.subs.get(k);
    if (!s) this.subs.set(k, s = [new Uint32Array(4096).fill(this.blocks.air)]);
    while (s.length <= layer) s.push(new Uint32Array(4096).fill(this.blocks.air));
    s[layer][index(x, y, z)] = id >>> 0;
  }
}

module.exports = { World, decodeSubChunk, index };
