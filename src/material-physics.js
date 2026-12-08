const uprightSnow = g => g.y > 0 && Math.abs(g.x) < .25;
const accumulationBudget = 1000;
const materialMemoryCeiling = 20_000;
const leafAccumulationCost = 10;
const materialShadingOffsets = [[0,0],[-1,0],[1,0],[0,-1],[0,1],[1,1],[2,2],[3,3]];

function curvedTop(shape, x) {
    if (!shape) return 0;
    x += shape.inset;
    if (x < shape.tl[0] && shape.tl[0] > 0) {
        const t = Math.max(-1, Math.min(1, (x - shape.tl[0]) / shape.tl[0]));
        return shape.tl[1] * (1 - Math.sqrt(1 - t * t));
    }
    if (x > shape.width - shape.tr[0] && shape.tr[0] > 0) {
        const t = Math.max(-1, Math.min(1, (x - shape.width + shape.tr[0]) / shape.tr[0]));
        return shape.tr[1] * (1 - Math.sqrt(1 - t * t));
    }
    return 0;
}

function curvedBottom(shape,x){
    if(!shape)return 0;
    return curvedTop({width:shape.width,inset:shape.inset,tl:shape.bl??shape.tl,tr:shape.br??shape.tr},x);
}

// Compare against the last accepted angle, so slow cumulative tilts count.
// Start and running bounds differ; hand tremor does not repeatedly wake a bank.
class GravityGate {
    constructor() { this.angle = 0; }
    accept(gravity, running = false) {
        const angle = Math.atan2(gravity.x, gravity.y);
        const delta = Math.atan2(Math.sin(angle - this.angle), Math.cos(angle - this.angle));
        if (Math.abs(delta) < (running ? 1.5 : 4) * Math.PI / 180) return false;
        this.angle = angle;
        return true;
    }
}

// A persistent priority queue of awake particles. A sweep runs downstream to
// upstream and survives frame-budget boundaries. Already processed particles
// wait for the next sweep, so the bottom of a pile cannot starve its top.
class GravityActiveSet extends Set {
    constructor(point) {
        super();this.point=point;this.gravity={x:0,y:1};this.ready=[];this.later=[];
        this.tickets=new Map();this.visited=new Set();this.serial=0;
    }
    ahead(a,b){return a.depth>b.depth||a.depth===b.depth&&a.serial<b.serial;}
    push(heap,entry){
        let i=heap.length;heap.push(entry);
        while(i){const parent=(i-1)>>1;if(!this.ahead(entry,heap[parent]))break;heap[i]=heap[parent];i=parent;}heap[i]=entry;
    }
    pop(heap){
        const first=heap[0],last=heap.pop();if(!heap.length)return first;
        let i=0;while(i*2+1<heap.length){let child=i*2+1;if(child+1<heap.length&&this.ahead(heap[child+1],heap[child]))child++;
            if(!this.ahead(heap[child],last))break;heap[i]=heap[child];i=child;}heap[i]=last;return first;
    }
    prune(heap){while(heap.length&&this.tickets.get(heap[0].key)!==heap[0])this.pop(heap);}
    add(key){
        if(this.has(key))return this;
        super.add(key);const p=this.point(key);
        const entry={key,depth:(p?.x??0)*this.gravity.x+(p?.y??0)*this.gravity.y,serial:this.serial++};
        this.tickets.set(key,entry);this.push(this.visited.has(key)?this.later:this.ready,entry);return this;
    }
    delete(key){this.tickets.delete(key);return super.delete(key);}
    clear(){super.clear();this.ready=[];this.later=[];this.tickets.clear();this.visited.clear();}
    reorder(gravity=this.gravity){
        this.gravity={...gravity};const keys=[...this];this.clear();for(const key of keys)this.add(key);
    }
    begin(){
        // Drop stale heap entries after a large wipe or many local wakes.
        if(this.ready.length+this.later.length>this.size*3+128){
            this.ready=this.ready.filter(e=>this.tickets.get(e.key)===e);
            this.later=this.later.filter(e=>this.tickets.get(e.key)===e);
            const ready=this.ready,later=this.later;this.ready=[];this.later=[];
            for(const e of ready)this.push(this.ready,e);for(const e of later)this.push(this.later,e);
        }
        this.prune(this.ready);
        if(!this.ready.length){this.ready=this.later;this.later=[];this.visited.clear();this.prune(this.ready);}
    }
    take(){
        this.prune(this.ready);if(!this.ready.length)return undefined;
        const entry=this.pop(this.ready);this.delete(entry.key);this.visited.add(entry.key);return entry.key;
    }
}

// The floor extends past the viewport, but only its visible segment can
// collect material. At exactly 45 degrees, prefer the top or bottom edge.
function bottomContact(x0, y0, x1, y1, width, height, gravity, reach = 0) {
    const vertical = Math.abs(gravity.y) >= Math.abs(gravity.x);
    const component = vertical ? gravity.y : gravity.x;
    const direction = Math.sign(component);
    const start = vertical ? y0 : x0;
    const end = vertical ? y1 : x1;
    const edge = direction > 0 ? (vertical ? height : width) : 0;
    const advance = (end - start) * direction;
    if (advance <= 0) return null;

    const distance = (edge - start) * direction;
    const crossStart = vertical ? x0 : y0;
    const crossDelta = vertical ? x1 - x0 : y1 - y0;
    const span = vertical ? width : height;
    const touch = Math.max(0, (distance - reach * Math.abs(component)) / advance);
    const cross = crossStart + crossDelta * touch;
    if (touch <= 1 && cross >= 0 && cross < span) {
        return { t: touch, x: x0 + (x1 - x0) * touch, y: y0 + (y1 - y0) * touch, boundary: true };
    }

    const t = Math.max(0, distance / advance);
    if (t > 1) return null;
    const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
    const position = crossStart + crossDelta * t;
    return { t, x, y, boundary: true, discard: position < 0 || position >= span };
}

// Walk the cells the segment actually enters, in order of boundary crossing.
// At an exact corner only the diagonal cell has interior on the segment.
function* crossedCells(x, y, dx, dy, end = 1) {
    let column = Math.floor(x), row = Math.floor(y);
    const sx = Math.sign(dx), sy = Math.sign(dy);
    const stepX = sx ? 1 / Math.abs(dx) : Infinity;
    const stepY = sy ? 1 / Math.abs(dy) : Infinity;
    let tx = sx ? ((sx > 0 ? column + 1 : column) - x) / dx : Infinity;
    let ty = sy ? ((sy > 0 ? row + 1 : row) - y) / dy : Infinity;
    if (tx!==0&&ty!==0) yield { x:column, y:row, t:0 };
    while (Math.min(tx, ty) <= end) {
        const t = Math.min(tx, ty);
        if (tx === t) { column += sx; tx += stepX; }
        if (ty === t) { row += sy; ty += stepY; }
        yield { x:column, y:row, t };
    }
}

// Settled snow and mulch occupy explicit 2D cells. Obstacles stay fixed as gravity changes.
class MaterialGrid {
    constructor(kind, cell = 3, flat = true, separated = false) {
        this.kind = kind;
        this.cell = cell;
        this.flat = flat;
        this.separated = separated;
        this.revision = 0;
        this.geometryRevision = 0;
        this.width = this.height = this.cols = this.rows = 0;
        this.particles = new Map();
        this.nextId = 1;
        this.active = new GravityActiveSet(id=>this.particles.get(id));
        this.time = 0;
        this.appearanceRevision = 0;
        this.frontier = new Set();
        this.pending = new Set();
        if (!separated) this.tiles = new Map();
        this.gravity = { x: 0, y: 1 };
        this.gate = new GravityGate();
        this.tileCells = 32;
        this.anchors = new Map();
        if (!separated) this.shadeColors = new Map();
        this.clock = () => globalThis.performance?.now() ?? Date.now();
    }

    index(x, y) { return x < 0 || y < 0 || x >= this.cols || y >= this.rows ? -1 : y * this.cols + x; }
    takeActive() {
        return this.active.take();
    }
    coordinates(x, y) { return { x: Math.floor(x / this.cell), y: Math.floor(y / this.cell) }; }
    localGrain(x,y) { return this.particles.get(this.cells[this.index(x,y)]); }
    grainAt(x,y) { return this.localGrain(x,y) ?? (this.flat ? undefined : this.platforms?.grainAt(x,y)); }
    leafAt(index) {
        if (!this.leafCells) return;
        return this.leafCells?.get(index) ?? this.platforms?.leafAt(index % this.cols,Math.floor(index / this.cols));
    }
    blocked(x, y) {
        const index = this.index(x, y);
        return index < 0 || !!this.solid[index] || (!this.rebuilding && !!this.leafAt(index));
    }
    empty(x, y) {
        const index=this.index(x,y);
        if (index<0) return false;
        if (this.flat) return !this.materialCodes[index]&&!this.solid[index]&&!this.platforms?.faceOwners?.[index]&&
            (this.rebuilding||!this.leafAt(index));
        return !this.grainAt(x,y)&&!this.blocked(x,y)&&!this.platforms?.at(x,y);
    }
    writeCell(index,id,kind) {
        if (this.separated && this.cells[index]!==id) {
            this.revision++;
            this.changes?.push(index);
        }
        this.cells[index]=id;
        if (this.flat) this.materialCodes[index]=id?(kind==="snow"?1:2):0;
    }
    *boundaryIn(left,top,right,bottom) {
        const {cols,rows,cells,particles}=this;
        for(let y=Math.max(0,top);y<=Math.min(rows-1,bottom);y++){
            const offset=y*cols;
            for(let x=Math.max(0,left);x<=Math.min(cols-1,right);x++){
                const i=offset+x,id=cells[i];
                if(id&&(x===0||x===cols-1||y===0||y===rows-1||
                    !cells[i-1]||!cells[i+1]||!cells[i-cols]||!cells[i+cols])) yield particles.get(id);
            }
        }
    }
    setAnchor(p, owner) {
        if (p.anchor === owner) return;
        const previous=this.anchors.get(p.anchor);previous?.delete(p.id);if(previous&&!previous.size)this.anchors.delete(p.anchor);
        p.anchor = owner || 0;
        if (p.anchor) {
            if (!this.anchors.has(p.anchor)) this.anchors.set(p.anchor, new Set());
            this.anchors.get(p.anchor).add(p.id);
        }
    }

