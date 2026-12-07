const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const env={require:()=>({Plugin:class{},PluginSettingTab:class{}}),module:{}};vm.createContext(env);
vm.runInContext(fs.readFileSync('main.js','utf8')+'\nthis.api={screenGravity,screenFrameRotation,WaterPool,polygonArea,SettlingWeather,currentScreenAngle};',env);
const {screenGravity,screenFrameRotation,WaterPool,polygonArea,SettlingWeather,currentScreenAngle}=env.api;
const near=(a,b,e=1e-6)=>assert(Math.abs(a-b)<e,`${a} != ${b}`);
for(const angle of [0,90,180,270,-90]){
 const radians=angle*Math.PI/180;
 for(const expected of [{x:0,y:1},{x:0.3,y:Math.sqrt(0.91)}]){
  const natural={x:expected.x*Math.cos(radians)-expected.y*Math.sin(radians),y:expected.x*Math.sin(radians)+expected.y*Math.cos(radians)};
  const actual=screenGravity(natural,angle);near(actual.x,expected.x);near(actual.y,expected.y);
 }
}
near(currentScreenAngle({orientation:-90}),270);
const mass=pool=>pool.polygons.reduce((sum,p)=>sum+polygonArea(p),0);
for(const [oldAngle,nextAngle] of [[0,90],[90,0],[0,270],[270,0],[90,270]]){
 const old={width:320,height:600,angle:oldAngle};
 const quarter=Math.abs(nextAngle-oldAngle)%180===90;
 const next={width:quarter?600:320,height:quarter?320:600,angle:nextAngle};
 const rotation=screenFrameRotation(old,next);
 const inverse=screenFrameRotation(next,old);
 for(const point of [{x:0,y:0},{x:320,y:600},{x:45,y:123}]){
  const roundtrip=inverse.point(rotation.point(point));near(roundtrip.x,point.x);near(roundtrip.y,point.y);
 }
 const pool=new WaterPool();pool.resize(old.width,old.height);pool.volume=2000;
 const originalGravity={x:-1,y:0};pool.flow(0,originalGravity);
 pool.velocities.fill(12);
 const expectedGravity=rotation.vector(originalGravity);
 const expectedPolygons=pool.polygons.map(poly=>poly.map(rotation.point));
 const beforeArea=mass(pool);
 pool.rotateFrame(rotation);pool.resize(next.width,next.height);pool.flow(0,expectedGravity);
 near(mass(pool),beforeArea,0.03);near(pool.volume,2000);
 assert(pool.polygons.flat().every(p=>p.x>=-0.001&&p.x<=next.width+0.001&&p.y>=-0.001&&p.y<=next.height+0.001),'water remains inside rotated viewport');
 assert(pool.velocities.some(v=>v>5),'screen rotation preserves existing flow rather than resetting it');
 // The transformed occupied region stays in the same physical place.
 const mean=polys=>{let x=0,y=0,a=0;for(const poly of polys){for(let i=0;i<poly.length;i++){const p=poly[i],q=poly[(i+1)%poly.length],c=p.x*q.y-q.x*p.y;x+=(p.x+q.x)*c;y+=(p.y+q.y)*c;a+=c;}}return{x:x/(3*a),y:y/(3*a)}};
 const expected=mean(expectedPolygons),actual=mean(pool.polygons);near(actual.x,expected.x,0.01);near(actual.y,expected.y,0.01);
}
// Angle and resize events are delivered separately; don't simulate a half-rotated frame.
let angle=0,clock=0,releases=0;
const floor={rotateFrame(rotation){this.rotation=rotation}};
const particle={rainX:30,rainY:80,vx:-10,vy:0};
const released={x:30,y:80,vx:-10,vy:0};
const weather=Object.assign(Object.create(SettlingWeather.prototype),{mode:'rain',window:{screen:{orientation:{get angle(){return angle}}},performance:{now:()=>clock}},motionSample:{x:-1,y:0},gravity:{x:-1,y:0},floor,particles:[particle],released:[released],runoff:[],clickables:{releaseForRotation(){releases++}}});
assert(weather.syncOrientation(320,600));
angle=90;assert(!weather.syncOrientation(320,600),'angle-first transition waits for viewport');
near(particle.rainX,30);clock=16;assert(weather.syncOrientation(600,320));
near(weather.gravity.x,0);near(weather.gravity.y,1);
near(particle.rainX,80);near(particle.rainY,290);near(particle.vx,0);near(particle.vy,10);
near(released.x,80);near(released.y,290);near(released.vx,0);near(released.vy,10);assert.equal(releases,1);
assert(weather.syncOrientation(600,320));assert.equal(releases,1,'one orientation change transforms data only once');
clock=32;assert(!weather.syncOrientation(320,600),'resize-first transition waits for angle');
angle=0;clock=48;assert(weather.syncOrientation(320,600));near(particle.rainX,30);near(particle.rainY,80);
// An ordinary manual resize must not wait indefinitely for an orientation event.
clock=64;assert(!weather.syncOrientation(600,320));clock=264;assert(weather.syncOrientation(600,320));
console.log('Both landscape directions, inverse gravity transform, rotated water/flow conservation, particle remapping, event ordering, and resize timeout passed');
