const {readFileSync}=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const context={require:()=>({Plugin:class{},PluginSettingTab:class{}}),module:{}};vm.createContext(context);vm.runInContext(readFileSync('main.js','utf8'),context);
// Desktop reserves the drag area even when macOS hides the separate titlebar.
let overlay, observed=0, disconnected=0;
const doc={body:{classList:{contains:()=>false},appendChild:el=>overlay=el},querySelector:()=>({getBoundingClientRect:()=>({bottom:0})}),
    createElement:()=>({style:{},setAttribute:()=>{},remove:()=>{}}),
    defaultView:{ResizeObserver:class {observe(){observed++} disconnect(){disconnected++}}}};
context.window={clearInterval:()=>{}};
const plugin=new context.module.exports();
Object.assign(plugin,{ready:true,mode:'summer',app:{workspace:{containerEl:{ownerDocument:doc}}},configureSummer:()=>{}});
plugin.renderEffect(); assert.equal(overlay.style.top,'40px'); assert.equal(observed,1);
const original=overlay;
plugin.renderEffect(); assert.equal(overlay,original,'live settings keep the overlay');assert.equal(observed,1);
plugin.onunload();assert.equal(disconnected,1,'unloading cleans up the shared titlebar observer');
console.log('render identity and desktop drag-area checks passed');
