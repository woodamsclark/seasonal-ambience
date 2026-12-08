let MaterialGridLegacyView, LeafBodiesLegacyView, MaterialWorldLegacyView;
for (const name of Object.getOwnPropertyNames((MaterialGridLegacyView = class {
    materialMask(x,y){
        return grainNeighbors.reduce((mask,[dx,dy],index)=>mask|(this.grainAt(x+dx,y+dy)?1<<index:0),0);
    }
    grainColor(p,mask=this.materialMask(p.x,p.y),x=p.x,y=p.y,shadeAt=(x,y)=>this.shadeAt(x,y)){
        // The grain's small variation travels with it, never flickers with
        // position or time. Bound the palette to keep cached drawing batched.
        if(p.shadeTone===undefined){let hash=Math.imul(p.id,0x45d9f3b);hash=Math.imul(hash^(hash>>>16),0x45d9f3b);p.shadeTone=((hash^(hash>>>16))>>>0)%3-1;}
        let shade=p.shadeTone;
        if(mask!==15){
            if(!(mask&1))shade+=2;
            if(!(mask&4))shade++;
            if(!(mask&8))shade--;
            if(!(mask&2))shade-=2;
            // Short local cast/contact shadow; no screen-wide ray tracing.
            if(!(mask&1)||!(mask&4))for(let distance=1;distance<=3;distance++){
                if(shadeAt(x-distance,y-distance)){shade-=3;break;}
            }
        }
        shade=Math.max(-3,Math.min(3,shade));
        const kind=p.kind??this.kind, base=kind==="snow"?"#eff7ff":p.color||"#8e5b30",key=`${kind}:${base}:${shade}`;
        if(!this.shadeColors.has(key)){
            let rgb;
            if(kind==="snow"){
                const palette=[[179,195,212],[199,212,225],[223,234,245],[235,244,253],[240,248,255],[245,251,255],[249,253,255]];
                rgb=palette[shade+3];
            }else{
                const hex=/^#([0-9a-f]{6})$/i.exec(base)?.[1]??"8e5b30",factor=[.70,.80,.94,1,1.04,1.09,1.14][shade+3];
                rgb=[0,2,4].map(offset=>Math.min(255,Math.round(parseInt(hex.slice(offset,offset+2),16)*factor)));
            }
            this.shadeColors.set(key,`#${rgb.map(value=>value.toString(16).padStart(2,"0")).join("")}`);
        }
        return this.shadeColors.get(key);
    }
    drawGrain(ctx,x,y,left,top,mask=this.materialMask(x,y),kind=this.kind,height=this.cell,width=this.cell,onBase=false) {
        const up=mask&1,down=mask&2,west=mask&4,east=mask&8;
        if (!(width>0&&height>0)) return;
        if (!mask) {
            if (kind === "snow") {
                const x=left+width/2,y=top+height/2,radius=Math.min(1,width/2,height/2);
                ctx.moveTo(x+radius,y);
                ctx.arc(x,y,radius,0,Math.PI*2);
            } else {
                const w=Math.min(width,2),h=Math.min(height,2);
                ctx.rect(left+(width-w)/2,top+(onBase?height-h:(height-h)/2),w,h);
            }
            return;
        }
        // Merge neighbours into a continuous bank, with sub-cell bevels on
        // exposed corners rather than displaying the square physics lattice.
        const r=Math.min(.9,width/3,height/2),tl=!up&&!west?r:0,tr=!up&&!east?r:0,br=!down&&!east?r:0,bl=!down&&!west?r:0;
        ctx.moveTo(left+tl,top);ctx.lineTo(left+width-tr,top);ctx.lineTo(left+width,top+tr);
        ctx.lineTo(left+width,top+height-br);ctx.lineTo(left+width-br,top+height);ctx.lineTo(left+bl,top+height);
        ctx.lineTo(left,top+height-bl);ctx.lineTo(left,top+tl);ctx.closePath();
    }
    shadeAt(x,y) {
        const index = this.index(x,y);
        return index >= 0 && (this.grainAt(x,y) || this.solid[index] || this.platforms?.at(x,y));
    }
    draw(ctx, layer = this, scale) {
        if (!layer.tiles.size) return;
        scale ??= canvasScale(ctx);
        const span=this.tileCells*this.cell;
        // Align partial clears to backing pixels even when Obsidian is zoomed
        // to a fractional device scale. The blit still uses CSS-pixel sizes.
        const pixelsPerCell=Math.ceil(this.cell*scale);
        const cacheScale=pixelsPerCell/this.cell;
        const flatSnow=uprightSnow(this.gravity);
        for(const tile of layer.tiles.values()){
            if(!tile.ids.size){layer.tiles.delete(`${tile.x},${tile.y}`);continue;}
            if(!tile.canvas||tile.scale!==cacheScale){tile.canvas=ctx.canvas.ownerDocument.createElement("canvas");tile.canvas.width=tile.canvas.height=this.tileCells*pixelsPerCell;tile.scale=cacheScale;tile.dirty=true;tile.fullDirty=true;}
            if(tile.dirty){
                const cached=tile.canvas.getContext("2d");cached.setTransform(cacheScale,0,0,cacheScale,0,0);
                const colors=new Map();
                // Collision lookup can see neighboring layers, but each bitmap
                // must contain only the grains that move with its own layer.
                const add=(x,y)=>{const p=layer.localGrain(x,y);if(!p)return;
                    const mask=layer.materialMask(x,y),color=this.grainColor(p,mask,x,y,(x,y)=>layer.shadeAt(x,y));
                    // Give the base a flat contact edge even when no other
                    // snow cell sits below it. Keep support out of the shading mask.
                    const ledge=flatSnow&&this.flat&&layer===this&&this.platforms?.at(x,y+1);
                    const onBase=flatSnow&&(layer===this?y===this.rows-1||!!ledge:layer.grainRoots.has(p));
                    const base=ledge?platformDepth(ledge,(x+.5)*this.cell,true,1):null;
                    const contactHeight=base===null?this.cell:Math.max(0,Math.min(this.cell,base-y*this.cell));
                    const height=Math.min(onBase&&layer!==this?layer.contactHeight(p):contactHeight,this.height-p.y*this.cell);
                    const width=Math.min(this.cell,this.width-p.x*this.cell);
                    const key=`${p.kind}:${color}`;
                    if(!colors.has(key))colors.set(key,{color,kind:p.kind,points:[]});
                    const flat=onBase&&(p.kind==="snow"||mask!==0);
                    colors.get(key).points.push({x,y,mask:flat?mask|2:mask,height,width,onBase});};
                if(tile.fullDirty){
                    cached.clearRect(0,0,span,span);
                    for(const id of tile.ids){const p=this.particles.get(id);if(p)add(layer.grainX?.(p)??p.x,layer.grainY?.(p)??p.y);}
                }else{
                    for(const index of tile.dirtyCells){
                        const x=index%this.tileCells,y=Math.floor(index/this.tileCells),worldX=tile.x*this.tileCells+x,worldY=tile.y*this.tileCells+y;
                        cached.clearRect(x*this.cell,y*this.cell,this.cell,this.cell);
                        add(worldX,worldY);
                    }
                }
                for(const {color,kind,points} of colors.values()){
                    cached.globalAlpha=kind==="snow"?0.87:0.78;
                    cached.beginPath();
                    for(const p of points)this.drawGrain(cached,p.x,p.y,(p.x-tile.x*this.tileCells)*this.cell,(p.y-tile.y*this.tileCells)*this.cell,p.mask,kind,p.height,p.width,p.onBase);
                    cached.fillStyle=color;cached.fill();
                }
                tile.dirty=false;tile.fullDirty=false;tile.dirtyCells.clear();
            }
            ctx.drawImage(tile.canvas,(tile.x*this.tileCells+(layer.column??0))*this.cell,(tile.y*this.tileCells+(layer.row??0))*this.cell,span,span);
        }
    }
}).prototype)) {
    if(name!=="constructor")Object.defineProperty(MaterialGrid.prototype,name,Object.getOwnPropertyDescriptor(MaterialGridLegacyView.prototype,name));
}

