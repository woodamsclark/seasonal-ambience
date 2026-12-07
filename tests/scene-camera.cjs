const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const env={require:()=>({Plugin:class{},PluginSettingTab:class{}}),module:{}};vm.createContext(env);
vm.runInContext(fs.readFileSync('main.js','utf8')+'\nthis.api={SceneCamera,SettlingWeather,DriftingField,PollenAir,effects,pollenEffect};',env);
const {SceneCamera,SettlingWeather,DriftingField,PollenAir,effects,pollenEffect}=env.api;
let view={getViewType:()=> 'canvas',file:{path:'scene.canvas'},canvas:{x:0,y:0,scale:1}};
const workspace={getMostRecentLeaf:()=>({view})};
const camera=new SceneCamera(workspace);
assert(camera.sample().reset);
view.canvas.x=40;view.canvas.y=25;
let d=camera.sample();assert.equal(d.x,-40);assert.equal(d.y,-25);
d=camera.sample();assert.equal(d.x,0);assert.equal(d.y,0,'no movement after camera stops');
view.canvas.tx=500;view.canvas.ty=500;assert.equal(camera.sample().x,0,'animation target never drives weather');
view.canvas.scale=2;view.canvas.x=30;assert.equal(camera.sample().x,0,'zoom rebases camera');
view.canvas.x=40;assert.equal(camera.sample().x,-20,'world pan converts to screen pixels at current zoom');
view.file.path='other.canvas';assert(camera.sample().reset,'note switch rebases without giant jump');
let scroll={scrollLeft:10,scrollTop:20};
view={getViewType:()=> 'markdown',getMode:()=> 'preview',containerEl:{querySelector:()=>scroll},file:{path:'note.md'}};
assert(camera.sample().reset);scroll.scrollLeft=30;scroll.scrollTop=50;d=camera.sample();assert.equal(d.x,-20);assert.equal(d.y,-30);
const independentCamera = new SceneCamera(workspace, false);
independentCamera.sample();
scroll.scrollTop += 40;
assert.equal(independentCamera.sample().y, 0, 'disabled scroll influence ignores note scrolling');
view={getViewType:()=> 'empty'};assert(camera.sample().reset);assert(!camera.sample().reset,'unsupported views do not reset weather every frame');
const area={width:600,height:400,left:0,top:0,right:600,bottom:400};
for(const mode of ['snow','leaves','rain']){
 view={getViewType:()=> 'canvas',file:{path:'scene.canvas'},canvas:{x:0,y:0,scale:1}};
 let deposits=0,positions=[];
 const floor={resize:()=>{},depthAt:()=>0,land:()=>deposits++,draw:()=>{},flow:()=>{},step:()=>{}};
 const ctx=new Proxy({}, {get:()=>()=>{}});
 const particle={progress:0.3,start:0.6,drift:0,size:6,duration:10,opacity:0.6,color:'#b7462d',rainX:360,rainY:105.6};
 const weather=Object.assign(Object.create(SettlingWeather.prototype),{mode,effect:{...effects[mode],count:1},canvas:{width:600,height:400,getBoundingClientRect:()=>area},window:{devicePixelRatio:1},doc:{querySelector:()=>null},sceneCamera:new SceneCamera(workspace),ctx,floor,nav:null,particles:[particle],released:[],runoff:[],poolSlope:0,drawFalling:(ctx,p,x,y)=>positions.push({x,y})});
 weather.render(0);const start=positions.at(-1),velocity={vx:particle.vx,vy:particle.vy};
 view.canvas.x=30;view.canvas.y=20;weather.render(0);
 let now=positions.at(-1);assert.equal(now.x,start.x-30);assert(Math.abs(now.y-(start.y-20))<1e-8);
 assert.equal(particle.vx,velocity.vx);assert.equal(particle.vy,velocity.vy,'camera does not impart momentum');
 weather.render(0);assert.equal(positions.at(-1).x,now.x,'no drift after pan ends');
 view.canvas.x=0;view.canvas.y=0;weather.render(0);assert.equal(positions.at(-1).x,start.x,'reverse pan restores scene position');
 for(let i=0;i<20;i++){view.canvas.x+=1000;view.canvas.y-=700;weather.render(0);}
 assert.equal(deposits,0,'camera panning alone never deposits weather on screen floor');
 assert(positions.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)),'edge recycling remains finite');
}
// Pollen projects the same camera translation into different depths.
view={getViewType:()=> 'canvas',file:{path:'scene.canvas'},canvas:{x:0,y:0,scale:1}};
const pollen=Object.assign(Object.create(DriftingField.prototype),{air:new PollenAir(),sceneCamera:new SceneCamera(workspace),clip:{clientWidth:600,clientHeight:400}});
const particles=pollenEffect.layers.map(()=>({dust:{x:0,y:0,vx:0,vy:0,response:1,cross:0},style:{left:'50%',top:'200px'}}));
pollen.layers=pollenEffect.layers.map((profile,i)=>({profile,bands:new Map([[0,{children:[particles[i]]}]])}));
pollen.movePollen(0,0);view.canvas.x=40;view.canvas.y=20;pollen.movePollen(0,0);
const moves=particles.map(p=>parseFloat(p.style.translate));
assert.equal(moves[0],-10);assert.equal(moves[1],-24);assert.equal(moves[2],-40);
assert.equal(pollen.air.velocity,0,'Canvas gust waits for its delay');
pollen.movePollen(0,0);assert.equal(parseFloat(particles[2].style.translate),-40);
console.log('Canvas pan sign, zoom units, source changes, scrolling, all weather modes, no added momentum, edge refill, and pollen depth passed');

