const assert = require('node:assert/strict');
const { load, drawing, settle, mass } = require('./grid-helpers.cjs');
const { ClickableSurfaces, MaterialWorld, WaterPool } = load();

const world = new MaterialWorld('snow', 5000, false);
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
for (let i = 1; i <= 20; i++) update(240-i*3);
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

const swept = new MaterialWorld('snow', undefined, false);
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
console.log('Cached upward lifts, local breakup, reattachment, fast one-way sweeps and local water redistribution passed');

const freshCatch = new MaterialWorld('snow', undefined, false);
freshCatch.resize(180,240);
const divider = {};
function moveDivider(base,revision) {
    freshCatch.updateSurfaces({revision,records:new Map([[divider,[
        {left:12,width:150,base,height:1,ledgeOnly:true}
    ]]])},null);
}
moveDivider(120,1);
freshCatch.landAt(freshCatch.contact(60,105,60,145,2,true),{size:4});
const caught = freshCatch.grid.particles.values().next().value;
assert(caught.deposit,'a direct hit inside a divider attaches before the grain solver runs');
assert.equal(caught.y,39);
moveDivider(150,2);
assert.equal(caught.y,39,'a descending divider leaves the grain in its world position');
assert(!caught.deposit&&freshCatch.grid.active.has(caught.id));
freshCatch.grid.step(1/60,{remaining:100,deadline:Infinity});
assert.equal(caught.y,39,'a released grain starts falling from rest');
settle(freshCatch.grid);
assert.equal(caught.y,49,'the grain falls onto the divider at its new position');

freshCatch.landAt(freshCatch.contact(13.5,130,13.5,165,2,true),{size:4});
const edge = [...freshCatch.grid.particles.values()].at(-1);
assert(!edge.deposit,'a grain at an open end can still spill');

// A visible divider can already be inside the floor row when it starts
// moving up. It should lift that row along with the rest of the bank.
const floorSweep = new MaterialWorld('snow', undefined, false);
floorSweep.resize(180,240);
const floorDivider = {};
function moveFloorDivider(base,revision) {
    floorSweep.updateSurfaces({revision,records:new Map([[floorDivider,[
        {left:12,width:150,base,height:1,ledgeOnly:true}
    ]]])},null);
}
moveFloorDivider(239,1);
const bottomGrain = floorSweep.grid.add(61.5,238.5);
const upperGrain = floorSweep.grid.add(61.5,235.5);
assert.equal(bottomGrain.y,79);
assert.equal(upperGrain.y,78);
moveFloorDivider(180,2);
assert.equal(bottomGrain.y,59,'a divider starting below the floor grain’s center lifts it');
assert.equal(upperGrain.y,58,'the row above the floor grain is lifted too');

// A rising ledge can start within the same contact band above the viewport floor.
floorSweep.updateSurfaces({revision:3,records:new Map()},null);
const midBankGrain = floorSweep.grid.add(91.5,118.5);
const belowLedge = floorSweep.grid.add(91.5,121.5);
assert.equal(belowLedge.y,40);
moveFloorDivider(119,4);
moveFloorDivider(90,5);
assert.equal(midBankGrain.y,29,'rising from inside the lower half catches the first row away from the floor');
assert.equal(belowLedge.y,40,'the ledge does not pick up a grain whose center started underneath it');

// A disappearing divider releases its grains once. Its final swept face
// must not pick those same grains back up and shove them to the clip edge.
freshCatch.updateSurfaces({
    revision:3,records:new Map(),
    offscreen:new Map([[divider,[{left:12,width:150,base:-20,height:1,ledgeOnly:true,fragmentIndex:0}]]])
},null);
assert(!caught.deposit && freshCatch.grid.active.has(caught.id));
assert.equal(caught.y,49,'released grain starts falling from its last attached position');

