const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const env={require:()=>({Plugin:class{},PluginSettingTab:class{}}),module:{}};vm.createContext(env);vm.runInContext(fs.readFileSync('main.js','utf8')+';this.api={GravityActiveSet,MaterialGrid,MaterialWorld,orderedWeatherParticles};',env);
const {GravityActiveSet,MaterialGrid,MaterialWorld,orderedWeatherParticles}=env.api;
const points=[{x:10,y:30},{x:40,y:20},{x:15,y:40},{x:20,y:10}];
for(const g of [{x:0,y:1},{x:0,y:-1},{x:1,y:0},{x:-1,y:0},{x:.8,y:.6},{x:-.8,y:.6}]){
 const q=new GravityActiveSet(p=>p);q.reorder(g);for(const p of points)q.add(p);q.begin();
 const expected=[...points].sort((a,b)=>(b.x-a.x)*g.x+(b.y-a.y)*g.y);
 for(const p of expected){assert.equal(q.take(),p);q.add(p);}
 assert.equal(q.take(),undefined,'a moved downstream particle cannot take another turn in the same sweep');
 q.begin();assert.equal(q.take(),expected[0],'the next sweep resumes in gravity order');
 const flipped={x:-g.x,y:-g.y};q.reorder(flipped);q.begin();
 assert.equal(q.take(),expected.at(-1),'tilting reprioritizes the existing awake queue');
 const air=orderedWeatherParticles(points.map(p=>({airX:p.x,airY:p.y,rainX:p.x,rainY:p.y})),'snow',100,100,g);
 assert.equal(air[0].index,points.indexOf(expected[0]));
 const rain=orderedWeatherParticles(points.map(p=>({rainX:p.x,rainY:p.y})),'rain',100,100,g);
 assert.equal(rain[0].index,points.indexOf(expected[0]));
}
// A newly awakened layer can move in the same bounded pass as the support
// below it. Test all four walls, with insertion order deliberately upstream first.
for(const g of [{x:0,y:1},{x:0,y:-1},{x:1,y:0},{x:-1,y:0}]){
 const grid=new MaterialGrid('snow');grid.resize(g.x?180:3,g.y?180:3);grid.setGravity(g);const pieces=[];
 for(let i=0;i<40;i++){const n=(g.x||g.y)>0?20+i:39-i;pieces.push(grid.add(g.x?(n+.5)*3:1.5,g.y?(n+.5)*3:1.5));}
 while(grid.active.size)grid.step(1/32,{remaining:100,deadline:Infinity});
 const removed=pieces.pop();grid.remove(removed);const previous=pieces.map(p=>({x:p.x,y:p.y}));
 const budget={remaining:80,deadline:Infinity};grid.step(1/32,budget);
 assert(budget.remaining>=0);assert.equal(grid.particles.size,39);
 for(let i=0;i<pieces.length;i++){assert.equal(pieces[i].x,previous[i].x+g.x);assert.equal(pieces[i].y,previous[i].y+g.y);}
}
const leaves=new MaterialWorld('leaves');leaves.resize(200,900);const bodies=[];
for(const y of [30,120,60])bodies.push(leaves.leaves.add({size:10,vx:0,vy:0},50,y));
leaves.leaves.step(1/32,{bodies:1});assert(bodies[1].y>120);assert.equal(bodies[0].y,30);
leaves.setGravity({x:0,y:-1});leaves.leaves.step(1/32,{bodies:1});assert(bodies[0].y<30);
console.log('Gravity ordering in six directions, fair budgeted sweeps, tilt reprioritization, four-way same-pass support collapse, intact leaves and airborne rain/snow passed');
