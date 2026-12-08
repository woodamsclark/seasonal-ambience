const assert=require("node:assert/strict");
const {MaterialSimulation}=require("../engine/simulation.cjs");

const world=new MaterialSimulation({random:()=>.99});
const width=240,height=181,owner=2;
const divider=base=>({id:owner,left:15,width:180,base,height:1,ledgeOnly:true,clipTop:0,clipBottom:height});
world.setEnvironment({width,height,offscreen:[divider(185)]});
for(let x=12;x<35;x++)world.spawn((x+.5)*3,166);
for(let i=0;i<80&&world.grid.active.size;i++)world.step(1/60,undefined,0);
assert.equal(world.grid.active.size,0);
const bank=[...world.grid.particles.values()];
assert.equal(bank.length,23);
assert(bank.every(p=>p.y===60));
assert(60*3<height && (60+.5)*3>height,"The floor cell intersects the viewport, but its center is clipped");

world.setEnvironment({width,height,platforms:[divider(168)]});
const p=world.platforms.records.get(owner);
assert.equal(p.base,168,"The engine receives the visible divider");
assert.equal(world.platforms.motions.get(owner)?.old.base,185,"The engine detects upward motion from below");
const face=world.platforms.verticalFaceRow(p,15);
assert.equal(world.getWorldState().faces[face*world.grid.cols+15],owner,"The divider is registered in actual occupancy");
world.platforms.clearMotion();
const fresh=world.contact(150,150,150,175,.5,true);
assert.equal(fresh?.owner,owner,"New falling snow catches after scrolling stops");

assert(bank.every(p=>p.y<face),"A rising divider must lift snow in the partially visible floor row");
for(let i=0;i<20;i++)world.step(1/60,undefined,0);
assert(bank.every(p=>p.y<face),"The lifted snow remains above the divider after scrolling stops");
assert.equal(world.grid.particles.size,23);
const newFlake={airX:150,airY:150,progress:.5,duration:1,drift:0,size:1};
let landed=false;
for(let i=0;i<30&&!landed;i++)landed=world.advanceAirborne(newFlake,1/60);
assert(landed,"Subsequent snowfall lands without a moving-platform sweep");
const latest=[...world.grid.particles.values()].at(-1);
assert.equal(latest.anchor,owner);
assert.equal(latest.y,face-1);
console.log("A rising divider lifts the partial bottom row; static landings still catch");
