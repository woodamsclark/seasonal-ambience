class ObsidianSurfaceAdapter {
    constructor(){this.bindings=new WeakMap();}
    current(world,manager){return this.bindings.get(world)?.manager===manager;}
    bindingFor(world){
        let binding=this.bindings.get(world);
        if(!binding){binding={ownerIds:new WeakMap(),nextOwner:2};this.bindings.set(world,binding);}
        return binding;
    }
    idFor(world,element,index){const binding=this.bindingFor(world);let ids=binding.ownerIds.get(element);if(!ids){ids=[];binding.ownerIds.set(element,ids);}return ids[index]??=binding.nextOwner++;}
    update(world,manager,nav) {
        const binding=this.bindingFor(world);
        const key=`${manager?.revision??0}:${world.width}:${world.height}:${nav?.edgeLeft}:${nav?.edgeRight}:${nav?.base}:${nav?.height}:${nav?.radius}`;
        if (manager === binding.manager && key === binding.key && binding.cells===world.grid.cells) {
            world.platforms.clearMotion();
            return;
        }
        binding.key = key;
        binding.cells=world.grid.cells;
        binding.manager = manager;
        const platforms = new Map();
        for (const [element, fragments] of manager?.records ?? []) {
            for (const [i,surface] of fragments.entries()) {
                const id = this.idFor(world,element,surface.fragmentIndex??i);
                platforms.set(id,{...surface,height:surface.physicalHeight??surface.height,id});
            }
        }
        if (nav) platforms.set(1,{ id:1,left:nav.edgeLeft,width:nav.edgeRight-nav.edgeLeft,base:nav.base,height:nav.height,
            shape:{ width:nav.edgeRight-nav.edgeLeft,inset:0,height:nav.height,tl:[nav.radius,nav.radius],tr:[nav.radius,nav.radius],
                bl:[nav.radius,nav.radius],br:[nav.radius,nav.radius] } });
        const offscreen=new Map();
        for (const [element,fragments] of manager?.offscreen??[]) for (const surface of fragments) {
            const id=this.idFor(world,element,surface.fragmentIndex);
            offscreen.set(id,{...surface,id});
        }
        world.setPlatforms(MaterialEnvironment.surfaces(platforms),MaterialEnvironment.surfaces(offscreen));
    }
 }
const materialSurfaceAdapter=new ObsidianSurfaceAdapter();
MaterialWorld.prototype.updateSurfaces=function(manager,nav){materialSurfaceAdapter.update(this,manager,nav);};
MaterialWorld.prototype.idFor=function(element,index){return materialSurfaceAdapter.idFor(this,element,index);};
