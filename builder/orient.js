// How to click so a block ends up with the wanted state, and which item places a block.
'use strict';
const COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
const YAW = { south: 0, west: 90, north: 180, east: -90 };          // yaw you look with to face that way
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
const FACE = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 };
const FACING_INDEX = ['down', 'up', 'north', 'south', 'west', 'east'];

// Parts that appear on their own when the other half is placed.
function autoPlaced(s) {
  const j = s.java.states;
  return j.half === 'upper' || j.part === 'head' || s.name === 'piston_arm_collision' || s.name === 'sticky_piston_arm_collision' || s.name === 'moving_block';
}

// { item, count } needed for this state, or null when it cannot be placed by hand (water, fire, ...).
function itemFor(s) {
  const n = s.name, j = s.java.name;
  if (/^(flowing_)?(water|lava)$|^(fire|soul_fire|portal|end_portal|bubble_column)$/.test(n) || autoPlaced(s)) return null;
  const map = {
    redstone_wire: 'redstone', unpowered_repeater: 'repeater', powered_repeater: 'repeater', unpowered_comparator: 'comparator', powered_comparator: 'comparator',
    unlit_redstone_torch: 'redstone_torch', lit_redstone_lamp: 'redstone_lamp', lit_furnace: 'furnace', lit_blast_furnace: 'blast_furnace', lit_smoker: 'smoker',
    farmland: 'dirt', grass_path: 'dirt', tripwire: 'string', trip_wire: 'string', wheat: 'wheat_seeds', carrots: 'carrot', potatoes: 'potato',
    pumpkin_stem: 'pumpkin_seeds', melon_stem: 'melon_seeds', beetroot: 'beetroot_seeds', lit_redstone_ore: 'redstone_ore', daylight_detector_inverted: 'daylight_detector',
    reeds: 'sugar_cane', flower_pot: 'flower_pot',
  };
  if (n === 'bed') return { item: (COLORS.find((c) => j === c + '_bed') || 'red') + '_bed', count: 1 };
  if (/sign$/.test(n)) return { item: j.replace('_wall_hanging', '_hanging').replace('_wall', ''), count: 1 };
  if (/banner$/.test(n)) return { item: j.replace('_wall', ''), count: 1 };
  if (/(head|skull)$/.test(j) && !/piston/.test(j)) return { item: j.replace('_wall', ''), count: 1 };
  if (/double_.*slab/.test(n)) return { item: n.replace('double_', ''), count: 2 };
  if (j.startsWith('potted_')) return { item: 'flower_pot', count: 1 };
  return { item: map[n] || n, count: 1 };
}

// Order within the build: 0 full blocks, 1 things that rest on a block, 2 things hung on the side of one.
function stage(s) {
  const n = s.name, j = s.java.states;
  if (/wall_|ladder|vine|lever|button|tripwire_hook|cocoa|bell|lantern/.test(s.java.name) || /ladder|vine|_button|lever|tripwire_hook/.test(n)) return 2;
  if (/torch|rail|redstone|repeater|comparator|carpet|pressure_plate|door|bed|sign|banner|flower|sapling|snow_layer|candle|pickle|wire/.test(n) && !/block|lamp|sandstone|_ore|trapdoor/.test(n)) return 1;
  if (j.half === 'lower' || /poppy|dandelion|orchid|allium|tulip|daisy|grass$|fern|mushroom$|wheat|carrots|potatoes|beetroot|stem|cactus|reeds|bamboo/.test(n)) return 1;
  return 0;
}

