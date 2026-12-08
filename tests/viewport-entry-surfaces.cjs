const assert=require("node:assert/strict");
const {load}=require("./grid-helpers.cjs");
const {MaterialSimulation,ClickableSurfaces}=load();
const area={left:0,top:0,right:240,bottom:180,width:240,height:180};
const tick=1/60;
function fixture({virtual=false,tilted=false,initial=184,missingOnFirstSample=false}={}){
    const body={contains:()=>true};
    const scroller={scrollTop:0,scrollLeft:0,parentElement:body,getBoundingClientRect:()=>area};
    const view={getViewType:()=>"markdown",getMode:()=>"source",
        containerEl:{querySelector:()=>scroller},file:{path:"fixture.md"}};
    const observer=class{observe(){}disconnect(){}};
    const win={addEventListener(){},removeEventListener(){},MutationObserver:observer,ResizeObserver:observer,
        getComputedStyle(el){return {visibility:"visible",display:"block",pointerEvents:"none",
            overflowX:"visible",overflowY:el===scroller?"auto":"visible",opacity:"1"};}};
    const divider={tagName:"HR",isConnected:true,parentElement:scroller,
        getClientRects:()=>{
            const y=initial-scroller.scrollTop;
            return (virtual&&y>=area.bottom)||(missingOnFirstSample&&!scroller.scrollTop)?[]:[{left:15,right:195,width:180,top:y,bottom:y,height:0}];
        },
        classList:{contains:()=>false},getAttribute:()=>null,closest:()=>null,contains:()=>false};
    const doc={body,addEventListener(){},removeEventListener(){},elementFromPoint:()=>body,
        querySelectorAll:()=>[divider]};
    const world=new MaterialSimulation({random:()=>.99});
    world.resize(240,180);
    const g=tilted?{x:.29,y:Math.sqrt(1-.29**2)}:{x:0,y:1};
    const manager=new ClickableSurfaces({doc,window:win,floor:world,
        sceneCamera:{workspace:{getMostRecentLeaf:()=>({view})}}});
    const sample=offset=>{
        scroller.scrollTop=offset;
        manager.invalidate();
        assert(manager.refresh(area));
        world.updateSurfaces(manager,null);
    };
    sample(0);
    assert.equal(world.platforms.records.size,0);
    assert.equal(world.platforms.offscreen.size,virtual?0:1);
    return {world,g,manager,sample,divider};
}
for(const options of [
    {offsets:[1,2,3,4,4.6,5.4,6.2,7,8,10]},
    {offsets:[17]},
    {offsets:[17],virtual:true},
    {offsets:[17],virtual:true,tilted:true}
]){
    const {world,g,manager,sample,divider}=fixture(options);
    const settle=()=>{
        for(let i=0;i<160&&world.grid.active.size;i++)world.step(tick,undefined,0);
        assert.equal(world.grid.active.size,0);
    };
    for(let i=0;i<24;i++)world.spawn((12+i+.5)*3,171);
    settle();
    world.setGravity(g);
    for(const offset of options.offsets){
        sample(offset);
        const surface=[...world.platforms.records.values()][0];
        if(surface){
            const state=world.getWorldState();
            const face=world.platforms.verticalFaceRow(surface,15);
            if(face<state.rows)assert.equal(state.faces[face*state.cols+15],surface.id,"The new support is registered in the grid");
            for(const p of state.particles.values()) assert(p.y<world.platforms.verticalFaceRow(surface,p.x),
                "A rising face must lift the stack during the same geometry update");
        }
        world.step(tick,undefined,0);
    }
    const owner=world.idFor(divider,0);
    const surface=world.platforms.records.get(owner);
    assert(surface);
    const motion=world.platforms.motions.get(owner);
    assert(motion&&motion.dy<0,"The surface's first moving frame has a sweep");
    if(options.virtual)assert.equal(motion.old.base,184,"Missing prior geometry is reconstructed from scroll displacement");
    const y=surface.base+.25;
    // An already airborne flake remains stationary in world space over this
    // sample. The rising divider, not the flake's fall, causes the collision.
    const airborne=world.contact(150,y,150,y,.5,true,false,{x:150,y},"snow",g);
    assert.equal(airborne?.owner,owner,"The moving face catches airborne snow");
    assert(airborne.t>0&&airborne.t<1);
    const beforeLanding=world.grid.particles.size;
    const flyer={airX:150,airY:y,progress:.5,duration:8,drift:0,size:1};
    assert(world.advanceAirborne(flyer,tick,{mode:"snow",gravity:g}),"The airborne sweep deposits the flake");
    assert.equal(world.grid.particles.size,beforeLanding+1);
    world.platforms.clearMotion();
    const landing=world.contact(165,surface.base-16,165,surface.base+4,.5,true,false,undefined,"snow",g);
    assert.equal(landing?.owner,owner,"Ordinary snow catches after the motion sample ends");

    const resting=[...world.grid.particles.values()].map(p=>[p.id,p.y]);
    sample(0);
    assert(!world.platforms.records.has(owner),"A descending surface leaves the viewport");
    for(const [id,y] of resting)assert.equal(world.grid.particles.get(id).y,y,"Descending motion never pushes the stack");
    assert(world.grid.active.size>0,"Lost support wakes the stack to fall");
    manager.stop();
}

// A new fragment that appears inside the pane after a small scroll did not
// enter from below. There must not be a synthetic sweep for an unrelated reflow.
{
    const {world,manager,sample}=fixture({virtual:true,initial:179,missingOnFirstSample:true});
    sample(1);
    assert.equal(world.platforms.motions.size,0);
    assert.equal(world.platforms.records.size,1);
    manager.stop();
}
console.log("Slow, fast, virtualized, and tilted viewport entry, airborne pickup, ordinary landing, and descending release passed");
