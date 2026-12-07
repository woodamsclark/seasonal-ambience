const assert=require('node:assert/strict');const {load,mass}=require('./grid-helpers.cjs');const {MaterialGrid}=load();
for(const kind of ['snow','mulch'])for(const g of [{x:0,y:1},{x:1,y:0},{x:0,y:-1},{x:-1,y:0}]){
 const grid=new MaterialGrid(kind);grid.resize(60,60);grid.setGravity(g);
 const p=grid.add(28.5,28.5),support=grid.add(28.5+g.x*3,28.5+g.y*3);support.falling=true;
 // The support already had its turn; only the exposed grain is scheduled.
 grid.active.clear();grid.active.add(p.id);const old={x:p.x,y:p.y};
 grid.step(1/32,{remaining:1,deadline:Infinity});
 const dx=p.x-old.x,dy=p.y-old.y;
 assert.equal(dx*g.x+dy*g.y,1,'the available escape moves downhill even when the support is falling');
 assert.equal(Math.abs(dx*g.y-dy*g.x),1,'the exposed grain takes an outward diagonal');assert.equal(mass(grid),2);
 // If only the sideways cells are free, never substitute a level move.
 const stopped=new MaterialGrid(kind);stopped.resize(60,60);stopped.setGravity(g);const q=stopped.add(28.5,28.5);
 for(const side of [-1,0,1])stopped.add(28.5+3*(g.x+g.y*side),28.5+3*(g.y-g.x*side));
 stopped.active.clear();stopped.active.add(q.id);const before={x:q.x,y:q.y};
 stopped.step(1/32,{remaining:1,deadline:Infinity});assert.equal(q.x,before.x);assert.equal(q.y,before.y);
}
// A truly blocked falling clump still waits and remains awake for its support.
const narrow=new MaterialGrid('snow');narrow.resize(3,90);const top=narrow.add(1.5,28.5),below=narrow.add(1.5,31.5);below.falling=true;
narrow.active.clear();narrow.active.add(top.id);const y=top.y;narrow.step(1/32,{remaining:1,deadline:Infinity});
assert.equal(top.y,y);assert(narrow.active.has(top.id));assert(top.falling);
console.log('Snow/mulch try downhill diagonals before waiting in four gravity directions, reject level sideways moves, and wait only when blocked passed');