for (const name of Object.getOwnPropertyNames((LeafBodiesLegacyView = class {
    drawParticle(ctx,p,x,y){drawLeaf(ctx,x,y,p.size,p.angle,p.turn,p.color,p.opacity,p.flatten,p.curled);}
    drawTiles(ctx, tiles, dx = 0, dy = 0, scale){
        if (!tiles.size) return;
        scale ??= canvasScale(ctx);
        for(const tile of tiles.values()){
            if(!tile.canvas||tile.scale!==scale){tile.canvas=ctx.canvas.ownerDocument.createElement("canvas");tile.canvas.width=tile.canvas.height=Math.ceil(96*scale);tile.scale=scale;tile.dirty=true;}
            if(tile.dirty){const cached=tile.canvas.getContext("2d");cached.setTransform(scale,0,0,scale,0,0);cached.clearRect(0,0,96,96);for(const p of tile.items)this.drawParticle(cached,p,(p.deposit?p.localX:p.x)-tile.x*96,(p.deposit?p.localY:p.y)-tile.y*96);tile.dirty=false;}
            ctx.drawImage(tile.canvas,tile.x*96+dx,tile.y*96+dy,96,96);
        }
    }
    draw(ctx,scale){
        if (this.tiles.size) this.drawTiles(ctx,this.tiles,0,0,scale);
        for(const p of this.active)this.drawParticle(ctx,p,p.x,p.y);
    }
}).prototype)) {
    if(name!=="constructor")Object.defineProperty(LeafBodies.prototype,name,Object.getOwnPropertyDescriptor(LeafBodiesLegacyView.prototype,name));
}

