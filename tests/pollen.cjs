const assert=require('node:assert/strict');
const {load}=require('./grid-helpers.cjs');
const context={api:load()};const {DriftingField}=context.api;
const air = new context.api.PollenAir();
air.push(100,0);
air.step(0.05,50); assert.equal(air.offset,0,'impulse is delayed');
air.step(0.05,100); assert.equal(air.velocity,0,'no immediate movement');
air.step(0,120); assert.equal(air.velocity,-12,'scroll down gives a direct upward velocity kick');
for(let i=3;i<=10;i++) air.step(0.05,i*50);
const speed=air.velocity, offset=air.offset;
for(let i=11;i<=50;i++) air.step(0.05,i*50);
assert(Math.abs(air.velocity)<Math.abs(speed)*0.2,'scroll-driven speed drops by over 80% in two seconds');
assert(air.offset<offset-5,'upward drift outlives the downward scroll');
for(let i=51;i<=200;i++) air.step(0.05,i*50);
assert(Math.abs(air.velocity)<0.01,'scroll drift eventually subsides');
console.log('delayed pollen impulse and faster slowdown checks passed');

// Background pollen wanders without scrolling and accepts the delayed air offset.
const pollen=Object.assign(Object.create(DriftingField.prototype),{air:new context.api.PollenAir(),clip:{clientWidth:800,clientHeight:600}});
const dust={x:0,y:0,vx:0,vy:0,response:1,cross:0.2};
const particle={dust,style:{left:'50%',top:'300px'}};
pollen.layers=[{bands:new Map([[0,{children:[particle]}]])}];
for(let i=0;i<180;i++) pollen.movePollen(1/30,i*1000/30);
assert(Math.hypot(dust.x,dust.y)>0,'background movement continues without scroll');
assert(!particle.style.translate.includes('NaN'),'positions stay finite');

const reversed=new context.api.PollenAir(); reversed.push(-100,0);
for(let i=0;i<100;i++)reversed.step(1/30,i*1000/30);
assert(reversed.offset>0,'scrolling up pushes pollen down');

const continuous=new context.api.PollenAir();
continuous.push(100,0);
continuous.step(0,120);
assert.equal(continuous.velocity,-12,'whole impulse is applied at once');
const initialKick=continuous.velocity;
continuous.step(0.02,140);
assert(continuous.velocity>initialKick,'without new input velocity only decays, with no gradual buildup');
continuous.push(100,140);
continuous.step(0.02,260);
assert(continuous.velocity<initialKick-10,'continued scrolling supplies repeated impulses');
console.log('direct continuous scroll impulses and inverted force passed');

// Depth layers must differ in motion as well as appearance.
const profiles=context.api.pollenEffect.layers;
assert.equal(profiles.length,3);
const depthField=Object.assign(Object.create(DriftingField.prototype),{air:new context.api.PollenAir(),clip:{clientWidth:800,clientHeight:600}});
depthField.air.offset=10;
const depthParticles=profiles.map(()=>({dust:{x:0,y:0,vx:0,vy:0,response:1,cross:0.2},style:{left:'50%',top:'300px'}}));
depthField.layers=profiles.map((profile,i)=>({profile,bands:new Map([[0,{children:[depthParticles[i]]}]])}));
depthField.movePollen(0,0);
const displacements=depthParticles.map(p=>parseFloat(p.style.translate.split(' ')[1]));
assert(displacements[0]>0 && displacements[0]<displacements[1] && displacements[1]<displacements[2],'near particles move more than distant particles under the same impulse');
assert.equal(Object.keys(context.api.effects).join(','),'rain,summer,leaves,snow','only seasonal effects are offered');
console.log('pollen depth-dependent motion passed');
