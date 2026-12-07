const assert = require('node:assert/strict');
const { load, drawing, settle, mass } = require('./grid-helpers.cjs');
const { ClickableSurfaces, MaterialWorld, WaterPool } = load();

const world = new MaterialWorld('snow', 5000);
world.resize(300, 360);
const shelf = {};
let revision = 0;
function update(base, left = 15) {
    world.updateSurfaces({ revision:++revision, records:new Map([
        [shelf,[{ left, width:255, base, height:1, ledgeOnly:true }]]
    ]) }, null);
}
update(240);
const grains = [];
for (const start of [15, 55]) {
    for (let x = start; x < start + 10; x++) {
        for (let y = 76; y < 80; y++) grains.push(world.grid.add((x + .5) * 3, (y + .5) * 3));
    }
}
settle(world.grid);
const [deposit] = world.platforms.groups;
assert.equal(deposit.grains.size, grains.length);
const local = grains.map(({ localX, localY }) => ({ localX, localY }));
const paint = drawing();
world.draw(paint.ctx);
const fills = paint.stats.fills;
const { place, unplace } = world.grid;
world.grid.place = world.grid.unplace = () => assert.fail('translation entered the active solver');
for (let i = 0; i < 60; i++) update(i % 2 ? 180 : 276, i % 2 ? 24 : 15);
assert.equal(world.grid.active.size, 0);
assert.deepEqual(grains.map(({ localX, localY }) => ({ localX, localY })), local);
world.draw(paint.ctx);
assert.equal(paint.stats.fills, fills, 'group translation reuses all existing grain art');
Object.assign(world.grid, { place, unplace });
const removed = grains.find(p => p.localY === -1 && p.localX < 25 && p.grainDependents?.size);
world.grid.remove(removed);
assert(world.grid.active.size > 0, 'local support loss releases a dependent');
assert(grains.slice(40).every(p => p.deposit === deposit), 'the untouched section stays grouped');
settle(world.grid);
assert.equal(mass(world.grid), grains.length - 1);
assert(grains.filter(p => p !== removed).every(p => p.deposit === deposit), 'grains can rejoin the group');

const swept = new MaterialWorld('snow');
swept.resize(180, 300);
let top;
const rect = () => ({ left:30, right:150, width:120, top, bottom:top+12, height:12 });
const target = {
    isConnected:true, tagName:'BUTTON', getAttribute:() => null, getClientRects:() => [rect()],
    closest:() => null
};
const Observer = class { observe() {} disconnect() {} };
const window = {
    MutationObserver:Observer, ResizeObserver:Observer, addEventListener() {},
    getComputedStyle:() => ({ visibility:'visible', display:'block', opacity:'1', pointerEvents:'auto' })
};
const doc = { addEventListener() {}, querySelectorAll:() => [target], elementFromPoint:() => null };
const manager = new ClickableSurfaces({ doc, window, mode:'snow', floor:swept, released:[] });
const area = { left:0, top:0, right:180, bottom:300, width:180, height:300 };
function scroll(y) {
    top = y;
    manager.invalidate();
    manager.refresh(area);
    swept.updateSurfaces(manager, null);
}
scroll(140);
assert.equal(swept.contact(70, 160, 70, 115), null, 'upward travel passes through a downward-facing platform');
assert(swept.contact(70, 115, 70, 160)?.platform, 'falling particles land on the active face');
const grain = swept.grid.add(62, 180);
scroll(250);
assert.equal(swept.contact(95,180,95,184,2,true,false,{x:95,y:180}),null,
    'a descending ledge does not capture unrelated airborne material');
assert.equal(grain.y, 60, 'a descending platform goes through unrelated material');
scroll(70);
const airborne=swept.contact(95,180,95,184,2,true,false,{x:95,y:180});
assert(airborne?.platform&&airborne.t>0&&airborne.y<70,'a rising ledge catches an airborne particle');
assert(grain.y * 3 < 70, 'a fast rising platform sweeps and lifts material');
settle(swept.grid);
assert(grain.deposit);
assert.equal(mass(swept.grid), 1);
scroll(320);
settle(swept.grid);
assert(!grain.deposit);
scroll(-40);
assert(grain.y < 5, 'a fast offscreen-to-offscreen sweep is still detected');

const water = new WaterPool();
water.resize(320, 600);
water.volume = 800;
water.flow(0);
water.flow(1/60);
const polygons = water.polygons.slice();
const bins = water.bins;
const before = water.contact(80, 500, 80, 600);
water.moveTo(15, -30);
water.flow(1/60);
assert.equal(water.bins, bins);
assert(polygons.every((polygon, i) => polygon === water.polygons[i]));
const after = water.contact(95, 470, 95, 570);
assert.equal(after.y, before.y - 30);
water.land(95, 570);
water.flow(0);
assert.equal(water.polygons.filter((polygon, i) => polygon !== polygons[i]).length, 1);
console.log('Origin-only movement, cached drawing, local breakup, reattachment, fast one-way sweeps and local water redistribution passed');