for (const name of Object.getOwnPropertyNames((MaterialWorldLegacyView = class {
    draw(ctx){
        if (!this.grid.tiles.size&&!this.leaves?.tiles.size&&!this.leaves?.active.size&&!this.platforms.groups.size) return;
        const scale=canvasScale(ctx);
        const pixelsPerCell=this.grid.cell*scale;
        if (Math.abs(pixelsPerCell-Math.round(pixelsPerCell))<1e-8) {
            this.drawLayers(ctx,scale);
            return;
        }

        // Composite where every cell edge is a whole backing pixel. Scaling
        // translucent tiles separately would fade both sides of a shared edge.
        const cacheScale=Math.ceil(pixelsPerCell)/this.grid.cell;
        const width=this.width*cacheScale,height=this.height*cacheScale;
        const canvas=this.materialCanvas??=ctx.canvas.ownerDocument.createElement("canvas");
        const sourceWidth=Math.ceil(width),sourceHeight=Math.ceil(height);
        if (canvas.width!==sourceWidth||canvas.height!==sourceHeight) {
            canvas.width=sourceWidth;
            canvas.height=sourceHeight;
            this.paintedMaterial=undefined;
        }
        const appearance=`${this.grid.appearanceRevision}:${width}:${height}:${cacheScale}`;
        if (this.paintedMaterial!==appearance||this.leaves?.items.size) {
            const cached=canvas.getContext("2d");
            cached.setTransform(cacheScale,0,0,cacheScale,0,0);
            cached.clearRect(0,0,sourceWidth/cacheScale,sourceHeight/cacheScale);
            this.drawLayers(cached,cacheScale);
            this.paintedMaterial=appearance;
        }
        ctx.drawImage(canvas,0,0,width,height,0,0,this.width,this.height);
    }
    drawLayers(ctx,scale) {
        if (this.grid.tiles.size) this.grid.draw(ctx,this.grid,scale);
        this.leaves?.draw(ctx,scale);
        for (const group of this.platforms.groups) {
            if (group.tiles.size) this.grid.draw(ctx,group,scale);
            if (group.leafTiles.size) this.leaves.drawTiles(ctx,group.leafTiles,group.column*this.grid.cell,group.row*this.grid.cell,scale);
        }
    }
}).prototype)) {
    if(name!=="constructor")Object.defineProperty(MaterialWorld.prototype,name,Object.getOwnPropertyDescriptor(MaterialWorldLegacyView.prototype,name));
}

