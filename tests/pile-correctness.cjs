const assert = require("node:assert/strict");
const { load, drawing, mass } = require("./grid-helpers.cjs");
const { MaterialGrid, MaterialWorld } = load();

function makeWorld(width = 180, height = 182, flat = true) {
    const world = new MaterialWorld("snow",undefined,flat);
    world.resize(width, height);
    world.decay = () => {};
    world.grid.clock = () => 0;
    return world;
}

function setLedges(world, revision, ledges) {
    const records = new Map(ledges.map(([element, left, width, base]) =>
        [element, [{ left, width, base, height:1, ledgeOnly:true }]]));
    world.updateSurfaces({ revision, records }, null);
}

function step(world, frames = 120) {
    for (let i = 0; i < frames; i++) world.step(1 / 60, { remaining:1000, deadline:Infinity });
}

function drop(world, mode, x, startY, endY, size, reach = 2) {
    const hit = world.contact(x, startY, x, endY, reach, mode === "snow", false, undefined, mode);
    assert(hit, "the airborne particle hits a surface");
    world.landAt(hit, { size, color:"#ce702e" }, false, mode);
    return hit;
}

function checkOccupancy(grid) {
    const occupied = new Set();
    for (const grain of grid.particles.values()) {
        if (grid.pending.has(grain.id)) continue;
        const index = grid.index(grain.x, grain.y);
        assert(index >= 0 && !occupied.has(index), "one grain may occupy each visible cell");
        assert.equal(grid.grainAt(grain.x, grain.y), grain);
        occupied.add(index);
    }
}

const ray = new MaterialGrid("snow");
ray.resize(30, 30);
const corner = ray.add(4.5, 1.5);
const whole = ray.contact(2.9, 2.6, 3.7, 3.4);
const short = ray.contact(2.9, 2.6, 3.15, 2.85);
assert.equal(whole.particle, corner.id);
assert.equal(short.particle, corner.id);
assert(Math.abs(whole.x - short.x) < 1e-9 && Math.abs(whole.y - short.y) < 1e-9,
    "splitting a corner-crossing sweep preserves the first point of impact");

const pile = makeWorld(180,182,false);
const lower = {}, upper = {};
setLedges(pile, 1, [[lower,30,120,120], [upper,30,120,96]]);
for (const x of [60,63,66,69,72,75]) for (let i = 0; i < 5; i++) drop(pile,"snow",x,99,130,3,0);
step(pile);
for (const x of [60,63,66,69,72,75]) for (let i = 0; i < 2; i++) drop(pile,"snow",x,20,130,4);
step(pile);

const bankEntries = [...pile.grid.particles.values()].map(grain => ({grain, y:grain.y, deposit:grain.deposit}));
setLedges(pile, 2, [[lower,30,120,108], [upper,30,120,84]]);
assert(bankEntries.every(({grain,y,deposit}) => grain.y===y-4&&grain.deposit===deposit),
    "banks moving together keep their grains and support");
checkOccupancy(pile.grid);

const total = mass(pile.grid);
setLedges(pile, 3, [[lower,30,120,86], [upper,30,120,84]]);
checkOccupancy(pile.grid);
step(pile);
checkOccupancy(pile.grid);
assert.equal(mass(pile.grid), total, "a lift into another bank preserves every grain");
const sample = pile.grid.particles.values().next().value;
pile.grid.wipe((sample.x+.5)*3, (sample.y+.5)*3, .5);
assert(!pile.grid.grainAt(sample.x,sample.y), "one wipe completely clears one cell");

const shared = makeWorld();
const row = shared.grid.rows-1;
for (const [column,kind] of [[12,"snow"],[32,"mulch"]]) {
    for (let x = column-1; x <= column+1; x++) {
        shared.grid.add((x+.5)*3,182,{kind,color:"#ce702e"});
    }
}
step(shared);
assert.equal(drop(shared,"leaves",37.5,160,182,8).particle,shared.grid.grainAt(12,row).id);
assert.equal(drop(shared,"snow",97.5,160,182,4).particle,shared.grid.grainAt(32,row).id);
step(shared);
assert.equal(shared.grid.grainAt(12,row-1).kind,"mulch","mulch settles on snow");
assert.equal(shared.grid.grainAt(32,row-1).kind,"snow","snow settles on mulch");
checkOccupancy(shared.grid);