// Static floor landings should enter the touching cell, even if the
// physics budget is already spent when the frame is painted.
const staticBank = new MaterialWorld('snow', undefined, false);
staticBank.resize(120,120);
const floorHit = staticBank.contact(61.5,100,61.5,120,3,true);
assert(floorHit.boundary);
staticBank.landAt(floorHit,{size:6});
const settledBottom = staticBank.grid.localGrain(20,39);
assert(settledBottom,'a flake hitting the floor fills the boundary row immediately');
const bankHit = staticBank.contact(61.5,98,61.5,117,3,true);
assert.equal(bankHit.particle,settledBottom.id);
staticBank.landAt(bankHit,{size:6});
const topGrain = staticBank.grid.localGrain(20,38);
assert(topGrain,'a flake hitting the bank touches it on the landing frame');
settle(staticBank.grid);
staticBank.decay=()=>staticBank.grid.remove(settledBottom);
staticBank.step(1/30,{remaining:100,deadline:Infinity});
assert.equal(topGrain.y,39,'a support removed by decay can settle in the same frame');

// A snowflake lands on a bank that is already attached to a divider.
// No scroll, decay, or physics tick happens before the first paint.
const attachedBank = new MaterialWorld('snow', undefined, false);
attachedBank.resize(120,180);
attachedBank.updateSurfaces({revision:1,records:new Map([[{},[
    {left:9,width:102,base:120,height:1,ledgeOnly:true}
]]])},null);
for(let x=19;x<=21;x++) attachedBank.grid.add((x+.5)*3,118.5);
settle(attachedBank.grid);
const [attachedPile] = attachedBank.platforms.groups;
assert.equal(attachedPile.grains.size,3);
const attachedHit = attachedBank.contact(61.5,101,61.5,118,3,true);
assert(attachedHit.particle);
attachedBank.landAt(attachedHit,{size:6},true);
const newGrain = [...attachedBank.grid.particles.values()].at(-1);
assert(newGrain.deposit===attachedPile,'stable touching snow joins the pile before the first paint');
assert(attachedPile.materialMask(newGrain.localX,newGrain.localY)&2,'the first paint sees the grain below');
assert(!attachedBank.grid.active.has(newGrain.id),'a grain on stable contact can sleep immediately');

// Decay drops the upper grain exactly one cell into the divider's support.
// The swept step need not try to move through the divider to settle it.
const supportingGrain = attachedPile.worldGrain(20,39);
attachedBank.decay=()=>attachedBank.grid.remove(supportingGrain);
attachedBank.step(1/60,{remaining:100,deadline:Infinity});
assert.equal(newGrain.y,39);
assert(newGrain.deposit===attachedPile,'a grain settling after decay rejoins on the movement frame');
assert.equal(attachedPile.materialMask(newGrain.localX,newGrain.localY)&12,12,
    'both side neighbors are present for the first paint after decay');

const edgeHit = attachedBank.contact(64.5,101,64.5,118,3,true);
attachedBank.landAt(edgeHit,{size:6},true);
const edgeGrain = [...attachedBank.grid.particles.values()].at(-1);
assert.equal(edgeGrain.y,38);
assert(!edgeGrain.deposit&&attachedBank.grid.active.has(edgeGrain.id),
    'a grain with an open downhill path stays active');
const settledEdge=attachedPile.worldGrain(edgeGrain.x,edgeGrain.y+1);
attachedBank.draw(paint.ctx);
assert(attachedBank.grid.materialMask(edgeGrain.x,edgeGrain.y)&2,
    'the active grain draws a joined lower edge against the settled layer');
assert(attachedPile.materialMask(settledEdge.localX,settledEdge.localY)&1,
    'the cached pile joins its upper edge to the active grain');
attachedBank.grid.remove(edgeGrain);
assert(settledEdge.depositTile.dirty,'removing a touching active grain invalidates the settled edge');
assert.equal(attachedPile.materialMask(settledEdge.localX,settledEdge.localY)&1,0);