    refreshFrontier(id) {
        const p = this.particles.get(id);
        if (!p || this.pending.has(id)) { this.frontier.delete(id); return; }
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if ((dx || dy) && this.empty(p.x + dx, p.y + dy)) { this.frontier.add(id); return; }
        }
        this.frontier.delete(id);
    }
    wakeAt(x, y) {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const index = this.index(x + dx, y + dy), id = index >= 0 ? this.cells[index] : 0;
            if (id) { this.active.add(id); this.frontier.add(id); }
        }
    }
    wakeRegion(left, top, right, bottom) {
        const a = this.coordinates(left, top), b = this.coordinates(right, bottom);
        for (let y = Math.max(0, a.y - 1); y <= Math.min(this.rows - 1, b.y + 1); y++) {
            for (let x = Math.max(0, a.x - 1); x <= Math.min(this.cols - 1, b.x + 1); x++) this.wakeAt(x, y);
        }
    }
    reflow() { for (const id of this.frontier) this.active.add(id); if(this.separated)return; for (const tile of this.tiles.values()) { tile.dirty = true; tile.fullDirty = true; tile.canvas = null; } }
    setGravity(gravity) {
        if (!this.gate.accept(gravity, this.active.size > 0)) return false;
        if (uprightSnow(this.gravity) !== uprightSnow(gravity)) {
            if (this.separated) this.geometryRevision++;
            else {
                this.appearanceRevision++;
                for (const tile of this.tiles.values()) tile.dirty = tile.fullDirty = true;
            }
        }
        this.gravity = { ...gravity };
        this.active.reorder(gravity);
        for (const id of this.frontier) this.active.add(id);
        return true;
    }

    unplace(p, transferring=false) {
        if (!transferring) this.platforms?.releaseGrainDependents(p);
        const index = this.index(p.x, p.y);
        if (p.deposit) {
            this.platforms.removeGrain(p);
            this.wakeAt(p.x,p.y);
            return;
        }
        if (index >= 0 && this.cells[index] === p.id) {
            this.writeCell(index,0);
            if (!this.solid[index]) this.onSupportRemoved?.(index);
        }
        if (!this.separated) {
            this.detach(p); this.dirty(p.x, p.y);
        }
        this.wakeAt(p.x, p.y);
        if (!this.separated) this.updateLegacyBoundary?.(p.x,p.y);
    }
    place(p, x, y, radius = 4) {
        x = Math.max(0, Math.min(this.cols - 1, x)); y = Math.max(0, Math.min(this.rows - 1, y));
        let target = null;
        for (let ring = 0; ring <= radius && !target; ring++) {
            let best = -Infinity;
            for (let dy = -ring; dy <= ring; dy++) for (let dx = -ring; dx <= ring; dx++) {
                    if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring || !this.empty(x + dx, y + dy) ||
                        p.landingDivider&&this.platforms?.allowsPlacement(p,x+dx,y+dy)===false) continue;
                // Prefer free cells above the impact point, rather than inside a bank.
                const score = -(dx * this.gravity.x + dy * this.gravity.y);
                if (score > best) { best = score; target = { x: x + dx, y: y + dy }; }
            }
        }
        if (!target) { p.x = x; p.y = y; this.pending.add(p.id); this.active.delete(p.id); this.frontier.delete(p.id); return false; }
        p.x = target.x; p.y = target.y;
        p.landingDivider=0;
        this.writeCell(this.index(p.x,p.y),p.id,p.kind);
        this.pending.delete(p.id);
        if (!this.separated) this.attach(p);
        this.active.add(p.id);
        if (!this.separated) this.dirty(p.x, p.y);
        this.wakeAt(p.x, p.y);
        return true;
    }
    add(x, y, grain = {}, fromLeaf = false) {
        const kind = grain.kind ?? this.kind;
        if(this.canAccumulate&&!this.canAccumulate(fromLeaf,kind))return null;
        const p = { ...grain, id: this.nextId++, kind, mass: grain.mass ?? 1, anchor: 0, moving: false, falling: false, lastTime: this.time, phaseX: 0, phaseY: 0 };
        this.particles.set(p.id, p);
        this.onAccumulate?.(p);
        this.setAnchor(p, grain.anchor ?? 0);
        const cell = this.coordinates(x, y);
        this.place(p, cell.x, cell.y);
        return p;
    }
    remove(p) {
        if (!this.particles.has(p.id)) return;
        if (!this.pending.has(p.id)) {
            const {deposit,x,y}=p;
            this.unplace(p);
            if (deposit) this.platforms.disturbNeighbors(deposit,x,y);
        }
        this.setAnchor(p, 0); this.particles.delete(p.id); this.active.delete(p.id); this.pending.delete(p.id); this.frontier.delete(p.id);
        this.onRemove?.(p);
    }
    resize(width, height, transform) {
        if (!width || !height || !transform && width === this.width && height === this.height) return;
        this.platforms?.clear();
        const positions = [...this.particles.values()].map(p => {
            const point = { x: (p.x + 0.5) * this.cell, y: (p.y + 0.5) * this.cell };
            return { p, point: transform ? transform(point) : point };
        });
        this.width = width; this.height = height;
        this.cols = Math.max(1,Math.ceil(width / this.cell)); this.rows = Math.max(1,Math.ceil(height / this.cell));
        this.cells = new Uint32Array(this.cols * this.rows);
        if (this.flat) this.materialCodes=new Uint8Array(this.cells.length);
        this.solid = new Uint8Array(this.cells.length); this.owners = new Uint32Array(this.cells.length);
        this.active.clear(); this.frontier.clear(); this.pending.clear();
        if (this.separated) { this.geometryRevision++; this.changes?.reset(); }
        else this.tiles.clear();
        this.rebuilding = true;
        for (const { p, point } of positions) {
            const cell = this.coordinates(point.x, point.y);
            p.phaseX=p.phaseY=0;
            if (this.flat) this.setAnchor(p,0);
            this.place(p, cell.x, cell.y, 2);
        }
        this.rebuilding = false;
        this.redistributeOverflow();
    }

    redistributeOverflow() {
        if (!this.pending.size) return;
        // A changed viewport can squeeze many cells against one edge. Find
        // nearby space in one breadth-first pass during resize, rather than
        // hiding those cells in a retry queue for seconds after every turn.
        const packets=[...this.pending].map(id=>this.particles.get(id));
        const seen=new Uint8Array(this.cells.length),queue=new Int32Array(this.cells.length);
        let head=0,tail=0,placed=0;
        const enqueue=index=>{if(index>=0&&!seen[index]){seen[index]=1;queue[tail++]=index;}};
        for(const p of packets)enqueue(this.index(p.x,p.y));
        while(head<tail&&placed<packets.length){
            const index=queue[head++],x=index%this.cols,y=Math.floor(index/this.cols);
            if(this.empty(x,y))this.place(packets[placed++],x,y,0);
            enqueue(this.index(x-1,y));enqueue(this.index(x+1,y));
            enqueue(this.index(x,y-1));enqueue(this.index(x,y+1));
        }
    }

    updateSolids(solid, owners, movements) {
        const moving = [];
        for (const [owner, delta] of movements) {
            if (delta && !delta.columns && !delta.rows) continue;
            for (const id of [...(this.anchors.get(owner) ?? [])]) {
                const p = this.particles.get(id); if (!p) continue;
                if (!delta) { this.setAnchor(p, 0); this.active.add(id); continue; }
                if (!this.pending.has(id)) this.unplace(p);
                moving.push({ p, x: p.x + delta.columns, y: p.y + delta.rows });
            }
        }
        const previous = this.solid;
        this.solid = solid; this.owners = owners;
        if (this.separated) this.geometryRevision++;
        for (const item of moving) this.place(item.p, item.x, item.y, 6);
        this.onObstaclesChanged?.(previous, solid);
        const cols = this.cols, rows = this.rows;
        // Scrolling moves many obstacle cells through empty space. Check only
        // occupied cells, their immediate supports, and the short cast shadows.
        for (const p of this.particles.values()) {
            if (this.pending.has(p.id)) continue;
            const { x, y } = p, index = y * cols + x;
            if (solid[index] && !previous[index]) {
                this.unplace(p);
                this.place(p, x, y, 8);
                continue;
            }
            for (let d = 1; d <= 3 && x >= d && y >= d; d++) {
                const shadow = index - d * (cols + 1);
                if (solid[shadow] === previous[shadow]) continue;
                if (!this.separated) this.dirty(x, y);
                break;
            }
            if (this.active.has(p.id) && this.frontier.has(p.id)) continue;
            const left = Math.max(0, x - 1), right = Math.min(cols - 1, x + 1);
            const bottom = Math.min(rows - 1, y + 1);
            checkSupports: for (let cy = Math.max(0, y - 1); cy <= bottom; cy++) {
                for (let cx = left; cx <= right; cx++) {
                    const neighbor = cy * cols + cx;
                    if (solid[neighbor] === previous[neighbor]) continue;
                    this.active.add(p.id);
                    this.frontier.add(p.id);
                    break checkSupports;
                }
            }
        }
        this.pendingRetry = true;
    }
    retryPending(budget) {
        if (!this.pending.size) return;
        const room = this.cells.length - this.particles.size + this.pending.size;
        if (room <= 0) return;
        let attempts = Math.min(12, this.pending.size);
        for (const id of this.pending) {
            if (!attempts-- || budget.remaining < 40 ||
                (this.separated&&this.clock()>=(budget.deadline??Infinity))) break;
            const p = this.particles.get(id);
            budget.remaining -= 40;
            if (this.place(p, p.x, p.y, 2)) continue;
            if (p.landingDivider) continue;
            // A bounded sweep finds distant room after a viewport shrinks.
            for (let i = 0; i < 32; i++) {
                const index = (this.freeCursor ?? 0) % this.cells.length;
                this.freeCursor = index + 1;
                const x = index % this.cols, y = Math.floor(index / this.cols);
                if (this.empty(x, y)) { this.place(p, x, y, 0); break; }
            }
        }
    }
    step(seconds, budget = { remaining: 1600 }) {
        this.time += seconds;
        this.retryPending(budget);
        this.active.begin(budget.remaining===Infinity&&budget.deadline===Infinity);
        this.updated=0;
        const count = this.active.size ? Math.max(0,budget.remaining) : 0;
        const deadline = budget.deadline ?? (count ? this.clock() + 1.2 : Infinity);
        const g = this.gravity;
        const settleSnowOnContact = uprightSnow(g)&&this.platforms?.records.size;
        const maxStep = Math.min(0.25, Math.max(0.12, seconds));
        const directions = [[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]];
        for (let checked = 0; checked < count; checked++) {
            if (this.separated) {
                if (deadline!==Infinity&&!(checked%8)&&this.clock()>=deadline) break;
            } else if (checked && !(checked % 16) && this.clock() >= deadline) break;
            const id = this.takeActive();if(id===undefined)break;budget.remaining--;this.updated++;
            const p = this.particles.get(id); if (!p || this.pending.has(id)) continue;
            if (this.solid[this.index(p.x, p.y)]) { const x=p.x,y=p.y;this.unplace(p);this.place(p,x,y,8);continue; }
            const dt = Math.min(maxStep, Math.max(0, this.time - (p.lastTime ?? this.time-seconds)));
            p.lastTime = this.time;
            if (!dt) { this.active.add(id); continue; }
            const permitted = (x,y,fromX=p.x,fromY=p.y) => this.empty(x,y) &&
                !(x!==fromX&&y!==fromY&&this.blocked(x,fromY)&&this.blocked(fromX,y));
            // Swept free fall: check every crossed cell, but update occupancy,
            // caches and neighbours only at the two endpoints. Powder falls
            // much faster than flakes without tunnelling through thin ledges.
            p.fallSpeed = Math.min(660, (p.fallSpeed ?? 180) + 1100*dt);
            const distance = p.fallSpeed*dt/this.cell;
            const travelX=g.x*distance,travelY=g.y*distance;
            const x0=p.x+.5+p.phaseX,y0=p.y+.5+p.phaseY;
            let target=null,blocked=false,lastX=p.x,lastY=p.y;
            for(const {x,y} of crossedCells(x0,y0,travelX,travelY)){
                if(x===lastX&&y===lastY)continue;
                if(!permitted(x,y,lastX,lastY)){blocked=true;break;}
                target={x,y};lastX=x;lastY=y;
            }
            p.phaseX=blocked?0:x0+travelX-lastX-.5;
            p.phaseY=blocked?0:y0+travelY-lastY-.5;
            p.falling=!!target;
            if(!target&&blocked){
                const dx=Math.round(g.x),dy=Math.round(g.y);
                const below=this.index(p.x+dx,p.y+dy);
                const support=below>=0?this.grainAt(p.x+dx,p.y+dy):null;
                p.fallSpeed=undefined;
                const friction=p.kind==="snow"?(p.moving?0.35:0.5):(p.moving?0.25:0.38);
                let best=friction;
                const side = p.id % 2 ? -1 : 1;
                for(const [x,y] of directions){
                    const downhill=(x*g.x+y*g.y)/Math.hypot(x,y);
                    if((downhill>best||target&&downhill===best&&(x*g.y-y*g.x)*side>0)&&permitted(p.x+x,p.y+y)){
                        best=downhill;target={x:p.x+x,y:p.y+y};
                    }
                }
                // A moving grain below must not suppress a valid downhill
                // escape. Wait only when down AND the downhill diagonals are
                // blocked. Strictly positive downhill projection rules out
                // horizontal-only spreading relative to gravity.
                if(support?.falling){
                    p.falling=true;
                    if(!target){this.active.add(id);continue;}
                }
            }
            if(target){
                const movedDown=target.y>p.y;
                this.unplace(p);p.x=target.x;p.y=target.y;p.moving=true;
                this.setAnchor(p,0);this.writeCell(this.index(p.x,p.y),id,p.kind);
                if (!this.separated) { this.attach(p); this.dirty(p.x,p.y); }
                this.wakeAt(p.x,p.y);
                if (settleSnowOnContact&&p.kind==="snow"&&movedDown&&this.platforms.settleSnowContact(p)) continue;
                this.active.add(id);
            }else if(!blocked){
                // Preserve fractional motion instead of sleeping at low dt.
                this.active.add(id);
            }else{
                p.moving=false;p.falling=false;p.phaseX=p.phaseY=0;
                const below=this.index(p.x+Math.round(g.x),p.y+Math.round(g.y));
                const bx=p.x+Math.round(g.x),by=p.y+Math.round(g.y);
                const support=this.grainAt(bx,by);
                const body=below>=0&&this.platforms&&this.leafAt(below)?.values().next().value;
                const owner=below>=0?this.owners[below]||this.platforms?.at(bx,by)?.id||support?.anchor||body?.anchor||0:0;
                this.setAnchor(p,owner);
                if (!owner || !this.platforms?.joinGrain(p,support??body)) this.refreshFrontier(id);
            }
        }
    }

    hitCell(x, y, flake, leaf, skipNav) {
        const index = this.index(x, y);
        if (index < 0) return null;
        if (this.solid[index] && !(skipNav && this.owners[index] === 1)) {
            return { owner: this.owners[index], index };
        }
        const p = this.grainAt(x, y);
        if (p) {
            if (!(flake && p?.falling) && !(skipNav && p?.anchor === 1)) {
                return { owner: p?.anchor ?? 0, particle: p.id, index };
            }
        }
        const occupants = leaf && this.leafAt(index);
        if (occupants) {
            for (const body of occupants) {
                if (leaf.skipNav && body.anchor === 1) continue;
                const p = leaf.body;
                if (p && (body === p || (body.x - p.x) * leaf.gravity.x + (body.y - p.y) * leaf.gravity.y <= 0)) continue;
                return { owner: body.anchor, body, index };
            }
        }
        return null;
    }
    contact(x0, y0, x1, y1, reach = 0, flake = false, leaf, skipNav = leaf?.skipNav, previousAir, airGravity) {
        const dx = x1 - x0, dy = y1 - y0, g = leaf?.gravity ?? airGravity ?? this.gravity;
        const moving=previousAir&&this.platforms?.motions.size;
        const sweep=moving&&this.platforms.airContact(previousAir,x1,y1,reach,g,skipNav);
        if (leaf && dx * g.x + dy * g.y <= 0) return sweep||null;
        const bottom = bottomContact(x0, y0, x1, y1, this.width, this.height, g, reach);
        const stationary = this.platforms?.stationaryContact(x0,y0,x1,y1,reach,g,skipNav,moving);
        let first = bottom;
        for (const hit of [sweep, stationary]) if (hit && (!first || hit.t < first.t)) first = hit;
        const cell = this.cell;
        for (const {x,y,t} of crossedCells((x0+g.x*reach)/cell,(y0+g.y*reach)/cell,dx/cell,dy/cell,first?.t??1)) {
            const hit = this.hitCell(x,y,flake,leaf,skipNav);
            if (!hit) continue;
            const rest = leaf && t ? Math.max(0,t-.01/Math.hypot(dx,dy)) : t;
            return { ...hit,t,x:x0+dx*rest,y:y0+dy*rest,skipNav };
        }
        if (leaf && first===stationary && first?.t) {
            const rest=Math.max(0,first.t-.01/Math.hypot(dx,dy));
            return {...first,x:x0+dx*rest,y:y0+dy*rest};
        }
        return first;
    }
    wipe(x,y,radius) {
        const a=this.coordinates(x-radius,y-radius),b=this.coordinates(x+radius,y+radius);
        for(let cy=Math.max(0,a.y);cy<=Math.min(this.rows-1,b.y);cy++)for(let cx=Math.max(0,a.x);cx<=Math.min(this.cols-1,b.x);cx++){
            const p=this.grainAt(cx,cy);
            if(p&&Math.hypot((cx+0.5)*this.cell-x,(cy+0.5)*this.cell-y)<radius)this.remove(p);
        }
        for(const id of [...this.pending]){const p=this.particles.get(id);if(Math.hypot((p.x+0.5)*this.cell-x,(p.y+0.5)*this.cell-y)<radius)this.remove(p);}
    }

}