class MaterialGridCacheMethods {
    tileKey(x, y) { return `${Math.floor(x / this.tileCells)},${Math.floor(y / this.tileCells)}`; }

    dirty(x, y, ownDeposit = null) {
        // Neighbors and short shadows can cross both tile and ownership boundaries.
        this.appearanceRevision++;
        for(const [dx,dy] of materialShadingOffsets){
            const nx=x+dx, ny=y+dy;
            this.dirtyCell(nx,ny);
            const neighbor=!this.flat&&this.platforms?.grainAt(nx,ny,ownDeposit);
            if (neighbor) neighbor.deposit.dirtyCell(neighbor.localX,neighbor.localY);
        }
    }
    dirtyCell(x,y) {
        if (this.index(x,y)<0) return;
        const tile=this.tiles.get(this.tileKey(x,y));
        if (tile) {
            tile.dirty=true;
            tile.dirtyCells.add((y%this.tileCells)*this.tileCells+x%this.tileCells);
        }
    }
    attach(p) {
        const key = this.tileKey(p.x, p.y);
        let tile = this.tiles.get(key);
        if (!tile) {
            tile = { x: Math.floor(p.x / this.tileCells), y: Math.floor(p.y / this.tileCells), ids: new Set(), dirty: true, fullDirty: true, dirtyCells: new Set() };
            this.tiles.set(key, tile);
        }
        tile.ids.add(p.id); tile.dirty = true;
        p.tile = key;
        if (this.platforms) updateGrainBoundary(this,p.x,p.y);
    }
    detach(p) {
        const tile = this.tiles.get(p.tile);
        if (tile) {
            tile.ids.delete(p.id); tile.boundary?.delete(p.id); tile.dirty = true;
        }
        p.tile = null;
    }
    updateLegacyBoundary(x,y){if(this.platforms)updateGrainBoundary(this,x,y);}
}

for (const name of Object.getOwnPropertyNames(MaterialGridCacheMethods.prototype)) {
    if(name!=="constructor")Object.defineProperty(MaterialGrid.prototype,name,Object.getOwnPropertyDescriptor(MaterialGridCacheMethods.prototype,name));
}
class LeafBodiesCacheMethods {
    uncache(p){for(const key of p.tiles??[]){const tile=this.tiles.get(key);tile?.items.delete(p);if(tile){tile.dirty=true;if(!tile.items.size)this.tiles.delete(key);}}p.tiles=[];}
    cacheSleepingLeaf(p){
        this.uncache(p);p.tiles=[];
        const radius=p.size*0.7+2;
        const tiles=p.deposit?.leafTiles??this.tiles, px=p.deposit?p.localX:p.x, py=p.deposit?p.localY:p.y;
        for(let y=Math.floor((py-radius)/96);y<=Math.floor((py+radius)/96);y++)for(let x=Math.floor((px-radius)/96);x<=Math.floor((px+radius)/96);x++){
            const key=`${x},${y}`;let tile=tiles.get(key);if(!tile){tile={x,y,items:new Set(),dirty:true};tiles.set(key,tile);}tile.items.add(p);tile.dirty=true;p.tiles.push(key);
        }
    }
    dirtyCompressedLeaf(p){for(const key of p.tiles??[])(p.deposit?.leafTiles??this.tiles).get(key).dirty=true;}
}

