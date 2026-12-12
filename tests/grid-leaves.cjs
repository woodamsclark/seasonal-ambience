const assert=require('node:assert/strict');const {load,drawing,worldMass}=require('./grid-helpers.cjs');const {MaterialWorld,screenGravity}=load();
const make=()=>({size:10,progress:0,angle:0,turn:1,opacity:0.65,color:'#ce702e',vx:0,vy:0});
const step=(w,n)=>{for(let i=0;i<n;i++)w.step(1/60,{remaining:1600,bodies:48});};
const ledge=(w,left,width,base)=>w.updateSurfaces({revision:1,records:new Map([[{},[{left,width,base,height:1,ledgeOnly:true}]]])},null);
const nesting=new MaterialWorld('leaves');nesting.resize(120,90);
const flat=nesting.leaves.add(make(),60,40);
const curled=nesting.leaves.add({...make(),curled:true},90,40);
assert.equal(nesting.contact(90,20,90,60,2.5),null,'a falling leaf contributes no occupied cells');
ledge(nesting,30,80,78);step(nesting,150);
const leafHit=nesting.contact(90,55,90,77,2.5);
assert.equal(leafHit.body,curled,'a supported leaf can catch another leaf');
assert.equal(nesting.contact(100,86,90,86,2.5),null,'sideways motion does not land a leaf');
assert(!nesting.contact(85,52,85,74,2.5)?.body,'outer tips can overlap before the circle makes contact');
assert(flat.anchor && curled.anchor);
const stacked=make();nesting.leaves.add(stacked,leafHit.x,leafHit.y,leafHit.owner,leafHit);step(nesting,60);
nesting.leaves.remove(curled);
assert(nesting.leaves.active.has(stacked),'removing a leaf wakes the leaf it supported');
assert(!nesting.leaves.active.has(flat),'an independent ledge leaf stays asleep');
nesting.updateSurfaces({revision:2,records:new Map()},null);step(nesting,150);assert(!nesting.leaves.items.has(stacked));assert(nesting.grid.particles.size>0,'leaves released to the ground become mulch');

const stepped=new MaterialWorld('leaves');stepped.resize(120,90);
const divider={};
stepped.updateSurfaces({revision:1,records:new Map([[divider,[
 {left:48,width:6,base:60,height:1,ledgeOnly:true},
 {left:54,width:6,base:63,height:1,ledgeOnly:true},
]]])},null);
const upperHit=stepped.contact(52,50,52,65,2.5),inDip=make();
let settlingSweeps=0;
const steppedContact=stepped.grid.contact.bind(stepped.grid);
stepped.grid.contact=(...args)=>{settlingSweeps++;return steppedContact(...args);};
stepped.leaves.add(inDip,upperHit.x,upperHit.y,upperHit.owner,upperHit);
assert.equal(inDip.x,55);
assert(inDip.y>upperHit.y+2.9,'landing selects the lower supported neighbor');
assert.equal(inDip.anchor,stepped.idFor(divider,1),'the leaf follows the support it settled onto');
step(stepped,60);
assert.equal(settlingSweeps,2,'local settling checks each neighboring position once');
assert.equal(stepped.leaves.active.size,0);

