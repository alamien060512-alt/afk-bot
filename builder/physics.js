// Player physics, one tick at a time, so the positions we report are ones the server agrees with.
'use strict';
const { height, isWater } = require('./blocks');
const HALF = 0.3, TALL = 1.8, WALK = 0.2158;

function collides(world, x, y, z) {
  for (let bx = Math.floor(x - HALF); bx <= Math.floor(x + HALF - 1e-9); bx++) {
    for (let bz = Math.floor(z - HALF); bz <= Math.floor(z + HALF - 1e-9); bz++) {
      for (let by = Math.floor(y) - 1; by <= Math.floor(y + TALL - 1e-9); by++) {
        const h = height(world.get(bx, by, bz));
        if (h > 0 && y < by + h - 1e-9 && y + TALL > by + 1e-9) return by + h;
      }
    }
  }
  return null;
}

// s = {x,y,z,vy,onGround}; want = {x,z,jump}. Returns the movement made this tick.
function step(world, s, want) {
  const before = { x: s.x, y: s.y, z: s.z };
  const water = isWater(world.get(Math.floor(s.x), Math.floor(s.y + 0.4), Math.floor(s.z)).name);
  let dx = 0, dz = 0;
  if (want.x !== undefined) {
    dx = want.x - s.x; dz = want.z - s.z;
    const d = Math.hypot(dx, dz), speed = water ? WALK * 0.5 : WALK;
    if (d > speed) { dx *= speed / d; dz *= speed / d; }
  }
  if (water) s.vy = want.jump ? 0.12 : -0.03;
  else if (want.jump && s.onGround) s.vy = 0.42;
  const tryMove = (nx, nz) => {
    if (collides(world, nx, s.y, nz) === null) { s.x = nx; s.z = nz; return; }
    if (s.onGround) {                                      // step up slabs and the like
      const top = collides(world, nx, s.y, nz);
      if (top - s.y <= 0.6 && collides(world, nx, top, nz) === null) { s.x = nx; s.z = nz; s.y = top; }
    }
  };
  if (dx) tryMove(s.x + dx, s.z);
  if (dz) tryMove(s.x, s.z + dz);
  const ny = s.y + s.vy, hit = collides(world, s.x, ny, s.z);
  if (hit === null) { s.y = ny; s.onGround = false; } else {
    if (s.vy <= 0) { if (hit <= s.y + 1e-6) s.y = hit; s.onGround = true; }
    s.vy = 0;
  }
  if (!water) s.vy = (s.vy - 0.08) * 0.98;
  return { x: s.x - before.x, y: s.y - before.y, z: s.z - before.z };
}

module.exports = { step, collides, HALF, TALL };