assert.equal(pollen.air.queue.length,1);assert.equal(pollen.airX.queue.length,1,'diagonal pan queues both impulse axes');
pollen.movePollen(0.03,100);assert.equal(pollen.airX.velocity,0,'horizontal impulse is delayed');
pollen.movePollen(0.03,120);
assert(pollen.air.velocity<0 && pollen.airX.velocity<0,'right/down camera pan pushes pollen left/up');
const xOffset=pollen.airX.offset, yOffset=pollen.air.offset;
pollen.movePollen(0.03,150);
assert(pollen.airX.offset<xOffset && pollen.air.offset<yOffset,'both axes keep drifting after panning stops');
for(const [dx,dy] of [[40,0],[-40,0],[0,40],[0,-40]]){
 view={getViewType:()=> 'canvas',file:{path:'scene.canvas'},canvas:{x:0,y:0,scale:1}};
 const field=Object.assign(Object.create(DriftingField.prototype),{air:new PollenAir(),sceneCamera:new SceneCamera(workspace),clip:{clientWidth:600,clientHeight:400},layers:[]});
 field.movePollen(0,0);view.canvas.x=dx;view.canvas.y=dy;field.movePollen(0,10);
 field.movePollen(0.03,130);
 assert.equal(Math.sign(field.airX.velocity),Math.sign(-dx)||0);
 assert.equal(Math.sign(field.air.velocity),Math.sign(-dy)||0);
 assert.equal(field.air.queue.length,0);assert.equal(field.airX.queue.length,0);
 const speed=Math.hypot(field.air.velocity,field.airX.velocity);
 field.movePollen(0.03,160);assert(Math.hypot(field.air.velocity,field.airX.velocity)<speed,'idle camera does not supply more impulses');
}
console.log('Delayed Canvas pollen impulses, lingering drift, and all four directions passed');

// Markdown wind samples scroll once when notified. Later animation frames
// keep integrating momentum without re-reading the scroller.
let reads=0;
const scrollingPollen=Object.assign(Object.create(DriftingField.prototype),{
 air:new PollenAir(), wind:true, windFrame:1, scrollTop:10, pollenScrollPending:true,
 scroller:{get scrollTop(){reads++;return 50;}},
 clip:{clientWidth:600,clientHeight:400},layers:[]
});
scrollingPollen.movePollen(0,0);
assert.equal(reads,1);
assert.equal(scrollingPollen.scrollTop,50);
assert.equal(scrollingPollen.air.velocity,0);
scrollingPollen.movePollen(0,120);
scrollingPollen.movePollen(0,130);
assert.equal(reads,1,'idle pollen frames reuse the sampled scroll offset');
assert(scrollingPollen.air.velocity<0,'the event still feeds the delayed wind impulse');
