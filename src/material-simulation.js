const materialTick=1/60;
const materialPhysicsBudget=3;
const materialLeafReserve=.6;
const materialCatchUp=8;

// A cohort keeps its place across time-budget boundaries. New or repeated
// wakes join the next cohort. Reordering after tilt preserves eligibility.
class MaterialActiveSet extends GravityActiveSet {
    constructor(point){
        super(point);
        this.epoch=0;
        this.open=false;
        this.eligible=0;
    }
    add(key){
        if(this.has(key))return this;
        Set.prototype.add.call(this,key);
        const point=this.point(key);
        const entry={key,serial:this.serial++,epoch:this.epoch+(this.open?1:0),
            depth:(point?.x??0)*this.gravity.x+(point?.y??0)*this.gravity.y};
        this.tickets.set(key,entry);
        this.push(this.open?this.later:this.ready,entry);
        if(!this.open)this.eligible++;
        return this;
    }
    delete(key){
        const entry=this.tickets.get(key);
        if(entry&&entry.epoch<=this.epoch)this.eligible--;
        return super.delete(key);
    }
    clear(){
        super.clear();
        this.eligible=0;
        this.open=false;
        this.epoch=0;
    }
    rebuild(promote=false){
        this.ready.length=0;
        this.later.length=0;
        this.eligible=0;
        for(const entry of this.tickets.values()){
            if(promote)entry.epoch=this.epoch;
            const p=this.point(entry.key);
            entry.depth=(p?.x??0)*this.gravity.x+(p?.y??0)*this.gravity.y;
            const ready=entry.epoch<=this.epoch;
            this.push(ready?this.ready:this.later,entry);
            if(ready)this.eligible++;
        }
    }
    reorder(gravity=this.gravity){
        this.gravity={...gravity};
        this.rebuild();
    }
    begin(uncapped=false){
        this.prune(this.ready);
        if(this.ready.length&&this.later.length&&uncapped){
            this.epoch++;
            this.rebuild(true);
        } else if(!this.ready.length){
            this.epoch++;
            this.ready=this.later;
            this.later=[];
            this.eligible=this.size;
            this.prune(this.ready);
        } else if(this.ready.length+this.later.length>this.size*3+128) {
            this.rebuild();
        }
        this.open=true;
    }
    take(){
        this.prune(this.ready);
        if(!this.ready.length)return undefined;
        const entry=this.pop(this.ready);
        this.delete(entry.key);
        return entry.key;
    }
}

// Optional bounded journal of occupancy writes. Consumers own their cursor;
// after resize or a missed window they recover by comparing the grid instead.
class MaterialCellChanges {
    constructor(capacity){
        if(!Number.isSafeInteger(capacity)||capacity<1)throw new RangeError("Invalid cell journal capacity");
        this.cells=new Uint32Array(capacity);
        this.reset();
    }
    reset(){this.start=this.end??0;this.end=this.start;}
    push(index){this.cells[this.end++%this.cells.length]=index;}
    visit(after,consume){
        if(after<this.start||after<this.end-this.cells.length||after>this.end)return false;
        for(let i=after;i<this.end;i++)consume(this.cells[i%this.cells.length]);
        return true;
    }
}

