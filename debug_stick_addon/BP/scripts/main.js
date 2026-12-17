import { world, system, BlockPermutation } from "@minecraft/server";

const ITEM = "debug:debug_stick";
// selected state index per player+block position
const selected = new Map();

const key = (p, b) => `${p.id}|${b.dimension.id}|${b.x},${b.y},${b.z}`;
const say = (p, msg) => p.onScreenDisplay.setActionBar(msg);

function handle(player, block, sneakingCycleState) {
  const perm = block.permutation;
  const states = perm.getAllStates();
  const names = Object.keys(states);
  if (names.length === 0) {
    say(player, `§e${block.typeId} §7has no properties`);
    return;
  }
  const k = key(player, block);
  let idx = selected.get(k) ?? 0;
  if (idx >= names.length) idx = 0;

  if (sneakingCycleState) {
    // sneak + use: select next property
    idx = (idx + 1) % names.length;
    selected.set(k, idx);
    const n = names[idx];
    say(player, `§aSelected "${n}" §7(${states[n]})`);
    return;
  }

  // use: cycle the value of the selected property
  selected.set(k, idx);
  const name = names[idx];
  const next = perm.getAllStates()[name];
  const valid = getValid(perm, name, next);
  if (!valid) return;
  const i = valid.indexOf(next);
  const nv = valid[(i + 1) % valid.length];
  try {
    block.setPermutation(perm.withState(name, nv));
    say(player, `§b"${name}" §fto §e${nv}`);
  } catch (e) {
    say(player, `§cCannot set ${name}`);
  }
}

// Valid values: try the type's own state list
function getValid(perm, name, current) {
  try {
    const t = perm.type;
    // BlockType has no direct list; probe via BlockStates in newer API when available
    if (typeof current === "boolean") return [false, true];
    if (typeof current === "number") {
      const out = [];
      for (let v = 0; v < 16; v++) {
        try { perm.withState(name, v); out.push(v); } catch { }
      }
      return out.length ? out : null;
    }
    if (typeof current === "string") {
      return probeStrings(perm, name, current);
    }
  } catch { }
  return null;
}

const COMMON = {
  facing_direction: [0,1,2,3,4,5],
};
function probeStrings(perm, name, current) {
  const pool = ["down","up","north","south","west","east","top","bottom","upper","lower","left","right",
    "x","y","z","none","side","straight","inner_left","inner_right","outer_left","outer_right",
    "top_slot_bit","north_south","east_west","ascending_east","ascending_west","ascending_north","ascending_south",
    "wall_pillar","low","tall","short","up_down","head","foot","single","double","closed","open"];
  const out = [];
  for (const v of pool) {
    try { perm.withState(name, v); out.push(v); } catch { }
  }
  if (!out.includes(current)) out.push(current);
  return out;
}

world.afterEvents.itemUseOn.subscribe((ev) => {
  if (ev.itemStack?.typeId !== ITEM) return;
  const player = ev.source;
  // Debounce: itemUseOn can fire more than once per tap
  const now = system.currentTick;
  if (player._ds === now) return;
  player._ds = now;
  handle(player, ev.block, player.isSneaking);
});

// Prevent breaking blocks in creative / survival with the stick
world.beforeEvents.playerBreakBlock.subscribe((ev) => {
  if (ev.itemStack?.typeId === ITEM) ev.cancel = true;
});

world.afterEvents.worldInitialize?.subscribe(() => {});
system.runTimeout(() => world.sendMessage("§a[Debug Stick] script loaded"), 40);
