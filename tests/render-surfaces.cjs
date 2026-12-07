const assert=require('node:assert/strict');const {load,mass}=require('./grid-helpers.cjs');const {MaterialWorld,ClickableSurfaces}=load();
const css={visibility:'visible',display:'block',pointerEvents:'auto',opacity:'1',overflowX:'visible',overflowY:'visible'};
const body={};let hit;
function element(tagName,role=null,box={left:0,top:0,right:120,bottom:180,width:120,height:180}){return{tagName,isConnected:true,parentElement:body,getAttribute:k=>k==='role'?role:k==='tabindex'?'0':null,getClientRects:()=>[box],closest:()=>null,contains:()=>false,matches:()=>false};}
const doc={body,elementFromPoint:()=>hit};const manager=Object.assign(Object.create(ClickableSurfaces.prototype),{doc,window:{getComputedStyle:()=>css}});
const area={left:0,top:0,right:120,bottom:180};
for(const stage of [element('CANVAS','application'),element('CANVAS'),element('IFRAME'),element('DIV','application')]){
 hit=stage;const world=new MaterialWorld('snow');world.resize(120,180);
 for(let i=0;i<100;i++)world.grid.add((i%40+.5)*3,(59-Math.floor(i/40)+.5)*3,{mass:1});
 const ids=[...world.grid.particles.keys()],surfaces=manager.fragments(stage,area);
 assert.equal(surfaces.length,0,'a focusable workspace is not a solid collision surface');
 world.updateSurfaces({revision:1,records:new Map([[stage,surfaces]])},null);
 assert.equal(world.grid.pending.size,0,'opening a drawing workspace does not hide accumulated snow');
 assert.equal(mass(world.grid),100);assert.deepEqual([...world.grid.particles.keys()],ids);
}
const button=element('BUTTON','button',{left:30,top:30,right:90,bottom:48,width:60,height:18});hit=button;
assert.equal(manager.fragments(button,area).length,1,'real controls still collide');
console.log('Graph+ focusable canvas, embedded/application workspace exclusion, visible existing snow, conserved mass and real button collisions passed');