function leafReach(p) {
    return p.size * (p.curled ? 0.22 : 0.25);
}

function isLeafGround(hit) {
    return hit.boundary || (hit.particle && !hit.owner);
}

class LeafBodies {
    constructor(grid) {
        this.material = grid;
        this.items = new Set(); this.active = new GravityActiveSet(p=>p); this.hash = new Map();
        this.capacityUsed=0;
        this.time=0;
        if (!grid.separated) this.tiles = new Map();
        this.pendingPressure = new Set(); this.compacting = new Set();
        this.gravity = {x:0,y:1}; this.gate = new GravityGate(); this.pressureTime = 0;
        this.occupied = grid.leafCells = new Map();
        this.supportedByCell = new Map();
        grid.onSupportRemoved = index => {
            for (const p of this.supportedByCell.get(index) ?? []) this.releaseSupport(p);
        };
        grid.onObstaclesChanged = (previous, solid) => {
            for (const index of this.supportedByCell.keys()) {
                if (previous[index] && !solid[index]) grid.onSupportRemoved(index);
            }
        };
    }
    keys(p,x=p.x,y=p.y,pad=0) {
        const keys=[];
        for(let cy=Math.floor((y-p.ry-pad)/20);cy<=Math.floor((y+p.ry+pad)/20);cy++)for(let cx=Math.floor((x-p.rx-pad)/20);cx<=Math.floor((x+p.rx+pad)/20);cx++)keys.push(`${cx},${cy}`);
        return keys;
    }
    index(p){if(p.deposit)return;p.keys=this.keys(p);for(const key of p.keys){if(!this.hash.has(key))this.hash.set(key,new Set());this.hash.get(key).add(p);}}
    unindex(p){for(const key of p.keys??[]){const bucket=this.hash.get(key);bucket?.delete(p);if(!bucket?.size)this.hash.delete(key);}}
    nearby(p,x=p.x,y=p.y,pad=0){const found=new Set();for(const key of this.keys(p,x,y,pad))for(const q of this.hash.get(key)??[])if(q!==p)found.add(q);this.material.platforms?.nearbyLeaves(p,x,y,pad,found);return found;}
    markSupported(p, hit, seekLower = true) {
        const grid = this.material, g = this.gravity, cell = grid.cell, radius = leafReach(p);
        // Check the two neighboring positions for support one cell farther downhill.
        // A drop beyond that reach leaves the original ledge available to the leaf.
        if (!hit.boundary && seekLower) {
            const x = p.x, y = p.y, drop = cell + 0.02;
            const options = { gravity:g, body:p, skipNav:hit.skipNav };
            let bestDepth = 0.1;
            for (const side of [-1, 1]) {
                const sx = x + g.y * cell * side, sy = y - g.x * cell * side;
                if (sx < 0 || sx >= grid.width || sy < 0 || sy >= grid.height) continue;
                const candidate = grid.contact(sx, sy, sx + g.x * drop, sy + g.y * drop, radius, true, options);
                if (!candidate || candidate.discard) continue;
                const depth = (candidate.x - x) * g.x + (candidate.y - y) * g.y;
                if (depth > bestDepth) {
                    hit = candidate;
                    bestDepth = depth;
                }
            }
        }
        if (!hit.boundary) { p.x = hit.x; p.y = hit.y; }
        if (isLeafGround(hit)) {
            this.crumble(p);
            return;
        }
        p.support = hit;
        let dependents;
        if (hit.body) dependents = hit.body.dependents ??= new Set();
        else if (hit.particle && grid.platforms) dependents = grid.platforms.grainDependents(grid.particles.get(hit.particle));
        else if (hit.index !== undefined && !hit.platform) {
            if (!this.supportedByCell.has(hit.index)) this.supportedByCell.set(hit.index, new Set());
            dependents = this.supportedByCell.get(hit.index);
        }
        dependents?.add(p);
        p.anchor = hit.owner ?? 0;
        p.vx = p.vy = 0;
        grid.platforms?.joinLeaf(p);

        // Stamp a small circle into the same CSS-pixel grid used by mulch.
        const x0 = p.deposit ? p.localX : p.x, y0 = p.deposit ? p.localY : p.y;
        const occupied = p.deposit?.leafCells ?? this.occupied;
        const a = grid.coordinates(x0 - radius, y0 - radius);
        const b = grid.coordinates(x0 + radius, y0 + radius);
        p.occupiedCells = [];
        for (let y = a.y; y <= b.y; y++) for (let x = a.x; x <= b.x; x++) {
            const index = p.deposit ? depositCellKey(x,y) : grid.index(x, y);
            if (!p.deposit && index < 0) continue;
            const dx = x0 - Math.max(x * cell, Math.min((x + 1) * cell, x0));
            const dy = y0 - Math.max(y * cell, Math.min((y + 1) * cell, y0));
            if (dx * dx + dy * dy > radius * radius) continue;
            if (!occupied.has(index)) occupied.set(index,new Set());
            occupied.get(index).add(p);
            p.occupiedCells.push(index);
        }
        this.index(p);
        for (const q of this.nearby(p, p.x + g.x * 32, p.y + g.y * 32, 32)) this.pendingPressure.add(q);
        this.pendingPressure.add(p);
        this.sleep(p);
    }
    releaseSupport(p) {
        if (!p.support) return;
        const { body, index, particle } = p.support;
        if (body) body.dependents.delete(p);
        else if (particle && this.material.platforms) this.material.particles.get(particle)?.leafDependents?.delete(p);
        else {
            const dependents = this.supportedByCell.get(index);
            dependents?.delete(p);
            if (!dependents?.size) this.supportedByCell.delete(index);
        }
        p.support = null;
        p.anchor = 0;
        this.unindex(p);
        const radius = leafReach(p);
        const occupied = p.deposit?.leafCells ?? this.occupied;
        for (const cell of p.occupiedCells) {
            const occupants = occupied.get(cell);
            occupants.delete(p);
            if (!occupants.size) occupied.delete(cell);
        }
        p.occupiedCells = [];
        this.material.platforms?.leaveLeaf(p);
        this.material.platforms?.releaseGrainDependents(p);
        for (const dependent of p.dependents ?? []) this.releaseSupport(dependent);
        this.material.wakeRegion(p.x - radius, p.y - radius, p.x + radius, p.y + radius);
        this.wake(p);
    }
    wake(p){if(!this.items.has(p))return;if(!this.active.has(p)){if(!this.material.separated)this.uncache(p);p.simTime=this.time;}this.active.add(p);}
    sleep(p){
        this.active.delete(p);
        if(this.material.separated)return;
        this.cacheSleepingLeaf(p);
    }
    add(p,x,y,anchor=0,hit=null){
        if(this.items.has(p))return p;
        const cost=Math.max(leafAccumulationCost,Math.max(1,Math.round(p.size*p.size*0.2/(this.material.cell**2))));
        if(this.canAccumulate&&!this.canAccumulate(cost))return null;
        p.x=x;p.y=y;p.mass??=p.size*p.size/100;p.flatten??=1;p.rx=p.size/2;p.baseRy=p.size*(p.curled?0.28:0.32);p.ry=p.baseRy*p.flatten;
        p.vx??=0;p.vy??=0;p.angle??=(p.progress??0)*7.7;p.turn??=Math.cos((p.progress??0)*6.6);
        p.anchor=anchor;
        p.accumulationCost=cost;this.capacityUsed+=cost;
        this.items.add(p);
        this.onAccumulate?.(p);
        // Making room may have evicted the leaf or grain this one hit.
        if (hit && (!hit.body || this.items.has(hit.body)) && (!hit.particle || this.material.particles.has(hit.particle))) {
            this.markSupported(p, hit);
        }
        else this.wake(p);
        return p;
    }
    setGravity(g){
        if (!this.gate.accept(g, this.active.size > 0)) return;
        this.gravity = {...g};
        for (const p of this.items) this.releaseSupport(p);
        this.active.reorder(g);
    }
    resize(width,height,transform){
        for (const p of this.items) this.releaseSupport(p);
        for (const p of this.items) {
            if (transform) {
                const point = transform.point(p), v = transform.vector({x:p.vx,y:p.vy});
                Object.assign(p, point, {vx:v.x,vy:v.y,anchor:0});
                p.angle += transform.radians ?? 0;
            }
            p.x = Math.max(0, Math.min(width - 0.01, p.x));
            p.y = Math.max(0, Math.min(height - 0.01, p.y));
            this.wake(p);
        }
        this.active.reorder(this.gravity);
    }
    loadOn(p){
        const g=this.gravity,t={x:g.y,y:-g.x};let load=0;
        for(const q of this.nearby(p,p.x-g.x*32,p.y-g.y*32,40)){
            const dx=q.x-p.x,dy=q.y-p.y,above=-(dx*g.x+dy*g.y),across=Math.abs(dx*t.x+dy*t.y);
            if(above>p.ry&&above<64&&across<p.rx+q.rx)load+=q.mass*Math.max(0,1-across/(p.rx+q.rx));
        }
        const extent=p.rx+3;
        const a=this.material.coordinates(Math.min(p.x,p.x-g.x*64)-extent,Math.min(p.y,p.y-g.y*64)-extent);
        const b=this.material.coordinates(Math.max(p.x,p.x-g.x*64)+extent,Math.max(p.y,p.y-g.y*64)+extent);
        for(let y=Math.max(0,Math.min(a.y,b.y));y<=Math.min(this.material.rows-1,Math.max(a.y,b.y));y++)for(let x=Math.max(0,Math.min(a.x,b.x));x<=Math.min(this.material.cols-1,Math.max(a.x,b.x));x++){
            const q=this.material.grainAt(x,y);if(!q||q.falling)continue;
            const dx=(x+0.5)*this.material.cell-p.x,dy=(y+0.5)*this.material.cell-p.y;
            const above=-(dx*g.x+dy*g.y),across=Math.abs(dx*t.x+dy*t.y);
            if(above>p.ry&&above<64&&across<p.rx+this.material.cell/2)load+=q.mass;
        }
        return load;
    }
    crumble(p){
        if(!this.items.has(p))return;
        this.remove(p);
        this.depositMulch(p, p.x, p.y, true);
    }
    depositMulch(p, x, y, fromLeaf = false, anchor = 0) {
        const grid = this.material, g = this.gravity;
        const count = Math.max(1, Math.round(p.size * p.size * 0.2 / grid.cell ** 2));
        const mass = (p.mass ?? p.size * p.size / 100) / count;
        for (let i = 0; i < count; i++) {
            const offset = ((i + 0.5) / count - 0.5) * p.size;
            grid.add(x + offset * g.y, y - offset * g.x, {kind:"mulch", mass, color:p.color, anchor}, fromLeaf);
        }
    }
    compact(seconds,deadline=Infinity){
        this.pressureTime+=seconds;
        if(this.pressureTime<0.15||(deadline!==Infinity&&this.material.clock()>=deadline))return;
        const dt=this.pressureTime;this.pressureTime=0;
        const pending=new Set([...this.pendingPressure,...this.compacting]);this.pendingPressure.clear();let checks=0;
        for(const p of pending){if(checks++>=12||(deadline!==Infinity&&this.material.clock()>=deadline)){this.pendingPressure.add(p);continue;}if(!p.support){this.compacting.delete(p);continue;}
            const pressure=this.loadOn(p)/p.mass;p.damage=(p.damage??0)+Math.max(0,pressure-3)*dt/3;
            if(p.damage>=1){this.crumble(p);continue;}
            const target=Math.min(p.flatten,Math.max(0.38,1-Math.max(0,pressure-1.5)*0.15));
            if(p.flatten-target>0.001){
                p.flatten+=(target-p.flatten)*(1-Math.exp(-dt*2));p.ry=p.baseRy*p.flatten;
                if (!this.material.separated) this.dirtyCompressedLeaf(p);
                this.compacting.add(p);
            }
            else if(pressure<=3)this.compacting.delete(p);else this.compacting.add(p);
        }
    }
    step(seconds,budget){
        this.time += seconds;
        this.compact(seconds,this.material.separated?budget.bodyDeadline:Infinity);
        this.active.begin(budget.bodies===Infinity&&budget.bodyDeadline===Infinity);
        const grid = this.material, g = this.gravity;
        const vertical = Math.abs(g.y) >= Math.abs(g.x);
        const count = this.active.size ? (budget.bodies ?? 48) : 0;
        for (let i = 0; i < count; i++) {
            if ((i||grid.separated)&&budget.bodyDeadline!==Infinity&&grid.clock()>=(budget.bodyDeadline??Infinity)) break;
            const p = this.active.take();
            if (!p) break;
            // Retain time spent waiting in the budgeted queue.
            const dt = Math.min(0.25, Math.max(0, this.time - (p.simTime ?? this.time - seconds)));
            p.simTime = this.time;
            if (dt > 0) {
                if (p.duration) {
                    p.progress = (p.progress ?? 0) + dt / p.duration;
                    const speed = (grid.height + 32) / p.duration;
                    const flutter = (p.drift ?? 0) * 7.5 * Math.cos(p.progress * 7.5) / p.duration;
                    p.vx = g.x * speed + g.y * flutter;
                    p.vy = g.y * speed - g.x * flutter;
                    p.angle = p.progress * 7.7;
                    p.turn = Math.cos(p.progress * 6.6);
                } else {
                    const drag = Math.exp(-1.2 * dt);
                    p.vx = Math.max(-140, Math.min(140, (p.vx + g.x * 220 * dt) * drag));
                    p.vy = Math.max(-140, Math.min(140, (p.vy + g.y * 220 * dt) * drag));
                }
                const reach = leafReach(p);
                const x0 = vertical ? Math.max(0, Math.min(grid.width - 0.01, p.x)) : p.x;
                const y0 = vertical ? p.y : Math.max(0, Math.min(grid.height - 0.01, p.y));
                const x1 = x0 + p.vx * dt, y1 = y0 + p.vy * dt;
                const x = vertical ? Math.max(0, Math.min(grid.width - 0.01, x1)) : x1;
                const y = vertical ? y1 : Math.max(0, Math.min(grid.height - 0.01, y1));
                const hit = grid.contact(x0, y0, x, y, reach, true, { gravity:g, body:p });
                p.x = hit?.x ?? x;
                p.y = hit?.y ?? y;
                if (hit) {
                    if (hit.boundary) {
                        if (vertical) p.y = g.y > 0 ? grid.height - g.y * reach : -g.y * reach;
                        else p.x = g.x > 0 ? grid.width - g.x * reach : -g.x * reach;
                    }
                    this.markSupported(p, hit);
                }
            }
            if (this.items.has(p) && !p.support) this.active.add(p);
        }
    }
    remove(p){
        if (!this.items.delete(p)) return;
        this.capacityUsed -= p.accumulationCost;
        this.releaseSupport(p);
        if (!this.material.separated) this.uncache(p);
        this.active.delete(p);
        this.pendingPressure.delete(p);
        this.compacting.delete(p);
        this.onRemove?.(p);
    }
    wipe(x,y,radius){for(const p of this.items)if(Math.hypot(p.x-x,p.y-y)<radius+p.rx)this.remove(p);}

}

