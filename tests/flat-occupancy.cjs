const assert=require("node:assert/strict");
const {load,drawing,mass}=require("./grid-helpers.cjs");
const {MaterialWorld}=load();
const w=new MaterialWorld("snow");
w.resize(300,240);
w.decay=()=>{};
const {grid:g}=w, shelf={}, independent={};
function ledges(revision,base) {
    w.updateSurfaces({revision,records:new Map([
        [shelf,[{left:15,width:144,base,height:1,ledgeOnly:true}]],
        [independent,[{left:180,width:99,base:120,height:1,ledgeOnly:true}]]
    ])},null);
}
function settle(frames=180) {
    for(let n=0;n<frames;n++) w.step(1/60,{remaining:10000,deadline:Infinity});
}
function checkCells() {
    const occupied=new Set();
    for(const grain of g.particles.values()) {
        if(g.pending.has(grain.id))continue;
        const i=g.index(grain.x,grain.y);
        assert(i>=0&&!occupied.has(i));
        assert.equal(g.cells[i],grain.id);
        assert.equal(g.materialCodes[i],grain.kind==="snow"?1:2);
        occupied.add(i);
    }
    assert.equal(g.materialCodes.filter(Boolean).length,occupied.size);
}
ledges(1,120.4);
const bank=[];
for(let y=38;y<=40;y++) for(let x=15;x<=34;x++) {
    bank.push(g.add((x+.5)*3,(y+.5)*3,{kind:(x+y)%2?"snow":"mulch"}));
}
const untouched=g.add(199.5,118.5);
settle();
assert(g.flat&&g.materialCodes.BYTES_PER_ELEMENT===1);
assert.equal(w.platforms.groups.size,0,"production powder stays in the flat cells");
assert.equal(g.active.size,0);
checkCells();
const originalY=Math.max(...bank.map(p=>p.y));
assert.equal(originalY,40);
assert.equal(untouched.y,39);

const {ctx}=drawing();
const heights=[], drawGrain=g.drawGrain;
g.drawGrain=function (ctx,x,y,left,top,mask,kind,height,...rest) {
    if(y===40)heights.push(height);
    return drawGrain.call(this,ctx,x,y,left,top,mask,kind,height,...rest);
};
w.draw(ctx);
assert(heights.length&&heights.every(h=>Math.abs(h-.4)<1e-9),"base geometry meets the fractional ledge");
g.drawGrain=drawGrain;
ledges(2,119.8);
settle();
assert.equal(Math.max(...bank.map(p=>p.y)),39,"a rising fractional face lifts the powder out of its new row");
assert(!g.active.has(untouched.id));
checkCells();

ledges(3,150);
assert(g.active.size>0,"a dropping face wakes the local roots");
assert(!g.active.has(untouched.id),"an independent sleeping pile stays asleep");
settle();
assert.equal(Math.max(...bank.map(p=>p.y)),49,"the bank resettles on the lowered face");
assert.equal(untouched.y,39);
assert.equal(mass(g),61);
checkCells();

const chosen=bank.find(p=>p.y===49);
const index=g.index(chosen.x,chosen.y);
g.remove(chosen);
assert.equal(g.cells[index],0);
assert.equal(g.materialCodes[index],0);
w.setGravity({x:1,y:0});
settle();
checkCells();
assert.equal(mass(g),60);
console.log("Flat material encoding, fractional rises, local wake-up, mixed-bank settling, removals, and tilt passed");
