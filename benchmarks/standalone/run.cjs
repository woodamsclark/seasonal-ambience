const fs=require("node:fs");
const path=require("node:path");

const names=["sleep","accumulate","fall","impact","scroll","lift","tilt","rapid","sparse"];
const strategies=["direct","comparison","journal"];
const tick=1/60;
function summarize(samples){
    const values=[...samples].sort((a,b)=>a-b);
    const at=q=>values[Math.max(0,Math.ceil(values.length*q)-1)]??0;
    return {mean:samples.reduce((a,b)=>a+b,0)/(samples.length||1),median:at(.5),p95:at(.95),p99:at(.99)};
}
function seedRandom(seed){
    return ()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
}
function setup(make,scene,count,strategy,clock){
    const world=make({capacity:count+100,random:seedRandom(481),clock,changeCapacity:strategy==="journal"?32768:0});
    const width=1200,height=1200,row=height/3-1,columns=width/3;
    const shelf=780;
    const ledge=["scroll","lift"].includes(scene);
    const set=(base,angle=0)=>world.setEnvironment({width,height,gravity:{x:Math.sin(angle),y:Math.cos(angle)},
        platforms:base==null?[]:[{id:2,left:0,width,base,height:1,ledgeOnly:true}]});
    set(ledge?shelf:null);
    const rows=Math.ceil(count/columns);
    for(let i=0;i<count;i++){
        let y=(ledge?shelf/3-1:row)-Math.floor(i/columns);
        if(scene==="fall")y-=Math.floor(height/6);
        if(scene==="impact"&&i>=Math.floor(count/2))y-=rows+5;
        if(scene==="sparse"&&i>=count-10)y-=120;
        const id=world.spawn((i%columns+.5)*3,(y+.5)*3,{kind:i%3?"snow":"mulch"});
        if(scene==="impact"&&i>=Math.floor(count/2))world.grid.particles.get(id).fallSpeed=660;
    }
    if(["sleep","accumulate","scroll","lift","tilt","rapid"].includes(scene)){
        for(let i=0;i<180&&world.grid.active.size;i++)world.step(tick,undefined,0);
    }else if(scene==="sparse"){
        for(const p of world.grid.particles.values())if(p.y>row-100)world.grid.active.delete(p.id);
    }
    function events(frame){
        if(scene==="scroll")set(shelf+21*Math.sin(frame*.37));
        else if(scene==="lift"&&frame===4)set(shelf-24);
        else if(scene==="lift"&&frame===12)set(shelf+15);
        else if(scene==="tilt"&&frame===0)set(null,.73);
        else if(scene==="rapid")set(null,2.3*Math.sin(frame*.45));
        else if(scene==="accumulate")world.spawn((8+(frame*43)%(width-16)),height*.55,{kind:frame%2?"snow":"mulch"});
    }
    return {world,events};
}
function mockContext(){
    const stats={canvases:0};
    function create(){
        const canvas={ownerDocument:{createElement:()=>{stats.canvases++;return create().canvas;}}};
        const ctx=new Proxy({canvas,getTransform:()=>({a:1,b:0})},{get:(o,k)=>o[k]??noop});
        canvas.getContext=()=>ctx;
        return ctx;
    }
    function noop(){}
    return create();
}
function fingerprint(world){
    let hash=2166136261;
    for(const p of world.grid.particles.values()){
        for(const v of [p.id,p.x,p.y,p.phaseX*1e7,p.phaseY*1e7,p.fallSpeed*1e4,p.anchor]){
            hash=Math.imul(hash^(v|0),16777619);
        }
    }
    return hash>>>0;
}
async function benchmark({Simulation,Renderer,counts=[100,500,1000,3000,5000,10000],scenes=names,
    modes=strategies,repeats=1,frames=24,real=false,pace=false,budget=false}){
    const results=[];
    const pause=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    for(let pass=0;pass<repeats;pass++)for(const count of counts)for(const scene of scenes){
        for(const strategy of pass%2?[...modes].reverse():modes){
            const {world,events}=setup(o=>new Simulation(o),scene,count,strategy,()=>performance.now());
            const state=world.getWorldState(),renderer=strategy==="physics"?null:new Renderer({strategy});
            const ctx=!renderer?null:real?Object.assign(document.createElement("canvas"),{width:1200,height:1200}).getContext("2d"):mockContext();
            const environment=[],physics=[],prepare=[],draw=[],total=[];
            let processed=0,eligible=0,settled=null,maxLatency=0;
            const queued=new Map();
            const before=globalThis.process?.memoryUsage?.().heapUsed??performance.memory?.usedJSHeapSize;
            for(let i=0;i<frames;i++){
                if(pace)await pause();
                if(budget)for(const id of world.grid.active)if(!queued.has(id))queued.set(id,[i,world.grid.particles.get(id).lastTime]);
                const a=performance.now();
                events(i);
                const b=performance.now();
                const step=budget?world.stepBudgeted(tick):world.step(tick,undefined,0);
                const c=performance.now();
                renderer?.prepare(state);
                const d=performance.now();
                if(ctx){ctx.clearRect(0,0,state.width,state.height);renderer.draw(ctx,state);}
                const e=performance.now();
                environment.push(b-a);physics.push(c-b);prepare.push(d-c);draw.push(e-d);total.push(e-a);
                processed+=step.processed;
                eligible=Math.max(eligible,step.eligibleRemaining);
                if(settled===null&&!step.awake&&!step.pending)settled=i+1;
                if(budget)for(const [id,[start,time]] of queued){
                    if(world.grid.particles.get(id)?.lastTime!==time||!world.grid.active.has(id)){
                        maxLatency=Math.max(maxLatency,i-start);
                        queued.delete(id);
                    }
                }
            }
            const after=globalThis.process?.memoryUsage?.().heapUsed??performance.memory?.usedJSHeapSize;
            results.push({pass,count,scene,strategy,frames,budget,processed,eligible,settled,maxLatency,
                oldestPending:queued.size?frames-Math.min(...[...queued.values()].map(v=>v[0])):0,
                heapDelta:before===undefined||after===undefined?null:after-before,state:fingerprint(world),
                environment:summarize(environment),physics:summarize(physics),prepare:summarize(prepare),
                draw:summarize(draw),total:summarize(total)});
        }
    }
    return results;
}
function boundaryBenchmark(Simulation, count=5000) {
    const {world}=setup(o=>new Simulation(o),"lift",count,"direct",()=>performance.now());
    const g=world.grid, limit=[0,240,399,265], size=32;
    const buckets=new Map();
    const buildStart=performance.now();
    for(const p of g.boundaryIn(0,0,g.cols-1,g.rows-1)){
        const key=Math.floor(p.x/size)+":"+Math.floor(p.y/size);
        if(!buckets.has(key))buckets.set(key,[]);
        buckets.get(key).push(p);
    }
    const build=performance.now()-buildStart;
    const collect=(indexed)=>{
        if(!indexed)return [...g.boundaryIn(...limit)];
        const [l,t,r,b]=limit, result=[];
        for(let y=Math.floor(t/size);y<=Math.floor(b/size);y++)for(let x=Math.floor(l/size);x<=Math.floor(r/size);x++){
            for(const p of buckets.get(x+":"+y)??[])if(p.x>=l&&p.x<=r&&p.y>=t&&p.y<=b)result.push(p);
        }
        return result;
    };
    const normalized=indexed=>collect(indexed).map(p=>p.id).sort((a,b)=>a-b).join(",");
    if(normalized(true)!==normalized(false))throw Error("Boundary candidate mismatch");
    const samples={scan:[],index:[]};
    for(let i=0;i<240;i++)for(const indexed of i%2?[true,false]:[false,true]){
        const before=performance.now();
        collect(indexed);
        const elapsed=performance.now()-before;
        if(i>=20)samples[indexed?"index":"scan"].push(elapsed);
    }
    return {count,candidates:collect(false).length,build,scan:summarize(samples.scan),index:summarize(samples.index)};
}
function measureDOM(){
    if(typeof document==="undefined")return null;
    const host=document.createElement("div");
    Object.assign(host.style,{position:"fixed",top:"-4000px",left:"0",width:"700px",visibility:"hidden"});
    for(let i=0;i<48;i++){
        const ledge=document.createElement("div");
        Object.assign(ledge.style,{height:"15px",marginBottom:"3px"});
        host.appendChild(ledge);
    }
    document.body.appendChild(host);
    const samples=[];
    try{
        for(let i=0;i<60;i++){
            if(i%2)host.style.width=(700+i)+"px";
            const start=performance.now();
            for(const p of host.children)p.getClientRects();
            samples.push(performance.now()-start);
        }
    }finally{host.remove();}
    return summarize(samples);
}
function bundle(){
    const source=name=>fs.readFileSync(path.join(__dirname,"../../src",name+".js"),"utf8");
    return `(()=>{
        ${["environment-state","material-physics","weather-flight","material-simulation","material-renderer"].map(source).join("\n")}
        const names=${JSON.stringify(names)},strategies=${JSON.stringify(strategies)},tick=1/60;
        ${[summarize,seedRandom,setup,mockContext,fingerprint,benchmark,boundaryBenchmark,measureDOM].map(f=>f.toString()).join("\n")}
        return async options=>({
            runtime:navigator.userAgent,dom:measureDOM(),
            boundary:[500,5000,10000].map(n=>boundaryBenchmark(MaterialSimulation,n)),
            results:await benchmark({...options,Simulation:MaterialSimulation,Renderer:MaterialRenderer})
        });
    })()`;
}
if(require.main===module){
    if(process.argv[2]==="--bundle")fs.writeFileSync(process.argv[3],bundle());
    else {
        const {MaterialSimulation:Simulation}=require("../../engine/simulation.cjs");
        const {MaterialRenderer:Renderer}=require("../../engine/renderer.cjs");
        const {PerformanceObserver}=require("node:perf_hooks");
        const gc=[];
        const observer=new PerformanceObserver(list=>gc.push(...list.getEntries().map(e=>({duration:e.duration,kind:e.detail.kind}))));
        observer.observe({entryTypes:["gc"]});
        const modes=process.argv.includes("--physics")?["physics"]:process.env.MODES?.split(",");
        const counts=process.env.COUNTS?.split(",").map(Number);
        const scenes=process.env.SCENES?.split(",");
        benchmark({Simulation,Renderer,counts,scenes,modes,repeats:Number(process.env.REPEAT??1),
            frames:Number(process.env.FRAMES??24),budget:process.argv.includes("--budget")})
            .then(async results=>{
                await new Promise(resolve=>setImmediate(()=>setImmediate(resolve)));
                observer.disconnect();
                console.log(JSON.stringify({runtime:process.version,gc,boundary:[500,5000,10000].map(n=>boundaryBenchmark(Simulation,n)),results}));
            }).catch(e=>{console.error(e);process.exitCode=1;});
    }
}
