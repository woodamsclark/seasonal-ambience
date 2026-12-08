function canvasScale(ctx) {
    const matrix=ctx.getTransform();
    return Math.hypot(matrix.a,matrix.b??0);
}

function drawLeaf(ctx, x, y, size, angle, turn, color, opacity, flatten = 1, curled = false) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(turn * (curled ? 0.94 : 1), flatten * (curled ? 0.86 : 1));
    ctx.globalAlpha = opacity;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-size / 2, size * 0.26);
    ctx.quadraticCurveTo(-size * 0.35, -size * 0.38, size / 2, -size * (curled ? 0.1 : 0.26));
    ctx.quadraticCurveTo(size * 0.34, size * 0.34, -size / 2, size * 0.26);
    ctx.fill();
    ctx.strokeStyle = "#704220";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(-size * 0.39, size * 0.20);
    if (curled) ctx.quadraticCurveTo(size * 0.11, size * 0.16, size * 0.37, -size * 0.08);
    else ctx.lineTo(size * 0.36, -size * 0.20);
    ctx.stroke();
    ctx.restore();
}


// All caches belong to the renderer. Physical arrays and particle records are
// borrowed for this draw and never written by presentation.
class MaterialRenderer {
    constructor({strategy="comparison"}={}) {
        if(!["direct","comparison","journal"].includes(strategy))throw new RangeError("Unknown material rendering strategy");
        this.strategy=strategy;
        this.tileCells=32;
        this.tiles=new Map();
        this.leafTiles=new Map();
        this.dirty=new Set();
        this.shadeColors=new Map();
        this.state=null;
        this.painted=undefined;
    }
    prepare(state) {
        const {cells,cols,rows,revision,geometryRevision}=state;
        if(this.strategy==="direct")return;
        const initial=this.state!==state||this.occupancy!==cells;
        const geometry=initial||geometryRevision!==this.geometryRevision;
        if(initial){
            this.tiles.clear();this.leafTiles.clear();this.dirty.clear();
            this.previous=new Uint32Array(cells.length);
            this.cursor=-1;
            this.occupancy=cells;
            this.state=state;
        }
        if(!geometry&&revision===this.revision)return;
        this.tileColumns=Math.ceil(cols/this.tileCells);
        const touch=(x,y)=>{
            if(x<0||y<0||x>=cols||y>=rows)return;
            this.dirty.add(Math.floor(y/this.tileCells)*this.tileColumns+Math.floor(x/this.tileCells));
        };
        const compare=i=>{
            const current=cells[i];
            if(current===this.previous[i]&&!geometry)return;
            if(!current&&!this.previous[i])return;
            this.previous[i]=current;
            const x=i%cols,y=Math.floor(i/cols);
            for(const [dx,dy] of materialShadingOffsets)touch(x+dx,y+dy);
        };
        if(geometry||this.strategy!=="journal"||!state.changes?.visit(this.cursor,compare)){
            for(let i=0;i<cells.length;i++)compare(i);
        }
        this.cursor=state.changes?.end??-1;
        this.revision=revision;
        this.geometryRevision=geometryRevision;
    }
    grainView(state){
        const {cols,rows,cells,solid,faces}=state;
        const particles=state.particles instanceof Map?state.particles:new Map(state.particles.map(p=>[p.id,p]));
        const platforms=state.platforms instanceof Map?state.platforms:new Map(state.platforms.map(p=>[p.id,p]));
        const index=(x,y)=>x<0||y<0||x>=cols||y>=rows?-1:y*cols+x;
        return {particles,platforms,index,
            shadeAt:(x,y)=>{const i=index(x,y);return i>=0&&(cells[i]||solid[i]||faces?.[i]);}};
    }
    drawGrains(ctx,state,view,left,top,right,bottom,dx,dy){
        const {cell,cells,rows,cols}=state, {particles,platforms,index,shadeAt}=view;
        const flat=uprightSnow(state.gravity);
        const colors=new Map();
        for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
            const id=cells[y*cols+x];
            if(!id)continue;
            const p=particles.get(id);
            if(!p)continue;
            let mask=(cells[index(x,y-1)]?1:0)|(cells[index(x,y+1)]?2:0)|
                (cells[index(x-1,y)]?4:0)|(cells[index(x+1,y)]?8:0);
            const color=this.grainColor(p,mask,x,y,shadeAt);
            const ledge=flat&&platforms.get(state.faces?.[index(x,y+1)]);
            const onBase=flat&&(y===rows-1||!!ledge);
            const base=ledge?platformDepth(ledge,(x+.5)*cell,true,1):null;
            const height=Math.min(base===null?cell:Math.max(0,Math.min(cell,base-y*cell)),state.height-y*cell);
            const width=Math.min(cell,state.width-x*cell);
            if(onBase&&(p.kind==="snow"||mask))mask|=2;
            const key=p.kind+":"+color;
            if(!colors.has(key))colors.set(key,{kind:p.kind,color,points:[]});
            colors.get(key).points.push({x,y,mask,width,height,onBase});
        }
        for(const {kind,color,points} of colors.values()){
            ctx.globalAlpha=kind==="snow"?.87:.78;
            ctx.beginPath();
            for(const p of points)this.drawGrain(ctx,p.x,p.y,p.x*cell-dx,p.y*cell-dy,p.mask,kind,p.height,p.width,p.onBase);
            ctx.fillStyle=color;
            ctx.fill();
        }
    }
    newCanvas(ctx,width,height){
        const canvas=ctx.canvas.ownerDocument.createElement("canvas");
        canvas.width=width;canvas.height=height;
        return canvas;
    }
    drawLayers(ctx,state,scale){
        const view=this.grainView(state);
        const {cols,rows,cell}=state;
        const size=this.tileCells,span=size*cell;
        if(this.strategy==="direct")this.drawGrains(ctx,state,view,0,0,cols,rows,0,0);
        else {
            this.prepare(state);
            if(this.scale!==scale){
                for(const key of this.tiles.keys())this.dirty.add(key);
                this.scale=scale;
            }
            for(const key of this.dirty){
                const tx=key%this.tileColumns,ty=Math.floor(key/this.tileColumns);
                const x=tx*size,y=ty*size,right=Math.min(x+size,cols),bottom=Math.min(y+size,rows);
                let used=false;
                for(let row=y;row<bottom&&!used;row++)for(let col=x;col<right;col++)if(state.cells[row*cols+col]){used=true;break;}
                if(!used){this.tiles.delete(key);continue;}
                let tile=this.tiles.get(key);
                if(!tile||tile.scale!==scale){
                    tile={x:tx*span,y:ty*span,scale,canvas:this.newCanvas(ctx,Math.ceil(span*scale),Math.ceil(span*scale))};
                    this.tiles.set(key,tile);
                }
                const cached=tile.canvas.getContext("2d");
                cached.setTransform(scale,0,0,scale,0,0);
                cached.clearRect(0,0,span,span);
                this.drawGrains(cached,state,view,x,y,right,bottom,tile.x,tile.y);
            }
            this.dirty.clear();
            for(const tile of this.tiles.values())ctx.drawImage(tile.canvas,tile.x,tile.y,span,span);
        }
        this.drawLeaves(ctx,state,scale);
    }
    drawLeaves(ctx,state,scale){
        const sleeping=new Map(),moving=[];
        const draw=(canvas,p,x,y)=>drawLeaf(canvas,x,y,p.size,p.angle,p.turn,p.color,p.opacity,p.flatten,p.curled);
        for(const p of state.leafItems??[]){
            if(state.activeLeaves?.has(p)||p.active){moving.push(p);continue;}
            if(this.strategy==="direct"){draw(ctx,p,p.x,p.y);continue;}
            const radius=p.size*.7+2;
            for(let y=Math.floor((p.y-radius)/96);y<=Math.floor((p.y+radius)/96);y++){
                for(let x=Math.floor((p.x-radius)/96);x<=Math.floor((p.x+radius)/96);x++){
                    const key=x+","+y;
                    if(!sleeping.has(key))sleeping.set(key,{x,y,items:[]});
                    sleeping.get(key).items.push(p);
                }
            }
        }
        for(const key of this.leafTiles.keys())if(!sleeping.has(key))this.leafTiles.delete(key);
        for(const [key,{x,y,items}] of sleeping){
            const signature=JSON.stringify(items.map(p=>[p.x,p.y,p.size,p.angle,p.turn,p.color,p.opacity,p.flatten,p.curled]));
            let tile=this.leafTiles.get(key);
            if(!tile||tile.scale!==scale){
                tile={scale,canvas:this.newCanvas(ctx,Math.ceil(96*scale),Math.ceil(96*scale))};
                this.leafTiles.set(key,tile);
            }
            if(tile.signature!==signature){
                const cached=tile.canvas.getContext("2d");
                cached.setTransform(scale,0,0,scale,0,0);cached.clearRect(0,0,96,96);
                for(const p of items)draw(cached,p,p.x-x*96,p.y-y*96);
                tile.signature=signature;
            }
            ctx.drawImage(tile.canvas,x*96,y*96,96,96);
        }
        for(const p of moving)draw(ctx,p,p.x,p.y);
    }
    draw(ctx,state){
        if(!state.cells?.length)return;
        const scale=canvasScale(ctx), pixels=state.cell*scale;
        if(Math.abs(pixels-Math.round(pixels))<1e-8){
            this.drawLayers(ctx,state,scale);
            return;
        }
        const cacheScale=Math.ceil(pixels)/state.cell;
        const width=state.width*cacheScale,height=state.height*cacheScale;
        const w=Math.ceil(width),h=Math.ceil(height);
        const canvas=this.composite??=this.newCanvas(ctx,w,h);
        if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;this.painted=undefined;}
        const appearance=state.revision+":"+state.geometryRevision+":"+cacheScale;
        if(this.state!==state||this.painted!==appearance||state.leafItems?.size||state.leafItems?.length){
            const cached=canvas.getContext("2d");
            cached.setTransform(cacheScale,0,0,cacheScale,0,0);
            cached.clearRect(0,0,w/cacheScale,h/cacheScale);
            this.drawLayers(cached,state,cacheScale);
            this.painted=appearance;
        }
        ctx.drawImage(canvas,0,0,width,height,0,0,state.width,state.height);
    }
    grainColor(p,mask,x,y,shadeAt){
        // The grain's small variation travels with it, never flickers with
        // position or time. Bound the palette to keep cached drawing batched.
        let hash=Math.imul(p.id,0x45d9f3b);
        hash=Math.imul(hash^(hash>>>16),0x45d9f3b);
        let shade=((hash^(hash>>>16))>>>0)%3-1;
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
        const kind=p.kind, base=kind==="snow"?"#eff7ff":p.color||"#8e5b30",key=`${kind}:${base}:${shade}`;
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
    drawGrain(ctx,x,y,left,top,mask,kind,height,width,onBase) {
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

}
const materialRenderers=new WeakMap();
function materialRendererFor(world){
    let renderer=materialRenderers.get(world);
    if(!renderer){renderer=new MaterialRenderer();materialRenderers.set(world,renderer);}
    return renderer;
}
