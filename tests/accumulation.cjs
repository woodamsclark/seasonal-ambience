const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const env={require:()=>({Plugin:class{},PluginSettingTab:class{}}),module:{}};vm.createContext(env);vm.runInContext(fs.readFileSync('main.js','utf8')+';this.api={MaterialWorld,WaterPool,ClickableSurfaces,SettlingWeather,DriftingField,pollenEffect};',env);
const {MaterialWorld,WaterPool,ClickableSurfaces,SettlingWeather,DriftingField,pollenEffect}=env.api;
for(const mode of ['snow','leaves']){
 const world=new MaterialWorld(mode);world.resize(120,120);world.accumulate=false;
 world.landAt({x:60,y:110},{size:10,color:'#d4a13b'});assert.equal(world.grid.particles.size,0);assert.equal(world.leaves?.items.size??0,0);
 world.accumulate=true;world.landAt({x:60,y:110},{size:10,color:'#d4a13b'});assert(world.grid.particles.size||world.leaves.items.size);
}
const pool=new WaterPool();pool.accumulate=false;pool.land();assert.equal(pool.volume,0);assert.equal(pool.deposits.length,0);pool.accumulate=true;pool.land();assert(pool.volume>0);
const control=Object.assign(Object.create(ClickableSurfaces.prototype),{weather:{accumulate:false}});control.land({},{});
const weather=Object.assign(Object.create(SettlingWeather.prototype),{accumulate:false,runoff:[]});weather.landOnNav(20,{});assert.equal(weather.runoff.length,0);
// Disabling pollen buildup must retain all depth layers and the air/scroll system.
const node=()=>({dataset:{},classList:{remove(){}},style:{setProperty(){},removeProperty(){}},appendChild(){},remove(){}});
const doc={createElement:node,addEventListener(){},removeEventListener(){}};
doc.defaultView={requestAnimationFrame:()=>1,cancelAnimationFrame(){},clearTimeout(){},matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}}),ResizeObserver:class{observe(){}disconnect(){}}};
const field=new DriftingField({...node(),ownerDocument:doc},{on:()=>1,offref(){}},pollenEffect,false);
assert(!field.film);assert(field.isPollen);assert(field.sceneCamera);assert.equal(field.layers.length,3);field.stop();
(async()=>{const plugin=new env.module.exports();Object.assign(plugin,{mode:'snow',accumulation:{rain:false,snow:true,leaves:false,pollen:false},summerSunshine:false,summerPollen:true});let saved;plugin.saveData=async data=>{saved=data;};await plugin.savePreferences({mode:'summer'});assert.equal(saved.accumulation,plugin.accumulation);assert.equal(saved.summerSunshine,false);assert.equal(saved.summerPollen,true);console.log('Independent accumulation persistence, snow/leaves/water landing gates, control runoff, and pollen air without film passed');})();
