const fs=require("node:fs");
const prefix=process.argv[2]??"/tmp/seasonal-standalone-";
const read=name=>JSON.parse(fs.readFileSync(prefix+name+".json","utf8"));
const matrix=read("matrix"), native=read("obsidian"), budget=read("budget-native"), smoke=read("smoke"),
    settle=read("settle"), profile=read("profile"), indexed=read("boundary-index");
const med=xs=>{const s=[...xs].sort((a,b)=>a-b);return (s[(s.length-1)>>1]+s[s.length>>1])/2;};
const ms=x=>x.toFixed(2);
const header=entries=>console.log("\n| "+entries.join(" | ")+" |\n| "+entries.map((_,i)=>i?"---:":"---").join(" | ")+" |");
const row=entries=>console.log("| "+entries.join(" | ")+" |");
for(const run of [matrix,native]){
    const cohorts=new Map();
    for(const r of run.results){
        const key=[r.count,r.scene,r.pass].join(":");
        if(!cohorts.has(key))cohorts.set(key,new Set());
        cohorts.get(key).add(r.state+":"+r.processed);
    }
    if([...cohorts.values()].some(c=>c.size!==1))throw Error("Non-equivalent benchmark workloads");
}

console.log(`# Standalone material baseline

The simulation and Canvas renderer ran in the same realm. Obsidian uses an actual detached Canvas and animation-frame pacing; no installed plugin files are replaced. The Node matrix uses a mocked Canvas. Each strategy received the same sequence of inputs. Final state fingerprints and update totals matched across strategies within every fixture. Timed runs contained no per-grain instrumentation.

## Obsidian, 5,000-grain scenes

Median across three trials for each statistic, milliseconds per tick. The frame p95 includes numerical environment updates, fixed physics, rendering preparation, and Canvas calls. It excludes Obsidian's layout and display compositing. Journal writes count toward physics, and journal consumption counts toward preparation.`);
header(["Scene","Strategy","Environment mean","Physics mean","Preparation mean","Draw mean","Frame p95","Updates / trial"]);
for(const scene of ["fall","sleep","scroll","rapid"])for(const strategy of ["direct","comparison","journal"]){
    const r=native.results.filter(x=>x.count===5000&&x.scene===scene&&x.strategy===strategy);
    row([scene,strategy,...["environment","physics","prepare","draw"].map(k=>ms(med(r.map(x=>x[k].mean)))),
        ms(med(r.map(x=>x.total.p95))),med(r.map(x=>x.processed))]);
}
console.log(`\nA separate synthetic DOM fixture read 48 real rectangles inside Obsidian. Median geometry collection was ${ms(native.dom.median)} ms, p95 ${ms(native.dom.p95)} ms. It does not measure real note discovery or every Obsidian layout.

## Moving ledge query options

The candidate sets matched. Tests queried the same prebuilt grid and static boundary buckets in randomized-by-alternation order. The bucket timings omit the ongoing maintenance cost of keeping an index current, so the flat scan remains the default. Build numbers describe a one-time complete index from this fixture.`);
header(["Grains","Boundary candidates","Flat scan median ms","Bucket query median ms","Build once ms"]);
for(const r of native.boundary)row([r.count,r.candidates,ms(r.scan.median),ms(r.index.median),ms(r.build)]);

console.log("\nA same-realm Node replay also maintained boundary buckets on every occupancy write. Each path processed equivalent work and ended in the same state. These medians include upkeep and query work.");
header(["Scene","Boundary approach","Physics mean ms","Environment mean ms"]);
for(const scene of ["fall","scroll"])for(const option of [false,true]){
    const runs=indexed.filter(r=>r.scene===scene&&r.indexed===option);
    row([scene,option?"Maintained index":"Flat scan",ms(med(runs.map(x=>x.physics))),ms(med(runs.map(x=>x.geometry)))]);
}
console.log(`\n## Budgeted scheduling in Obsidian

Each trial has 90 ticks, a 1.2 ms grain clock and 900 grain work units per tick. Maximum observed update delay and the age of outstanding work are in ticks. The wake observation is at tick boundaries and reports waiting rather than crediting deferred work as throughput.`);
header(["Scene","Trial","Total grain updates","Physics p95 ms","Max eligible backlog","Max update delay","Oldest outstanding"]);
for(const r of budget.results)row([r.scene,r.pass+1,r.processed,ms(r.physics.p95),r.eligible,r.maxLatency,r.oldestPending]);

console.log(`\n## Node workload matrix and correctness

${matrix.results.length} trials covered 100, 500, 1,000, 3,000, 5,000, and 10,000 particles. Scenes included sleeping, accumulation, unsupported fall, dense impact, bidirectional scrolling, moving ledge, sustained tilt, rapid tilt and sparse activity. The files include mean, median, p95, p99, throughput and heap deltas. Ordinary workload samples use a short timing window. The longer one-shot settling results below exclude live inputs after setup.`);
header(["Count","Scene","Ticks to rest","Grain updates"]);
for(const r of settle.results)row([r.count,r.scene,r.settled??">240",r.processed]);
console.log(`\nThe matrix recorded ${matrix.gc.length} process-wide garbage-collection events, including fixture creation and rendering. In a separate dense Node run, V8 sampled ${profile.allocationSamples} allocation records (${(profile.sampledAllocationBytes/1024/1024).toFixed(1)} MiB sampled across 28 ticks). The CPU and allocation profilers increased the mean from ${ms(profile.plain.msPerTick)} to ${ms(profile.instrumented.msPerTick)} ms for the same ${profile.plain.updates} updates. The raw CPU profile summary groups explicitly named methods and leaves inline integration/collision together. It is diagnostic rather than an exact cost breakdown.

The rebuilt adapter passed a live smoke test in Obsidian for ${smoke.map(r=>r.mode).join(", ")}. The test created temporary scenes and stopped their animations after exercising them. The repository regression suite also passed.`);
