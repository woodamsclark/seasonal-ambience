const assert=require('node:assert/strict');const {load,drawing,mass}=require('./grid-helpers.cjs');const {MaterialGrid}=load();
const brightness=hex=>[1,3,5].reduce((sum,i)=>sum+parseInt(hex.slice(i,i+2),16),0);
const grid=new MaterialGrid('snow');grid.resize(210,210);
for(let y=10;y<15;y++)for(let x=10;x<15;x++)grid.add((x+.5)*3,(y+.5)*3);
const at=(x,y)=>grid.particles.get(grid.cells[grid.index(x,y)]);
for(const p of grid.particles.values())p.shadeTone=0;
assert(brightness(grid.grainColor(at(12,10)))>brightness(grid.grainColor(at(12,14))),'upper edges are brighter than undersides');
const loose=grid.add(100.5,100.5);loose.shadeTone=0;const clear=grid.grainColor(loose);const blocker=grid.add(94.5,94.5);
assert(brightness(grid.grainColor(loose))<brightness(clear),'nearby overhang casts a short shadow');
grid.remove(blocker);assert.equal(grid.grainColor(loose),clear,'shadow leaves when the occluding material leaves');
const sample=grid.add(154.5,154.5);const varied=grid.grainColor(sample);const tone=sample.shadeTone;
grid.unplace(sample);grid.place(sample,55,55,0);assert.equal(sample.shadeTone,tone);assert.equal(grid.grainColor(sample),varied,'grain variation follows a moving grain');
const paint=drawing();grid.draw(paint.ctx);const fills=paint.stats.fills;grid.draw(paint.ctx);assert.equal(paint.stats.fills,fills,'resting pile shading reuses the existing tile images');
// A shadow caster can affect a different tile: redraw receiver cells too.
const seams=new MaterialGrid('snow');seams.resize(210,210);const caster=seams.add(94.5,94.5),receiver=seams.add(100.5,100.5);seams.draw(paint.ctx);
const tile=seams.tiles.get(receiver.tile);assert(!tile.dirty);seams.remove(caster);assert(tile.dirty);assert(tile.dirtyCells.has(33%32*32+33%32));
for(const color of ['#b7462d','#d4a13b','#ce702e']){
 const mulch=new MaterialGrid('mulch');mulch.resize(30,30);const p=mulch.add(10.5,10.5,{color,mass:2});const before=mass(mulch);const shaded=mulch.grainColor(p);
 assert.equal(p.color,color);assert.equal(mass(mulch),before);const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
 const original=rgb(color),result=rgb(shaded);assert(Math.abs(original[0]/original[1]-result[0]/result[1])<.04,'mulch shading preserves the leaf hue');
}
console.log('Pile edge light, short crevice shadows, moving-caster invalidation across tile seams, stable moving grain variation, sleeping cache reuse and original mulch hues passed');

// Repainting the world near a supported grain used to copy it into the
// stationary bitmap. Moving the support could then leave that copy behind.
const {MaterialWorld}=load();
const depositWorld=new MaterialWorld('snow', undefined, false);
depositWorld.resize(210,210);
const divider={};
const scrollDivider=(base,revision)=>depositWorld.updateSurfaces({
 revision,records:new Map([[divider,[{left:0,base,width:90,height:1,ledgeOnly:true}]]])
},null);
scrollDivider(150,1);
const group=depositWorld.platforms.groupFor(2);
const supportGrain=depositWorld.grid.add(13.5,148.5);
depositWorld.grid.unplace(supportGrain,true);
group.addGrain(supportGrain);
const neighbor=depositWorld.grid.add(40.5,151.5);
depositWorld.draw(paint.ctx);
const rootTile=depositWorld.grid.tiles.get(neighbor.tile);
const rootGrains=[];
rootTile.canvas.getContext("2d").arc=(...arc)=>rootGrains.push(arc);
depositWorld.grid.dirty(supportGrain.x,supportGrain.y);
depositWorld.draw(paint.ctx);
assert.equal(rootGrains.length,0,'a dirty world tile does not copy a supported grain into its cache');
scrollDivider(120,2);
assert.equal(supportGrain.y,39,'the catch follows the scrolling divider');
assert.equal(depositWorld.grid.localGrain(4,49),undefined,'the old world cell stays empty');
depositWorld.draw(paint.ctx);
assert(!rootGrains.some(([x,y])=>x===13.5&&y===52.5),'scrolling the divider leaves no grain at the old position');
console.log('World tiles paint only their own grains as dividers scroll');

