const assert=require('node:assert/strict');
const {load,mass,drawing}=require('./grid-helpers.cjs');
const {MaterialGrid,MaterialWorld,SettlingWeather,screenFrameRotation}=load();
const step=(grid,dt=1/32,budget=1600)=>grid.step(dt,{remaining:budget,deadline:Infinity});
const fast=new MaterialGrid('snow');fast.resize(120,600);const p=fast.add(60,30);
for(let i=0;i<16;i++)step(fast);
assert((p.y+.5)*3>210,'powder falls hundreds of pixels per second, distinctly faster than drifting flakes');
// Sweep every crossed cell: even fast powder cannot tunnel through an underline.
const ledge=new MaterialGrid('snow');ledge.resize(120,600);
const solid=new Uint8Array(ledge.cells.length),owners=new Uint32Array(solid.length);
for(let x=0;x<ledge.cols;x++){solid[ledge.index(x,50)]=1;owners[ledge.index(x,50)]=2;}
ledge.updateSolids(solid,owners,new Map());const clump=ledge.add(60,30);
for(let i=0;i<50;i++)step(ledge);assert.equal(clump.y,49);
// Stagger the budget, as on a busy phone. Falling support must not act like
// a midair shelf that spreads the clump into a horizontal puddle.
const falling=new MaterialGrid('snow');falling.resize(120,3000);
const lower=falling.add(60,300),upper=falling.add(60,297);lower.falling=true;upper.falling=true;
const initialX=upper.x;
for(let i=0;i<50;i++)step(falling,1/32,1);
assert.equal(upper.x,initialX);assert.equal(lower.x,initialX);assert(upper.y>99);assert.equal(mass(falling),2);
// A flake ignores an upright side edge and falling powder; tilted walls,
// settled powder, and the floor remain physical collision surfaces.
const walls=new MaterialGrid('snow');walls.resize(120,300);
assert.equal(walls.contact(119,30,125,40,2,true),null);
assert(walls.contact(50,295,50,310,2,true));
walls.setGravity({x:.8,y:.6});assert(walls.contact(119,30,125,40,2,true));
walls.setGravity({x:0,y:1});const airborne=walls.add(60,60);airborne.falling=true;
assert.equal(walls.contact(60,50,60,70,0,true),null);
airborne.falling=false;assert(walls.contact(60,50,60,70,0,true));
// Exercise the actual snow render path: a flake remains the original airborne
// object while drifting into a side wall under upright gravity.
const world=new MaterialWorld('snow');world.resize(120,300);world.setGravity({x:0,y:1});
const weather=Object.assign(Object.create(SettlingWeather.prototype),{mode:'snow',gravity:{x:0,y:1},floor:world,drawFalling(){}});
const flake={airX:119,airY:50,progress:.2,duration:10,drift:65,size:4};
assert.equal(weather.renderSolidParticle({},flake,.07,120,300,{x:0,y:0},null,false),false);
assert.equal(world.grid.particles.size,0,'side-wall drift does not convert a flake into powder');
// Shallow tilt leaves the side open. Past 45°, that side becomes the floor.
for (const sign of [-1, 1]) {
 const inside = sign > 0 ? 119 : 1;
 const outside = sign > 0 ? 130 : -10;
 for (const gravity of [{x:sign*.6,y:.8}, {x:sign*Math.SQRT1_2,y:Math.SQRT1_2}]) {
  walls.setGravity(gravity);
  assert.equal(walls.contact(inside,30,outside,40),null);
  assert.equal(walls.contact(outside,290,outside,310).discard,true);
  assert(walls.contact(50,290,50,310).boundary);
 }
 walls.setGravity({x:sign*.8,y:.6});
 assert(walls.contact(inside,30,outside,40).boundary);
 assert.equal(walls.contact(inside,310,outside,320).discard,true);
 assert.equal(walls.contact(50,299,60,310),null,'the physical bottom is open when a side faces down');
}
walls.setGravity({x:0,y:-1});
assert(walls.contact(50,10,50,-10).boundary);
assert.equal(walls.contact(-10,10,-10,-10).discard,true);