// Click options, best first. face = which face of the neighbour we click (0..5), so the neighbour is at target - FACES[face].
function placements(s) {
  const n = s.name, st = s.states, j = s.java.states;
  let faces = [1, 2, 3, 4, 5, 0], hit = null, yaws = [null], pitch = null;

  if (st.pillar_axis) faces = { y: [1, 0], x: [4, 5], z: [2, 3] }[st.pillar_axis];
  const half = st['minecraft:vertical_half'] || (st.upside_down_bit !== undefined ? (st.upside_down_bit ? 'top' : 'bottom') : null);
  if ((/slab$/.test(n) && !/double/.test(n)) || /stairs$/.test(n) || /trapdoor$/.test(n)) {
    const top = half === 'top' || j.half === 'top' || j.type === 'top';
    faces = top ? [0, 2, 3, 4, 5] : [1, 2, 3, 4, 5];
    hit = top ? 0.75 : 0.25;
  }
  const facing = j.facing;
  if (facing !== undefined) {
    if (/repeater|comparator/.test(n)) {
      yaws = [OPPOSITE[facing], facing]; faces = [1];
    } else if (/stairs$/.test(n) || /_door$/.test(n) || /fence_gate$/.test(n) || n === 'bed') {
      yaws = [facing];                                                 // these point where you look
      if (/bed|door/.test(n)) faces = [1];
    } else if (/wall_/.test(s.java.name) || n === 'ladder') {
      faces = [FACE[facing]]; yaws = [OPPOSITE[facing]];               // hung on the block behind
    } else if (/trapdoor$/.test(n)) {
      yaws = [OPPOSITE[facing], facing];
    } else if (/(button|lever)$/.test(n)) {
      faces = [j.face === 'floor' ? 1 : j.face === 'ceiling' ? 0 : FACE[facing]]; yaws = [j.face === 'wall' ? OPPOSITE[facing] : facing];
    } else if (/observer/.test(n)) {
      yaws = [facing]; pitch = facing === 'down' ? 90 : facing === 'up' ? -90 : 0;
    } else if (/hopper/.test(n)) {
      faces = [facing === 'down' ? 1 : FACE[OPPOSITE[facing]]];
    } else if (/(rod|amethyst|_bud|shulker)/.test(n)) {
      faces = [FACE[facing]];
    } else {                                                           // chests, furnaces, pistons ... face you
      yaws = [OPPOSITE[facing] || null, facing];
      pitch = facing === 'up' ? 90 : facing === 'down' ? -90 : 0;
    }
  }
  if (/torch$/.test(n) && !/wall_/.test(s.java.name)) faces = [1];
  if (/(torch)$/.test(n) && /wall_/.test(s.java.name)) faces = [FACE[facing]];
  if (/(rail|carpet|pressure_plate|redstone_wire|snow_layer|sapling)/.test(n)) faces = [1];
  if (j.hanging === true) faces = [0];
  if (/sign$|banner$/.test(n) && j.rotation !== undefined) { faces = [1]; yaws = [((j.rotation * 22.5 + 180) % 360)]; }
  if (st['ground_sign_direction'] !== undefined && j.rotation === undefined) faces = [1];

  const out = [];
  for (const yaw of yaws) for (const face of faces) out.push({ face, hit, yaw: typeof yaw === 'number' ? yaw : (YAW[yaw] ?? null), pitch });
  return out;
}

// State keys that must match for a placement to count as right. The rest (connections, power, age) sort themselves out.
const IMPORTANT = ['pillar_axis', 'weirdo_direction', 'upside_down_bit', 'minecraft:vertical_half', 'minecraft:cardinal_direction', 'minecraft:facing_direction',
  'minecraft:block_face', 'facing_direction', 'torch_facing_direction', 'direction', 'ground_sign_direction', 'lever_direction'];

function matches(have, want) {
  if (have.name !== want.name) {
    const norm = (n) => n.replace(/^(un)?(powered|lit)_/, '').replace(/^unlit_/, '');
    if (norm(have.name) !== norm(want.name) && !(/farmland|grass_path/.test(want.name) && have.name === 'dirt')) return false;
  }
  for (const k of IMPORTANT) {
    if (k === 'direction' && /door$/.test(want.name) && !/trapdoor/.test(want.name)) continue;
    if (want.states[k] !== undefined && have.states[k] !== undefined && Number(want.states[k]) !== Number(have.states[k]) && String(want.states[k]) !== String(have.states[k])) return false;
  }
  return true;
}

module.exports = { placements, itemFor, stage, matches, autoPlaced, FACING_INDEX };