const shapeChecks=[];
grid.drawGrain({moveTo(){},arc:(...arc)=>shapeChecks.push(arc)},0,0,0,0,0);
assert.deepEqual(shapeChecks,[[1.5,1.5,1,0,Math.PI*2]],'isolated snow grains are rounded');

// Releasing a divider at fractional zoom should erase exact backing pixels.
const zoomed = drawing();
zoomed.ctx.setTransform(1.25,0,0,1.25,0,0);
scrollDivider(120,3);
depositWorld.draw(zoomed.ctx);
const previousDeposit = supportGrain.deposit;
depositWorld.updateSurfaces({revision:4,records:new Map()},null);
assert(!supportGrain.deposit && !depositWorld.platforms.groups.has(previousDeposit));
depositWorld.draw(zoomed.ctx);
const releaseTile = depositWorld.grid.tiles.get(supportGrain.tile);
assert.equal(releaseTile.canvas.width,128,'fractional zoom uses four backing pixels per grain cell');
const releaseCtx = releaseTile.canvas.getContext("2d");
let cleared = 0;
releaseCtx.clearRect = (x,y,w,h) => {
 const scale = releaseCtx.getTransform().a;
 assert([x,y,w,h].every(value=>Math.abs(value*scale-Math.round(value*scale))<1e-8),
  'each vacated cell clears whole backing pixels');
 cleared++;
};
depositWorld.grid.unplace(supportGrain);
depositWorld.grid.place(supportGrain,4,42,0);
depositWorld.draw(zoomed.ctx);
assert(cleared>0,'the release redraw cleared the old cells');

const basalSnow=new MaterialWorld('snow', undefined, false);
basalSnow.resize(180,210);
const basalDivider={};
basalSnow.updateSurfaces({revision:1,records:new Map([[basalDivider,[
 {left:12,width:150,base:120,height:1,ledgeOnly:true}
]]])},null);
const basalGrain=basalSnow.grid.add(61.5,118.5);
basalSnow.platforms.catchOnDivider(basalGrain,basalSnow.idFor(basalDivider,0));
const base=basalGrain.deposit;
assert.equal(base.materialMask(basalGrain.localX,basalGrain.localY),0,'the grain has no snow neighbors');
let baseShape;
basalSnow.grid.drawGrain=(ctx,x,y,left,top,mask)=>{baseShape=mask;};
basalSnow.draw(paint.ctx);
assert.equal(baseShape,2,'isolated divider-supported snow draws a flat bottom contact');

const autumnWorld=new MaterialWorld('leaves', undefined, false);
autumnWorld.resize(180,210);
autumnWorld.updateSurfaces({revision:1,records:new Map([[basalDivider,[
 {left:12,width:150,base:120,height:1,ledgeOnly:true}
]]])},null);
const banked=autumnWorld.grid.add(61.5,118.5,{color:'#ce702e'});
autumnWorld.platforms.catchOnDivider(banked,autumnWorld.idFor(basalDivider,0));
const mulchGroup=banked.deposit;
autumnWorld.draw(paint.ctx);
const released=autumnWorld.grid.add(61.5,115.5,{color:'#ce702e'});
assert.equal(autumnWorld.grid.materialMask(released.x,released.y)&2,2,'loose mulch sees the adjacent bank');
assert.equal(mulchGroup.materialMask(banked.localX,banked.localY)&1,1,'the bank sees the loose mulch');
assert(banked.depositTile.dirty,'touching loose mulch makes the bank repaint the seam');
autumnWorld.draw(paint.ctx);
autumnWorld.grid.remove(released);
assert(banked.depositTile.dirty,'the visible join clears when the loose mulch leaves');
