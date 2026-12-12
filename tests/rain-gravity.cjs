const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const platform={isIosApp:false};
const env={require:()=>({Plugin:class{},PluginSettingTab:class{},Platform:platform}),module:{}};vm.createContext(env);
vm.runInContext(fs.readFileSync('main.js','utf8')+'\nthis.api={screenGravity,WaterPool,polygonArea,SettlingWeather,requestRainMotion};',env);
const {screenGravity,WaterPool,polygonArea,SettlingWeather,requestRainMotion}=env.api;
const near=(a,b,e=1e-5)=>assert(Math.abs(a-b)<e,`${a} differs from ${b}`);
let g=screenGravity({beta:60,gamma:90},0);near(g.x,0.5);near(g.y,Math.sqrt(3)/2);
g=screenGravity({x:-0.5,y:Math.sqrt(3)/2},0);assert(g.x<0&&g.y>0);
g=screenGravity({beta:90,gamma:0},90);near(g.x,1);near(g.y,0);
g=screenGravity({beta:90,gamma:0},180);near(g.x,0);near(g.y,-1);
g=screenGravity({beta:90,gamma:0},270);near(g.x,-1);near(g.y,0);
near(screenGravity(null).y,1);near(screenGravity({beta:0,gamma:0}).y,1);
for (const degrees of [3, 30, 90]) {
 const angle=degrees*Math.PI/180;
 const tilt=screenGravity({beta:0,gamma:-degrees});
 near(tilt.x,-Math.sin(angle));near(tilt.y,Math.cos(angle));
 const motion=screenGravity({x:-Math.sin(angle),y:0});
 near(motion.x,tilt.x);near(motion.y,tilt.y);
}
near(screenGravity({beta:0,gamma:1}).x,0);
const areaOf=pool=>pool.polygons.reduce((sum,polygon)=>sum+polygonArea(polygon),0);
for(const gravity of [{x:0,y:1},{x:1,y:0},{x:0,y:-1},{x:-1,y:0},{x:0.6,y:0.8}]){
 const pool=new WaterPool();pool.resize(200,300);pool.volume=2000;pool.flow(0,gravity);
 near(areaOf(pool),10000,0.02);
 for(const polygon of pool.polygons)assert(polygon.every(p=>p.x>=-0.001&&p.x<=200.001&&p.y>=-0.001&&p.y<=300.001));
 for(let i=0;i<pool.bins.length;i++){
   const bin=pool.bins[i],surface=pool.polygons[i].filter(p=>Math.abs(p.x*gravity.x+p.y*gravity.y-bin.level)<0.001);
   if(surface.length<2)continue;
   const dx=surface[1].x-surface[0].x,dy=surface[1].y-surface[0].y;near(dx*gravity.x+dy*gravity.y,0,0.001);
 }
}
const pool=new WaterPool();pool.resize(200,300);pool.volume=2000;pool.flow(0,{x:1,y:0});
assert(pool.contact(100,150,180,150),'rain finds water along horizontal gravity ray');assert.equal(pool.contact(50,150,100,150),null);
const volume=pool.volume;pool.wipe(190,-150,20);assert(pool.volume<volume);pool.flow(0.03,{x:1,y:0});near(areaOf(pool),pool.volume*5,0.02);
pool.volume=1e6;pool.flow(0,{x:1,y:0});near(areaOf(pool),60000,0.02);
// Valid last sensor samples remain useful while the phone is held still.
const weather=Object.assign(Object.create(SettlingWeather.prototype),{mode:'rain',window:{performance:{now:()=>1000},screen:{orientation:{angle:0}}},gravity:{x:0,y:1},motionTime:1000,motionSample:{x:1,y:0}});
weather.updateGravity(1);assert(weather.gravity.x>0.99);assert(Math.abs(weather.gravity.y)<0.02);
weather.motionTime=0;weather.window.performance.now=()=>5000;weather.updateGravity(1);assert(weather.gravity.x>0.99,'holding the phone still preserves its last gravity direction');
// Every screen boundary can collect rain; falling strokes use the same gravity.
const lines=[];
const ctx={beginPath:()=>{},moveTo:(x,y)=>lines.push({x,y}),lineTo:(x,y)=>lines.push({x,y}),stroke:()=>{}};
for(const direction of [{x:0,y:1},{x:1,y:0},{x:0,y:-1},{x:-1,y:0}]){
 let deposits=0;
 Object.assign(weather,{gravity:direction,floor:{contact:()=>null,land:()=>deposits++}});
 const p={rainX:100,rainY:150,progress:0,size:20,duration:1,opacity:0.6,behindNav:true};
 const landed=weather.renderRainParticle(ctx,p,1,200,300,{x:0,y:0},null);
 assert(landed&&deposits===1,'rain collects at the gravity-facing edge');
 lines.length=0;weather.drawFalling(ctx,p,100,100);
 near((lines[1].x-lines[0].x)/20,direction.x);near((lines[1].y-lines[0].y)/20,direction.y);
}
(async()=>{
 const calls=[];let resolveOrientation;
 const pending=requestRainMotion({DeviceOrientationEvent:{requestPermission:()=>{calls.push('orientation');return new Promise(r=>resolveOrientation=r)}},DeviceMotionEvent:{requestPermission:()=>{calls.push('motion');return Promise.resolve('granted')}}});
 assert.deepEqual(calls,['orientation','motion'],'both permission requests begin within original tap');resolveOrientation('denied');assert(await pending,'motion-only access is usable');
 assert(!await requestRainMotion({DeviceMotionEvent:{requestPermission:()=>Promise.resolve('denied')}}));
 console.log('Gravity projection, four-edge water pooling, volume conservation, water contact, wiping, held gravity, rain trajectories, and permission checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
// Native sensor handlers accept live samples, reject nulls, and detach on stop.
const handlers=new Map(),docHandlers=new Map();let time=0;
const observer=class{observe(){}disconnect(){}};
const win={performance:{now:()=>time},screen:{orientation:{angle:0}},matchMedia:()=>({matches:true,addEventListener(){},removeEventListener(){}}),
 addEventListener:(type,fn)=>handlers.set(type,fn),removeEventListener:type=>handlers.delete(type),cancelAnimationFrame(){},MutationObserver:observer,ResizeObserver:observer};
const doc={defaultView:win,body:{},createElement:()=>({getContext:()=>({})}),addEventListener:(type,fn)=>docHandlers.set(type,fn),removeEventListener:type=>docHandlers.delete(type)};
const overlay={ownerDocument:doc,appendChild(){}};
const native=new SettlingWeather(overlay,'rain',{size:[12,28],seconds:[0.7,1.5],count:90});
handlers.get('deviceorientation')({beta:null,gamma:null});assert.equal(native.tiltSample,undefined);
handlers.get('deviceorientation')({beta:60,gamma:90});native.updateGravity(1);assert(native.gravity.x>0.49);
handlers.get('devicemotion')({accelerationIncludingGravity:{x:null,y:null}});assert.equal(native.motionSample,undefined);
handlers.get('devicemotion')({accelerationIncludingGravity:{x:-9.81,y:0}});native.updateGravity(1);assert(native.gravity.x>0.99);
time=2000;native.updateGravity(1);assert(native.gravity.x>0.99,'held tilt remains active without new events');
native.stop();assert.equal(handlers.size,0);assert.equal(docHandlers.size,0);
console.log('Native motion/orientation handlers, invalid samples, held tilt, and cleanup passed');
platform.isIosApp=true;
const ios=new SettlingWeather(overlay,'rain',{size:[12,28],seconds:[0.7,1.5],count:90});
handlers.get('devicemotion')({accelerationIncludingGravity:{x:0,y:-9.81}});ios.updateGravity(1);
assert(ios.gravity.y>0.99,'upright iOS accelerometer points gravity toward bottom, not top');
ios.motionSample=undefined;
handlers.get('devicemotion')({accelerationIncludingGravity:{x:4.905,y:-8.4957}});ios.updateGravity(1);
assert(ios.gravity.x>0.49 && ios.gravity.y>0.8,'iOS side tilt has corrected horizontal and vertical polarity');
ios.stop();console.log('iOS upright and side-tilt sensor direction passed');
