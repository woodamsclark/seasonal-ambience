const assert=require('node:assert/strict');const {load,drawing,settle,mass,worldMass}=require('./grid-helpers.cjs');
const {MaterialWorld,ClickableSurfaces,SettlingWeather}=load();
let elements=[],now=0,width=300,height=240,angle=0;const events=new Map(),windowEvents=new Map();
const rect=(left,top,width=80,height=18)=>({left,top,width,height,right:left+width,bottom:top+height});
const defaults={visibility:'visible',display:'inline',pointerEvents:'auto',opacity:'1',overflowX:'visible',overflowY:'visible',cursor:'auto'};
const observer=class{observe(){}unobserve(){}disconnect(){}};
let notifyResize;
const resizeObserver=class extends observer{constructor(cb){super();notifyResize=cb;}};
const canvas=drawing();
const win={performance:{now:()=>now},devicePixelRatio:2,screen:{orientation:{get angle(){return angle}}},MutationObserver:observer,ResizeObserver:resizeObserver,matchMedia:()=>({matches:true,addEventListener(){},removeEventListener(){}}),cancelAnimationFrame(){},getComputedStyle:node=>({...defaults,...node.css}),addEventListener:(type,fn)=>windowEvents.set(type,fn),removeEventListener:type=>windowEvents.delete(type)};
const doc={...canvas.doc,defaultView:win,body:{},addEventListener:(type,fn)=>events.set(type,fn),removeEventListener:type=>events.delete(type),querySelector:()=>null,querySelectorAll:()=>elements,elementFromPoint:(x,y)=>elements.find(e=>e.rects.some(r=>x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom))??null};
function node(rects,css={},link=false){const e={nodeType:1,isConnected:true,rects,css,parentElement:doc.body,getAttribute:()=>null,getClientRects:()=>e.rects,contains:()=>false,matches:()=>!link,closest:selector=>selector.startsWith('a,')&&link?e:null};return e;}
const circle=node([rect(120,60,40,40)],{borderTopLeftRadius:'50%',borderTopRightRadius:'50%',borderBottomLeftRadius:'50%',borderBottomRightRadius:'50%'});
const link=node([rect(30,90)],{fontSize:'16px',borderBottomWidth:'2px',borderBottomStyle:'solid'},true);elements=[circle,link];
const weather={doc,window:win,mode:'snow',released:[]};weather.floor=new MaterialWorld('snow');weather.floor.resize(width,height);weather.floor.setGravity({x:0,y:1});
const manager=new ClickableSurfaces(weather);weather.clickables=manager;const area=()=>({left:0,top:0,right:width,bottom:height,width,height});
manager.refresh(area());weather.floor.updateSurfaces(manager,null);const grid=weather.floor.grid;
const face=(x,y)=>{const c=grid.coordinates(x,y);return weather.floor.platforms.at(c.x,c.y);};
assert(!face(121.5,61.5),'rounded empty corner remains free');
assert(face(139.5,61.5),'the circle crown catches falling material');
assert(!face(139.5,79.5),'the interior is not a second platform');
assert(!face(50,92),'link letters are not a rectangular roof');
const underline=manager.records.get(link)[0];
assert.equal(face(50,Math.ceil(underline.base/grid.cell)*grid.cell).base,underline.base,'the underline owns the support cell');
assert(Math.abs(grid.contact(50,92,50,115).y-underline.base)<1e-8,'airborne contact meets the underline in CSS pixels');
const p=grid.add(70.5,70.5,{mass:2});settle(grid);assert(p.anchor>0);const old={x:p.x,y:p.y},oldOwner=p.anchor;
link.rects=[rect(48,102)];manager.invalidate();manager.refresh(area());weather.floor.updateSurfaces(manager,null,.2);
assert.equal(p.x,old.x,'a sliding support does not pull material sideways');
assert.equal(p.y,old.y);assert.equal(p.anchor,0);assert.equal(mass(grid),2);
settle(grid);
assert.equal(p.y,old.y+4);assert.equal(p.anchor,oldOwner);
const afterMove = {x:p.x,y:p.y};
const circleRects = circle.getClientRects;
let unrelatedReads = 0;
circle.getClientRects = () => { unrelatedReads++; return circleRects(); };
for(let i=1;i<=30;i++){
 link.rects=[rect(48-i*.4,102-i*.65)];
 events.get('scroll')();
 manager.refresh(area());weather.floor.updateSurfaces(manager,null);settle(grid);
 assert.equal(p.anchor,oldOwner,'subpixel movement keeps a resting grain on the link without a layout event');
 assert.equal(weather.floor.platforms.at(p.x,p.y+1)?.id,oldOwner,'the grain stays just above the link');
}
assert.equal(unrelatedReads,30,'scroll refreshes visible collision surfaces');
const idleRevision=manager.revision;
const idleReads=unrelatedReads;
for(let i=0;i<30;i++)manager.refresh(area());
assert.equal(unrelatedReads,idleReads,'sleeping supports perform no layout reads');
assert.equal(manager.revision,idleRevision);
circle.getClientRects = circleRects;
assert.equal(p.x,afterMove.x,'scrolling across the gravity axis does not drag the grain');
assert(p.y<afterMove.y);
for(let i=29;i>=0;i--){
 link.rects=[rect(48-i*.4,102-i*.65)];
 events.get('scroll')();
 manager.refresh(area());weather.floor.updateSurfaces(manager,null);settle(grid);
 assert.equal(p.anchor,oldOwner);
}
assert.deepEqual({x:p.x,y:p.y},afterMove,'reversing a scroll leaves no accumulated rounding drift');
const revision=manager.revision;
manager.refresh(area());assert.equal(manager.revision,revision,'stationary occupied links do not rebuild the scene');

