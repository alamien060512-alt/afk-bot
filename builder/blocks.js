// Block states by network id. Modern servers use a hash of the block state NBT as its id.
'use strict';
const nbt = require('prismarine-nbt');

function fnv1a(buf) {
  let h = 0x811c9dc5;
  for (let i = 0; i < buf.length; i++) { h ^= buf[i]; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

function hashState(name, states) {
  const sorted = {};
  for (const k of Object.keys(states).sort()) sorted[k] = states[k];
  return fnv1a(nbt.writeUncompressed({ type: 'compound', name: '', value: { name: { type: 'string', value: name }, states: { type: 'compound', value: sorted } } }, 'little'));
}

const short = (n) => String(n).replace(/^minecraft:/, '');

class Blocks {
  constructor(version) {
    const mcData = require('minecraft-data')('bedrock_' + version);
    if (!mcData) throw new Error('no block data for bedrock ' + version);
    const dir = require('path').join(require.resolve('minecraft-data'), '..', 'minecraft-data/data');
    const paths = require(dir + '/dataPaths.json').bedrock[version];
    const states = require(`${dir}/${paths.blockStates}/blockStates.json`);
    this.byId = new Map();
    this.ids = new Map();                 // "name|k=v,..." -> network id
    for (const s of states) {
      const name = short(s.name);
      const id = hashState('minecraft:' + name, s.states);
      const plain = {};
      for (const [k, v] of Object.entries(s.states)) plain[k] = v.value;
      this.byId.set(id, { id, name, states: plain });
      this.ids.set(stateKey(name, plain), id);
    }
    this.info = new Map(mcData.blocksArray.map((b) => [b.name, b]));
    this.air = this.ids.get('air|');
    this.unknown = { id: -1, name: 'unknown', states: {} };
  }

  get(id) { return this.byId.get(id >>> 0) || this.unknown; }
  find(name, states = {}) { return this.byId.get(this.ids.get(stateKey(name, states))); }
}

function stateKey(name, states) {
  return name + '|' + Object.keys(states).sort().map((k) => k + '=' + Number_(states[k])).join(',');
}
const Number_ = (v) => (v === true ? 1 : v === false ? 0 : v);

// ---- classification ----
const isAir = (n) => n === 'air' || n === 'cave_air' || n === 'void_air' || n === 'structure_void' || n === 'light_block' || /^light_block_\d+$/.test(n);
const isWater = (n) => n === 'water' || n === 'flowing_water' || n === 'bubble_column';
const isLava = (n) => n === 'lava' || n === 'flowing_lava';
const isLiquid = (n) => isWater(n) || isLava(n);
const isContainer = (n) => /^(chest|trapped_chest|barrel)$/.test(n) || /shulker_box$/.test(n);
const HAZARD = /^(fire|soul_fire|cactus|sweet_berry_bush|wither_rose|magma|campfire|soul_campfire|powder_snow|web|end_portal|portal)$/;
const PASSABLE = /(^|_)(air|sapling|flower|torch|button|lever|sign|rail|wire|pressure_plate|tripwire|trip_wire|banner|vine|mushroom|roots|sprouts|grass|fern|bush|seagrass|kelp|wheat|carrots|potatoes|beetroot|stem|reeds|sugar_cane|coral_fan|petals|poppy|dandelion|orchid|allium|bluet|tulip|daisy|cornflower|lily_of_the_valley|frame)$/;
const REPLACEABLE = /^(air|short_grass|tall_grass|tallgrass|fern|large_fern|deadbush|short_dry_grass|tall_dry_grass|snow_layer|vine|water|flowing_water|lava|flowing_lava|fire|seagrass|leaf_litter|bush|firefly_bush)$/;

// Height of the part you collide with, 0 = walk through. 1.5 for fences and walls (can't be jumped).
function height(b) {
  const n = b.name;
  if (isAir(n) || isLiquid(n)) return 0;
  if (n === 'unknown') return 1;
  if (/(_fence|_fence_gate|_wall)$/.test(n) || n === 'fence' || n === 'fence_gate') return n.endsWith('gate') && b.states.open_bit ? 0 : 1.5;
  if (/double_.*slab/.test(n)) return 1;
  if (/slab$/.test(n)) return b.states['minecraft:vertical_half'] === 'top' ? 1 : 0.5;
  if (n === 'snow_layer') return Math.floor((b.states.height || 0) / 2) * 0.125;
  if (/carpet$/.test(n)) return 0.0625;
  if (n === 'farmland' || n === 'grass_path') return 0.9375;
  if (n === 'soul_sand' || n === 'mud') return 0.875;
  if (n === 'bed') return 0.5625;
  if (n === 'grass_block' || n === 'mycelium' || n === 'mushroom_stem') return 1;
  if (PASSABLE.test(n) && !/_block$/.test(n)) return 0;
  return 1;
}
const replaceable = (b) => REPLACEABLE.test(b.name) || isAir(b.name);
// A block you can place other blocks against.
const isSupport = (b) => b.name !== 'unknown' && !replaceable(b) && !isLiquid(b.name);

module.exports = { Blocks, hashState, fnv1a, short, isAir, isWater, isLava, isLiquid, isContainer, height, replaceable, isSupport, HAZARD };
