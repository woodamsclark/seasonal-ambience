const {Session}=require("node:inspector");
const {performance}=require("node:perf_hooks");
const {MaterialSimulation}=require("../../engine/simulation.cjs");

function fixture(){
    const engine=new MaterialSimulation({clock:()=>performance.now(),random:()=>.5});
    engine.setEnvironment({width:1200,height:1200});
    for(let i=0;i<5000;i++)engine.spawn((i%400+.5)*3,(180-Math.floor(i/400)+.5)*3,{kind:i%3?"snow":"mulch"});
    return engine;
}
function time(engine){
    let updates=0;
    const start=performance.now();
    for(let n=0;n<28;n++)updates+=engine.step(1/60,undefined,0).processed;
    return {updates,msPerTick:(performance.now()-start)/28};
}
function classify(stack){
    const categories=[
        ["wake",["wakeAt","wakeRegion"]],
        ["occupancy writes",["writeCell"]],
        ["sleeping and support",["refreshFrontier","releaseGrainDependents","setAnchor","joinGrain","settleSnowContact","retryPending"]],
        ["collision queries",["permitted","crossedCells","empty","blocked","localGrain","grainAt","leafAt"]],
        ["scheduling",["add","delete","rebuild","begin","pop","push","take","takeActive","prune"]]
    ];
    for(const token of stack)for(const [kind,methods] of categories)if(methods.includes(token))return kind;
    return "integration, inline collision and other step work";
}
async function sample(){
    const session=new Session();
    session.connect();
    const send=(method,args={})=>new Promise((resolve,reject)=>session.post(method,args,(error,result)=>error?reject(error):resolve(result)));
    try {
        time(fixture());time(fixture());
        const plain=time(fixture()), target=fixture();
        await send("Profiler.enable");
        await send("Profiler.setSamplingInterval",{interval:100});
        await send("HeapProfiler.startSampling",{samplingInterval:8192,includeObjectsCollectedByMajorGC:true,
            includeObjectsCollectedByMinorGC:true});
        await send("Profiler.start");
        const instrumented=time(target);
        const {profile}=await send("Profiler.stop");
        const {profile:heap}=await send("HeapProfiler.stopSampling");
        const nodes=new Map(profile.nodes.map(node=>[node.id,node]));
        const parent=new Map();
        for(const n of profile.nodes)for(const child of n.children??[])parent.set(child,n.id);
        const buckets={};
        profile.samples.forEach((id,i)=>{
            const stack=[];
            for(let current=id;current!==undefined;current=parent.get(current))stack.push(nodes.get(current)?.callFrame.functionName);
            if(!stack.includes("time"))return;
            const category=classify(stack);
            buckets[category]=(buckets[category]??0)+profile.timeDeltas[i]/1000;
        });
        console.log(JSON.stringify({plain,instrumented,buckets,allocationSamples:heap.samples.length,
            sampledAllocationBytes:heap.samples.reduce((a,p)=>a+p.size,0)}));
    }finally{session.disconnect();}
}
sample().catch(e=>{console.error(e);process.exitCode=1;});
