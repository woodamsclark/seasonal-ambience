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
