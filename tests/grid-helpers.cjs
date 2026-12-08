const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
function load(){
 const platform={isIosApp:true};const env={performance:require('node:perf_hooks').performance,require:()=>({Plugin:class{},PluginSettingTab:class{},Platform:platform}),module:{}};vm.createContext(env);
 vm.runInContext(fs.readFileSync('main.js','utf8')+';this.api={MaterialGrid,LeafBodies,MaterialWorld,MaterialSimulation,WaterPool,GravityGate,ClickableSurfaces,SettlingWeather,DriftingField,PollenAir,PollenFilm,effects,pollenEffect,screenGravity,screenFrameRotation,curvedTop,curvedBottom,roundedShape};',env);
 return {...env.api,platform};
}
function context(canvas={height:600,ownerDocument:null},stats={fills:0,blits:0}){
 let matrix={a:1,b:0,c:0,d:1};const stack=[];
 const methods={canvas,getTransform:()=>matrix,save:()=>stack.push({...matrix}),restore:()=>{matrix=stack.pop()??matrix},transform:(a,b,c,d)=>{const m=matrix;matrix={a:m.a*a+m.c*b,b:m.b*a+m.d*b,c:m.a*c+m.c*d,d:m.b*c+m.d*d}},scale:(a,b)=>methods.transform(a,0,0,b),rotate:a=>methods.transform(Math.cos(a),Math.sin(a),-Math.sin(a),Math.cos(a)),setTransform:(a,b,c,d)=>{matrix={a,b,c,d}},fill:()=>stats.fills++,drawImage:()=>stats.blits++};
 return new Proxy(methods,{get:(o,k)=>o[k]??((...args)=>{for(const n of args)if(typeof n==='number')assert(Number.isFinite(n),`invalid ${String(k)} coordinate`)}),set:(o,k,v)=>(o[k]=v,true)});
}
function drawing(){const stats={fills:0,blits:0,canvases:0};const doc={createElement:()=>{stats.canvases++;const canvas={height:0,width:0,ownerDocument:doc};let ctx;canvas.getContext=()=>ctx??=context(canvas,stats);return canvas;}};const canvas={height:600,width:600,ownerDocument:doc};return{stats,ctx:context(canvas,stats),doc};}
function mass(grid){let value=0;for(const p of grid.particles.values())value+=p.mass;return value;}
function settle(grid,limit=1000,budget=1600){let steps=0;while((grid.active.size||grid.pending.size)&&steps<limit){grid.step(1/32,{remaining:budget});steps++;}return steps;}
function worldMass(world){return mass(world.grid)+[...(world.leaves?.items??[])].reduce((n,p)=>n+p.mass,0);}
module.exports={load,drawing,mass,settle,worldMass};
