// Writes a .litematic from [{x,y,z,name,props}] - used by the tests.
'use strict';
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const nbt = require('prismarine-nbt');

function makeLitematic(file, blocks, name = 'test') {
  const size = { x: 0, y: 0, z: 0 };
  for (const b of blocks) for (const a of ['x', 'y', 'z']) size[a] = Math.max(size[a], b[a] + 1);
  const palette = [{ name: 'minecraft:air', props: {} }], ids = new Map([['minecraft:air{}', 0]]);
  const cells = new Array(size.x * size.y * size.z).fill(0);
  for (const b of blocks) {
    const full = 'minecraft:' + b.name, k = full + JSON.stringify(b.props || {});
    if (!ids.has(k)) { ids.set(k, palette.length); palette.push({ name: full, props: b.props || {} }); }
    cells[(b.y * size.z + b.z) * size.x + b.x] = ids.get(k);
  }
  const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
  const longs = new Array(Math.ceil((cells.length * bits) / 64)).fill(0n);
  cells.forEach((v, i) => {
    const start = BigInt(i * bits), at = Number(start >> 6n), off = start & 63n;
    longs[at] = BigInt.asUintN(64, longs[at] | (BigInt(v) << off));
    if (off + BigInt(bits) > 64n) longs[at + 1] |= BigInt(v) >> (64n - off);
  });
  const int = (v) => ({ type: 'int', value: v }), str = (v) => ({ type: 'string', value: v }), comp = (v) => ({ type: 'compound', value: v });
  const vec = (v) => comp({ x: int(v.x), y: int(v.y), z: int(v.z) });
  const root = { type: 'compound', name: '', value: {
    Version: int(6), Metadata: comp({ Name: str(name) }),
    Regions: comp({ [name]: comp({
      Position: vec({ x: 0, y: 0, z: 0 }), Size: vec(size),
      BlockStatePalette: { type: 'list', value: { type: 'compound', value: palette.map((p) => ({
        Name: str(p.name), ...(Object.keys(p.props).length ? { Properties: comp(Object.fromEntries(Object.entries(p.props).map(([k, v]) => [k, str(String(v))]))) } : {}),
      })) } },
      BlockStates: { type: 'longArray', value: longs.map((l) => [Number(BigInt.asIntN(32, l >> 32n)), Number(BigInt.asIntN(32, l))]) },
    }) }),
  } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zlib.gzipSync(nbt.writeUncompressed(root, 'big')));
}
module.exports = { makeLitematic };
