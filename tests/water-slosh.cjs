const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const env={require:()=>({Plugin:class{},PluginSettingTab:class{}}),module:{}};vm.createContext(env);
vm.runInContext(fs.readFileSync('main.js','utf8')+'\nthis.api={WaterPool,polygonArea};',env);
const {WaterPool,polygonArea}=env.api;
const near=(a,b,e=0.02)=>assert(Math.abs(a-b)<e,`${a} differs from ${b}`);
const area=p=>p.polygons.reduce((sum,poly)=>sum+polygonArea(poly),0);
function centroid(p){let mass=0,x=0,y=0;for(const poly of p.polygons){let a=0,cx=0,cy=0;for(let i=0;i<poly.length;i++){const q=poly[i],r=poly[(i+1)%poly.length],c=q.x*r.y-r.x*q.y;a+=c;cx+=(q.x+r.x)*c;cy+=(q.y+r.y)*c;}mass+=a/2;x+=cx/6;y+=cy/6;}return{x:x/mass,y:y/mass}}
const pool=new WaterPool();pool.resize(320,600);pool.volume=320*25/5;pool.flow(0);
const initial=centroid(pool),mass=pool.volume*5,g={x:0.2,y:Math.sqrt(0.96)};
pool.flow(1/60,g);const first=centroid(pool);
assert(Math.abs(first.x-initial.x)<1,'tilt does not teleport water into final wedge');
assert(pool.velocities.some(v=>Math.abs(v)>0.1),'gravity creates actual flow velocity');
for(let i=0;i<60;i++)pool.flow(1/60,g);
assert(centroid(pool).x>initial.x+5,'water transfers toward lower side over time');
const range=()=>{const levels=pool.bins.filter(b=>b.amount>0.1).map(b=>b.level);return Math.max(...levels)-Math.min(...levels)};
const earlyRange=range();assert(earlyRange>1,'surface stays out of equilibrium while water flows');
for(let i=0;i<900;i++)pool.flow(1/60,g);
assert(range()<earlyRange*0.05,'water damps toward a new equilibrium');near(area(pool),mass);near(pool.bins.reduce((n,b)=>n+b.amount,0),mass,0.00001);
// A local disturbance overshoots and sends waves into neighboring sections.
const wave=new WaterPool();wave.resize(320,600);wave.volume=320*25/5;wave.flow(0);
const baseline=wave.bins[5].level;wave.setBinAmount(5,wave.bins[5].amount+80);wave.setBinAmount(30,wave.bins[30].amount-80);
let low=Infinity,high=-Infinity;
for(let i=0;i<240;i++){wave.flow(1/60);low=Math.min(low,wave.bins[5].level);high=Math.max(high,wave.bins[5].level)}
assert(low<baseline-1&&high>baseline+0.01,'wave overshoots instead of easing monotonically');
const firstAmplitude=Math.max(...wave.bins.map(b=>Math.abs(b.level-baseline)));
for(let i=0;i<600;i++)wave.flow(1/60);
assert(Math.max(...wave.bins.map(b=>Math.abs(b.level-baseline)))<firstAmplitude*0.1,'sloshing loses energy');
near(area(wave),wave.volume*5);
// New drops enter near the impact point, then spread by the flow simulation.
const before=wave.bins.map(b=>b.amount);wave.land(30,580);wave.flow(0);
const index=wave.indexAt(30,580);assert(wave.bins[index].amount>before[index]);near(area(wave),wave.volume*5);
wave.resize(280,520);wave.flow(1/60);near(area(wave),wave.volume*5);
for(const b of wave.bins)assert(b.amount>=0&&b.amount<=b.capacity+1e-8);
// The level solver must preserve the amount in each strip, including thin
// triangular sections formed near a corner at shallow and near-sideways angles.
const rotated=new WaterPool();rotated.resize(1440,900);rotated.volume=1400;rotated.flow(0);
for(const angle of [0.001,0.35,Math.PI/4,Math.PI/2-0.001,Math.PI/2,2.1,Math.PI,4.4]){
 rotated.flow(0,{x:Math.sin(angle),y:Math.cos(angle)});
 for(const [index,bin] of rotated.bins.entries())near(polygonArea(rotated.polygons[index]),bin.amount,0.00001);
}
console.log('Delayed water redistribution, local momentum, wave overshoot, damping, conserved mass, localized drops, and resize passed');
