const assert=require('node:assert/strict');const {load}=require('./grid-helpers.cjs');const {MaterialWorld}=load();
function scene(){const w=new MaterialWorld('leaves');w.resize(1000,900);for(let i=0;i<48;i++)w.leaves.add({size:10,color:'#ce702e',vx:0,vy:0},12+i*20,30);return w;}
const full=scene(),limited=scene();
for(let i=0;i<32;i++){
 full.leaves.step(1/32,{bodies:48});limited.leaves.step(1/32,{bodies:12});
}
const mean=w=>[...w.leaves.items].reduce((n,p)=>n+p.y-30,0)/48;
assert(mean(limited)>mean(full)*.85,'queue budgeting must not make a leaf advance at quarter speed');
// A free-falling body uses one grid sweep and never searches for neighbors.
const w=new MaterialWorld('leaves');w.resize(120,900);const p=w.leaves.add({size:10,color:'#d4a13b',vx:0,vy:0},60,30);
let searches=0;const nearby=w.leaves.nearby.bind(w.leaves);w.leaves.nearby=(...args)=>{searches++;return nearby(...args);};
let sweeps=0;const contact=w.grid.contact.bind(w.grid);w.grid.contact=(...args)=>{sweeps++;return contact(...args);};
for(let i=0;i<30;i++)w.leaves.step(1/32,{bodies:24});
assert.equal(searches,0,'midair collision never searches for leaves');
assert.equal(sweeps,30,'one sweep per falling leaf per simulation step');
// A stationary surface refresh must not invalidate cached resting leaves.
const ledge={};
const update=(revision,left)=>w.updateSurfaces({revision,records:new Map([[ledge,[{left,width:60,base:600,height:1,ledgeOnly:true}]]])},null);
update(1,30);
for(let i=0;i<600;i++)w.leaves.step(1/32,{bodies:24});assert.equal(w.leaves.active.size,0);
const rest=p.x;
update(2,30);assert.equal(w.leaves.active.size,0);
update(3,33);assert.equal(p.x,rest);assert.equal(w.leaves.active.size,0);
console.log(JSON.stringify({scenario:'48 free-falling leaves, 12 versus 48 bodies per frame',fullDisplacement:+mean(full).toFixed(1),budgetedDisplacement:+mean(limited).toFixed(1)}));
// Real airborne leaves retain their duration, flutter phase and tumbling when
// handed to the contact solver and subsequently falling without support.
const drift=new MaterialWorld('leaves');drift.resize(300,900);drift.setGravity({x:0,y:1});
const leaf={size:10,color:'#b7462d',duration:20,drift:25,progress:.3,vx:0,vy:300};
drift.leaves.add(leaf,150,50);const y0=leaf.y,phase=leaf.progress;
for(let i=0;i<32;i++)drift.leaves.step(1/32,{bodies:24});
assert(Math.abs(leaf.y-y0-932/20)<.01,'post-collision leaf keeps the same descent speed as its airborne path');
assert(Math.abs(leaf.progress-phase-1/20)<.00001);assert.equal(drift.leaves.items.has(leaf),true);
assert(Math.abs(leaf.angle-leaf.progress*7.7)<.00001,'airborne tumbling continues');
for(let i=0;i<1400;i++)drift.leaves.step(1/32,{bodies:24});
assert.equal(drift.leaves.active.size,0,'ground contact ends intact-leaf simulation');
assert(!drift.leaves.items.has(leaf));
console.log('Original leaf descent speed, flutter phase, airborne tumbling and final settling passed');

const {SettlingWeather,effects}=load();
const landing=new MaterialWorld('leaves');landing.resize(400,800);
const falling={size:16,duration:15,progress:.958,drift:0,airX:200,airY:795.5};
const autumn={mode:'leaves',floor:landing};
assert(SettlingWeather.prototype.renderSolidParticle.call(autumn,{},falling,1/60,400,800,{x:0,y:0},null,false));
assert(!landing.leaves.items.has(falling));
assert.equal(landing.leaves.active.size,0,'a floor landing goes straight into the resting cache');
assert.equal(landing.accumulationUsed,6,'the ground landing uses only the six mulch units');
assert(Math.abs([...landing.grid.particles.values()].reduce((mass,p)=>mass+p.mass,0)-2.56)<1e-9);
const pileHit=landing.contact(200,770,200,800,2.5), nextLeaf={size:10,color:'#ce702e'};
assert(pileHit.particle && !pileHit.owner,'the next leaf hits ground mulch');
landing.landAt(pileHit,nextLeaf);
assert(!landing.leaves.items.has(nextLeaf));
assert.equal(landing.accumulationUsed,8);

const observer=class{observe(){} disconnect(){}};
const win={matchMedia:()=>({matches:true,addEventListener(){}}),addEventListener(){},
 requestAnimationFrame(){return 1;},cancelAnimationFrame(){},MutationObserver:observer,ResizeObserver:observer};
const doc={defaultView:win,body:{},createElement:()=>({getContext:()=>({})}),addEventListener(){}};
for(const mode of ['rain','leaves','snow'])for(const hz of [60,120])for(const rate of [1,2,3,5,10,15,30,60]){
 const weather=new SettlingWeather({ownerDocument:doc,appendChild(){}},mode,effects[mode]);
 weather.frameRate=rate;
 const frames=[];weather.render=seconds=>frames.push(seconds);
 for(let i=0;i<hz;i++)weather.tick(Math.round(i*10000/hz)/10);
 assert.equal(frames.length,rate,`${effects[mode].label} targets ${rate} fps on a ${hz} Hz display`);
 const maxStep=mode==='rain'?Math.max(.07,1/rate+.001):8/60;
 assert(frames.slice(1).every(seconds=>Math.abs(seconds-Math.min(maxStep,1/rate))<.001),'regular frames preserve elapsed time up to the catch-up limit');
 weather.tick(2000);
 assert(frames.at(-1)<=maxStep,'a long pause does not produce a huge simulation step');
}
console.log('All selectable rain, leaves, and snow frame rates, elapsed time, and pause handling passed');
