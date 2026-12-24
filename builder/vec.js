'use strict';
const key = (x, y, z) => x + ',' + y + ',' + z;
// Bedrock face ids: 0 down, 1 up, 2 north(-z), 3 south(+z), 4 west(-x), 5 east(+x)
const FACES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
module.exports = { key, FACES, sleep };
