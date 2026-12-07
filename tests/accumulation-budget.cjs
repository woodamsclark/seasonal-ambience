const assert = require('node:assert/strict');
const { load, mass, worldMass } = require('./grid-helpers.cjs');
const { MaterialWorld, screenFrameRotation } = load();

const snow = new MaterialWorld('snow', 500);
snow.resize(600, 900);
for (let i = 0; i < 1000; i++) assert(snow.grid.add((i % 200 + .5) * 3, (Math.floor(i / 200) + .5) * 3));
assert.equal(snow.deposits.length, 1000, 'the target is not an admission ceiling');
const middle = snow.deposits[500], last = snow.deposits.at(-1);
snow.grid.remove(middle);
assert.equal(snow.deposits[500], last);
assert.equal(last.depositIndex, 500);
const before = mass(snow.grid);
snow.resize(30, 30);
assert(snow.grid.pending.size > 0);
snow.resize(600, 900);
const rotation = screenFrameRotation({width:600,height:900,angle:0},{width:900,height:600,angle:90});
snow.rotateFrame(rotation,{width:900,height:600});
assert.equal(mass(snow.grid), before);
assert(snow.deposits.every((p, i) => p.depositIndex === i && snow.grid.particles.has(p.id)));

const large = new MaterialWorld('leaves', 100);
large.resize(600, 600);
const leaf = large.leaves.add({size:60,color:'#ce702e'}, 300, 300);
const original = worldMass(large);
large.births = 0;
large.leaves.crumble(leaf);
assert.equal(large.deposits.length, 80);
assert.equal(large.births, 80, 'each fragment contributes one measured birth');
assert(Math.abs(worldMass(large)-original) < 1e-8);
assert(large.deposits.every(p => p.color === leaf.color));

const full = new MaterialWorld('snow', 5000);
full.resize(600, 900);
for (let i = 0; i < 20000; i++) assert(full.grid.add((i % 200 + .5) * 3, (Math.floor(i / 200) + .5) * 3));
assert.equal(full.grid.add(0, 0), null, 'only the emergency ceiling blocks new deposits');
assert.equal(full.deposits.length, 20000);
console.log('Soft target, swap-and-pop, rotation, fragment accounting and emergency ceiling passed');
