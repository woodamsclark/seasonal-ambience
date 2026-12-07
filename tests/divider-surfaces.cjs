const assert=require('node:assert/strict');const {load,settle}=require('./grid-helpers.cjs');const {MaterialWorld,ClickableSurfaces,SettlingWeather}=load();
let candidates=[],selector='';const body={contains:()=>true};
const defaults={visibility:'visible',display:'block',pointerEvents:'none',opacity:'1',overflowX:'visible',overflowY:'visible',borderBottomWidth:'0',borderBottomStyle:'none'};
const observer=class{observe(){}disconnect(){}};
const win={MutationObserver:observer,ResizeObserver:observer,addEventListener(){},removeEventListener(){},getComputedStyle:(e,pseudo)=>pseudo?{top:'50%'}:{...defaults,...e.css}};
const doc={body,defaultView:win,addEventListener(){},removeEventListener(){},querySelectorAll:s=>{selector=s;return candidates;},elementFromPoint:()=>body};
function rule(tag,top,height,source=false){return{tagName:tag,isConnected:true,parentElement:body,classList:{contains:name=>source&&name==='HyperMD-hr'},getAttribute:()=>null,closest:()=>null,contains:()=>false,getClientRects(){return[{left:20,top,width:120,height,right:140,bottom:top+height}];}};}
const hr=rule('HR',60,0),editor=rule('DIV',105,30,true);candidates=[hr,editor];
const area={left:0,top:0,width:180,height:210,right:180,bottom:210};
for(const mode of ['snow','leaves']){
 const weather={doc,window:win,mode,released:[],releaseRunoff(){}};weather.floor=new MaterialWorld(mode);weather.floor.resize(area.width,area.height);weather.floor.setGravity({x:0,y:1});
 const manager=new ClickableSurfaces(weather);manager.refresh(area);assert(selector.includes('hr, .HyperMD-hr'));
 assert.equal(manager.records.get(hr)[0].base,60,'zero-height rendered rule still contributes a ledge');assert.equal(manager.records.get(editor)[0].base,120,'editor divider uses the displayed middle rule');
 weather.floor.updateSurfaces(manager,null);const grid=weather.floor.grid;
 const p=grid.add(61.5,20);settle(grid);assert(p.anchor>0);assert.equal(p.y,19,'powder collects on the actual divider row');
 const hit=manager.hit(60,30,60,90,1);assert(hit);assert.equal(hit.surface,manager.records.get(hr)[0]);
 const piece=mode==='leaves'?{size:10,color:'#ce702e',vx:0,vy:0}:{size:4};manager.land(hit,piece);
 if(mode==='leaves'){
  assert.equal(weather.floor.leaves.items.size,0);
  assert.equal(grid.particles.size,3);
  const air={size:10,color:"#d4a13b",duration:1,drift:0,progress:.2,airX:115,airY:48};
  weather.clickables={hit(){assert.fail('Autumn already has the divider in the grid');}};
  assert(SettlingWeather.prototype.renderSolidParticle.call(weather,{},air,.07,180,210,{x:0,y:0},null,false),'a swept leaf lands on the thin divider');
  const freshMulch=[...grid.particles.values()].filter(grain=>grain.color===air.color);
  assert.equal(freshMulch.length,2);
  assert(freshMulch.every(grain=>grain.anchor===weather.floor.idFor(hr,0)));
 }else assert(grid.particles.size>1);
 candidates=[editor];manager.discover=true;manager.invalidate();manager.refresh(area);weather.floor.updateSurfaces(manager,null);settle(grid);assert(p.y>19,'removing a divider releases its material');
 manager.stop();candidates=[hr,editor];
}
const rain={doc,window:win,mode:'rain',floor:{},released:[],releaseRunoff(){}};const manager=new ClickableSurfaces(rain);manager.refresh(area);const hit=manager.hit(60,30,60,90,1);manager.land(hit,{size:12});assert.equal(hit.surface.runoff.length,1,'water can land and run off divider edges');
// The broad phase must stay conservative at a rounded shoulder and
// preserve the hit when the swept segment crosses an x-bucket boundary.
const shoulder={left:54,width:20,base:70,shape:{width:20,inset:0,tl:[8,10],tr:[8,10]}};
manager.buckets=new Map([[0,new Set([shoulder])],[1,new Set([shoulder])]]);
assert.equal(manager.hit(55,72,67,79,1)?.surface,shoulder);
assert.equal(manager.hit(55,81,67,85,1),null,'an already downstream drop passes through');
assert.equal(manager.hit(54.2,70,54.2,82,1)?.surface,shoulder,'a drop can land below the top of a rounded shoulder');
manager.stop();
console.log('Rendered and editor dividers, zero-height and pointer-transparent rules, snow/mulch/leaf collection, removal wakes and rain runoff passed');
