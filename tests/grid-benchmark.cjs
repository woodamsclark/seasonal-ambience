const assert=require('node:assert/strict');const {performance}=require('node:perf_hooks');const {load,mass,settle,drawing}=require('./grid-helpers.cjs');const {MaterialGrid}=load();
const grid=new MaterialGrid('snow');grid.resize(400,800);
for(let y=130;y<grid.rows;y++)for(let x=0;x<grid.cols;x++)grid.add((x+.5)*3,(y+.5)*3,{mass:1});
const packets=grid.particles.size;settle(grid,100,1600);assert.equal(grid.active.size,0);
let idleChecks=0;
for(let i=0;i<120;i++){grid.setGravity({x:Math.sin(Math.sin(i)*Math.PI/180),y:Math.cos(Math.sin(i)*Math.PI/180)});const budget={remaining:1600};grid.step(1/32,budget);idleChecks+=1600-budget.remaining;}
assert.equal(idleChecks,0,'a dense settled bank performs no grain updates during hand tremor');
const draw=drawing();grid.draw(draw.ctx);const fills=draw.stats.fills;grid.draw(draw.ctx);assert.equal(draw.stats.fills,fills);
grid.setGravity({x:-1,y:0});const times=[];let maxWork=0;
for(let i=0;i<240;i++){const budget={remaining:1600},start=performance.now();grid.step(1/32,budget);times.push(performance.now()-start);maxWork=Math.max(maxWork,1600-budget.remaining);assert(budget.remaining>=0);}
assert.equal(mass(grid),packets);assert(maxWork<=1600);times.sort((a,b)=>a-b);
console.log(JSON.stringify({scenario:'400×800 CSS pixels, dense snow bank, desktop Node simulation only',packets,idleGrainUpdates:idleChecks,maxUpdatesPerFrame:maxWork,medianMs:+times[Math.floor(times.length*.5)].toFixed(3),p95Ms:+times[Math.floor(times.length*.95)].toFixed(3),maxMs:+times.at(-1).toFixed(3),remainingActive:grid.active.size}));