class MaterialSimulation extends MaterialWorld {
    constructor({mode="snow",capacity=accumulationBudget,clock=()=>Date.now(),random=Math.random,
        changeCapacity=0,scheduler=MaterialActiveSet}={}){
        super(mode,capacity,true,true);
        this.configuration={mode,capacity,clock,random,changeCapacity,scheduler};
        this.scheduler=scheduler;
        this.grid.active=new scheduler(id=>this.grid.particles.get(id));
        if(this.leaves)this.leaves.active=new scheduler(p=>p);
        this.grid.clock=clock;
        this.random=random;
        this.grid.changes=changeCapacity?new MaterialCellChanges(changeCapacity):undefined;
        this.wind={x:0,y:0};
        this.remainder=0;
        this.tick=0;
        this.view=this.createView();
    }
    material(mode=this.mode){
        const before=this.leaves;
        const result=super.material(mode);
        if(!before&&this.leaves&&this.scheduler)this.leaves.active=new this.scheduler(p=>p);
        return result;
    }
    setEnvironment(input){
        this.assertUsable();
        const env=input instanceof MaterialEnvironment?input:new MaterialEnvironment(input);
        this.resize(env.width,env.height);
        this.setGravity(env.gravity);
        this.wind=env.wind;
        if(env!==this.environment){
            if(env.solids||this.environment?.solids){
                this.grid.updateSolids(env.solids??new Uint8Array(this.grid.cells.length),
                    env.owners??new Uint32Array(this.grid.cells.length),new Map());
            }
            this.setPlatforms(env.platforms,env.offscreen);
            this.environment=env;
        }else this.platforms.clearMotion();
    }
    assertUsable(){if(this.disposed)throw Error("Material simulation has been disposed");}
    spawn(x,y,particle={}){this.assertUsable();return this.grid.add(x,y,particle)?.id;}
    step(seconds=materialTick,budget={remaining:Infinity,bodies:Infinity,deadline:Infinity,bodyDeadline:Infinity},decay=seconds){
        this.assertUsable();
        if(seconds!==materialTick)throw new RangeError("Expected a fixed 1/60 s material tick");
        const initial=budget.remaining;
        super.step(seconds,budget,decay);
        this.tick++;
        const active=this.grid.active;
        this.lastStep={tick:this.tick,awake:active.size,queued:active.tickets?.size??active.size,
            eligibleRemaining:active.eligible??null,processed:this.grid.updated,
            workUnits:Number.isFinite(initial)?initial-budget.remaining:this.grid.updated,
            pending:this.grid.pending.size,bodiesAwake:this.leaves?.active.size??0};
        return this.lastStep;
    }
    stepBudgeted(seconds=materialTick){
        const deadline=this.grid.clock()+materialPhysicsBudget;
        const leaves=this.leaves;
        const leafWork=leaves&&(leaves.active.size||leaves.pendingPressure.size||leaves.compacting.size);
        return this.step(seconds,{remaining:Infinity,bodies:96,
            deadline:leafWork?deadline-materialLeafReserve:deadline,bodyDeadline:deadline});
    }
    advanceAirborne(p,seconds,{camera={x:0,y:0},mode=this.mode,gravity=this.gravity??this.grid.gravity,skipNav=false}={}){
        this.assertUsable();
        const {x0,y0,reach,previousAir}=advanceSolidFlight(p,seconds,this.width,this.height,camera,gravity,mode,
            this.platforms.motions.size,this.random);
        const hit=this.contact(x0,y0,p.airX,p.airY,reach,mode==="snow",skipNav,previousAir,mode,gravity);
        if(hit&&!hit.discard)this.landAt(hit,p,false,mode);
        return !!hit;
    }
    advanceReleased(item,seconds,{mode=this.mode,gravity=this.gravity??this.grid.gravity}={}){
        this.assertUsable();
        const {oldX,oldY,reach}=advanceReleasedFlight(item,seconds,gravity,mode);
        const hit=this.contact(oldX,oldY,item.x,item.y,reach,mode==="snow",false,undefined,mode,gravity);
        if(hit&&!hit.discard)this.landAt(hit,item.grain,mode==="snow",mode);
        return !!hit;
    }
    advance(seconds,budgetFor=()=>undefined){
        this.assertUsable();
        if(!Number.isFinite(seconds)||seconds<0)throw new RangeError("Invalid elapsed time");
        this.remainder=Math.min(materialTick*materialCatchUp,this.remainder+seconds);
        const steps=Math.floor((this.remainder+1e-10)/materialTick);
        this.remainder=Math.max(0,this.remainder-steps*materialTick);
        for(let i=0;i<steps;i++)this.step(materialTick,budgetFor(i));
        return steps;
    }
    createView(){
        const world=this;
        // Borrowed on the calling thread. Treat arrays and records as read-only;
        // saveWorldState is the explicit ownership/copy boundary.
        return Object.freeze({
            get width(){return world.width;},get height(){return world.height;},
            get cell(){return world.grid.cell;},get cols(){return world.grid.cols;},get rows(){return world.grid.rows;},
            get cells(){return world.grid.cells;},get solid(){return world.grid.solid;},
            get materialCodes(){return world.grid.materialCodes;},
            get gravity(){return world.grid.gravity;},get wind(){return world.wind;},
            get particles(){return world.grid.particles;},get leafItems(){return world.leaves?.items;},
            get activeLeaves(){return world.leaves?.active;},
            get platforms(){return world.platforms.records;},get faces(){return world.platforms.faceOwners;},
            get revision(){return world.grid.revision;},get geometryRevision(){return world.grid.geometryRevision;},
            get tick(){return world.tick;},get changes(){return world.grid.changes;}
        });
    }
    getWorldState(){this.assertUsable();return this.view;}
    saveWorldState(){
        this.assertUsable();
        const s=this.view;
        return {width:s.width,height:s.height,cell:s.cell,cols:s.cols,rows:s.rows,
            cells:Array.from(s.cells??[]),solid:Array.from(s.solid??[]),materialCodes:Array.from(s.materialCodes??[]),
            faces:Array.from(s.faces??[]),gravity:{...s.gravity},wind:{...s.wind},
            particles:[...s.particles.values()].filter(p=>!this.grid.pending.has(p.id)).map(({id,x,y,phaseX,phaseY,kind,color,fallSpeed,falling,moving})=>
                ({id,x,y,phaseX,phaseY,kind,color,fallSpeed,falling,moving})),
            leafItems:[...(s.leafItems??[])].map(p=>({x:p.x,y:p.y,size:p.size,angle:p.angle,turn:p.turn,
                color:p.color,opacity:p.opacity,flatten:p.flatten,curled:p.curled,active:s.activeLeaves.has(p)})),
            platforms:[...MaterialEnvironment.surfaces(s.platforms).values()],tick:s.tick,revision:s.revision,geometryRevision:s.geometryRevision};
    }
    reset(){
        this.assertUsable();
        const fresh=new MaterialSimulation(this.configuration);
        Object.assign(this,fresh);
        // Callbacks installed by the base world's constructor must continue to
        // own the fresh world's material registry, which this object now shares.
        this.environment=undefined;
        this.obstacleKey=null;
        this.lastStep=undefined;
        this.gravity=undefined;
        this.grid.active.point=id=>this.grid.particles.get(id);
        this.grid.onAccumulate=p=>this.registerDeposit(p);
        this.grid.onRemove=p=>this.unregisterDeposit(p);
        this.grid.canAccumulate=(fromLeaf,kind)=>fromLeaf?this.depositCount<materialMemoryCeiling:
            this.canDeposit(kind==="snow"?"snow":"leaves");
        if(this.leaves){
            this.leaves.onAccumulate=p=>this.registerDeposit(p);
            this.leaves.onRemove=p=>this.unregisterDeposit(p);
            this.leaves.canAccumulate=()=>this.canDeposit("leaves");
        }
        this.view=this.createView();
    }
    dispose(){this.reset();this.disposed=true;}
}