for (const mode of ["snow", "leaves", "rain"]) {
 const floor = mode === "rain" ? {land() { throw new Error("offscreen rain must not collect"); }} : new MaterialWorld(mode);
 floor.resize?.(120,300);
 floor.setGravity?.({x:.6,y:.8});
 const tilted = Object.assign(Object.create(SettlingWeather.prototype),{
  mode, gravity:{x:.6,y:.8}, floor, drawFalling(){}, released:[]
 });
 const particle = {airX:119,airY:50,rainX:119,rainY:50,progress:.2,duration:2,drift:0,size:4};
 const fall = (seconds, camera = {x:0,y:0}) => mode === "rain"
  ? tilted.renderRainParticle({},particle,seconds,120,300,camera,null)
  : tilted.renderSolidParticle({},particle,seconds,120,300,camera,null,false);
 assert.equal(fall(.1),false,mode + " survives leaving the side");
 assert((particle.rainX > 120 && mode === "rain") || particle.airX > 120);
 assert.equal(fall(.1,{x:2,y:0}),false,mode + " remains offscreen even when the scene moves");
 assert((particle.rainX > 120 && mode === "rain") || particle.airX > 120);
 assert.equal(fall(2),true,mode + " expires at the extended floor");
 if (mode !== "rain") assert.equal(floor.accumulationUsed,0);

 tilted.released = [{x:119,y:250,vx:50,vy:0,grain:{size:4}}];
 const {ctx} = drawing();
 tilted.drawReleased(ctx,120,300,.1);
 assert.equal(tilted.released.length,1);
 assert(tilted.released[0].x > 120);
 tilted.drawReleased(ctx,120,300,.4);
 assert.equal(tilted.released.length,0);
 if (mode !== "rain") assert.equal(floor.accumulationUsed,0);
}
// Real mobile viewports don't swap perfectly: toolbars alter their available
// area. Repeated turns must keep material visible, not in a hidden retry queue.
const turned=new MaterialWorld('snow');turned.resize(393,730);turned.setGravity({x:0,y:1});
for(let y=210;y<243;y++)for(let x=0;x<131;x++)turned.grid.add(x*3+1.5,y*3+1.5);
const before=mass(turned.grid);let previous={width:393,height:730,angle:0};
for(const next of [{width:780,height:343,angle:90},{width:780,height:343,angle:270},{width:393,height:730,angle:0},{width:780,height:343,angle:90}]){
 turned.rotateFrame(screenFrameRotation(previous,next),next);previous=next;
 assert.equal(mass(turned.grid),before);assert.equal(turned.grid.pending.size,0);
 assert.equal([...turned.grid.tiles.values()].reduce((n,t)=>n+t.ids.size,0),turned.grid.particles.size,'every packet stays drawable after a turn');
}
console.log('Fast swept powder, thin ledges, busy-frame clump fall, intact wall flakes, tilted wall collision, and repeated mobile turns passed');
// Tilt without UI rotation must retain all occupied cells too.
for(const g of [{x:-1,y:0},{x:1,y:0},{x:0,y:1},{x:1,y:0}]){
 turned.setGravity(g);
 for(let i=0;i<40;i++)step(turned.grid);
 assert.equal(mass(turned.grid),before);assert.equal(turned.grid.pending.size,0);
}
// Busy-frame progress test, independent of host speed. Thousands of falling
// packets should reach the ground without hundreds of thousands of unit hops.
const cloud=new MaterialGrid('snow');cloud.resize(400,800);let seed=123;
const random=()=>((seed=(1664525*seed+1013904223)>>>0)/2**32);
for(let i=0;i<3000;i++)cloud.add(random()*398,random()*500);
let updates=0,frames=0;
while(cloud.active.size&&frames<2000){const budget={remaining:300,deadline:Infinity};cloud.step(1/32,budget);updates+=300-budget.remaining;frames++;}
assert.equal(cloud.active.size,0);assert(updates<130000,'powder needs substantially fewer updates than the old single-cell fall');assert.equal(mass(cloud),3000);
console.log(JSON.stringify({scenario:'3000 airborne powder packets, 300 updates per frame',frames,updates,mass:mass(cloud)}));
