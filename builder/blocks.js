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
    this.states = states;                  // in the game's palette order
    this.info = new Map(mcData.blocksArray.map((b) => [b.name, b]));
    this.unknown = { id: -1, name: 'unknown', states: {} };
    this.setNumbering(true);
  }

  // Servers number block states either by a hash of the state (the default) or by position in the palette
  // (block-network-ids-are-hashes=false). The palette is ordered by the 64-bit FNV-1 hash of the block name,
  // which is where add-on blocks (`custom`, from start_game) slot in and shift everything after them.
  setNumbering(hashed, custom = []) {
    this.hashed = hashed;
    this.byId = new Map();
    this.ids = new Map();                  // "name|k=v,..." -> network id
    let list = this.states.map((s) => ({ name: short(s.name), states: Object.fromEntries(Object.entries(s.states).map(([k, v]) => [k, v.value])), typed: s.states }));
    // the server also lists some built-in blocks there; only the ones we do not know are really new
    const known = new Set(list.map((s) => s.name));
    custom = custom.filter((c) => !known.has(short(c.name)));
    if (!hashed && custom.length) list = withCustom(list, custom);
    list.forEach((s, index) => {
      const id = hashed ? hashState('minecraft:' + s.name, s.typed) : index;
      this.byId.set(id, { id, name: s.name, states: s.states });
      this.ids.set(stateKey(s.name, s.states), id);
    });
    this.air = this.ids.get('air|');
    return custom.length;
  }

  get(id) { return this.byId.get(id >>> 0) || this.unknown; }
  find(name, states = {}) { return this.byId.get(this.ids.get(stateKey(name, states))); }
}

function fnv64(text) {
  let h = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(text)) h = BigInt.asUintN(64, h * 0x100000001b3n) ^ BigInt(byte);
  return h;
}

// custom: [{ name, count }] - add-on blocks and how many states each has
function withCustom(list, custom) {
  const groups = new Map();
  for (const s of list) { if (!groups.has(s.name)) groups.set(s.name, { full: 'minecraft:' + s.name, states: [] }); groups.get(s.name).states.push(s); }
  for (const c of custom) groups.set(c.name, { full: c.name, states: Array.from({ length: c.count }, () => ({ name: c.name.replace(/^geyser_custom:/, ''), states: {} })) });
  return [...groups.values()].map((g) => [fnv64(g.full), g.states]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).flatMap((g) => g[1]);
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

module.exports = { Blocks, hashState, fnv1a, fnv64, short, isAir, isWater, isLava, isLiquid, isContainer, height, replaceable, isSupport, HAZARD };