grid.remove(p);
link.rects=[rect(15,20,65,18),rect(50,100,100,18)];
manager.invalidate();manager.refresh(area());weather.floor.updateSurfaces(manager,null);
const wrapped=grid.add(100.5,40);settle(grid);const secondLine=wrapped.anchor;
assert.equal(secondLine,weather.floor.idFor(link,1));
link.rects=[rect(15,-20,65,18),rect(50,60,100,18)];
events.get('scroll')();
manager.refresh(area());weather.floor.updateSurfaces(manager,null);settle(grid);
assert.equal(manager.records.get(link)[0].fragmentIndex,1);
assert.equal(wrapped.anchor,secondLine,'the remaining line retains its support when the first line scrolls away');

const beforeDrop=wrapped.y;
link.rects=[rect(15,-20,65,18),rect(50,108,100,18)];
events.get('scroll')();
manager.refresh(area());weather.floor.updateSurfaces(manager,null);
assert.equal(wrapped.y,beforeDrop,'a quickly descending shelf leaves its deposit behind');
assert.equal(wrapped.anchor,0);
settle(grid);
assert.equal(wrapped.anchor,secondLine);
for(let x=60;x<=170;x+=10){
 link.rects=[rect(15,-20,65,18),rect(x,108,100,18)];
 events.get('scroll')();
 manager.refresh(area());weather.floor.updateSurfaces(manager,null);settle(grid);
}
assert.equal(wrapped.anchor,0,'a sideways shelf loses its deposit when it slides out from underneath');
assert.equal(wrapped.y,grid.rows-1);
grid.remove(wrapped);
link.rects=[rect(15,-20,65,18),rect(50,108,100,18)];
manager.invalidate();manager.refresh(area());weather.floor.updateSurfaces(manager,null);
const removal=grid.add(100,50);settle(grid);assert.equal(removal.anchor,secondLine);
elements=[circle];manager.discover=true;manager.invalidate();manager.refresh(area());weather.floor.updateSurfaces(manager,null);settle(grid);assert.equal(removal.y,grid.rows-1);assert.equal(removal.anchor,0,'removed link releases actual support');
manager.stop();assert.equal(windowEvents.size,0);assert.equal(events.size,0);