const mulch = shared.material("leaves"), snow = shared.material("snow");
snow.retiring = true;
mulch.births = mulch.spawnRate = 0;
const mulchGrains = [...mulch.deposits];
MaterialWorld.prototype.decay.call(shared,20);
assert.equal(snow.deposits.length,0);
assert.deepEqual([...mulch.deposits],mulchGrains,"retiring snow ages independently of mulch");
assert(shared.grid.active.size,"losing a snow support wakes neighboring mulch");

const joined = makeWorld(180,182,false), left = {}, right = {};
setLedges(joined,1,[[left,27,30,119],[right,57,30,119]]);
for (let x = 15; x <= 22; x++) {
    joined.grid.add((x+.5)*3,118.5,{kind:x<19?"snow":"mulch",color:"#ce702e"});
}
step(joined);
const leftEdge = joined.grid.grainAt(18,39), rightEdge = joined.grid.grainAt(19,39);
assert(leftEdge.deposit && rightEdge.deposit && leftEdge.deposit !== rightEdge.deposit);
assert(leftEdge.deposit.materialMask(leftEdge.localX,leftEdge.localY)&8);
assert(rightEdge.deposit.materialMask(rightEdge.localX,rightEdge.localY)&4);

const paint = drawing(), shapes = [];
const compositeBlits = [];
paint.ctx.drawImage = (...args) => compositeBlits.push(args);
const drawGrain = joined.grid.drawGrain;
joined.grid.drawGrain = function (ctx,x,y,localX,localY,mask,kind,height,...rest) {
    shapes.push({x,y,kind,height});
    return drawGrain.call(this,ctx,x,y,localX,localY,mask,kind,height,...rest);
};
paint.ctx.setTransform(1.25,0,0,1.25,0,0);
joined.draw(paint.ctx);
assert.equal(compositeBlits.length,1,"fractional zoom scales one combined bitmap");
assert.equal(compositeBlits[0].length,9,"the final blit scales from the shared bitmap's backing pixels");
const fills = paint.stats.fills;
joined.draw(paint.ctx);
assert.equal(paint.stats.fills,fills,"an unchanged fractional composite reuses its bitmap");
for (const grain of [leftEdge,rightEdge]) {
    assert(shapes.some(({x,y,kind,height}) => x===grain.localX&&y===grain.localY&&kind===grain.kind&&height===2),
        "both materials draw to the divider's exact 119 px height");
}
joined.grid.remove(rightEdge);
assert(leftEdge.depositTile.dirty,"removing a neighboring bank grain invalidates the opposite cache");
assert.equal(leftEdge.deposit.materialMask(leftEdge.localX,leftEdge.localY)&8,0);
joined.draw(paint.ctx);
assert(paint.stats.fills>fills,"removing a grain invalidates the fractional composite");

const base = makeWorld();
const floorGrain = base.grid.add(46.5,182);
step(base);
base.grid.drawGrain = (ctx,x,y,localX,localY,mask,kind,height) => {
    assert.equal(y*base.grid.cell+height,182,"the partial bottom row reaches the viewport edge");
};
base.draw(paint.ctx);
const floorTile = base.grid.tiles.get(floorGrain.tile);
assert(!floorTile.dirty);
base.setGravity({x:.4,y:Math.sqrt(.84)});
assert(floorTile.dirty,"changing the snow base shape invalidates the cached geometry");

const crowded = makeWorld(), divider = {};
setLedges(crowded,1,[[divider,12,150,119]]);
for (let y=34;y<=39;y++) {
    for (let x=16;x<=24;x++) crowded.grid.add((x+.5)*3,(y+.5)*3);
}
const owner=crowded.idFor(divider,0);
crowded.landAt({platform:true,owner,x:61.5,y:117},{size:4});
const waiting=[...crowded.grid.particles.values()].at(-1);
assert(crowded.grid.pending.has(waiting.id),"a crowded landing waits rather than appearing below the divider");
crowded.grid.step(1/60,{remaining:40,deadline:Infinity});
assert(crowded.grid.pending.has(waiting.id),"the pending retry cannot place it on the far side of the divider");
crowded.grid.remove(crowded.grid.grainAt(20,39));
step(crowded);
assert(!crowded.grid.pending.has(waiting.id)&&waiting.y<40,"opening space lets the grain settle above the divider");
console.log("Exact corner contact, bank movement and occupancy, mixed support, colors, decay, joins, and base geometry passed");
