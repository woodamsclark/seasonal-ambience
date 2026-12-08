// Numerical input accepted by the standalone solver. The host owns IDs and
// samples geometry before stepping. A platform's previous geometry remains in
// the solver until the next sample is applied.
class MaterialEnvironment {
    constructor({width,height,gravity={x:0,y:1},wind={x:0,y:0},platforms=[],offscreen=[],solids,owners}={}) {
        if (!(Number.isFinite(width)&&width>0&&Number.isFinite(height)&&height>0)) {
            throw new RangeError("Environment dimensions must be positive");
        }
        this.width=width;
        this.height=height;
        this.cols=Math.ceil(width/3);
        this.rows=Math.ceil(height/3);
        this.gravity=MaterialEnvironment.vector(gravity);
        this.wind=MaterialEnvironment.vector(wind);
        this.platforms=MaterialEnvironment.surfaces(platforms);
        this.offscreen=MaterialEnvironment.surfaces(offscreen);
        if (solids?.length!==undefined&&solids.length!==this.cols*this.rows) throw new RangeError("Invalid solid grid size");
        if (owners?.length!==undefined&&owners.length!==this.cols*this.rows) throw new RangeError("Invalid owner grid size");
        this.solids=solids;
        this.owners=owners;
    }
    static vector({x,y}) {
        if (!Number.isFinite(x)||!Number.isFinite(y)) throw new TypeError("Environment vectors must be finite");
        return {x,y};
    }
    static surfaces(input) {
        const result=new Map();
        for(const p of input instanceof Map?input.values():input){
            if(!Number.isSafeInteger(p.id)||p.id<1||p.id>0xffffffff||
                ![p.left,p.base,p.width,p.height].every(Number.isFinite)) throw new TypeError("Platform geometry must be numerical");
            const surface={};
            for(const key of ["id","left","base","width","height","originLeft","clipTop","clipBottom","shapeKey","ledgeOnly"]){
                if(p[key]!==undefined)surface[key]=p[key];
            }
            if(Number.isFinite(p.entryFrom?.left)&&Number.isFinite(p.entryFrom?.base)){
                surface.entryFrom={left:p.entryFrom.left,base:p.entryFrom.base};
            }
            if(p.shape) {
                surface.shape={width:p.shape.width,inset:p.shape.inset,height:p.shape.height};
                for(const key of ["tl","tr","bl","br"]) surface.shape[key]=p.shape[key]?.slice();
            }
            result.set(surface.id,surface);
        }
        return result;
    }
}