const workspaceEvents=new Map();
const workspace={
 on(type,fn){workspaceEvents.set(type,fn);return type;},
 offref(type){workspaceEvents.delete(type);},
 getMostRecentLeaf(){return null;}
};
const autumn={doc,window:win,mode:'leaves',released:[],floor:new MaterialWorld('leaves'),sceneCamera:{workspace}};
autumn.floor.resize(width,height);
autumn.floor.setGravity({x:0,y:1});
const autumnSurfaces=new ClickableSurfaces(autumn);
const refreshAutumn=()=>{autumnSurfaces.refresh(area());autumn.floor.updateSurfaces(autumnSurfaces,null);};
refreshAutumn();
const leafGrid=autumn.floor.grid, bodies=autumn.floor.leaves;
const leafHit=leafGrid.contact(140,20,140,80,2.5,true,{gravity:{x:0,y:1}});
const leaf=bodies.add({size:10,color:'#ce702e'},leafHit.x,leafHit.y,leafHit.owner,leafHit);
const leafOwner=leaf.anchor, leafTop=leaf.y;
assert(leafOwner>0);
const motion={playState:"running",effect:{target:circle,getKeyframes:()=>[{transform:"translateY(1px)"}]}};
circle.getAnimations=()=>[motion];
events.get("transitionrun")({target:circle});
for(let i=1;i<=30;i++){
 circle.rects=[rect(120,60-i*.65,40,40)];
 refreshAutumn();
 assert.equal(leaf.anchor,leafOwner,'an intact leaf re-seats on the same moving rounded control');
 assert(!bodies.active.has(leaf),'the leaf stays supported between frames');
}
assert(leaf.y<leafTop-15);
motion.playState="finished";
refreshAutumn();
const stillRevision=autumnSurfaces.revision;
refreshAutumn();
assert.equal(autumnSurfaces.revision,stillRevision,'finished animations resume event-driven updates');
circle.getAnimations=()=>[{playState:"running",effect:{target:circle,getKeyframes:()=>[{opacity:0.5}]}}];
events.get("animationstart")({target:circle});
refreshAutumn();
assert.equal(autumnSurfaces.revision,stillRevision,'paint-only animations do not poll geometry');
workspaceEvents.get("layout-change")();
refreshAutumn();
assert.equal(autumnSurfaces.revision,stillRevision+1,'workspace layout invalidates the support snapshot');
const beforeLeafDrop=leaf.y;
circle.rects=[rect(130.5,90,40,40)];
notifyResize();
refreshAutumn();
assert.equal(leaf.y,beforeLeafDrop,'an intact leaf is released in place when its control descends');
assert.equal(leaf.anchor,0);
assert(bodies.active.has(leaf));
elements=[];autumnSurfaces.discover=true;autumnSurfaces.invalidate();refreshAutumn();
assert.equal(leaf.anchor,0);
assert(bodies.active.has(leaf),'the leaf falls after its control disappears');
autumnSurfaces.stop();
assert.equal(workspaceEvents.size,0,'stopping weather unregisters workspace layout listeners');

// Test real weather construction, native events, rendering, and UI rotations.
const liveDoc={...doc,querySelectorAll:()=>[],createElement:()=>{const c={width:0,height:0,ownerDocument:liveDoc,getBoundingClientRect:()=>area()};let ctx;c.getContext=()=>ctx??=require('./grid-helpers.cjs').drawing().ctx;return c;}};
for(const mode of ['rain','snow','leaves']){
 width=300;height=240;angle=0;
 const native=new SettlingWeather({ownerDocument:liveDoc,appendChild(){}},mode,{count:12,size:mode==='snow'?[2,6]:[8,17],seconds:[5,10]});
 if(mode!=='rain'){assert(native.floor instanceof MaterialWorld);assert(!('columns' in native.floor.grid));}
 let firstDraws=0;const drawFalling=native.drawFalling.bind(native);native.drawFalling=(...args)=>{firstDraws++;drawFalling(...args);};
 native.render(0);assert.equal(firstDraws,0,'fresh weather starts with an empty screen');
 assert(native.particles.every(p=>p.progress===0&&p.airX===undefined&&p.rainX===undefined&&p.startDelay>0));
 native.particles[0].startDelay=0;native.render(.01);const initialY=mode==='rain'?native.particles[0].rainY:native.particles[0].airY;assert(initialY>=0&&initialY<5,'fresh weather enters at the top');
 windowEvents.get('devicemotion')({accelerationIncludingGravity:{x:-9.81,y:0}});
 for(let i=0;i<100;i++){
  now+=32;native.render(.032);
  if(mode==='rain')assert(native.bankBudget.remaining>=0);
  else assert(native.floor.lastStep.tick>0&&native.floor.lastStep.eligibleRemaining>=0);
 }
 assert(native.gravity.x<-.99);
 angle=90;width=240;height=300;
 for(let i=0;i<70;i++){now+=32;native.render(.032);}
 assert(native.gravity.y>.99);assert(!('transitions' in native.floor));native.stop();
}
console.log('Circle/pill one-way faces, underline support, attached-material movement, removed support, native sensors, real render path, and orientation passed');