for (const name of Object.getOwnPropertyNames(LeafBodiesCacheMethods.prototype)) {
    if(name!=="constructor")Object.defineProperty(LeafBodies.prototype,name,Object.getOwnPropertyDescriptor(LeafBodiesCacheMethods.prototype,name));
}
const grainBoundaryNeighbors = [[0,0],...grainNeighbors];

function updateGrainBoundary(layer,x,y) {
    for (const [dx,dy] of grainBoundaryNeighbors) {
        const cx=x+dx,cy=y+dy;
        const p=layer.localGrain(cx,cy);
        if (!p) continue;
        const tile=layer.tiles.get(layer.tileKey(cx,cy));
        if (!tile) continue;
        if (grainNeighbors.some(([nx,ny])=>!layer.localGrain(cx+nx,cy+ny))) (tile.boundary??=new Set()).add(p.id);
        else tile.boundary?.delete(p.id);
    }
}

class SurfaceDeposit {
    constructor(platform,grid) {
        this.grid=grid;
        this.grains=new Map();
        this.leafCells=new Map();
        this.tiles=new Map();
        this.leafTiles=new Map();
        this.leaves=new Set();
        this.grainRoots=new Set();
        this.leafRoots=new Set();
        this.platform=platform;
        this.column=Math.floor((platform.originLeft??platform.left)/this.grid.cell);
        this.row=this.grid.platforms.faceRow(platform);
    }
    get empty() { return !this.grains.size && !this.leaves.size; }
    grainAt(x,y) { return this.localGrain(x,y); }
    localGrain(x,y) { return this.grains.get(depositCellKey(x,y)); }
    worldGrain(x,y) {
        if (this.covers(x,y)) return this.grainAt(x-this.column,y-this.row);
    }
    include(x,y,padding=0) {
        this.left=Math.min(this.left??Infinity,x-padding);
        this.right=Math.max(this.right??-Infinity,x+padding);
        this.top=Math.min(this.top??Infinity,y-padding);
        this.bottom=Math.max(this.bottom??-Infinity,y+padding);
    }
    covers(x,y) {
        return x>=this.left+this.column&&x<=this.right+this.column&&y>=this.top+this.row&&y<=this.bottom+this.row;
    }
    worldLeaves(x,y) {
        if (this.covers(x,y)) return this.leafCells.get(depositCellKey(x-this.column,y-this.row));
    }
    grainX(p) { return p.localX; }
    grainY(p) { return p.localY; }
    tileKey(x,y) { return this.grid.tileKey(x,y); }
    materialMask(x,y) {
        return this.grid.materialMask(x+this.column,y+this.row);
    }
    shadeAt(x,y) {
        x+=this.column;
        y+=this.row;
        return this.grid.grainAt(x,y)||this.grid.platforms.face(this.platform,x,y);
    }
    contactHeight(p) {
        const cell=this.grid.cell;
        const base=platformDepth(this.platform,(p.x+.5)*cell,true,1);
        return base===null?cell:Math.max(0,Math.min(cell,base-p.y*cell));
    }
    attachPosition(p,scale=1) {
        p.localX=p.x-this.column*scale;
        p.localY=p.y-this.row*scale;
        p.deposit=this;
        Object.defineProperties(p,{
            x:{ configurable:true,enumerable:true,get(){ return this.localX+this.deposit.column*scale; } },
            y:{ configurable:true,enumerable:true,get(){ return this.localY+this.deposit.row*scale; } }
        });
    }
    detachPosition(p) {
        const {x,y}=p;
        delete p.x; delete p.y;
        p.x=x; p.y=y; p.deposit=null;
    }
    addGrain(p) {
        this.attachPosition(p);
        const {localX:x,localY:y}=p;
        this.grains.set(depositCellKey(x,y),p);
        this.include(x,y);
        const key=this.tileKey(x,y),size=this.grid.tileCells;
        let tile=this.tiles.get(key);
        if (!tile) {
            tile={x:Math.floor(x/size),y:Math.floor(y/size),ids:new Set(),dirty:true,fullDirty:true,dirtyCells:new Set()};
            this.tiles.set(key,tile);
        }
        tile.ids.add(p.id);
        p.depositTile=tile;
        this.dirty(x,y);
        this.grid.dirty(p.x,p.y,this);
        updateGrainBoundary(this,x,y);
    }
    removeGrain(p) {
        const {localX:x,localY:y,depositTile:tile}=p;
        this.grainRoots.delete(p);
        this.grains.delete(depositCellKey(x,y));
        tile.ids.delete(p.id);
        tile.boundary?.delete(p.id);
        if (!tile.ids.size) this.tiles.delete(this.tileKey(x,y));
        this.detachPosition(p);
        this.dirty(x,y);
        this.grid.dirty(p.x,p.y,this);
        updateGrainBoundary(this,x,y);
    }
    invalidateAppearance() {
        for (const tile of this.tiles.values()) {
            tile.dirty=true;
            tile.fullDirty=true;
        }
    }
    dirty(x,y) {
        for (const [dx,dy] of materialShadingOffsets) this.dirtyCell(x+dx,y+dy);
    }
    dirtyCell(x,y) {
        const size=this.grid.tileCells;
        const tile=this.tiles.get(this.tileKey(x,y));
        if (tile) {
            tile.dirty=true;
            tile.dirtyCells.add((y-tile.y*size)*size+x-tile.x*size);
        }
    }
}

