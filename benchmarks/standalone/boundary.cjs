const assert=require("node:assert/strict");
const {performance}=require("node:perf_hooks");
const {createHash}=require("node:crypto");
const {MaterialSimulation}=require("../../engine/simulation.cjs");

function installBoundaryIndex(grid) {
    const span=32,buckets=new Map(),tileCols=Math.ceil(grid.cols/span),flags=new Uint8Array(grid.cells.length);
    const {cells,cols,rows}=grid;
    const update=(x,y)=>{
        if(x<0||y<0||x>=cols||y>=rows)return;
        const i=y*cols+x;
        const next=cells[i]&&(x===0||x===cols-1||y===0||y===rows-1||
            !cells[i-1]||!cells[i+1]||!cells[i-cols]||!cells[i+cols])?1:0;
        if(next===flags[i])return;
        flags[i]=next;
        const key=Math.floor(y/span)*tileCols+Math.floor(x/span);
        if(next){
            if(!buckets.has(key))buckets.set(key,new Set());
            buckets.get(key).add(i);
        }else buckets.get(key)?.delete(i);
    };
    for(let i=0;i<cells.length;i++)if(cells[i])update(i%cols,Math.floor(i/cols));
    const write=grid.writeCell;
    grid.writeCell=function(index,id,kind){
        write.call(this,index,id,kind);
        const x=index%cols,y=Math.floor(index/cols);
        update(x,y);update(x-1,y);update(x+1,y);update(x,y-1);update(x,y+1);
    };
    grid.boundaryIn=function*(left,top,right,bottom){
        const hits=[];
        for(let y=Math.max(0,Math.floor(top/span));y<=Math.min(Math.ceil(rows/span)-1,Math.floor(bottom/span));y++){
            for(let x=Math.max(0,Math.floor(left/span));x<=Math.min(tileCols-1,Math.floor(right/span));x++){
                for(const i of buckets.get(y*tileCols+x)??[]){
                    const col=i%cols,row=Math.floor(i/cols);
                    if(col>=left&&col<=right&&row>=top&&row<=bottom)hits.push(i);
                }
            }
        }
        // Preserve the flat scan's collision insertion order.
        hits.sort((a,b)=>a-b);
        for(const i of hits)yield this.particles.get(cells[i]);
    };
}
function trial(scene,indexed){
    const world=new MaterialSimulation({clock:()=>performance.now(),random:()=>.5});
    const env=base=>({width:1200,height:1200,platforms:base==null?[]:[{id:2,left:0,base,width:1200,height:1,ledgeOnly:true}]});
    const scroll=scene==="scroll";
    world.setEnvironment(env(scroll?750:null));
    for(let i=0;i<5000;i++)world.spawn((i%400+.5)*3,( (scroll?249:210)-Math.floor(i/400)+.5)*3);
    if(scroll)for(let i=0;i<100&&world.grid.active.size;i++)world.step(1/60,undefined,0);
    if(indexed)installBoundaryIndex(world.grid);
    let physics=0,geometry=0,updates=0;
    for(let n=0;n<32;n++){
        let t=performance.now();
        if(scroll)world.setEnvironment(env(750+24*Math.sin(n*.38)));
        geometry+=performance.now()-t;
        t=performance.now();
        updates+=world.step(1/60,undefined,0).processed;
        physics+=performance.now()-t;
    }
    return {scene,indexed,physics:physics/32,geometry:geometry/32,updates,
        state:createHash("sha256").update(JSON.stringify(world.saveWorldState().particles)).digest("hex")};
}
const output=[];
for(const scene of ["fall","scroll"])for(let n=0;n<5;n++){
    const [a,b]=(n%2?[true,false]:[false,true]).map(indexed=>trial(scene,indexed));
    assert.equal(a.state,b.state);
    assert.equal(a.updates,b.updates);
    for(const r of [a,b]){delete r.state;output.push(r);}
}
console.log(JSON.stringify(output));