const depositCellKey = (x,y) => `${x},${y}`;
const grainNeighbors = [[0,-1],[0,1],[-1,0],[1,0]];

function platformDepth(p,tangent,vertical,sign) {
    if (vertical) {
        const x=tangent-p.left;
        if (x<0||x>=p.width) return null;
        if (p.ledgeOnly) return p.base;
        return sign>0?p.base+curvedTop(p.shape,x):p.base+p.height-curvedBottom(p.shape,x);
    }
    const y=tangent-p.base;
    if (y<0||y>=p.height) return null;
    if (!p.shape) return sign>0?p.left:p.left+p.width;
    const top=y< p.height/2;
    const corner=sign>0?(top?p.shape.tl:p.shape.bl):(top?p.shape.tr:p.shape.br);
    const depth=top?y:p.height-y;
    const inset=corner[1]&&depth<corner[1]
        ? corner[0]*(1-Math.sqrt(1-(1-depth/corner[1])**2)):0;
    const x=sign>0?Math.max(0,inset-p.shape.inset):Math.min(p.width,p.shape.width-p.shape.inset-inset);
    return p.left+x;
}

// Test the face seen by material moving downhill. The platform body has no
// collision perimeter. A moving platform uses this same test in its frame.
function platformContact(p,x0,y0,x1,y1,reach,g) {
    const vertical=Math.abs(g.y)>=Math.abs(g.x),sign=Math.sign(vertical?g.y:g.x);
    const dx=x1-x0,dy=y1-y0,advance=vertical?dy:dx;
    if (advance*sign<=0) return null;
    const start=vertical?x0+g.x*reach:y0+g.y*reach;
    const slide=vertical?dx:dy;
    const low=vertical?p.left:p.base,high=low+(vertical?p.width:p.height);
    let enter=0,exit=1;
    if (slide) {
        const a=(low-start)/slide,b=(high-start)/slide;
        enter=Math.max(0,Math.min(a,b));exit=Math.min(1,Math.max(a,b));
    } else if (start<low||start>=high) return null;
    if (enter>exit) return null;
    const nose=vertical?y0+g.y*reach:x0+g.x*reach;
    const near=vertical?p.base:p.left, far=near+(vertical?p.height:p.width);
    if (sign>0 ? nose+advance*exit<near||nose+advance*enter>far :
        nose+advance*exit>far||nose+advance*enter<near) return null;
    const distance=t=>{
        const tangent=Math.max(low,Math.min(high-1e-8,start+slide*t));
        return sign*(nose+advance*t-platformDepth(p,tangent,vertical,sign));
    };
    let before=enter,d0=distance(enter);
    const steps=p.shape?8:1;
    for (let i=1;i<=steps;i++) {
        const after=enter+(exit-enter)*i/steps,d1=distance(after);
        if (d0<=0&&d1>=0) {
            let t=before;
            if (d1!==d0) {
                if (!p.shape) t=before+(after-before)*(-d0)/(d1-d0);
                else {
                    let a=before,b=after;
                    for (let j=0;j<12;j++) {
                        const m=(a+b)/2;
                        if (distance(m)>=0) b=m;
                        else a=m;
                    }
                    t=b;
                }
            }
            return {x:x0+dx*t,y:y0+dy*t,t};
        }
        before=after;d0=d1;
    }
    return null;
}