class DepositPlatformsCacheMethods {
    dirtyGrainSeams(group) {
        const {grid}=this;
        const {column,row}=group;
        if (!group.grains.size) return;
        const left=group.left+column-3,right=group.right+column+3;
        const top=group.top+row-3,bottom=group.bottom+row+3;
        const span=grid.tileCells;
        let nearby=[...this.groups].some(other=>other!==group&&other.grains.size&&
            other.left+other.column<=right&&other.right+other.column>=left&&
            other.top+other.row<=bottom&&other.bottom+other.row>=top);
        for (let y=Math.floor(top/span);!nearby&&y<=Math.floor(bottom/span);y++) {
            for (let x=Math.floor(left/span);!nearby&&x<=Math.floor(right/span);x++) {
                nearby=!!grid.tiles.get(depositCellKey(x,y))?.ids.size;
            }
        }
        if (!nearby) return;
        for (const p of this.boundaryGrains(group,group.left,group.top,group.right,group.bottom)) {
            grid.dirty(p.x,p.y,group);
            for (const [dx,dy] of materialShadingOffsets) {
                const x=p.localX+column-dx,y=p.localY+row-dy;
                if (grid.localGrain(x,y)||this.grainAt(x,y,group)) {
                    group.dirtyCell(p.localX,p.localY);
                    break;
                }
            }
        }
    }
    createLegacyDeposit(platform){return new SurfaceDeposit(platform,this.grid);}
    *legacyBoundaryGrains(layer,left,top,right,bottom) {
        const size=this.grid.tileCells;
        for (let y=Math.floor(top/size);y<=Math.floor(bottom/size);y++) {
            for (let x=Math.floor(left/size);x<=Math.floor(right/size);x++) {
                for (const id of layer.tiles.get(depositCellKey(x,y))?.boundary??[]) yield this.grid.particles.get(id);
            }
        }
    }
}

for (const name of Object.getOwnPropertyNames(DepositPlatformsCacheMethods.prototype)) {
    if(name!=="constructor")Object.defineProperty(DepositPlatforms.prototype,name,Object.getOwnPropertyDescriptor(DepositPlatformsCacheMethods.prototype,name));
}

const settledWaterRenderer=new WaterRenderer();
WaterPool.prototype.draw=function(ctx){return settledWaterRenderer.draw(ctx,this.getWorldState());};
