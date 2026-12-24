// Offline tests for the builder: no network, no server.
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { makeLitematic } = require('./make-litematic');
const { loadLitematic, parseLitematic } = require('../litematic');
const { Blocks } = require('../blocks');
const { World, decodeSubChunk } = require('../world');
const { findPath } = require('../nav');
const physics = require('../physics');
const { itemFor, placements, matches, stage } = require('../orient');
const { createBot, DEFAULTS } = require('../index');

(async () => {
  // ---- schematic: round trip through a real gzipped file, Java -> Bedrock ----
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lit-')), 't.litematic');
  const names = ['stone', 'dirt', 'oak_planks', 'cobblestone', 'glass', 'sand'];
  const input = [];
  for (let i = 0; i < 60; i++) input.push({ x: i % 5, y: Math.floor(i / 20), z: Math.floor(i / 5) % 4, name: names[i % names.length] });   // 3 bits: values straddle longs
  input.push({ x: 0, y: 3, z: 0, name: 'cobblestone_stairs', props: { facing: 'west', half: 'top', shape: 'straight', waterlogged: 'false' } });
  input.push({ x: 1, y: 3, z: 0, name: 'oak_door', props: { facing: 'north', half: 'lower', hinge: 'left', open: 'false', powered: 'false' } });
  input.push({ x: 1, y: 4, z: 0, name: 'oak_door', props: { facing: 'north', half: 'upper', hinge: 'left', open: 'false', powered: 'false' } });
  input.push({ x: 2, y: 3, z: 0, name: 'water', props: { level: '0' } });
  makeLitematic(file, input);
  const s = await loadLitematic(file);
  assert.deepStrictEqual(s.size, { x: 5, y: 5, z: 4 });
  assert.strictEqual(s.blocks.length, input.length);
  for (const want of input.slice(0, 60)) assert.strictEqual(s.blocks.find((b) => b.x === want.x && b.y === want.y && b.z === want.z).state.java.name, want.name);
  const by = (n) => s.blocks.find((b) => b.state.java.name === n).state;
  assert.strictEqual(by('cobblestone_stairs').name, 'stone_stairs');
  assert.strictEqual(by('cobblestone_stairs').states.upside_down_bit, true);
  assert.strictEqual(by('oak_door').name, 'wooden_door');
  assert.deepStrictEqual(itemFor(by('oak_door')), { item: 'wooden_door', count: 1 });
  assert.strictEqual(itemFor(by('water')), null);
  assert.strictEqual(stage(by('oak_door')), 1);
  assert.ok(placements(by('cobblestone_stairs')).every((o) => o.face !== 1));      // upside down: never clicked on top of the floor
  assert.throws(() => parseLitematic({}), /not a .litematic/);

  const bot = createBot({ ...DEFAULTS, schematics: path.dirname(file) }, () => {});
  await assert.rejects(bot.run('materials ../../etc/passwd'), /must be inside/);
  await assert.rejects(bot.run('goto 1 2 3'), /not connected/);

  // ---- block ids and chunk decoding ----
  const blocks = new Blocks(require('bedrock-protocol/src/options').CURRENT_VERSION);
  const stone = blocks.find('stone'), grass = blocks.find('grass_block');
  assert.ok(stone && grass && blocks.find('oak_log', { pillar_axis: 'x' }));
  assert.ok(matches({ name: 'oak_log', states: { pillar_axis: 'x' } }, { name: 'oak_log', states: { pillar_axis: 'x' } }));
  assert.ok(!matches({ name: 'oak_log', states: { pillar_axis: 'y' } }, { name: 'oak_log', states: { pillar_axis: 'x' } }));
  const zz = (v) => { let u = ((v << 1) ^ (v >> 31)) >>> 0; const out = []; do { out.push((u & 0x7f) | (u > 0x7f ? 0x80 : 0)); u >>>= 7; } while (u); return out; };
  const words = Buffer.alloc(128 * 4); words.writeUInt32LE(1 << 1, 0);             // 1 bit per block, block #1 = palette 1
  const sub = decodeSubChunk(Buffer.from([9, 1, 0xfc, 3, ...words, ...zz(2), ...zz(stone.id | 0), ...zz(grass.id | 0)]), { i: 0 });
  assert.strictEqual(sub.y, -4);
  assert.strictEqual(sub.layers[0][0], stone.id);
  assert.strictEqual(sub.layers[0][1], grass.id);

  // the other numbering: position in the palette, with add-on blocks slotted in by name
  blocks.setNumbering(false);
  const airIndex = blocks.air;
  assert.ok(airIndex < 25000 && blocks.get(airIndex).name === 'air');
  blocks.setNumbering(false, [{ name: 'my:block', count: 3 }]);
  assert.ok(blocks.air === airIndex || blocks.air === airIndex + 3);
  blocks.setNumbering(true);

  // ---- path finding and physics on a small world ----
  const world = new World(blocks);
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) world.columns.add(x + ',' + z);
  for (let x = -8; x <= 8; x++) for (let z = -8; z <= 8; z++) world.set(x, 0, z, stone.id);
  for (let z = -8; z <= 8; z++) if (z !== 5) for (const y of [1, 2, 3]) world.set(3, y, z, stone.id);   // wall with a gap
  const goal = (x, y, z) => [(n) => n.x === x && n.y === y && n.z === z, (n) => Math.hypot(n.x - x, n.y - y, n.z - z)];
  const around = findPath(world, { x: 0, y: 1, z: 0 }, ...goal(6, 1, 0));
  assert.ok(around.some((n) => n.x === 3 && n.z === 5), 'goes through the gap');
  const lava = blocks.find('lava', { liquid_depth: 0 });
  world.set(3, 1, 5, lava.id);
  assert.strictEqual(findPath(world, { x: 0, y: 1, z: 0 }, ...goal(6, 1, 0)), null, 'never through lava');
  const dug = findPath(world, { x: 0, y: 1, z: 0 }, ...goal(6, 1, 0), { canDig: true });
  assert.ok(dug.some((n) => n.digs.length) && !dug.some((n) => n.x === 3 && Math.abs(n.z - 5) <= 1), 'digs, but away from the lava');
  const up = findPath(world, { x: 0, y: 1, z: 0 }, ...goal(0, 4, 0), { canPlace: 5 });
  assert.strictEqual(up.filter((n) => n.move === 'pillar').length, 3);

  // may not break anything, but may still put temporary blocks down to climb
  const climb = findPath(world, { x: 0, y: 1, z: 0 }, ...goal(0, 4, 0), { canPlace: 5, canDig: true, protect: () => true });
  assert.strictEqual(climb.filter((n) => n.move === 'pillar').length, 3);

  const p = { x: 0.5, y: 1, z: 0.5, vy: 0, onGround: true };
  world.set(1, 1, 0, stone.id);
  for (let i = 0; i < 30; i++) physics.step(world, p, { x: 1.5, z: 0.5, jump: p.x < 0.8 && p.y < 1.5 });
  assert.ok(Math.abs(p.x - 1.5) < 0.05 && Math.abs(p.y - 2) < 0.01 && p.onGround, 'jumps onto a block');

  console.log('builder tests passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