class DepositPlatforms {
    constructor(grid,leaves) {
        this.grid=grid;
        this.leaves=leaves;
        this.records=new Map();
        this.offscreen=new Map();
        this.byOwner=new Map();
        this.groups=new Set();
        this.buckets=new Map();
        this.motions=new Map();
        this.motionBuckets=new Map();
    }
    clearMotion() {
        if (!this.motions.size) return;
        this.motions.clear();
        this.motionBuckets.clear();
    }
    clear() {
        // The viewport is being re-created. The caller places the released
        // material back into the resized field.
        for (const group of this.groups) this.release(group,false);
        this.groups.clear(); this.byOwner.clear(); this.records.clear(); this.offscreen.clear(); this.buckets.clear();
        this.faceOwners=this.nextFaceOwners=null;
        this.faceCells=[];this.nextFaceCells=[];
        this.clearMotion();
    }
    changeGravity() {
        for (const group of this.groups) this.release(group);
        this.index();
    }
    faceRow(p) {
        const y=p.base/this.grid.cell;
        if (uprightSnow(this.grid.gravity)) return Math.ceil(y);
        return p.ledgeOnly?Math.round(y):Math.ceil(y-0.5);
    }
    verticalFaceRow(p,x,depth=platformDepth(p,(x+.5)*this.grid.cell,true,Math.sign(this.grid.gravity.y))) {
        const {cell,gravity:g}=this.grid;
        if(depth===null)return undefined;
        if(p.ledgeOnly)return this.faceRow(p);
        return g.y>0
            ? Math.ceil(depth/cell-(uprightSnow(g)?.01:.5))
            : Math.floor(depth/cell-.5);
    }
    face(p,x,y) {
        const cell=this.grid.cell,g=this.grid.gravity;
        const px=(x+.5)*cell-p.left,py=(y+.5)*cell-p.base;
        if (Math.abs(g.y)>=Math.abs(g.x)) return y===this.verticalFaceRow(p,x);
        if (px< -cell || px>p.width+cell || py< -cell || py>p.height+cell) return false;
        if (p.ledgeOnly ? y!==this.faceRow(p) : py<0||py>=p.height) return false;
        const edge=g.x>0?p.left:p.left+p.width;
        const column=g.x>0?Math.ceil(edge/cell-.5):Math.floor(edge/cell-.5);
        // Walk inward only through a curved shoulder. The interior is never
        // stored in the collision field.
        if (!p.shape) return x===column;
        const direction=Math.sign(g.x);
        const inside=c=>{
            const offset=(c+.5)*cell-p.left;
            return offset>=0&&offset<p.width&&py>=curvedTop(p.shape,offset)&&py<p.height-curvedBottom(p.shape,offset);
        };
        return inside(x)&&!inside(x-direction);
    }
    index() {
        this.buckets.clear();
        for (const p of this.records.values()) {
            const first=Math.floor(p.left/64),last=Math.floor((p.left+p.width)/64);
            for (let band=first;band<=last;band++) {
                if (!this.buckets.has(band)) this.buckets.set(band,[]);
                this.buckets.get(band).push(p);
            }
        }
        if (this.grid.flat) this.indexFaces();
    }
    indexFaces() {
        const {grid}=this;
        if (!grid.cells) return;
        if (this.faceOwners?.length!==grid.cells.length) {
            this.faceOwners=new Uint32Array(grid.cells.length);
            this.nextFaceOwners=new Uint32Array(grid.cells.length);
            this.faceCells=[];this.nextFaceCells=[];
        }
        const previous=this.faceOwners,next=this.nextFaceOwners;
        const previousCells=this.faceCells,nextCells=this.nextFaceCells;
        for (const i of nextCells) next[i]=0;
        nextCells.length=0;
        const cell=grid.cell;
        const g=grid.gravity, vertical=Math.abs(g.y)>=Math.abs(g.x);
        const stamp=(x,y,owner)=>{
            const i=grid.index(x,y);
            if (i>=0&&!next[i]) { next[i]=owner; nextCells.push(i); }
        };
        for (const p of this.records.values()) {
            if (vertical) {
                const left=Math.max(0,Math.ceil(p.left/cell-.5));
                const right=Math.min(grid.cols,Math.ceil((p.left+p.width)/cell-.5));
                for (let x=left;x<right;x++) {
                    const depth=platformDepth(p,(x+.5)*cell,true,Math.sign(g.y));
                    if(depth!==null&&depth>=(p.clipTop??0)&&depth<(p.clipBottom??grid.height)){
                        stamp(x,this.verticalFaceRow(p,x,depth),p.id);
                    }
                }
                continue;
            }
            const left=Math.max(0,Math.floor(p.left/cell)-1);
            const right=Math.min(grid.cols-1,Math.ceil((p.left+p.width)/cell)+1);
            const top=Math.max(0,Math.floor(p.base/cell)-1);
            const bottom=Math.min(grid.rows-1,Math.ceil((p.base+p.height)/cell)+1);
            for (let y=top;y<=bottom;y++) {
                const center=(y+.5)*cell;
                if(center<(p.clipTop??0)||center>=(p.clipBottom??grid.height))continue;
                for (let x=left;x<=right;x++) if (this.face(p,x,y)) stamp(x,y,p.id);
            }
        }
        this.faceOwners=next;this.nextFaceOwners=previous;
        this.faceCells=nextCells;this.nextFaceCells=previousCells;
        const dirtyShadow=(x,y)=>{
            for(let offset=1;offset<=3;offset++) {
                if(grid.cells[grid.index(x+offset,y+offset)]) grid.dirtyCell(x+offset,y+offset);
            }
        };
        for (const i of previousCells) if (previous[i]!==next[i]) {
            const x=i%grid.cols,y=Math.floor(i/grid.cols);
            if (!grid.separated) {
                dirtyShadow(x,y);
                if(grid.cells[i-grid.cols]) grid.dirtyCell(x,y-1);
            }
            const root=grid.localGrain(x-Math.round(g.x),y-Math.round(g.y));
            if (root?.anchor===previous[i]) grid.setAnchor(root,0);
            if (root&&!root.moving&&!root.falling) {
                root.lastTime=grid.time;
                root.fallSpeed=0;
                root.phaseX=root.phaseY=0;
            }
            grid.wakeAt(x,y);
        }
        if (grid.separated) {
            grid.geometryRevision++;
            return;
        }
        for (const i of nextCells) {
            const x=i%grid.cols,y=Math.floor(i/grid.cols);
            if (previous[i]!==next[i]) dirtyShadow(x,y);
            // A face can move within the same row while its contact edge
            // changes by a fraction of a CSS pixel.
            if (grid.cells[i-grid.cols]) grid.dirtyCell(x,y-1);
        }
    }
    at(x,y,skipNav=false,skipMoving=false) {
        if (this.grid.flat&&!skipNav&&!skipMoving) {
            const id=this.faceOwners?.[this.grid.index(x,y)];
            return id?this.records.get(id):null;
        }
        const band=Math.floor((x+.5)*this.grid.cell/64);
        for (const p of this.buckets.get(band)??[]) {
            if ((!skipNav||p.id!==1)&&(!skipMoving||!this.motions.has(p.id))&&this.face(p,x,y)) return p;
        }
        return null;
    }
    grainAt(x,y,exclude,moving) {
        for (const group of this.groups) {
            if (group===exclude||moving?.has(group)) continue;
            const grain=group.worldGrain(x,y);
            if (grain) return grain;
        }
    }
    leafAt(x,y,moving) {
        if (!this.leaves) return;
        for (const group of this.groups) {
            if (moving?.has(group)) continue;
            const occupants=group.worldLeaves(x,y);
            if (occupants?.size) return occupants;
        }
    }
    nearbyLeaves(p,x,y,pad,found) {
        const cell=this.grid.cell;
        for (const group of this.groups) {
            const left=(x-p.rx-pad)/96-group.column*cell/96,right=(x+p.rx+pad)/96-group.column*cell/96;
            const top=(y-p.ry-pad)/96-group.row*cell/96,bottom=(y+p.ry+pad)/96-group.row*cell/96;
            for (let row=Math.floor(top);row<=Math.floor(bottom);row++) {
                for (let col=Math.floor(left);col<=Math.floor(right);col++) {
                    for (const q of group.leafTiles.get(depositCellKey(col,row))?.items??[]) if (q!==p) found.add(q);
                }
            }
        }
    }
    groupFor(owner) {
        const platform=this.records.get(owner);
        if (!platform) return;
        let group=this.byOwner.get(owner);
        if (!group) {
            group=this.createLegacyDeposit?.(platform);
            if(!group)return;
            this.byOwner.set(owner,group);
            this.groups.add(group);
        }
        return group;
    }
    removeIfEmpty(group) {
        if (group.empty) {
            this.groups.delete(group);
            this.byOwner.delete(group.platform.id);
        }
    }
    dividerCatchRow(owner,x) {
        const divider=this.records.get(owner), gravity=this.grid.gravity;
        if (!divider?.ledgeOnly || gravity.y<=0 || Math.abs(gravity.x)>=.25) return;
        const face=this.faceRow(divider);
        if (face>0 && face<this.grid.rows &&
            this.face(divider,x-1,face) && this.face(divider,x,face) && this.face(divider,x+1,face)) {
            return face-1;
        }
    }
    allowsPlacement(p,x,y) {
        if (!p.landingDivider) return true;
        const divider=this.records.get(p.landingDivider);
        if (!divider||!uprightSnow(this.grid.gravity)) {
            p.landingDivider=0;
            return true;
        }
        // A crowded contact can spread onto the ledge or spill around its
        // edge. A placement search must not skip through its supporting row.
        const row=this.faceRow(divider);
        return y<row||!this.face(divider,x,row);
    }
    catchOnDivider(p,owner) {
        if (p.y!==this.dividerCatchRow(owner,p.x) || this.grid.localGrain(p.x,p.y)!==p) return false;
        this.grid.setAnchor(p,owner);
        return this.joinGrain(p);
    }
    settleSnowContact(p,support=this.grid.grainAt(p.x,p.y+1)) {
        if (!support) {
            const platform=this.at(p.x,p.y+1);
            return platform?.ledgeOnly&&this.catchOnDivider(p,platform.id);
        }
        if (!support.deposit||support.falling||
            this.grid.empty(p.x-1,p.y+1)||this.grid.empty(p.x+1,p.y+1)) return false;
        this.grid.setAnchor(p,support.anchor);
        return this.joinGrain(p,support);
    }
    joinGrain(p,support) {
        if (this.grid.flat) return false;
        if (support&&support.deposit?.platform.id!==p.anchor) return false;
        const group=this.groupFor(p.anchor);
        if (!group) return false;
        if (this.grid.localGrain(p.x,p.y)!==p||this.grainAt(p.x,p.y)) {
            this.removeIfEmpty(group);
            return false;
        }
        p.moving=p.falling=false;
        p.phaseX=p.phaseY=0;
        p.fallSpeed=undefined;
        this.grid.unplace(p,true);
        this.grid.active.delete(p.id);
        this.grid.frontier.delete(p.id);
        group.addGrain(p);
        if (support?.deposit===group) {
            p.supportGrain=support;
            (support.grainDependents??=new Set()).add(p);
        } else group.grainRoots.add(p);
        return true;
    }
    joinLeaf(p) {
        const group=this.groupFor(p.anchor);
        if (!group) return;
        group.attachPosition(p,this.grid.cell);
        group.leaves.add(p);
        if (p.support.platform) group.leafRoots.add(p);
        const cell=this.grid.cell;
        group.include(Math.floor(p.localX/cell),Math.floor(p.localY/cell),Math.ceil(p.size/cell));
    }
    leaveLeaf(p) {
        const group=p.deposit;
        if (!group) return;
        this.leaves.uncache(p);
        group.leaves.delete(p);
        group.leafRoots.delete(p);
        group.detachPosition(p);
        this.removeIfEmpty(group);
    }
    grainDependents(p) { if (p) return p.leafDependents??=new Set(); }
    releaseGrainDependents(p) {
        if (!p.grainDependents?.size&&!p.leafDependents?.size) return;
        const queue=[p];
        for (let i=0;i<queue.length;i++) {
            const grain=queue[i];
            for (const leaf of grain.leafDependents??[]) this.leaves.releaseSupport(leaf);
            for (const child of grain.grainDependents??[]) {
                this.releaseGrain(child);
                queue.push(child);
            }
        }
    }
    releaseGrain(p,place=true,fromRest=false) {
        if (!p.deposit) return;
        const {platform}=p.deposit;
        this.removeGrain(p);
        this.grid.setAnchor(p,0);
        p.lastTime=this.grid.time;
        if (fromRest) p.fallSpeed=0;
        else if (place&&platform.ledgeOnly&&p.kind==="snow"&&p.y<this.faceRow(platform)) p.landingDivider=platform.id;
        if (place) this.grid.place(p,p.x,p.y);
    }
    removeGrain(p) {
        const group=p.deposit;
        p.supportGrain?.grainDependents.delete(p);
        p.supportGrain=null;
        group.removeGrain(p);
        this.removeIfEmpty(group);
    }
    disturbNeighbors(group,x,y) {
        const g=this.grid.gravity;
        for (let dy=-1;dy<=1;dy++) for (let dx=-1;dx<=1;dx++) {
            const downhill=-(dx*g.x+dy*g.y)/Math.hypot(dx,dy);
            const p=group.worldGrain(x+dx,y+dy);
            const friction=p?.kind==="snow"?.5:.38;
            if (!(downhill>friction)) continue;
            if (p) {
                this.releaseGrain(p);
                this.releaseGrainDependents(p);
            }
        }
    }
    release(group,place=true,fromRest=false) {
        for (const p of group.leaves) this.leaves.releaseSupport(p);
        for (const p of group.grains.values()) this.releaseGrain(p,place,fromRest);
    }
    moved(old,p) {
        return old.left!==p.left||old.base!==p.base||old.width!==p.width||old.height!==p.height||
            old.originLeft!==p.originLeft||old.shapeKey!==p.shapeKey;
    }
    sweptContact(old,p,x,y,vertical,sign,reach) {
        const gravity=vertical?{x:0,y:sign}:{x:sign,y:0};
        return platformContact(p,x+p.left-old.left,y+p.base-old.base,x,y,reach,gravity);
    }
    *boundaryGrains(layer,left,top,right,bottom) {
        if (layer===this.grid && layer.separated) {
            yield* layer.boundaryIn(left,top,right,bottom);
            return;
        }
        yield* this.legacyBoundaryGrains(layer,left,top,right,bottom);
    }
    translateBanks(translations) {
        const {grid}=this, collisions=[], reserved=new Set();
        for (const [group,{columns,rows}] of translations) {
            this.dirtyGrainSeams?.(group);
            for (const grain of group.grains.values()) {
                const x=grain.x+columns,y=grain.y+rows,index=grid.index(x,y);
                const face=this.at(x,y);
                if (index<0||reserved.has(index)||grid.solid[index]||grid.cells[index]||grid.leafCells?.has(index)||
                    this.grainAt(x,y,group,translations)||this.leafAt(x,y,translations)||face&&face.id!==group.platform.id) {
                    collisions.push({grain,x,y});
                } else if (translations.size>1) reserved.add(index);
            }
        }
        // Reserve destinations together so banks scrolling as one do not
        // collide with each other's previous positions.
        for (const {grain} of collisions) grid.unplace(grain,true);
        for (const [group,{columns,rows}] of translations) {
            group.column+=columns;
            group.row+=rows;
        }
        for (const group of translations.keys()) this.dirtyGrainSeams?.(group);
        for (const {grain,x,y} of collisions) {
            this.releaseGrainDependents(grain);
            grid.setAnchor(grain,0);
            grain.lastTime=grid.time;
            grain.fallSpeed=0;
            grid.place(grain,x,y);
        }
    }
    sweep(old,p,translations,released) {
        const {grid}=this,cell=grid.cell,g=grid.gravity;
        const vertical=Math.abs(g.y)>=Math.abs(g.x),sign=Math.sign(vertical?g.y:g.x);
        const dx=p.left-old.left,dy=p.base-old.base;
        if (p.ledgeOnly&&!vertical) return;
        if ((vertical?dy:dx)*sign>=0) return;
        const clipTop=Math.max(0,Math.min(p.clipTop??0,old.clipTop??0));
        const clipBottom=Math.min(grid.height,Math.max(p.clipBottom??grid.height,old.clipBottom??grid.height));
        const left=Math.max(0,Math.floor(Math.min(old.left,p.left)/cell)-1);
        const right=Math.min(grid.cols-1,Math.ceil(Math.max(old.left+old.width,p.left+p.width)/cell)+1);
        const top=Math.max(Math.floor(clipTop/cell)-1,Math.floor(Math.min(old.base,p.base)/cell)-1);
        const bottom=Math.min(Math.ceil(clipBottom/cell),Math.ceil(Math.max(old.base+old.height,p.base+p.height)/cell)+1);
        if (right<left||bottom<top) return;
        const hits=new Map(), leaves=new Map();
        const test=(grain,from=old) => {
            const {x,y}=grain;
            if (hits.has(grain)||released?.get(grain)===p.id) return;
            const centerY=(y+.5)*cell, radius=cell/2;
            const centerVisible=centerY>=clipTop&&centerY<=clipBottom;
            // The last grid row can extend past the CSS clip edge. Its
            // visible portion still rests on the floor and can be swept.
            const rasterVisible=grid.flat&&vertical&&sign>0&&y*cell<clipBottom&&(y+1)*cell>clipTop;
            if (rasterVisible) {
                const oldFace=this.verticalFaceRow(from,x), newFace=this.verticalFaceRow(p,x);
                // A supported cell can straddle the old CSS edge. If the
                // face crosses two or more grid rows between scroll samples,
                // a geometric sweep can start inside the grain and miss it.
                // Sweep the same rows used for stationary support, carrying
                // the stack by the full displacement instead of one row.
                if (y<oldFace&&y>=newFace) {
                    hits.set(grain,{x:(x+.5)*cell,
                        y:Math.max(clipTop,Math.min(clipBottom-.01,(y+.5+newFace-oldFace)*cell))});
                    return;
                }
            }
            if (!centerVisible) return;
            // A rising ledge can start in the lower half of its first
            // grain, even above the floor. Its center is still above the ledge.
            const ledgeOverlap=p.ledgeOnly&&vertical&&sign>0&&
                from.base>=centerY&&from.base<centerY+radius;
            const reach=ledgeOverlap?Math.max(0,from.base-centerY-1e-7):radius;
            const hit=this.sweptContact(from,p,(x+.5)*cell,centerY,vertical,sign,reach);
            if (hit&&this.sweepVisible(from,p,hit.t,centerY+(vertical?sign*reach:0),true)) {
                const targetY=hit.y-(radius-reach);
                hits.set(grain,{x:hit.x,y:Math.max(clipTop,Math.min(clipBottom-.01,targetY))});
            } else if (grid.flat&&this.face(p,x,y)&&!this.face(from,x,y)) {
                // The support row can change before its CSS face reaches a
                // grain's center, especially under fractional scrolling.
                hits.set(grain,{
                    x:(x+.5-(vertical?0:sign))*cell,
                    y:(y+.5-(vertical?sign:0))*cell
                });
            }
        };
        for (const grain of this.boundaryGrains(grid,left,top,right,bottom)) test(grain);
        for (const group of this.groups) {
            if (group.platform.id===p.id) continue;
            const origin=translations.get(group);
            if (origin&&Math.abs(origin.dx-dx)<1e-6&&Math.abs(origin.dy-dy)<1e-6) continue;
            const col=group.column,row=group.row;
            const shiftX=origin?(col-origin.column)*cell:0,shiftY=origin?(row-origin.row)*cell:0;
            const from=shiftX||shiftY?{...old,left:old.left+shiftX,base:old.base+shiftY}:old;
            if ((vertical?p.base-from.base:p.left-from.left)*sign>=0) continue;
            const a=left+Math.min(0,shiftX/cell),b=top+Math.min(0,shiftY/cell);
            const c=right+Math.max(0,shiftX/cell),d=bottom+Math.max(0,shiftY/cell);
            if (a>group.right+col||c<group.left+col||b>group.bottom+row||d<group.top+row) continue;
            for (const grain of this.boundaryGrains(group,a-col,b-row,c-col,d-row)) test(grain,from);
            if (!this.leaves) continue;
            const span=96/cell;
            for (let y=Math.floor((b-row)/span);y<=Math.floor((d-row)/span);y++) {
                for (let x=Math.floor((a-col)/span);x<=Math.floor((c-col)/span);x++) {
                    for (const leaf of group.leafTiles.get(depositCellKey(x,y))?.items??[]) {
                        if (leaves.has(leaf)||leaf.y<clipTop||leaf.y>clipBottom) continue;
                        const hit=this.sweptContact(from,p,leaf.x,leaf.y,vertical,sign,leafReach(leaf));
                        if (hit) leaves.set(leaf,hit);
                    }
                }
            }
        }
        if (!hits.size&&!leaves.size) return;
        // Push into the pile only along affected columns. No connectivity
        // pass is needed for the surrounding sleeping material.
        for (const [grain,target] of hits) {
            const x=grain.x-(vertical?0:sign),y=grain.y-(vertical?sign:0);
            const next=grid.grainAt(x,y);
            if (!next||!grid.flat&&next.anchor===p.id||released?.get(next)===p.id) continue;
            const candidate={x:target.x-(vertical?0:sign*cell),y:target.y-(vertical?sign*cell:0)};
            const center=vertical?(y+.5)*cell:(x+.5)*cell;
            if (((vertical?candidate.y:candidate.x)-center)*sign>=0) continue;
            const existing=hits.get(next);
            if (!existing||((vertical?candidate.y-existing.y:candidate.x-existing.x)*sign<0)) hits.set(next,candidate);
        }
        const ordered=[...hits].sort(([,a],[,b])=>sign*(vertical?a.y-b.y:a.x-b.x));
        for (const [grain] of ordered) grid.unplace(grain,true);
        for (const [grain,target] of ordered) {
            this.releaseGrainDependents(grain);
            grid.setAnchor(grain,0);
            const spot=grid.coordinates(target.x,target.y);
            if (grid.place(grain,spot.x,spot.y)) this.catchOnDivider(grain,p.id);
        }
        for (const [leaf,target] of leaves) {
            this.leaves.releaseSupport(leaf);
            leaf.x=target.x;
            leaf.y=Math.max(clipTop,Math.min(clipBottom-.01,target.y));
        }
        if (leaves.size) this.leaves.active.reorder(this.leaves.gravity);
    }
    checkSupports(group) {
        const { grid }=this,g=grid.gravity,platform=group.platform;
        for (const p of group.grainRoots) {
            if (this.face(platform,p.x+Math.round(g.x),p.y+Math.round(g.y))) continue;
            this.releaseGrain(p);
            this.releaseGrainDependents(p);
        }
        for (const p of group.leafRoots) {
            const vertical=Math.abs(g.y)>=Math.abs(g.x), sign=Math.sign(vertical?g.y:g.x), reach=leafReach(p);
            const x=p.x+g.x*reach,y=p.y+g.y*reach;
            const depth=platformDepth(platform,vertical?x:y,vertical,sign);
            if (depth===null||Math.abs(depth-(vertical?y:x))>grid.cell+.02) this.leaves.releaseSupport(p);
        }
    }
    sweepVisible(old,p,t,y,includeBottom=false) {
        const lerp=(a,b)=>a+(b-a)*t;
        const height=this.grid.height;
        const bottom=Math.min(height,lerp(old.clipBottom??height,p.clipBottom??height));
        if(y<Math.max(0,lerp(old.clipTop??0,p.clipTop??0)))return false;
        // The bottom of a settled floor cell can touch the pane edge.
        return includeBottom?y<=bottom:y<bottom;
    }
    recordMotion(old,p) {
        const dx=p.left-old.left,dy=p.base-old.base;
        if (!dx&&!dy) return;
        const motion={old,p,dx,dy};
        this.motions.set(p.id,motion);
        const first=Math.floor(Math.min(old.left,p.left)/64);
        const last=Math.floor(Math.max(old.left+old.width,p.left+p.width)/64);
        for (let i=first;i<=last;i++) {
            if (!this.motionBuckets.has(i)) this.motionBuckets.set(i,[]);
            this.motionBuckets.get(i).push(motion);
        }
    }
    airContact(from,x,y,reach,g,skipNav) {
        const first=Math.floor((Math.min(from.x,x)-reach)/64),last=Math.floor((Math.max(from.x,x)+reach)/64);
        let best=null;
        for (let i=first;i<=last;i++) for (const {old,p,dx,dy} of this.motionBuckets.get(i)??[]) {
            if (skipNav&&p.id===1) continue;
            const hit=platformContact(p,from.x+dx,from.y+dy,x,y,reach,g);
            if (!hit||best&&hit.t>=best.t) continue;
            const actualY=hit.y-dy*(1-hit.t);
            if (!this.sweepVisible(old,p,hit.t,actualY+g.y*reach)) continue;
            const restingY=Math.max(p.clipTop??0,Math.min((p.clipBottom??this.grid.height)-.01,hit.y));
            best={...hit,y:restingY,owner:p.id,platform:true,skipNav};
        }
        return best;
    }
    stationaryContact(x0,y0,x1,y1,reach,g,skipNav,skipMoving) {
        const first=Math.floor((Math.min(x0,x1)+g.x*reach)/64),last=Math.floor((Math.max(x0,x1)+g.x*reach)/64);
        let best=null;
        for (let band=first;band<=last;band++) for (const p of this.buckets.get(band)??[]) {
            if ((skipNav&&p.id===1)||(skipMoving&&this.motions.has(p.id))) continue;
            const hit=platformContact(p,x0,y0,x1,y1,reach,g);
            const faceY=hit&&hit.y+g.y*reach;
            if (hit&&(!best||hit.t<best.t)&&faceY>=(p.clipTop??0)&&faceY<(p.clipBottom??this.grid.height)) {
                best={...hit,owner:p.id,platform:true,skipNav};
            }
        }
        return best;
    }
    update(next,offscreen) {
        const previous=this.records,previousOffscreen=this.offscreen;
        this.records=next;
        this.offscreen=offscreen;
        this.index();
        this.clearMotion();
        const translations=new Map();
        const supports=new Map();
        let released;
        const g=this.grid.gravity, vertical=Math.abs(g.y)>=Math.abs(g.x);
        for (const group of this.groups) {
            const old=group.platform,p=next.get(old.id);
            if (!p) {
                // Release once. The final sweep of this same surface must
                // not pick up the grains it just let go.
                if (offscreen.has(old.id)) {
                    released??=new Map();
                    for (const grain of group.grains.values()) released.set(grain,old.id);
                }
                this.release(group,true,true);
            } else {
                const cell=this.grid.cell, dx=p.left-old.left, dy=p.base-old.base;
                const columns=Math.floor((p.originLeft??p.left)/cell)-Math.floor((old.originLeft??old.left)/cell);
                const rows=this.faceRow(p)-this.faceRow(old);
                const downstream=vertical?rows*g.y:columns*g.x;
                const across=vertical?columns:rows;
                // A one-way face can push a bank uphill. It can't pull the
                // bank downward or carry it sideways through empty space.
                if (downstream>0) {
                    this.release(group,true,true);
                    continue;
                }
                const lifted=vertical?rows:columns;
                if (lifted) {
                    translations.set(group,{column:group.column,row:group.row,dx:vertical?0:dx,dy:vertical?dy:0,
                        columns:vertical?0:columns,rows:vertical?rows:0});
                }
                supports.set(group,{p,across,dy,rows});
            }
        }
        if (translations.size) this.translateBanks(translations);
        for (const [group,{p,across,dy,rows}] of supports) {
            const old=group.platform;
            group.platform=p;
            if (uprightSnow(g)&&Math.abs(dy-(vertical?rows:0)*this.grid.cell)>1e-8) {
                for (const grain of group.grainRoots) group.dirtyCell(grain.localX,grain.localY);
            }
            const inset=p.left-(p.originLeft??p.left),oldInset=old.left-(old.originLeft??old.left);
            if (across||Math.abs(p.width-old.width)>.01||((!vertical||g.y<0)&&Math.abs(p.height-old.height)>.01)||
                Math.abs(inset-oldInset)>.01||p.shapeKey!==old.shapeKey) {
                this.checkSupports(group);
                group.invalidateAppearance();
            }
        }
        for (const surfaces of [next,offscreen]) for (const [id,p] of surfaces) {
            const entry=surfaces===next?p.entryFrom:undefined;
            const old=previous.get(id)??previousOffscreen.get(id)??(entry&&{...p,...entry});
            if (old&&this.moved(old,p)) {
                this.recordMotion(old,p);
                this.sweep(old,p,translations,released);
            }
        }
    }
}