const single=new MaterialWorld('leaves');single.resize(120,90);single.setGravity({x:0,y:1});ledge(single,40,40,72);const exposed=make();single.leaves.add(exposed,60,20);
step(single,300);assert(single.leaves.items.has(exposed));assert.equal(exposed.flatten,1);assert.equal(single.grid.particles.size,0);assert.equal(single.leaves.active.size,0,'resting leaf sleeps');
const draw=drawing();single.draw(draw.ctx);const fills=draw.stats.fills;single.draw(draw.ctx);assert.equal(draw.stats.fills,fills,'sleeping leaf image cached');
const slightTilt=new MaterialWorld('leaves');slightTilt.resize(120,90);
slightTilt.setGravity(screenGravity({beta:0,gamma:5}));
ledge(slightTilt,30,80,72);
const tiltedLeaf=slightTilt.leaves.add(make(),60,20);
step(slightTilt,300);
assert(tiltedLeaf.anchor,'leaves still settle onto a ledge at a slight tilt');
assert.equal(slightTilt.leaves.active.size,0);
// A narrow stack makes burial/load behavior deterministic and inspectable.
const pile=new MaterialWorld('leaves');pile.decay=()=>{};pile.resize(12,240);pile.setGravity({x:0,y:1});ledge(pile,0,12,228);const leaves=[];
for(let i=0;i<8;i++){const p=make();pile.leaves.add(p,6,225.4-i*6.4);leaves.push(p);}
const before=worldMass(pile),bottom=leaves[0];
step(pile,48);assert(bottom.flatten<1||!pile.leaves.items.has(bottom),'load compresses the buried leaf');
step(pile,900);assert(pile.grid.particles.size>0,'buried leaves become real grid material');assert(!pile.leaves.items.has(bottom));
assert(Math.abs(worldMass(pile)-before)<1e-8,'crumbling conserves mass');
const gridCount=pile.grid.particles.size;pile.setGravity({x:0,y:-1});step(pile,600);assert(Math.abs(worldMass(pile)-before)<1e-8,'inverting gravity preserves leaves and mulch');assert(pile.grid.particles.size>=gridCount);
// Mulch is placed in the vacated leaf footprint, not teleported to the floor.
const floating=new MaterialWorld('leaves');floating.resize(120,180);floating.setGravity({x:0,y:1});const p=make();floating.leaves.add(p,60,60);floating.leaves.crumble(p);
assert(floating.grid.particles.size>0);assert([...floating.grid.particles.values()].every(q=>q.y*3<90));
assert(Math.abs(worldMass(floating)-p.mass)<1e-8);
floating.wipe(60,60-floating.height,20);assert.equal(worldMass(floating),0,'wiping removes material in its actual location');
// A changed supporting cell wakes nearby cached leaves.
const supported=new MaterialWorld('leaves');supported.resize(90,90);supported.setGravity({x:0,y:1});
supported.decay=()=>{};
ledge(supported,25,40,78);
for(let x=10;x<20;x++)supported.grid.add(x*3+1.5,70.5,{mass:0.2});
step(supported,30);
const q=make();supported.leaves.add(q,45,55);step(supported,200);const oldY=q.y;supported.leaves.sleep(q);
assert(q.support?.particle,'fixture rests on settled mulch before the wipe');
supported.grid.wipe(45,75,20);supported.step(1/60,{remaining:1600,bodies:48});step(supported,150);assert(q.y>oldY+1,'leaf follows removed grid support');
console.log('Leaf identity, sleeping cache, load compression, 2D mulch conversion, conserved mass, inverted gravity, local wiping, and support waking passed');
// Crumbling and cached drawing retain the original red/gold/orange colors.
const colored=new MaterialWorld('leaves');colored.resize(120,120);
const palette=['#b7462d','#d4a13b','#ce702e'];
for(let i=0;i<palette.length;i++){const leaf={...make(),color:palette[i]};colored.leaves.add(leaf,20+i*35,50);colored.leaves.crumble(leaf);}
assert.deepEqual(new Set([...colored.grid.particles.values()].map(p=>p.color)),new Set(palette));
const paint=drawing(),colors=new Set(),create=paint.doc.createElement;
paint.doc.createElement=()=>{const canvas=create();const ctx=canvas.getContext('2d');ctx.fill=()=>colors.add(ctx.fillStyle);return canvas;};
colored.draw(paint.ctx);const expected=new Set([...colored.grid.particles.values()].map(p=>colored.grid.grainColor(p)));assert.deepEqual(colors,expected);
const oldFills=colors.size;colored.draw(paint.ctx);assert.equal(colors.size,oldFills);
console.log('Original leaf colors survive crumbling and colored mulch cache drawing passed');
