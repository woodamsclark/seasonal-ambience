const assert=require("node:assert/strict");
const {MaterialSimulation}=require("../engine/simulation.cjs");

// Fractional CSS faces can support a grid cell whose center is already
// beneath the old edge. A scroll sample can pass completely over that cell.
for(const rounded of [false,true]){
    const world=new MaterialSimulation({random:()=>.5});
    const shape=rounded?{width:150,inset:0,height:12,tl:[3,3],tr:[3,3],bl:[3,3],br:[3,3]}:undefined;
    const environment=base=>({width:240,height:240,platforms:[{
        id:2,left:12,width:150,base,height:rounded?12:1,ledgeOnly:!rounded,shape
    }]});
    const settle=()=>{
        for(let i=0;i<180&&world.grid.active.size;i++)world.step(1/60,undefined,0);
        assert.equal(world.grid.active.size,0);
    };
    world.setEnvironment(environment(120.4));
    for(let row=37;row<41;row++)for(let x=12;x<42;x++){
        world.spawn((x+.5)*3,(row+.5)*3,{kind:(x+row)%2?"snow":"mulch"});
    }
    world.spawn(205.5,210);
    settle();
    const bank=[...world.grid.particles.values()].filter(p=>p.x<50);
    const other=[...world.grid.particles.values()].find(p=>p.x>=50);
    const oldRow=Math.max(...bank.map(p=>p.y));
    assert.equal(oldRow,40);
    const start=bank.map(p=>p.y);
    for(const base of [115.4,110.4,109.6,105.4,102.2]){
        world.setEnvironment(environment(base));
        for(const p of bank){
            assert(p.y<world.platforms.verticalFaceRow(world.platforms.records.get(2),p.x),
                "A scrolling divider or rounded link must not pass through a settled grain");
        }
        world.step(1/60,undefined,0);
        assert(!world.grid.active.has(other.id),"Rising support leaves an independent pile asleep");
    }
    settle();
    assert.equal(Math.max(...bank.map(p=>p.y)),34,"The stack rests above the new face");
    assert(bank.every((p,i)=>p.y<start[i]));
    world.setEnvironment(environment(135.4));
    assert.equal(Math.max(...bank.map(p=>p.y)),34,"A descending support cannot drag a bank down");
    settle();
    assert.equal(Math.max(...bank.map(p=>p.y)),45,"The released bank falls and catches on the stationary face");
    assert.equal(world.grid.particles.size,121);
}
console.log("Fractional scroll lifts settled stacks on both dividers and rounded links");
