const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');const records=[];
const document={createDocumentFragment(){return {append(){}};},createElement(tag){return {tag,ownerDocument:document,children:[],
 appendChild(child){this.children.push(child);},replaceChildren(){this.children.length=0;}
};}};
class Setting{constructor(parent){this.record={parent};records.push(this.record);}setName(name){this.record.name=name;return this;}setDesc(){return this;}addDropdown(fn){const record=this.record;const dropdown={options:{},addOption(k,v){this.options[k]=v;return this;},setValue(value){this.value=value;return this;},setDisabled(){return this;},onChange(handler){this.handler=handler;return this;}};record.dropdown=dropdown;fn(dropdown);return this;}
 addToggle(fn){
  const toggle={
   setValue(value){this.value=value;return this;},
   setDisabled(){return this;},
   onChange(handler){this.handler=handler;return this;}
  };
  this.record.toggle=toggle;fn(toggle);return this;
 }
}
const env={require:()=>({Plugin:class{},PluginSettingTab:class{},Setting}),module:{}};vm.createContext(env);vm.runInContext(fs.readFileSync('main.js','utf8')+';this.api={accumulationLevel,accumulationLimit,MaterialWorld,WaterPool,PollenFilm,AmbienceSettings};',env);
const {accumulationLevel,accumulationLimit,MaterialWorld,WaterPool,PollenFilm,AmbienceSettings}=env.api;
for(const [value,level,limit]of [[undefined,'some',1000],[true,'some',1000],[false,'none',0],['none','none',0],['little','little',500],['some','some',1000],['lot','lot',5000],['bad','some',1000]]){assert.equal(accumulationLevel(value),level);assert.equal(accumulationLimit(value),limit);}
for(const [level,limit]of [['none',0],['little',500],['some',1000],['lot',5000]]){
 const w=new MaterialWorld('snow',limit);w.resize(300,900);for(let i=0;i<limit+30;i++)w.grid.add((i%100+.5)*3,(Math.floor(i/100)+.5)*3);assert.equal(w.accumulationUsed,limit?limit+30:0);
 const pool=new WaterPool();pool.capacity=limit;for(let i=0;i<limit*16+20;i++)pool.land(50,100);assert(pool.volume*pool.cell<=limit*9+1e-7);
}
const filmValues=[];for(const scale of [.5,1,5]){const film=Object.assign(Object.create(PollenFilm.prototype),{time:0,accumulationScale:scale,coverage:new Float32Array([0])});film.advance(1000000);filmValues.push(film.coverage[0]);}assert(filmValues[0]<filmValues[1]&&filmValues[1]<filmValues[2]);
(async()=>{
 const plugin=new env.module.exports();
 let saved,rendered=0;
 plugin.saveData=async data=>{saved=data;};
 plugin.loadData=async()=>({mode:'pollen',summerLighting:'solar',summerLocation:{latitude:0,longitude:0},accumulation:{snow:false,leaves:true,rain:'little',pollen:'lot'}});
 plugin.addSettingTab=()=>{};plugin.registerDomEvent=()=>{};plugin.app={workspace:{containerEl:{ownerDocument:{}},onLayoutReady(){}}};
 await plugin.onload();
 assert.equal(plugin.mode,'summer');assert.equal(saved.mode,'summer');
 assert(!('summerLocation' in saved));assert(!('summerLighting' in saved));
 assert.equal(plugin.summerSunshine,true);assert.equal(plugin.summerPollen,true);
 assert.equal(plugin.accumulation.snow,'none');assert.equal(plugin.accumulation.leaves,'some');assert.equal(plugin.accumulation.rain,'little');assert.equal(plugin.accumulation.pollen,'lot');assert.equal(plugin.accumulation.summer,'some');
 plugin.renderEffect=()=>{rendered++;};const tab=new AmbienceSettings(plugin.app,plugin);tab.containerEl=document.createElement("div");tab.display();
 const control=records.find(r=>r.name==='pollen accumulation').dropdown;assert.equal(Object.keys(control.options).join(','),'none,little,some,lot');assert.equal(control.value,'lot');await control.handler('little');assert.equal(saved.accumulation.pollen,'little');assert.equal(saved.accumulation.snow,'none');assert.equal(rendered,1);
 const display = () => {
  records.length = 0;
  tab.display();
  return Object.fromEntries(records.map(record => [record.name, record]));
 };
 let controls = display();
 assert.equal(controls.season.dropdown.options.pollen, undefined);
 assert.equal(controls.season.dropdown.options.rain, "spring");
 const [header, global, profile] = tab.containerEl.children;
 assert.equal(header.tag,"header");
 assert.equal(header.children[0].href,"https://ko-fi.com/Q5B526RC8J");
 assert.equal(header.children[0].textContent,"support me on ko-fi!");
 assert.equal(global.children[0].textContent,"global settings");
 assert.equal(profile.children[0].textContent,"summer profile");
 assert.equal(controls.season.parent,global);
 assert.equal(controls["frame rate"].parent,global);
 assert.equal(controls.sunshine.parent,profile);
 assert.equal(controls["greenery ground cover"].parent,profile);
 assert.equal(controls["greenery ground cover"].toggle.value,true);
 assert.equal(controls["pollen accumulation"].parent,profile);
 assert.deepEqual(controls["ground cover accumulation"].dropdown.options,{
  none:"none",little:"a little",some:"some",lot:"a lot"
 });
 const rate = controls["frame rate"].dropdown;
 assert.deepEqual(rate.options, { 15: "retro", 30: "efficient", 60: "standard" });
 assert.equal(rate.value, "60");
 await rate.handler("30");
 assert.equal(saved.frameRate, 30);
 assert.equal(plugin.frameRate, 30);
 assert.equal(controls["ground cover accumulation"].dropdown.value, "some");
 await controls["ground cover accumulation"].dropdown.handler("lot");
 assert.equal(saved.accumulation.summer, "lot");
 assert.equal(saved.accumulation.pollen, "little");
 const settingsPane = { scrollTop: 180 };
 const settingsContainer = tab.containerEl;
 settingsContainer.parentElement = settingsPane;
 settingsContainer.scrollTop = 90;
 const replaceChildren = settingsContainer.replaceChildren.bind(settingsContainer);
 settingsContainer.replaceChildren = () => {
  replaceChildren();
  settingsContainer.scrollTop = 0;
  settingsPane.scrollTop = 0;
 };
 await controls["greenery ground cover"].toggle.handler(false);
 assert.equal(settingsContainer.scrollTop, 90);
 assert.equal(settingsPane.scrollTop, 180);
 controls = display();
 assert.equal(saved.summerGroundCover, false);
 assert.equal(controls["ground cover accumulation"], undefined);
 await Promise.all([controls.sunshine.toggle.handler(false), controls.pollen.toggle.handler(false)]);
 controls = display();
 assert.equal(controls["pollen accumulation"], undefined);
 assert.equal(controls.sunshine.toggle.value, false);
 assert.equal(controls.pollen.toggle.value, false);
 await controls.pollen.toggle.handler(true);
 controls = display();
 assert.equal(controls.gravity, undefined);
 assert.equal(controls["scroll-influenced weather"].toggle.value, true);
 await controls["scroll-influenced weather"].toggle.handler(false);
 await controls.season.dropdown.handler("snow");
 assert.equal(settingsPane.scrollTop, 180);
 controls = display();
 assert.equal(controls["motion status"], undefined);
 assert.equal(controls.gravity.toggle.value, true);
 assert.equal(controls.gravity.parent.children[0].textContent,"winter profile");
 assert.equal(controls["scroll-influenced weather"].toggle.value, true);
 await Promise.all([
  controls.gravity.toggle.handler(false),
  controls["scroll-influenced weather"].toggle.handler(false)
 ]);
 await controls.season.dropdown.handler("rain");
 controls = display();
 assert.equal(controls.gravity.toggle.value, true);
 assert.equal(controls["scroll-influenced weather"].toggle.value, true);
 plugin.loadData = async () => saved;
 await plugin.onload();
 await controls.season.dropdown.handler("snow");
 controls = display();
 assert.equal(controls.gravity.toggle.value, false);
 assert.equal(controls["scroll-influenced weather"].toggle.value, false);
 await controls.season.dropdown.handler("summer");
 controls = display();
 assert.equal(controls["scroll-influenced weather"].toggle.value, false);
 assert.equal(controls.sunshine.toggle.value, false);
 assert.equal(controls.pollen.toggle.value, true);
 assert.equal(controls["frame rate"].dropdown.value, "30");
 assert.equal(controls["greenery ground cover"].toggle.value, false);
 assert.equal(controls["ground cover accumulation"], undefined);
 await controls["greenery ground cover"].toggle.handler(true);
 controls = display();
 assert.equal(saved.summerGroundCover, true);
 assert.equal(controls["ground cover accumulation"].dropdown.value, "lot");
 plugin.loadData = async () => ({ ...saved, frameRate: 10 });
 await plugin.onload();
 assert.equal(display()["frame rate"].dropdown.value, "15");
 console.log('Four accumulation levels, boolean migration, saved per-effect amounts snow and water bounds, pollen coverage and settings interaction passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
