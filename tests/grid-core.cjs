const assert=require('node:assert/strict');const {load,drawing,mass,settle}=require('./grid-helpers.cjs');const {MaterialGrid,MaterialWorld,screenFrameRotation}=load();
for(const g of [{x:0,y:1},{x:1,y:0},{x:0,y:-1},{x:-1,y:0}]){
 const grid=new MaterialGrid('snow');grid.resize(60,90);grid.setGravity(g);const p=grid.add(28,43,{mass:2});
 assert(settle(grid)<1000);assert.equal(mass(grid),2);
 if(g.x>0)assert.equal(p.x,grid.cols-1);if(g.x<0)assert.equal(p.x,0);if(g.y>0)assert.equal(p.y,grid.rows-1);if(g.y<0)assert.equal(p.y,0);
}
const gap=new MaterialGrid('snow');gap.resize(60,90);const high=gap.add(28,13),low=gap.add(28,28);
assert.equal(gap.cells[gap.index(high.x,high.y+1)],0,'space below a grain is an actual gap');assert.equal(gap.cells[gap.index(high.x,high.y+2)],0);
const beforeY=high.y;gap.step(1/32,{remaining:2});assert(high.y>beforeY,'unsupported grain moves through its gap');
// The photographed wall-bank case has no special bank transition in this model.
const wall=new MaterialGrid('snow');wall.resize(120,180);for(let y=12;y<36;y++)for(let x=35;x<40;x++)wall.add(x*3+1.5,y*3+1.5,{mass:1});
const total=mass(wall);wall.setGravity({x:1,y:0});assert(settle(wall)<1000);wall.setGravity({x:0,y:1});assert(settle(wall)<2000);
assert.equal(mass(wall),total);assert([...wall.particles.values()].every(p=>p.y>25),'side-wall snow falls down instead of retaining its old wedge');
const positions=JSON.stringify([...wall.particles.values()].map(p=>[p.x,p.y]));
for(let i=0;i<100;i++){wall.setGravity({x:Math.sin(Math.sin(i)*Math.PI/180),y:Math.cos(Math.sin(i)*Math.PI/180)});wall.step(1/32,{remaining:12});}
assert.equal(wall.active.size,0);assert.equal(JSON.stringify([...wall.particles.values()].map(p=>[p.x,p.y])),positions,'hand tremor leaves sleeping material alone');
// Removing support wakes local cells without a global scan.
const shelf=new MaterialGrid('snow');shelf.resize(60,90);const solid=new Uint8Array(shelf.cells.length),owners=new Uint32Array(solid.length);
for(let x=0;x<shelf.cols;x++){solid[shelf.index(x,15)]=1;owners[shelf.index(x,15)]=1;}
shelf.updateSolids(solid,owners,new Map());const resting=shelf.add(28,10);settle(shelf);assert.equal(resting.y,14);
shelf.updateSolids(new Uint8Array(solid.length),new Uint32Array(solid.length),new Map([[1,null]]));assert(shelf.active.size);settle(shelf);assert.equal(resting.y,shelf.rows-1);
// Resize and full-viewport overflow preserve every packet and its mass.
const resize=new MaterialGrid('mulch');resize.resize(27,27);for(let y=0;y<9;y++)for(let x=0;x<9;x++)resize.add(x*3+1.5,y*3+1.5,{mass:0.5});
const saved=mass(resize);resize.resize(9,9);assert(resize.pending.size);assert.equal(mass(resize),saved);resize.resize(27,27);settle(resize,2000);assert.equal(resize.pending.size,0);assert.equal(mass(resize),saved);
// Actual occupied cells collide; empty space in the same x-range does not.
const ray=new MaterialGrid('snow');ray.resize(60,90);ray.add(28,40);assert.equal(ray.contact(0,20,59,20),null);assert(ray.contact(28,0,28,60));
// Unchanged tiles reuse pixels; moving grains dirty their source/destination tiles.
const draw=drawing();wall.draw(draw.ctx);const fills=draw.stats.fills;wall.draw(draw.ctx);assert.equal(draw.stats.fills,fills);
wall.setGravity({x:-1,y:0});const budget={remaining:7};wall.step(1/32,budget);assert.equal(budget.remaining,0);assert(wall.active.size);assert.equal(mass(wall),total);wall.draw(draw.ctx);assert(draw.stats.fills>fills);
// UI rotation is a coordinate transform, not an evacuation into a new side bank.
const world=new MaterialWorld('snow');world.resize(60,90);world.setGravity({x:0,y:1});world.grid.add(13.5,85.5,{mass:2});
const p=[...world.grid.particles.values()][0],expected=screenFrameRotation({width:60,height:90,angle:0},{width:90,height:60,angle:90}).point({x:(p.x+.5)*3,y:(p.y+.5)*3});
world.rotateFrame(screenFrameRotation({width:60,height:90,angle:0},{width:90,height:60,angle:90}),{width:90,height:60});
assert.equal(mass(world.grid),2);const rotated=[...world.grid.particles.values()][0];assert.equal((rotated.x+.5)*3,expected.x);assert.equal((rotated.y+.5)*3,expected.y);assert(!('transitions' in world));
console.log('2D gaps, four-way gravity, wall evacuation, hysteresis, local support removal, bounded work, resize/overflow mass, cached tiles, and orientation passed');

const sparse=new MaterialGrid('snow');sparse.resize(120,120);sparse.add(30,30);const paint=drawing();
for(let i=0;i<5;i++){sparse.step(1/32,{remaining:100});sparse.draw(paint.ctx);}
assert.equal(paint.stats.canvases,1,'moving a lone grain within a tile reuses the same bitmap');
console.log('Incremental single-cell painting reuses sparse tile canvases passed');
const entry=new MaterialGrid('snow');entry.resize(60,90);
assert.equal(entry.contact(20,-10,20,10),null,'upstream entry is not a landing');
assert(entry.contact(20,80,20,100),'downstream boundary still catches material');
entry.setGravity({x:-1,y:0});
assert.equal(entry.contact(70,20,50,20),null,'rotated upstream entry is not a landing');
console.log('Upstream spawning and downstream boundary contact passed');