class MaterialWorld {
    constructor(mode,capacity=accumulationBudget,flat=true,separated=false){
        this.mode=mode;this.isMaterialWorld=true;
        this.grid=new MaterialGrid(mode==="snow"?"snow":"mulch",3,flat,separated);
        this.random=Math.random;
        this.materials=new Map();
        this.depositCount=0;
        this.grid.onAccumulate = p => this.registerDeposit(p);
        this.grid.onRemove = p => this.unregisterDeposit(p);
        this.grid.canAccumulate = (fromLeaf,kind) => fromLeaf ? this.depositCount < materialMemoryCeiling :
            this.canDeposit(kind==="snow"?"snow":"leaves");
        this.width=this.height=0;
        this.platforms=this.grid.platforms=new DepositPlatforms(this.grid,null);
        this.material(mode).capacity=capacity;
    }
    material(mode=this.mode) {
        let state=this.materials.get(mode);
        if (!state) {
            state={capacity:accumulationBudget,deposits:[],births:0,spawnRate:0,retiring:false,accumulate:true};
            this.materials.set(mode,state);
            if (mode==="leaves") {
                this.leaves=this.platforms.leaves=new LeafBodies(this.grid);
                this.leaves.gravity={...this.grid.gravity};
                this.leaves.gate.angle=this.grid.gate.angle;
                this.leaves.onAccumulate = p => this.registerDeposit(p);
                this.leaves.onRemove = p => this.unregisterDeposit(p);
                this.leaves.canAccumulate = () => this.canDeposit("leaves");
            }
        }
        return state;
    }
    setMode(mode) {
        this.material(mode);
        this.mode=mode;
        this.grid.kind=mode==="snow"?"snow":"mulch";
    }
    get hasMovingMaterial(){return !!(this.grid.active.size||this.leaves?.active.size);}
    get capacity(){return this.material().capacity;}
    set capacity(value){this.material().capacity=value;}
    get accumulate(){return this.material().accumulate;}
    set accumulate(value){this.material().accumulate=value;}
    get retiring(){return this.material().retiring;}
    set retiring(value){this.material().retiring=value;}
    get deposits(){return this.material().deposits;}
    get births(){return this.material().births;}
    set births(value){this.material().births=value;}
    get accumulationUsed(){return this.grid.particles.size+(this.leaves?.capacityUsed??0);}
    registerDeposit(p) {
        const state=this.material(p.kind==="snow"?"snow":"leaves");
        p.depositIndex = state.deposits.length;
        state.deposits.push(p);
        state.births++;
        this.depositCount++;
    }
    unregisterDeposit(p) {
        const {deposits}=this.material(p.kind==="snow"?"snow":"leaves");
        const index = p.depositIndex, last = deposits.pop();
        if (last !== p) {
            deposits[index] = last;
            last.depositIndex = index;
        }
        p.depositIndex = undefined;
        this.depositCount--;
    }
    canDeposit(mode=this.mode) {
        const state=this.material(mode);
        return state.accumulate && state.capacity > 0 && this.depositCount < materialMemoryCeiling;
    }
    decay(seconds) {
        if (!(seconds > 0)) return;
        const smoothing = -Math.expm1(-seconds / 2);
        for (const state of this.materials.values()) {
            const {deposits, capacity}=state;
            state.spawnRate += (state.births / seconds - state.spawnRate) * smoothing;
            state.births = 0;
            const population = deposits.length;
            if (!population) continue;
            // Age each material independently during overlapping seasons.
            const expected = state.retiring || !capacity || !state.accumulate
                ? population * seconds / 20
                : population / capacity * state.spawnRate * seconds;
            const whole = Math.floor(expected);
            const count = Math.min(population, whole + (expected > whole && this.random() < expected - whole ? 1 : 0));
            for (let i = 0; i < count; i++) {
                const p = deposits[Math.floor(this.random() * deposits.length)];
                if (this.leaves?.items.has(p)) this.leaves.remove(p);
                else this.grid.remove(p);
            }
        }
    }
    resize(width,height){if(width===this.width&&height===this.height)return;this.width=width;this.height=height;this.leaves?.resize(width,height);this.grid.resize(width,height);this.obstacleKey=null;}
    reflow(){this.grid.reflow();if(this.leaves){this.leaves.resize(this.width,this.height);}}
    setGravity(g){
        this.gravity=g;
        if (this.grid.setGravity(g)) this.platforms.changeGravity();
        this.leaves?.setGravity(g);
    }
    rotateFrame(rotation,next){
        this.grid.gravity=rotation.vector(this.grid.gravity);this.grid.active.reorder(this.grid.gravity);this.grid.gate.angle=Math.atan2(this.grid.gravity.x,this.grid.gravity.y);
        if(this.leaves){this.leaves.gravity=rotation.vector(this.leaves.gravity);this.leaves.gate.angle=Math.atan2(this.leaves.gravity.x,this.leaves.gravity.y);}
        if(this.gravity)this.gravity=rotation.vector(this.gravity);
        this.width=next.width;this.height=next.height;this.leaves?.resize(next.width,next.height,rotation);for(const p of this.grid.particles.values())this.grid.setAnchor(p,0);this.grid.resize(next.width,next.height,rotation.point);this.obstacleKey=null;}
    setPlatforms(platforms,offscreen=new Map()) {
        this.platforms.update(platforms,offscreen);
        if (!this.grid.separated) this.grid.appearanceRevision++;
    }
    contact(x0,y0,x1,y1,reach=0,flake=false,skipNav=false,previousAir,mode=this.mode,airGravity){
        const leaf = mode==="leaves" ? {gravity:airGravity??this.gravity??this.grid.gravity, skipNav} : undefined;
        return this.grid.contact(x0, y0, x1, y1, reach, flake || !!leaf, leaf,skipNav,previousAir,airGravity);
    }
    landAt(hit,p,grain=false,mode=this.mode){
        if(!this.canDeposit(mode))return;
        if(mode==="leaves"&&!p?.dust){
            this.leaves.depositMulch(p, hit.x, hit.y, false, hit.owner);
            return;
        }
        const g=this.gravity??{x:0,y:1},x=hit.x-g.x*1.6,y=hit.y-g.y*1.6;
        const area=grain||p?.dust?this.grid.cell**2:Math.PI*(p.size/2)**2;
        const count=grain||p?.dust?1:Math.max(1,Math.round(area/(this.grid.cell**2)));
        const settlesOnBase=mode==="snow"&&uprightSnow(g);
        const support=settlesOnBase&&this.grid.particles.get(hit.particle);
        const bankRow=support&&!support.falling?support.y:undefined;
        for (let i=0;i<count;i++) {
            const offset=((i+.5)/count-.5)*(p?.size??2);
            const px=x+g.y*offset, py=y-g.x*offset;
            const owner=hit.owner??0, column=Math.floor(px/this.grid.cell);
            const divider=settlesOnBase&&this.platforms.records.get(owner);
            const landingDivider=divider?.ledgeOnly?owner:0;
            const row=hit.platform?this.platforms.dividerCatchRow(owner,column):undefined;
            const catchHere=row!==undefined&&this.grid.empty(column,row);
            const bankSupport=bankRow>0&&(support.deposit
                ?support.deposit.worldGrain(column,bankRow)
                :this.grid.localGrain(column,bankRow));
            // The collision point is the flake's center, offset by its
            // radius. Start new grains against the floor or the struck bank.
            const restRow=catchHere?row
                :settlesOnBase&&hit.boundary?this.grid.rows-1
                :bankSupport&&this.grid.empty(column,bankRow-1)?bankRow-1
                :landingDivider&&this.platforms.face(divider,column,this.platforms.faceRow(divider))
                    ?Math.min(Math.floor(py/this.grid.cell),this.platforms.faceRow(divider)-1)
                    :undefined;
            const deposit=this.grid.add(px,restRow===undefined?py:(restRow+.5)*this.grid.cell,{
                kind:mode==="snow"?"snow":"mulch",mass:p?.mass?p.mass/count:area/100/count,anchor:owner,color:p?.color,landingDivider
            });
            if (catchHere&&deposit) this.platforms.catchOnDivider(deposit,owner);
            else if (bankSupport?.deposit&&deposit?.x===column&&deposit.y===restRow)
                this.platforms.settleSnowContact(deposit,bankSupport);
        }
    }
    depthAt(){return 0;}
    step(seconds,budget={remaining:1600,bodies:48},decaySeconds=seconds){
        // Wake grains whose supports decay before stepping the solver.
        if(budget.deadline===undefined||budget.bodyDeadline===undefined){
            const start=this.grid.clock();
            budget.deadline??=start+1.2;budget.bodyDeadline??=start+(this.leaves?4:2.4);
        }
        this.decay(decaySeconds);
        this.grid.step(seconds,budget);
        this.leaves?.step(seconds,budget);
    }
    wipe(x,y,radius){const worldY=this.height+y;this.grid.wipe(x,worldY,radius);this.leaves?.wipe(x,worldY,radius);}
}

