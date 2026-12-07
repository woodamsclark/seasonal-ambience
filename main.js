const { Notice, Plugin, PluginSettingTab, Setting, Platform } = require("obsidian");

const effects = {
    rain: { label: "spring", count: 90, seconds: [0.7, 1.5], size: [12, 28], settles: true },
    summer: { label: "summer" },
    leaves: { label: "autumn", count: 22, seconds: [12, 25], size: [8, 17], settles: true },
    snow: { label: "winter", count: 60, seconds: [9, 21], size: [2, 6], settles: true },
};

// Northern Hemisphere meteorological seasons start on the first of the month.
function localSeason(date) {
    const month = date.getMonth();
    if (month >= 2 && month <= 4) return "rain";
    if (month >= 5 && month <= 7) return "summer";
    if (month >= 8 && month <= 10) return "leaves";
    return "snow";
}

const pollenEffect = {
    film: true, wind: 1,
    layers: [
        { depth: "far", motion: 0.25, impulse: 0.65, count: 12, size: [0.8, 1.6], opacity: [0.14, 0.3], seconds: [28, 46] },
        { depth: "middle", motion: 0.6, impulse: 0.85, count: 8, size: [1.5, 2.8], opacity: [0.23, 0.48], seconds: [20, 36] },
        { depth: "near", motion: 1, impulse: 1, count: 4, size: [2.8, 4.5], opacity: [0.34, 0.6], seconds: [16, 28] }
    ]
};

function randomBetween(min, max) {
    return min + Math.random() * (max - min);
}

const frameRatePresets = new Map([[15, "retro"], [30, "efficient"], [60, "standard"]]);
const legacyFrameRates = [1, 2, 3, 5, 10];
const defaultFrameRate = 60;

function nextAnimationDeadline(time, deadline = time, interval) {
    // Keep the phase across display refreshes and skip missed frames.
    if (time + 1 < deadline) return null;
    return time - deadline >= interval ? time + interval : deadline + interval;
}

const leafColors = ["#b7462d", "#d4a13b", "#ce702e"];
const materialShadingOffsets = [[0,0],[-1,0],[1,0],[0,-1],[0,1],[1,1],[2,2],[3,3]];
const solidTimeStep = 1 / 60;
const solidCatchUpLimit = 8 * solidTimeStep;
const uprightSnow = g => g.y > 0 && Math.abs(g.x) < .25;
// A conservative shared workload ceiling: grains cost one unit; intact leaves
// reserve more for their body collisions and eventual conversion into mulch.
const accumulationBudget = 1000;
const materialMemoryCeiling = 20_000;
const leafAccumulationCost = 10;
const accumulationAmounts = {none:0,little:500,some:1000,lot:5000};
function accumulationLevel(value){
    if(value===false||value===0)return "none";
    if(value===500)return "little";if(value===5000)return "lot";
    return typeof value==="string"&&Object.prototype.hasOwnProperty.call(accumulationAmounts,value)?value:"some";
}
function accumulationLimit(value){return accumulationAmounts[accumulationLevel(value)];}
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
    constructor(kind, cell = 3) {
        this.kind = kind;
        this.cell = cell;
        this.width = this.height = this.cols = this.rows = 0;
        this.particles = new Map();
        this.nextId = 1;
        this.active = new GravityActiveSet(id=>this.particles.get(id));
        this.time = 0;
        this.appearanceRevision = 0;
        this.frontier = new Set();
        this.pending = new Set();
        this.tiles = new Map();
        this.gravity = { x: 0, y: 1 };
        this.gate = new GravityGate();
        this.tileCells = 32;
        this.anchors = new Map();
        this.shadeColors = new Map();
        this.clock = () => globalThis.performance?.now() ?? Date.now();
    }

    index(x, y) { return x < 0 || y < 0 || x >= this.cols || y >= this.rows ? -1 : y * this.cols + x; }
    takeActive() {
        return this.active.take();
    }
    coordinates(x, y) { return { x: Math.floor(x / this.cell), y: Math.floor(y / this.cell) }; }
    localGrain(x,y) { return this.particles.get(this.cells[this.index(x,y)]); }
    grainAt(x,y) { return this.localGrain(x,y) ?? this.platforms?.grainAt(x,y); }
    leafAt(index) {
        return this.leafCells?.get(index) ?? this.platforms?.leafAt(index % this.cols,Math.floor(index / this.cols));
    }
    blocked(x, y) {
        const index = this.index(x, y);
        return index < 0 || !!this.solid[index] || (!this.rebuilding && !!this.leafAt(index));
    }
    empty(x, y) { const index = this.index(x, y); return index >= 0 && !this.grainAt(x,y) && !this.blocked(x, y) && !this.platforms?.at(x,y); }
    tileKey(x, y) { return `${Math.floor(x / this.tileCells)},${Math.floor(y / this.tileCells)}`; }

    dirty(x, y, ownDeposit = null) {
        // Neighbors and short shadows can cross both tile and ownership boundaries.
        this.appearanceRevision++;
        for(const [dx,dy] of materialShadingOffsets){
            const nx=x+dx, ny=y+dy;
            this.dirtyCell(nx,ny);
            const neighbor=this.platforms?.grainAt(nx,ny,ownDeposit);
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
    reflow() { for (const id of this.frontier) this.active.add(id); for (const tile of this.tiles.values()) { tile.dirty = true; tile.fullDirty = true; tile.canvas = null; } }
    setGravity(gravity) {
        if (!this.gate.accept(gravity, this.active.size > 0)) return false;
        if (uprightSnow(this.gravity) !== uprightSnow(gravity)) {
            this.appearanceRevision++;
            for (const tile of this.tiles.values()) tile.dirty = tile.fullDirty = true;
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
            this.cells[index] = 0;
            if (!this.solid[index]) this.onSupportRemoved?.(index);
        }
        this.detach(p); this.dirty(p.x, p.y); this.wakeAt(p.x, p.y);
        if (this.platforms) updateGrainBoundary(this,p.x,p.y);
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
        this.cells[this.index(p.x, p.y)] = p.id;
        this.pending.delete(p.id); this.attach(p); this.active.add(p.id);
        this.dirty(p.x, p.y); this.wakeAt(p.x, p.y);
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
        this.solid = new Uint8Array(this.cells.length); this.owners = new Uint32Array(this.cells.length);
        this.active.clear(); this.frontier.clear(); this.pending.clear(); this.tiles.clear();
        this.rebuilding = true;
        for (const { p, point } of positions) {
            const cell = this.coordinates(point.x, point.y);
            p.phaseX=p.phaseY=0;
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
                this.dirty(x, y);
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
            if (!attempts-- || budget.remaining < 40) break;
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
        this.active.begin();
        const count = this.active.size ? Math.max(0,budget.remaining) : 0;
        const deadline = budget.deadline ?? (count ? this.clock() + 1.2 : Infinity);
        const g = this.gravity;
        const settleSnowOnContact = uprightSnow(g)&&this.platforms?.records.size;
        const maxStep = Math.min(0.25, Math.max(0.12, seconds));
        const directions = [[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]];
        for (let checked = 0; checked < count; checked++) {
            if (checked && !(checked % 16) && this.clock() >= deadline) break;
            const id = this.takeActive();if(id===undefined)break;budget.remaining--;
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
                this.setAnchor(p,0);this.cells[this.index(p.x,p.y)]=id;this.attach(p);
                this.dirty(p.x,p.y);this.wakeAt(p.x,p.y);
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
                    const onBase=flatSnow&&(layer===this?y===this.rows-1:layer.grainRoots.has(p));
                    const height=Math.min(onBase&&layer!==this?layer.contactHeight(p):this.cell,this.height-p.y*this.cell);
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
}

function canvasScale(ctx) {
    const matrix=ctx.getTransform();
    return Math.hypot(matrix.a,matrix.b??0);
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
        this.tiles = new Map(); this.pendingPressure = new Set(); this.compacting = new Set();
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
    uncache(p){for(const key of p.tiles??[]){const tile=this.tiles.get(key);tile?.items.delete(p);if(tile){tile.dirty=true;if(!tile.items.size)this.tiles.delete(key);}}p.tiles=[];}
    wake(p){if(!this.items.has(p))return;if(!this.active.has(p)){this.uncache(p);p.simTime=this.time;}this.active.add(p);}
    sleep(p){
        this.active.delete(p);this.uncache(p);p.tiles=[];
        const radius=p.size*0.7+2;
        const tiles=p.deposit?.leafTiles??this.tiles, px=p.deposit?p.localX:p.x, py=p.deposit?p.localY:p.y;
        for(let y=Math.floor((py-radius)/96);y<=Math.floor((py+radius)/96);y++)for(let x=Math.floor((px-radius)/96);x<=Math.floor((px+radius)/96);x++){
            const key=`${x},${y}`;let tile=tiles.get(key);if(!tile){tile={x,y,items:new Set(),dirty:true};tiles.set(key,tile);}tile.items.add(p);tile.dirty=true;p.tiles.push(key);
        }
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
    compact(seconds){
        this.pressureTime+=seconds;if(this.pressureTime<0.15)return;
        const dt=this.pressureTime;this.pressureTime=0;
        const pending=new Set([...this.pendingPressure,...this.compacting]);this.pendingPressure.clear();let checks=0;
        for(const p of pending){if(checks++>=12){this.pendingPressure.add(p);continue;}if(!p.support){this.compacting.delete(p);continue;}
            const pressure=this.loadOn(p)/p.mass;p.damage=(p.damage??0)+Math.max(0,pressure-3)*dt/3;
            if(p.damage>=1){this.crumble(p);continue;}
            const target=Math.min(p.flatten,Math.max(0.38,1-Math.max(0,pressure-1.5)*0.15));
            if(p.flatten-target>0.001){
                p.flatten+=(target-p.flatten)*(1-Math.exp(-dt*2));p.ry=p.baseRy*p.flatten;
                for(const key of p.tiles??[])(p.deposit?.leafTiles??this.tiles).get(key).dirty=true;
                this.compacting.add(p);
            }
            else if(pressure<=3)this.compacting.delete(p);else this.compacting.add(p);
        }
    }
    step(seconds,budget){
        this.time += seconds;
        this.compact(seconds);
        this.active.begin();
        const grid = this.material, g = this.gravity;
        const vertical = Math.abs(g.y) >= Math.abs(g.x);
        const count = this.active.size ? (budget.bodies ?? 48) : 0;
        for (let i = 0; i < count; i++) {
            if (i && grid.clock() >= (budget.bodyDeadline ?? Infinity)) break;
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
        this.uncache(p);
        this.active.delete(p);
        this.pendingPressure.delete(p);
        this.compacting.delete(p);
        this.onRemove?.(p);
    }
    wipe(x,y,radius){for(const p of this.items)if(Math.hypot(p.x-x,p.y-y)<radius+p.rx)this.remove(p);}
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
}

const depositCellKey = (x,y) => `${x},${y}`;
const grainNeighbors = [[0,-1],[0,1],[-1,0],[1,0]];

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
    face(p,x,y) {
        const cell=this.grid.cell,g=this.grid.gravity;
        const px=(x+.5)*cell-p.left,py=(y+.5)*cell-p.base;
        if (px< -cell || px>p.width+cell || py< -cell || py>p.height+cell) return false;
        if (Math.abs(g.y)>=Math.abs(g.x)) {
            if (px<0||px>=p.width) return false;
            if (p.ledgeOnly) return y===this.faceRow(p);
            return y===(g.y>0?Math.ceil((p.base+curvedTop(p.shape,px))/cell-(uprightSnow(g)?.01:.5)):
                Math.floor((p.base+p.height-curvedBottom(p.shape,px))/cell-.5));
        }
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
    }
    at(x,y,skipNav=false,skipMoving=false) {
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
            group=new SurfaceDeposit(platform,this.grid);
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
        const size=this.grid.tileCells;
        for (let y=Math.floor(top/size);y<=Math.floor(bottom/size);y++) {
            for (let x=Math.floor(left/size);x<=Math.floor(right/size);x++) {
                for (const id of layer.tiles.get(depositCellKey(x,y))?.boundary??[]) yield this.grid.particles.get(id);
            }
        }
    }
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
    translateBanks(translations) {
        const {grid}=this, collisions=[], reserved=new Set();
        for (const [group,{columns,rows}] of translations) {
            this.dirtyGrainSeams(group);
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
        for (const group of translations.keys()) this.dirtyGrainSeams(group);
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
        const clipTop=Math.max(0,p.clipTop??0,old.clipTop??0);
        const clipBottom=Math.min(grid.height,p.clipBottom??grid.height,old.clipBottom??grid.height);
        const left=Math.max(0,Math.floor(Math.min(old.left,p.left)/cell)-1);
        const right=Math.min(grid.cols-1,Math.ceil(Math.max(old.left+old.width,p.left+p.width)/cell)+1);
        const top=Math.max(Math.floor(clipTop/cell)-1,Math.floor(Math.min(old.base,p.base)/cell)-1);
        const bottom=Math.min(Math.ceil(clipBottom/cell),Math.ceil(Math.max(old.base+old.height,p.base+p.height)/cell)+1);
        if (right<left||bottom<top) return;
        const hits=new Map(), leaves=new Map();
        const test=(grain,from=old) => {
            const {x,y}=grain;
            if (hits.has(grain)||released?.get(grain)===p.id||(y+.5)*cell<clipTop||(y+.5)*cell>clipBottom) return;
            const centerY=(y+.5)*cell, radius=cell/2;
            // A rising ledge can start in the lower half of its first
            // grain, even above the floor. Its center is still above the ledge.
            const ledgeOverlap=p.ledgeOnly&&vertical&&sign>0&&
                from.base>=centerY&&from.base<centerY+radius;
            const reach=ledgeOverlap?Math.max(0,from.base-centerY-1e-7):radius;
            const hit=this.sweptContact(from,p,(x+.5)*cell,centerY,vertical,sign,reach);
            if (hit) {
                const targetY=hit.y-(radius-reach);
                hits.set(grain,{x:hit.x,y:Math.max(clipTop,Math.min(clipBottom-.01,targetY))});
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
            if (!next||next.anchor===p.id||released?.get(next)===p.id) continue;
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
    recordMotion(old,p) {
        const dx=p.left-old.left,dy=p.base-old.base;
        if (!dx&&!dy) return;
        const motion={p,dx,dy};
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
        for (let i=first;i<=last;i++) for (const {p,dx,dy} of this.motionBuckets.get(i)??[]) {
            if (skipNav&&p.id===1) continue;
            const hit=platformContact(p,from.x+dx,from.y+dy,x,y,reach,g);
            if (!hit||best&&hit.t>=best.t) continue;
            const actualY=hit.y-dy*(1-hit.t);
            if (actualY<(p.clipTop??0)||actualY>=(p.clipBottom??this.grid.height)) continue;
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
            const old=previous.get(id)??previousOffscreen.get(id);
            if (old&&this.moved(old,p)) {
                this.recordMotion(old,p);
                this.sweep(old,p,translations,released);
            }
        }
    }
}

class MaterialWorld {
    constructor(mode,capacity=accumulationBudget){
        this.mode=mode;this.isMaterialWorld=true;
        this.grid=new MaterialGrid(mode==="snow"?"snow":"mulch");
        this.materials=new Map();
        this.depositCount=0;
        this.grid.onAccumulate = p => this.registerDeposit(p);
        this.grid.onRemove = p => this.unregisterDeposit(p);
        this.grid.canAccumulate = (fromLeaf,kind) => fromLeaf ? this.depositCount < materialMemoryCeiling :
            this.canDeposit(kind==="snow"?"snow":"leaves");
        this.width=this.height=0;this.ownerIds=new WeakMap();this.nextOwner=2;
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
            const count = Math.min(population, whole + (expected > whole && Math.random() < expected - whole ? 1 : 0));
            for (let i = 0; i < count; i++) {
                const p = deposits[Math.floor(Math.random() * deposits.length)];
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
    idFor(element,index){let ids=this.ownerIds.get(element);if(!ids){ids=[];this.ownerIds.set(element,ids);}return ids[index]??=this.nextOwner++;}
    updateSurfaces(manager,nav) {
        const key=`${manager?.revision??0}:${this.width}:${this.height}:${nav?.edgeLeft}:${nav?.edgeRight}:${nav?.base}:${nav?.height}:${nav?.radius}`;
        if (manager === this.obstacleManager && key === this.obstacleKey) {
            this.platforms.clearMotion();
            return;
        }
        this.obstacleKey = key;
        this.obstacleManager = manager;
        const platforms = new Map();
        for (const [element, fragments] of manager?.records ?? []) {
            for (const [i,surface] of fragments.entries()) {
                const id = this.idFor(element,surface.fragmentIndex??i);
                platforms.set(id,{ ...surface,id,element });
            }
        }
        if (nav) platforms.set(1,{ id:1,left:nav.edgeLeft,width:nav.edgeRight-nav.edgeLeft,base:nav.base,height:nav.height,
            shape:{ width:nav.edgeRight-nav.edgeLeft,inset:0,height:nav.height,tl:[nav.radius,nav.radius],tr:[nav.radius,nav.radius],
                bl:[nav.radius,nav.radius],br:[nav.radius,nav.radius] } });
        const offscreen=new Map();
        for (const [element,fragments] of manager?.offscreen??[]) for (const surface of fragments) {
            const id=this.idFor(element,surface.fragmentIndex);
            offscreen.set(id,{...surface,id,element});
        }
        this.platforms.update(platforms,offscreen);
        this.grid.appearanceRevision++;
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
        this.decay(decaySeconds);
        const start=this.grid.clock();budget.deadline??=start+1.2;budget.bodyDeadline??=start+(this.leaves?4:2.4);
        this.grid.step(seconds,budget);
        this.leaves?.step(seconds,budget);
    }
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
    wipe(x,y,radius){const worldY=this.height+y;this.grid.wipe(x,worldY,radius);this.leaves?.wipe(x,worldY,radius);}
}

function polygonArea(points) {
    let area = 0;
    for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        area += p.x * q.y - q.x * p.y;
    }
    return Math.abs(area) / 2;
}

function clipWater(points, gravity, level) {
    const result = [];
    for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        const dp = p.x * gravity.x + p.y * gravity.y - level;
        const dq = q.x * gravity.x + q.y * gravity.y - level;
        if (dp >= 0) result.push(p);
        if ((dp >= 0) !== (dq >= 0)) {
            const t = dp / (dp - dq);
            result.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
        }
    }
    return result;
}

function waterSections(box, axis, gravity) {
    // Between successive vertices the strip's width is linear in depth.
    // Cache those trapezoids so each flow substep can solve for level directly.
    const points = box.map(p => ({ u:p.x * axis.x + p.y * axis.y, v:p.x * gravity.x + p.y * gravity.y }));
    const levels = [...new Set(points.map(p => p.v))].sort((a, b) => b - a);
    const widths = levels.map(level => {
        let left = Infinity, right = -Infinity;
        for (let i = 0; i < points.length; i++) {
            const p = points[i], q = points[(i + 1) % points.length];
            let u;
            if (p.v === level) u = p.u;
            else if ((p.v < level && level < q.v) || (q.v < level && level < p.v)) {
                u = p.u + (q.u - p.u) * (level - p.v) / (q.v - p.v);
            } else continue;
            left = Math.min(left, u);
            right = Math.max(right, u);
        }
        return right - left;
    });
    const sections = [];
    let filled = 0;
    for (let i = 0; i + 1 < levels.length; i++) {
        const height = levels[i] - levels[i + 1];
        if (height < 1e-9) continue;
        const width = widths[i], topWidth = widths[i + 1];
        const area = height * (width + topWidth) / 2;
        if (!area) continue;
        sections.push({ bottom:levels[i], height, width, slope:(topWidth - width) / height, filled, area });
        filled += area;
    }
    return sections;
}

class WaterPool {
    constructor() {
        this.cell = 5;
        this.width = 0;
        this.height = 1;
        this.volume = 0;
        this.gravity = { x: 0, y: 1 };
        this.polygons = [];
        this.bins = [];
        this.velocities = [];
        this.deposits = [];
        this.origin = {x:0,y:0};
        this.activeEdges = new Set();
        this.dirtyBins = new Set();
    }

    moveTo(x,y) { this.origin = {x,y}; }

    rotateFrame(rotation) {
        const origin=this.origin;
        const point=p=>rotation.point({x:p.x+origin.x,y:p.y+origin.y});
        this.polygons = this.polygons.map(polygon => polygon.map(point));
        this.moveTo(0,0);
        this.gravity = rotation.vector(this.gravity);
        if (this.axis) this.axis = rotation.vector(this.axis);
        this.deposits = this.deposits.map(drop => ({ ...drop, ...point(drop) }));
        // Lateral flow speeds remain in their rotated axis; preserve momentum.
        this.geometry = undefined;
    }

    resize(width, height = this.height) { this.width = width; this.height = height; }

    depthAt(x) {
        const bottom=this.origin.y+this.height;
        const hit = this.contact(x, this.origin.y, x, bottom);
        return hit ? bottom - hit.y : 0;
    }

    land(x = this.origin.x+this.width/2, y = this.origin.y+this.height) {
        if(this.accumulate===false)return;
        const added=Math.min(.13,(this.capacity??Infinity)*9/this.cell-this.volume);
        if(added<=0)return;
        this.volume += added;
        this.deposits.push({ x:x-this.origin.x, y:y-this.origin.y, area:added*this.cell });
        this.syncedVolume=this.volume;
    }

    evaporate(seconds){
        if(!(seconds>0)||!this.volume)return;
        // Water is a continuous pool, so exponential volume loss represents
        // drop lifetimes without retaining a separate object for every drop.
        const scale=(this.evaporationCapacity ?? (Number.isFinite(this.capacity) && this.capacity > 0 ? this.capacity : accumulationBudget))/accumulationBudget;
        const retained=Math.exp(-Math.LN2*seconds/(120*scale));
        this.volume*=retained;
        if (this.volume * this.cell < 0.05) this.volume = 0;
        const fraction = this.volume ? retained : 0;
        for (const [i,bin] of this.bins.entries()) this.setBinAmount(i,bin.amount*fraction);
        for (const drop of this.deposits) drop.area*=fraction;
        this.syncedVolume=this.volume;
    }

    indexAt(x, y) {
        return Math.max(0, Math.min(this.bins.length - 1, Math.floor((x * this.axis.x + y * this.axis.y - this.start) / this.spacing)));
    }

    setBinAmount(i,amount) {
        const bin=this.bins[i];
        if (amount===bin.amount) return;
        bin.amount=amount;
        this.updateLevel(bin);
        this.dirtyBins.add(i);
        if (i>0) this.activeEdges.add(i-1);
        if (i<this.velocities.length) this.activeEdges.add(i);
    }

    updateLevel(bin) {
        if (bin.amount <= 1e-10) { bin.level = bin.bottom; return; }
        for (const section of bin.sections) {
            const area = bin.amount - section.filled;
            if (area > section.area) continue;
            const width = Math.sqrt(Math.max(0, section.width ** 2 + 2 * section.slope * area));
            const depth = 2 * area / (section.width + width);
            bin.level = section.bottom - Math.min(section.height, depth);
            return;
        }
        bin.level = bin.top;
    }

    rebuild(gravity) {
        const box = [{x:0,y:0},{x:this.width,y:0},{x:this.width,y:this.height},{x:0,y:this.height}];
        const oldBins = this.bins, oldAxis = this.axis, oldVelocities = this.velocities;
        const oldPolygons = this.polygons;
        this.gravity = gravity;
        this.axis = { x: gravity.y, y: -gravity.x };
        const projections = box.map(p => p.x * this.axis.x + p.y * this.axis.y);
        this.start = Math.min(...projections);
        const span = Math.max(...projections) - this.start;
        const count = Math.max(1, Math.min(160, Math.ceil(span / 8)));
        this.spacing = span / count;
        this.bins = Array.from({ length: count }, (_, i) => {
            const lower = this.start + i * this.spacing, upper = lower + this.spacing;
            const strip = clipWater(clipWater(box, this.axis, lower), {x:-this.axis.x,y:-this.axis.y}, -upper);
            const heights = strip.map(p => p.x * gravity.x + p.y * gravity.y);
            return { box: strip, lower, upper, amount: 0, momentum: 0, capacity: polygonArea(strip),
                top: Math.min(...heights), bottom: Math.max(...heights), sections: waterSections(strip, this.axis, gravity) };
        });
        // Reproject existing water and its lateral momentum into the new frame.
        // Small tilt changes keep water near its current location, instead of
        // replacing it with the final equilibrium wedge.
        for (let index = 0; index < oldPolygons.length; index++) {
            const polygon = oldPolygons[index];
            if (!polygon?.length) continue;
            const values = polygon.map(p => p.x * this.axis.x + p.y * this.axis.y);
            const first = this.indexAt(polygon[values.indexOf(Math.min(...values))].x, polygon[values.indexOf(Math.min(...values))].y);
            const last = this.indexAt(polygon[values.indexOf(Math.max(...values))].x, polygon[values.indexOf(Math.max(...values))].y);
            const speed = ((oldVelocities[index - 1] ?? 0) + (oldVelocities[index] ?? 0)) / 2;
            const projection = oldAxis ? oldAxis.x * this.axis.x + oldAxis.y * this.axis.y : 1;
            for (let i = first; i <= last; i++) {
                const bin = this.bins[i];
                const part = clipWater(clipWater(polygon, this.axis, bin.lower), {x:-this.axis.x,y:-this.axis.y}, -bin.upper);
                const amount = polygonArea(part);
                bin.amount += amount; bin.momentum += amount * speed * projection;
            }
        }
        this.velocities = Array.from({ length: count - 1 }, (_, i) => {
            const left = this.bins[i], right = this.bins[i + 1];
            return ((left.momentum / (left.amount || 1)) + (right.momentum / (right.amount || 1))) / 2;
        });
        this.transfers = new Float64Array(count);
        if (!oldBins.length) {
            const target = Math.min(this.volume * this.cell, this.width * this.height);
            let low = Math.min(...box.map(p => p.x * gravity.x + p.y * gravity.y));
            let high = Math.max(...box.map(p => p.x * gravity.x + p.y * gravity.y));
            for (let i = 0; i < 30; i++) {
                const level = (low + high) / 2;
                if (polygonArea(clipWater(box, gravity, level)) > target) low = level; else high = level;
            }
            for (const bin of this.bins) bin.amount = polygonArea(clipWater(bin.box, gravity, (low + high) / 2));
            this.deposits = [];
        }
    }

    conserve() {
        const target = Math.min(this.volume * this.cell, this.width * this.height);
        for (const [i,bin] of this.bins.entries()) this.setBinAmount(i,Math.max(0,Math.min(bin.capacity,bin.amount)));
        let difference = target - this.bins.reduce((sum, bin) => sum + bin.amount, 0);
        if (Math.abs(difference) < 1e-8) return;
        // Capacity weighting preserves water on resize and after numerical roundoff.
        const room = this.bins.reduce((sum, bin) => sum + (difference > 0 ? bin.capacity - bin.amount : bin.amount), 0);
        if (!room) return;
        for (const [i,bin] of this.bins.entries()) {
            this.setBinAmount(i,bin.amount+difference*(difference>0?bin.capacity-bin.amount:bin.amount)/room);
        }
    }

    flow(seconds, gravity = { x: 0, y: 1 }) {
        if (typeof gravity === "number") { const length = Math.hypot(gravity,1); gravity={x:gravity/length,y:1/length}; }
        const geometry = `${this.width}:${this.height}:${gravity.x.toFixed(5)}:${gravity.y.toFixed(5)}`;
        const changed = geometry !== this.geometry;
        if (!changed && !this.deposits.length && !this.dirtyBins.size && this.syncedVolume===this.volume &&
            (!seconds || !this.activeEdges.size)) return;
        let conserve=changed||this.syncedVolume!==this.volume;
        if (changed) {
            this.rebuild(gravity);
            this.geometry=geometry;
            this.activeEdges=new Set(this.velocities.keys());
            this.dirtyBins=new Set(this.bins.keys());
            this.polygons=new Array(this.bins.length);
            for (const bin of this.bins) this.updateLevel(bin);
        }
        for (const drop of this.deposits) {
            const i=this.indexAt(drop.x,drop.y),bin=this.bins[i];
            this.setBinAmount(i,bin.amount+drop.area);
            conserve ||= bin.amount>bin.capacity;
        }
        this.deposits.length=0;
        if (conserve) this.conserve();
        const duration=Math.min(seconds,1);
        const steps=Math.ceil(duration*120-1e-8);
        const dt=steps?duration/steps:0,damping=Math.exp(-2.2*dt);
        for (let step=0;step<steps&&this.activeEdges.size;step++) {
            const touched=new Set();
            const transfers=this.transfers;
            for (const i of this.activeEdges) {
                const left=this.bins[i],right=this.bins[i+1];
                let speed=0;
                if (left.amount+right.amount>=1e-8) {
                    speed=(this.velocities[i]+(right.level-left.level)/this.spacing*420*dt)*damping;
                    speed=Math.max(-160,Math.min(160,speed));
                    const donor=speed>0?left:right,receiver=speed>0?right:left;
                    const depth=Math.max(0,Math.min(40,Math.min(left.bottom,right.bottom)-Math.min(left.level,right.level)));
                    if (donor.amount<1e-8||depth<1e-8||Math.abs(speed)<1e-6) speed=0;
                    const transfer=Math.min(donor.amount*.3,(receiver.capacity-receiver.amount)*.3,Math.abs(speed)*depth*dt);
                    if (transfer>0) {
                        const direction=Math.sign(speed);
                        transfers[i]-=transfer*direction;
                        transfers[i+1]+=transfer*direction;
                        touched.add(i); touched.add(i+1);
                    }
                }
                this.velocities[i]=speed;
                if (!speed) this.activeEdges.delete(i);
            }
            for (const i of touched) {
                this.setBinAmount(i,this.bins[i].amount+transfers[i]);
                transfers[i]=0;
            }
        }
        for (const i of this.dirtyBins) {
            const bin=this.bins[i];
            this.polygons[i]=bin.amount>1e-10?clipWater(bin.box,this.gravity,bin.level):[];
        }
        this.dirtyBins.clear();
        this.syncedVolume=this.volume;
    }

    contact(x0, y0, x1, y1, reach = 0) {
        if (!this.volume || !this.bins.length) return null;
        const {x:ox,y:oy}=this.origin;
        x0-=ox; x1-=ox; y0-=oy; y1-=oy;
        let hit = null;
        const u0 = x0 * this.axis.x + y0 * this.axis.y, du = (x1-x0)*this.axis.x+(y1-y0)*this.axis.y;
        const v0 = x0 * this.gravity.x + y0 * this.gravity.y, dv = (x1-x0)*this.gravity.x+(y1-y0)*this.gravity.y;
        const first = Math.min(this.indexAt(x0,y0),this.indexAt(x1,y1)), last = Math.max(this.indexAt(x0,y0),this.indexAt(x1,y1));
        for (let i = first; i <= last; i++) {
            const bin = this.bins[i]; if (bin.amount < 1e-8) continue;
            let enter=0,exit=1;
            if (du) { const a=(bin.lower-u0)/du,b=(bin.upper-u0)/du;enter=Math.max(0,Math.min(a,b));exit=Math.min(1,Math.max(a,b)); }
            else if (u0<bin.lower || u0>bin.upper) continue;
            if (enter>exit) continue;
            const t = v0+dv*enter+reach>=bin.level ? enter : dv>0 ? (bin.level-reach-v0)/dv : Infinity;
            if (t>=enter && t<=exit && (!hit || t<hit.t)) hit={t,x:ox+x0+(x1-x0)*t,y:oy+y0+(y1-y0)*t};
        }
        return hit;
    }

    draw(ctx) {
        const {x,y}=this.origin;
        if (x||y) { ctx.save(); ctx.translate(x,y); }
        ctx.beginPath();
        for (const polygon of this.polygons) {
            if (!polygon.length) continue;
            polygon.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();
        }
        ctx.fillStyle="rgba(93, 155, 182, 0.34)";ctx.fill();
        ctx.beginPath();
        for (let i=0;i<this.bins.length;i++) {
            const bin=this.bins[i];
            const edge=this.polygons[i].filter(p=>Math.abs(p.x*this.gravity.x+p.y*this.gravity.y-bin.level)<0.02);
            if(edge.length>=2){ctx.moveTo(edge[0].x,edge[0].y);ctx.lineTo(edge[1].x,edge[1].y);}
        }
        ctx.strokeStyle="rgba(151, 204, 225, 0.38)";ctx.lineWidth=0.8;ctx.stroke();
        if (x||y) ctx.restore();
    }

    wipe(x, y, radius) {
        x-=this.origin.x; y-=this.origin.y;
        if (!this.bins.length) return;
        const centerY=this.height+y,{axis}=this;
        const first=this.indexAt(x-axis.x*radius,centerY-axis.y*radius);
        const last=this.indexAt(x+axis.x*radius,centerY+axis.y*radius);
        for(let i=first;i<=last;i++) {
            let removed=this.polygons[i];
            for(let j=0;j<20 && removed.length;j++) {
                const a=j*Math.PI*2/20,n={x:-Math.cos(a),y:-Math.sin(a)};
                removed=clipWater(removed,n,x*n.x+centerY*n.y-radius);
            }
            const area=polygonArea(removed);
            const amount=Math.min(this.bins[i].amount,area);
            this.setBinAmount(i,this.bins[i].amount-amount);
            this.volume=Math.max(0,this.volume-amount/this.cell);
        }
    }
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

function navigationSurface(doc, window, area) {
    const bar = doc.querySelector(".mobile-navbar");
    const lip = bar?.querySelector(".mobile-navbar-actions") ?? bar;
    if (!lip || lip.closest("[hidden], [aria-hidden='true'], .mod-native")) return null;
    const style = window.getComputedStyle(lip);
    if (style.visibility !== "visible" || style.opacity === "0" ||
        lip.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return null;

    const rect = lip.getBoundingClientRect();
    const viewport = window.visualViewport;
    const visibleBottom = viewport ? viewport.offsetTop + viewport.height : area.bottom;
    if (rect.height < 4 || rect.top < area.top || rect.top >= Math.min(area.bottom, visibleBottom)) return null;

    // Leave room for the rounded shoulders of the floating bar.
    const inset = Math.min(rect.height / 2, parseFloat(style.borderTopLeftRadius) || 0);
    const left = Math.max(0, rect.left - area.left + inset);
    const right = Math.min(area.width, rect.right - area.left - inset);
    return right - left >= 12 ? {
        left,
        width: right - left,
        base: rect.top - area.top,
        height: rect.height,
        radius: inset,
        edgeLeft: Math.max(0, rect.left - area.left),
        edgeRight: Math.min(area.width, rect.right - area.left)
    } : null;
}

function screenGravity(sample, screenAngle = 0) {
    if (!sample) return { x: 0, y: 1 };
    const radians = Math.PI / 180;
    const beta = sample.beta * radians, gamma = sample.gamma * radians;
    const x = sample.x ?? Math.cos(beta) * Math.sin(gamma);
    const y = sample.y ?? Math.sin(beta);
    const angle = screenAngle * radians;
    // Device axes stay in natural orientation. Convert into the current UI
    // with the inverse screen rotation, exactly once.
    const gx = x * Math.cos(angle) + y * Math.sin(angle);
    const gy = -x * Math.sin(angle) + y * Math.cos(angle);
    const length = Math.hypot(gx, gy);
    return length < 0.04 ? { x: 0, y: 1 } : { x: gx / length, y: gy / length };
}

function currentScreenAngle(win) {
    const angle = win.screen?.orientation?.angle ?? win.orientation ?? 0;
    return Number.isFinite(angle) ? ((angle % 360) + 360) % 360 : 0;
}

function screenFrameRotation(previous, next) {
    const radians = -(next.angle - previous.angle) * Math.PI / 180;
    const cos = Math.cos(radians), sin = Math.sin(radians);
    const vector = p => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos });
    const point = p => {
        const moved = vector({ x: p.x - previous.width / 2, y: p.y - previous.height / 2 });
        return { x: moved.x + next.width / 2, y: moved.y + next.height / 2 };
    };
    return { point, vector, radians };
}

async function requestRainMotion(win) {
    // Start both requests within the original tap.
    const allowed = await Promise.all([win.DeviceOrientationEvent, win.DeviceMotionEvent].map(async api => {
        if (!api) return false;
        if (typeof api.requestPermission !== "function") return true;
        try { return await api.requestPermission() === "granted"; }
        catch { return false; }
    }));
    return allowed.some(Boolean);
}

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

function roundedShape(element, rect, style, clippedLeft) {
    const radius = value => {
        const parts = (value || "0").split(/\s+/);
        const number = (part, span, layout) => part?.endsWith("%") ? parseFloat(part) * span / 100 : (parseFloat(part) || 0) * span / (layout || span);
        return [number(parts[0], rect.width, element.offsetWidth), number(parts[1] ?? parts[0], rect.height, element.offsetHeight)];
    };
    const tl = radius(style.borderTopLeftRadius), tr = radius(style.borderTopRightRadius);
    const bl = radius(style.borderBottomLeftRadius), br = radius(style.borderBottomRightRadius);
    const factor = Math.min(1, rect.width / Math.max(1, tl[0] + tr[0]), rect.width / Math.max(1, bl[0] + br[0]),
        rect.height / Math.max(1, tl[1] + bl[1]), rect.height / Math.max(1, tr[1] + br[1]));
    const topLeft = tl.map(n => n * factor), topRight = tr.map(n => n * factor);
    if (!topLeft.some(n => n > 0.5) && !topRight.some(n => n > 0.5)) return null;
    // A plain hyperlink keeps its underline. Visually rounded tags/buttons use
    // their curved outline instead of treating their entire box as a ledge.
    const isLink = element.closest("a, [role='link'], [data-href], .cm-hmd-internal-link, .cm-link, .cm-url");
    const painted = style.backgroundColor && !["transparent", "rgba(0, 0, 0, 0)"].includes(style.backgroundColor);
    const control = element.matches?.("button, input, select, [role='button'], .clickable-icon, .tag, .cm-hashtag");
    if (isLink && !painted && !control && !(parseFloat(style.borderTopWidth) > 0)) return null;
    return { width: rect.width, height: rect.height, inset: clippedLeft - rect.left, tl: topLeft, tr: topRight, bl: bl.map(n=>n*factor), br: br.map(n=>n*factor) };
}

// Geometry is refreshed on DOM/layout changes; collision queries use x buckets.
// A wrapped inline link contributes one ledge per visible line fragment.
const paintAnimationProperties = new Set([
    "offset","computedOffset","easing","composite","opacity","color","backgroundColor","boxShadow","textShadow",
    "fill","stroke","filter","outlineColor","textDecorationColor"
]);

class ClickableSurfaces {
    constructor(weather) {
        this.weather = weather;
        this.doc = weather.doc;
        this.window = weather.window;
        this.records = new Map();
        this.buckets = new Map();
        this.extra = new Set();
        this.dirty = true;
        this.discover = true;
        this.invalidate = () => { this.dirty = true; };
        this.animations=new Set();
        this.trackAnimation=event=>{
            const target=event.target;
            if (target.closest?.(".seasonal-ambience")) return;
            this.trackAnimations(target.getAnimations?.());
            if (this.animations.size) this.invalidate();
        };
        this.geometryEvent=event=>{
            if (!event.target?.closest?.(".seasonal-ambience")) this.invalidate();
        };
        this.animationStarts=["transitionrun","animationstart"];
        this.geometryEvents=["transitionend","transitioncancel","animationend","animationcancel","load","toggle"];
        for (const type of this.animationStarts) this.doc.addEventListener(type,this.trackAnimation,true);
        for (const type of this.geometryEvents) this.doc.addEventListener(type,this.geometryEvent,true);
        this.fontsChanged=()=>{
            this.fontMetrics?.clear();
            this.invalidate();
        };
        this.doc.fonts?.addEventListener("loadingdone",this.fontsChanged);
        this.window.visualViewport?.addEventListener("resize",this.invalidate);
        this.window.visualViewport?.addEventListener("scroll",this.invalidate);
        this.workspace=weather.sceneCamera?.workspace;
        this.workspaceChanged=()=>{
            const container=this.workspace?.getMostRecentLeaf()?.view?.containerEl;
            const view=container?.nodeType===1&&container!==this.doc.body&&container!==this.workspace?.containerEl?container:null;
            if (view!==this.observedView) {
                if (this.observedView) this.resize.unobserve?.(this.observedView);
                if (view) this.resize.observe(view);
                this.observedView=view;
            }
            this.invalidate();
        };
        this.doc.addEventListener("scroll", this.invalidate, { capture: true, passive: true });
        this.window.addEventListener("resize", this.invalidate);
        this.hover = event => {
            // Cursor-only custom controls have no universal DOM attribute.
            // Discover them on hover without walking every node each frame.
            for (let node = event.target; node?.nodeType === 1 && node !== this.doc.body; node = node.parentElement) {
                if (node.closest(".seasonal-ambience")) break;
                if (this.window.getComputedStyle(node).cursor === "pointer") {
                    if (!this.extra.has(node)) { this.extra.add(node); this.discover = true; this.invalidate(); }
                    break;
                }
            }
        };
        this.doc.addEventListener("pointerover", this.hover, { passive: true });
        this.mutations = new this.window.MutationObserver(records => {
            if (records.some(record => !record.target.closest?.(".seasonal-ambience"))) {
                this.discover=true;
                this.discoverAnimations=true;
                this.invalidate();
            }
        });
        this.mutations.observe(this.doc.body, { subtree: true, childList: true, characterData: true, attributes: true,
            attributeFilter: ["class", "style", "hidden", "open", "href", "role", "tabindex", "disabled", "aria-hidden", "aria-disabled"] });
        this.resize = new this.window.ResizeObserver(this.invalidate);
        this.resize.observe(this.doc.body);
        if (this.workspace?.containerEl) this.resize.observe(this.workspace.containerEl);
        this.workspaceEvents=this.workspace?.on
            ? ["layout-change","active-leaf-change"].map(type=>this.workspace.on(type,this.workspaceChanged))
            : [];
        this.workspaceChanged();
        this.discoverAnimations=true;
    }

    trackAnimations(animations) {
        for (const animation of animations??[]) {
            const effect=animation.effect;
            if (!effect?.target||effect.target.closest?.(".seasonal-ambience")) continue;
            const frames=effect.getKeyframes?.();
            if (frames?.length&&!frames.some(frame=>Object.keys(frame).some(key=>!paintAnimationProperties.has(key)))) continue;
            this.animations.add(animation);
        }
    }

    linkLedge(element, rect, style) {
        const link = element.closest("a, [role='link'], [data-href], .cm-hmd-internal-link, .cm-link, .cm-url");
        if (!link) return rect.top;
        // Border underlines have a measurable edge. Ordinary text decoration
        // exposes its offset, but not the font's native underline position.
        const border = parseFloat(style.borderBottomWidth) || 0;
        if (border && style.borderBottomStyle !== "none") return rect.bottom - border;
        const fontSize = parseFloat(style.fontSize) || 16;
        const thickness = parseFloat(style.textDecorationThickness) || Math.max(1, fontSize / 16);
        const offset = Number.isFinite(parseFloat(style.textUnderlineOffset)) ? parseFloat(style.textUnderlineOffset) : fontSize * 0.1;
        this.fontMetrics ??= new Map();
        const font = style.font || `${fontSize}px ${style.fontFamily || "sans-serif"}`;
        let metrics = this.fontMetrics.get(font);
        if (!metrics) {
            this.measureContext ??= this.doc.createElement("canvas").getContext("2d");
            this.measureContext.font = font;
            const measured = this.measureContext.measureText("Mg");
            metrics = { ascent: measured.fontBoundingBoxAscent ?? fontSize * 0.8, descent: measured.fontBoundingBoxDescent ?? fontSize * 0.2 };
            this.fontMetrics.set(font, metrics);
        }
        const baseline = rect.top + (rect.height - metrics.ascent - metrics.descent) / 2 + metrics.ascent;
        const under = style.textUnderlinePosition?.includes("under");
        return under ? rect.bottom + offset - thickness / 2 : baseline + offset - thickness / 2;
    }

    fragments(element, area, offscreen) {
        // Focusable drawing and panning workspaces are excluded from weather surfaces.
        if(["CANVAS","IFRAME"].includes(element.tagName)||element.getAttribute("role")==="application")return [];
        if (!element.isConnected || element.closest(".seasonal-ambience, .mobile-navbar, [hidden], [aria-hidden='true'], [disabled], [aria-disabled='true']")) return [];
        if (element.getAttribute("contenteditable") === "true") return [];
        const rects = element.getClientRects();
        if (!rects.length) return [];
        const isRule=element.tagName==="HR",isSourceRule=!!element.classList?.contains("HyperMD-hr"),isDivider=isRule||isSourceRule;
        const style = this.window.getComputedStyle(element);
        if (style.visibility !== "visible" || style.display === "none" || (!isDivider&&style.pointerEvents === "none") || style.opacity === "0" ||
            element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return [];
        let left = area.left, right = area.right, top = area.top, bottom = area.bottom;
        for (let parent = element.parentElement; parent && parent !== this.doc.body; parent = parent.parentElement) {
            const css = this.window.getComputedStyle(parent);
            const box = parent.getBoundingClientRect();
            if (/auto|scroll|hidden|clip/.test(css.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
            if (/auto|scroll|hidden|clip/.test(css.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
        }
        const result = [];
        for (const [fragmentIndex, rect] of Array.from(rects).entries()) {
            if (rect.right<=area.left||rect.left>=area.right) continue;
            if (!offscreen&&(rect.bottom<=area.top||rect.top>=area.bottom)) continue;
            const x = Math.max(left, rect.left), end = Math.min(right, rect.right);
            if (end-x<3||(!isDivider&&rect.height<2)) continue;
            const shape = isDivider?null:roundedShape(element, rect, style, x);
            const ledgeOnly=isDivider||!shape&&!!element.closest("a, [role='link'], [data-href], .cm-hmd-internal-link, .cm-link, .cm-url");
            let ledge = shape ? rect.top : this.linkLedge(element, rect, style);
            if(isSourceRule){
                const border=parseFloat(style.borderBottomWidth)||0;
                const pseudo=this.window.getComputedStyle(element,"::before"),pseudoTop=pseudo?.top;
                ledge=border&&style.borderBottomStyle!=="none"?rect.bottom-border:
                    pseudoTop&&/^[-\d.]+(px|%)$/.test(pseudoTop)?rect.top+parseFloat(pseudoTop)*(pseudoTop.endsWith("%")?rect.height/100:1):rect.top+rect.height/2;
            }
            // A clipped link may expose its underline, never an invented top edge.
            if (ledge<top||ledge>=bottom) {
                offscreen?.push({ left:x-area.left,width:end-x,base:ledge-area.top,
                    height:isDivider?1:Math.max(1,rect.bottom-ledge),clipTop:top-area.top,clipBottom:bottom-area.top,
                    fragmentIndex,shape,ledgeOnly });
                continue;
            }
            const visibleTop = Math.max(top, rect.top), visibleBottom = Math.min(bottom, rect.bottom);
            const hit = this.doc.elementFromPoint((x + end) / 2,isDivider?ledge:visibleTop + Math.min(2, (visibleBottom - visibleTop) / 2));
            if (hit && hit !== element && !element.contains(hit) && !(isDivider&&hit.contains?.(element))) continue;
            result.push({ left: x - area.left, width: end - x, base: ledge - area.top,
                height: isDivider?1:Math.max(1, Math.min(rect.bottom, bottom) - ledge), edgeLeft: x - area.left, edgeRight: end - area.left,
                clipTop:top-area.top,clipBottom:bottom-area.top,
                fragmentIndex, originLeft: rect.left - area.left, rect, shape, ledgeOnly, shapeKey: JSON.stringify(shape) });
        }
        return result;
    }

    refresh(area) {
        const previousArea=this.area;
        if (!previousArea||area.left!==previousArea.left||area.top!==previousArea.top||
            area.width!==previousArea.width||area.height!==previousArea.height) {
            this.area=area;
            this.dirty=true;
        }
        if (this.discoverAnimations) {
            this.trackAnimations(this.doc.getAnimations?.());
            this.discoverAnimations=false;
        }
        if (this.animations.size) for (const animation of this.animations) {
            if (!animation.effect?.target?.isConnected||(!animation.pending&&animation.playState!=="running")) {
                this.animations.delete(animation);
                this.dirty=true; // Read the final position after finish, cancel or pause.
            }
        }
        if (!this.dirty&&!this.animations.size) return false;
        this.dirty=false;
        const selector = "hr, .HyperMD-hr, a, button, input, select, textarea, summary, [role='button'], [role='link'], [role='tab'], [role='checkbox'], [role='menuitem'], [tabindex]:not([tabindex='-1']), [onclick], [data-href], [data-action], .tag, .cm-hashtag, .cm-hmd-internal-link, .cm-link, .cm-url, .clickable-icon, .workspace-tab-header, .nav-file-title, .nav-folder-title";
        if (this.discover) {
            const previous=this.candidates;
            const next=new Set([...this.doc.querySelectorAll(selector),...this.extra]);
            if (this.weather.floor?.platforms) {
                if (previous) for (const element of previous) if (!next.has(element)) this.resize.unobserve?.(element);
                for (const element of next) if (!previous?.has(element)) this.resize.observe(element);
            }
            this.candidates=next;
            this.discover=false;
        }
        const candidates = this.candidates;
        for (const node of this.extra) if (!node.isConnected) this.extra.delete(node);
        const next = new Map(),offscreen = new Map();
        const seen = new Set();
        for (const element of candidates) {
            const previous = this.records.get(element) ?? [];
            const hidden=this.weather.floor?.platforms?[]:undefined;
            const fragments=this.fragments(element,area,hidden);
            if (hidden?.length) offscreen.set(element,hidden);
            const surfaces = [];
            for (const box of fragments) {
                const key = `${Math.round(box.left)}:${Math.round(box.base)}:${Math.round(box.width)}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const old = previous.find(surface => surface.fragmentIndex === box.fragmentIndex);
                const stable = old && Math.abs(old.width - box.width) < 0.5 && old.shapeKey === box.shapeKey;
                if (stable) { Object.assign(old, box); surfaces.push(old); }
                else surfaces.push({ ...box, element, pile: null, runoff: [] });
            }
            for (const old of previous) if (!surfaces.includes(old)) this.release(old);
            for (const surface of surfaces) {
                if (surface.pile) {
                    surface.pile.supportAt = x => curvedTop(surface.shape, x);
                    surface.pile.resize(surface.width);
                }
            }
            if (surfaces.length) next.set(element, surfaces);
        }
        for (const [element, old] of this.records) if (!candidates.has(element)) for (const surface of old) this.release(surface);
        this.records = next;
        this.offscreen = offscreen;
        this.revision = (this.revision ?? 0) + 1;
        this.buckets.clear();
        for (const surfaces of next.values()) for (const surface of surfaces) {
            for (let x = Math.floor(surface.left / 64); x <= Math.floor((surface.left + surface.width) / 64); x++) {
                if (!this.buckets.has(x)) this.buckets.set(x, new Set());
                this.buckets.get(x).add(surface);
            }
        }
        return true;
    }

    release(surface) {
        surface.pile?.drain((grain, x, depth) => this.weather.released.push({ grain, x: surface.left + x, y: surface.base - depth,
            vx: grain?.vx ?? randomBetween(-12, 12), vy: 20 }));
        for (const drop of surface.runoff) this.weather.releaseRunoff(surface, drop);
    }

    hit(x0, y0, x1, y1, reach, ceiling = Infinity) {
        const g=this.weather.gravity??{x:0,y:1};
        const upright=g.y>0&&Math.abs(g.y)>=Math.abs(g.x);
        if (upright ? y1<=y0 : (x1-x0)*g.x+(y1-y0)*g.y<=0) return null;
        const offset=upright?0:g.x*reach;
        const first=Math.floor((Math.min(x0,x1)+offset)/64),last=Math.floor((Math.max(x0,x1)+offset)/64);
        let nearby=this.buckets.get(first);
        if (first!==last) {
            nearby=new Set(nearby);
            for (let band=first+1;band<=last;band++) {
                const surfaces=this.buckets.get(band);
                if (surfaces) for (const surface of surfaces) nearby.add(surface);
            }
        }
        if (!nearby?.size) return null;
        let best = null;
        for (const surface of nearby) {
            if (!upright) {
                const hit=platformContact(surface,x0,y0,x1,y1,reach,g);
                if (hit&&(!best||hit.t<best.t)) best={...hit,surface};
                continue;
            }
            // A control's upper face cannot intersect a segment wholly
            // upstream or downstream of its rounded shoulders. Pile depth
            // may extend beyond these bounds, so leave that path unchanged.
            if (!surface.pile && (y1+reach<surface.base||y0+reach>surface.base+
                Math.max(surface.shape?.tl[1]??0,surface.shape?.tr[1]??0))) continue;
            if (!surface.shape) {
                let lip = surface.base;
                let t = (lip - reach - y0) / (y1 - y0);
                let x = x0 + (x1 - x0) * Math.max(0, Math.min(1, t));
                lip -= surface.pile?.depthAt(x - surface.left) ?? 0;
                t = (lip - reach - y0) / (y1 - y0);
                x = x0 + (x1 - x0) * t;
                if (t >= 0 && t <= 1 && lip <= ceiling && x >= surface.left && x < surface.left + surface.width && (!best || t < best.t)) best = { surface, x, y: lip - reach, t };
                continue;
            }
            const dx = x1 - x0, dy = y1 - y0;
            let enter = 0, exit = 1;
            if (dx) {
                const a = (surface.left - x0) / dx, b = (surface.left + surface.width - x0) / dx;
                enter = Math.max(0, Math.min(a, b)); exit = Math.min(1, Math.max(a, b));
            } else if (x0 < surface.left || x0 >= surface.left + surface.width) continue;
            if (enter > exit) continue;
            const lipAt = t => {
                const x = x0 + dx * t - surface.left;
                return surface.base - (surface.pile?.depthAt(x) ?? -curvedTop(surface.shape, x));
            };
            const distance = t => y0 + dy * t + reach - lipAt(t);
            let before = enter, previous = distance(enter), crossing = null;
            for (let step = 1; step <= 8; step++) {
                const after = enter + (exit - enter) * step / 8;
                if (previous <= 0 && distance(after) >= 0) {
                    let low = before, high = after;
                    for (let i = 0; i < 12; i++) {
                        const middle = (low + high) / 2;
                        if (distance(middle) >= 0) high = middle; else low = middle;
                    }
                    crossing = high; break;
                }
                before = after; previous = distance(after);
            }
            if (crossing === null) continue;
            const lip = lipAt(crossing), x = x0 + dx * crossing;
            if (lip > ceiling || x < surface.left || x >= surface.left + surface.width) continue;
            if (!best || crossing < best.t) best = { surface, x, y: lip - reach, t: crossing };
        }
        return best;
    }

    land(hit, particle, grain = false) {
        if(this.weather.accumulate===false)return;
        const { surface, x, y } = hit;
        if(this.weather.floor?.isMaterialWorld){
            this.weather.floor.landAt({...hit,owner:this.weather.floor.idFor?.(surface.element,surface.fragmentIndex??0)},particle,grain,this.weather.mode);
            return;
        }
        if (!surface.pile) surface.runoff.push({ x: x - surface.left, speed: randomBetween(70, 120) });
        else if (grain) surface.pile.add(x - surface.left, true, Infinity);
        else surface.pile.land(x - surface.left, particle, y - surface.base);
    }

    draw(ctx, seconds, budget) {
        this.hasRunoff = false;
        for (const surfaces of this.records.values()) for (const surface of surfaces) {
            if(surface.pile){
                surface.pile.onSpill=(grain,x,y,g)=>this.weather.released.push({grain,x:surface.left+x,y:surface.base+y,vx:g.x*25,vy:g.y*25});
                surface.pile.setGravity?.(this.weather.gravity ?? {x:0,y:1});
            }
            surface.pile?.step?.(seconds,budget);
            surface.pile?.draw(ctx, surface.left, surface.base);
            if (!surface.pile) {
                surface.runoff = this.weather.drawRunoff(ctx, surface, seconds, surface.runoff);
                this.hasRunoff ||= surface.runoff.length > 0;
            }
        }
    }

    wipe(x, y, radius) {
        for (const surfaces of this.records.values()) for (const surface of surfaces) {
            surface.pile?.wipe(x - surface.left, y - surface.base, radius);
            surface.runoff = surface.runoff.filter(drop => Math.hypot(surface.left + drop.x - x, surface.base - y) >= radius);
        }
    }

    releaseForRotation() {
        for (const surfaces of this.records.values()) for (const surface of surfaces) this.release(surface);
        this.records.clear(); this.offscreen?.clear(); this.buckets.clear(); this.invalidate();
    }

    reflow() {
        this.invalidate();
        for (const surfaces of this.records.values()) for (const surface of surfaces) surface.pile?.reflow?.();
    }

    stop() {
        this.doc.removeEventListener("scroll", this.invalidate, true);
        this.doc.removeEventListener("pointerover", this.hover);
        this.window.removeEventListener("resize", this.invalidate);
        for (const type of this.animationStarts) this.doc.removeEventListener(type,this.trackAnimation,true);
        for (const type of this.geometryEvents) this.doc.removeEventListener(type,this.geometryEvent,true);
        this.doc.fonts?.removeEventListener("loadingdone",this.fontsChanged);
        this.window.visualViewport?.removeEventListener("resize",this.invalidate);
        this.window.visualViewport?.removeEventListener("scroll",this.invalidate);
        for (const ref of this.workspaceEvents) if (ref) this.workspace.offref?.(ref);
        this.animations.clear();
        this.mutations.disconnect(); this.resize.disconnect();
        this.records.clear(); this.buckets.clear(); this.extra.clear(); this.candidates?.clear();
    }
}

// Read the rendered Canvas camera, never its animation target or input deltas.
// This is position tracking, independent of wind, gravity, and particle velocity.
class SceneCamera {
    constructor(workspace, scrollInfluence = true) {
        this.workspace = workspace;
        this.scrollInfluence = scrollInfluence;
    }

    sample() {
        const view = this.workspace?.getMostRecentLeaf()?.view;
        let source, x, y, scale = 1, kind;
        if (view?.getViewType() === "canvas") {
            const canvas = view.canvas;
            if (canvas && Number.isFinite(canvas.x) && Number.isFinite(canvas.y) && Number.isFinite(canvas.scale) && canvas.scale > 0) {
                source = canvas; x = canvas.x; y = canvas.y; scale = canvas.scale; kind = "canvas";
            }
        } else if (this.scrollInfluence && view?.getViewType() === "markdown") {
            const selector = view.getMode() === "preview" ? ".markdown-preview-view" : ".cm-scroller";
            source = view.containerEl.querySelector(selector);
            if (source) { x = source.scrollLeft; y = source.scrollTop; kind = "scroll"; }
        }
        const previous = this.previous;
        const note = view?.file?.path;
        this.previous = { source, view, x, y, scale, note };
        const reset = !previous || previous.source !== source || previous.note !== note || previous.view !== view;
        // Zoom changes rebase the camera rather than kicking particles around.
        if (!source || reset || previous.scale !== scale) return { x: 0, y: 0, reset };
        return { x: -(x - previous.x) * scale || 0, y: -(y - previous.y) * scale || 0, kind, reset: false };
    }
}

function wrapSceneOffset(value, span) {
    return ((value + 32) % span + span) % span - 32;
}

function orderedWeatherParticles(particles,mode,width,height,gravity){
    const prefix=mode==="rain"?"rain":"air";
    return particles.map((particle,index)=>({particle,index,depth:
        (particle[`${prefix}X`]??(particle.start??0)*width)*gravity.x+
        (particle[`${prefix}Y`]??(particle.progress??0)*height)*gravity.y
    })).sort((a,b)=>b.depth-a.depth||a.index-b.index);
}

class SettlingWeather {
    constructor(overlay, mode, effect, workspace, accumulate = true, { gravity = true, scrollInfluence = true } = {}, materialWorld) {
        this.canvas = overlay.ownerDocument.createElement("canvas");
        this.canvas.className = "seasonal-ambience-weather";
        overlay.appendChild(this.canvas);
        this.ctx = this.canvas.getContext("2d");
        this.doc = overlay.ownerDocument;
        this.window = this.doc.defaultView;
        this.motion = this.window.matchMedia("(prefers-reduced-motion: reduce)");
        this.mode = mode;
        this.effect = effect;
        const capacity=accumulationLimit(accumulate);
        this.accumulate=capacity>0;
        this.sceneCamera = new SceneCamera(workspace, scrollInfluence);
        this.floor = mode === "rain" ? new WaterPool() : materialWorld??new MaterialWorld(mode,capacity);
        if (this.floor.isMaterialWorld) {
            this.floor.emitters??=new Set();
            this.floor.emitters.add(this);
            this.floor.driver??=this;
        }
        const population=this.floor.isMaterialWorld?this.floor.material(mode):this.floor;
        population.capacity=capacity;
        population.accumulate=this.accumulate;
        this.nav = null;
        this.particles = [];
        this.released = [];
        this.runoff = [];
        this.navDirection = 0;
        this.poolSlope = 0;
        this.gravity = { x: 0, y: 1 };
        this.clickables = new ClickableSurfaces(this);
        this.readTilt = event => {
            if (Number.isFinite(event.beta) && Number.isFinite(event.gamma)) {
                this.tiltSample = { beta: event.beta, gamma: event.gamma };
                this.tiltTime = this.window.performance.now();
            }
        };
        this.readMotion = event => {
            const value = event.accelerationIncludingGravity;
            if (!Number.isFinite(value?.x) || !Number.isFinite(value?.y)) return;
            // iOS's native acceleration convention is opposite the web
            // convention used by the other host. Angle events are unchanged.
            const sign = Platform?.isIosApp ? -1 : 1;
            const x = -value.x / 9.81 * sign, y = value.y / 9.81 * sign;
            const previous = this.motionSample ?? { x, y };
            this.motionSample = { x: previous.x * 0.9 + x * 0.1, y: previous.y * 0.9 + y * 0.1 };
            this.motionTime = this.window.performance.now();
        };
        this.setGravityEnabled(gravity);
        this.syncMotion = () => {
            this.window.cancelAnimationFrame(this.frame);
            this.frame = undefined;
            this.lastTime = undefined;
            this.nextFrame = undefined;
            if (!this.motion.matches && this.ctx && (!this.floor.driver||this.floor.driver===this)) {
                this.frame = this.window.requestAnimationFrame(this.tick);
            }
        };
        this.motion.addEventListener("change", this.syncMotion);
        this.tick = time => {
            this.frame = this.window.requestAnimationFrame(this.tick);
            const elapsed = time - (this.lastTime ?? time);
            const interval = 1000 / (this.frameRate ?? defaultFrameRate);
            const sleeping=this.onDrained&&!this.hasMovingWeather();
            const supportsChanged=sleeping&&(this.floor.grid?.tiles.size||this.floor.platforms?.groups.size)&&
                (this.clickables?.dirty||this.clickables?.animations.size);
            if (sleeping&&!supportsChanged) {
                if (this.lastTime !== undefined && elapsed < 1000) return;
            } else {
                const next = nextAnimationDeadline(time, this.nextFrame, interval);
                if (next === null) return;
                this.nextFrame = next;
            }
            this.lastTime = time;
            const maxStep = this.floor.isMaterialWorld ? (sleeping?solidTimeStep:solidCatchUpLimit) :
                Math.max(0.07,(interval+1)/1000);
            this.render(Math.min(elapsed / 1000, maxStep), Math.min(elapsed / 1000, 1));
        };
        this.syncMotion();
    }

    configure(accumulation, { gravity = true, scrollInfluence = true } = {}) {
        const capacity = accumulationLimit(accumulation);
        this.accumulate = capacity > 0;
        const population=this.floor.isMaterialWorld?this.floor.material(this.mode):this.floor;
        population.capacity = capacity;
        population.accumulate = this.accumulate;
        if (this.floor.isMaterialWorld) population.retiring = false;
        if (this.mode === "rain" && capacity) this.floor.evaporationCapacity = capacity;
        this.setGravityEnabled(gravity);
        this.sceneCamera.scrollInfluence = scrollInfluence;
        this.onDrained = null;
    }

    setGravityEnabled(enabled) {
        if (this.gravityEnabled === enabled) return;
        this.gravityEnabled = enabled;
        if (enabled) {
            this.window.addEventListener("deviceorientation", this.readTilt);
            this.window.addEventListener("devicemotion", this.readMotion);
        } else {
            this.window.removeEventListener("deviceorientation", this.readTilt);
            this.window.removeEventListener("devicemotion", this.readMotion);
            this.tiltSample = this.motionSample = undefined;
            this.tiltTime = this.motionTime = undefined;
        }
    }

    hasMovingWeather() {
        return this.hasAirborneWeather() || this.floor.driver===this && (
            this.floor.grid.active.size || this.floor.leaves?.active.size ||
            [...this.floor.emitters].some(weather=>weather.hasAirborneWeather()));
    }

    hasAirborneWeather() {
        return this.particles.length || this.released.length || this.runoff.length || this.clickables?.hasRunoff;
    }

    retire(onDrained) {
        this.onDrained = onDrained;
        if (this.floor.isMaterialWorld) this.floor.material(this.mode).retiring = true;
        // Delayed entries have not appeared yet.
        this.particles = this.particles.filter(p => p.airX !== undefined || p.rainX !== undefined);
        this.checkDrained();
    }

    checkDrained() {
        const remaining=this.floor.isMaterialWorld?this.floor.material(this.mode).deposits.length:this.floor.volume;
        if (this.onDrained && !this.hasAirborneWeather() && !remaining) {
            this.onDrained();
        }
    }

    syncOrientation(width, height, rotateFloor = true) {
        const next = { width, height, angle: currentScreenAngle(this.window) };
        const previous = this.orientationFrame;
        if (!previous || !(this.motionSample || this.tiltSample)) { this.orientationFrame = next; return true; }
        const turn = ((next.angle - previous.angle) % 360 + 360) % 360;
        const quarterTurn = turn === 90 || turn === 270;
        const swapped = (previous.width > previous.height) !== (width > height);
        // iOS can deliver the angle and viewport resize in different frames.
        // Briefly keep the last frame until they agree, instead of applying a
        // quarter-turn with portrait dimensions (or the reverse).
        if (quarterTurn !== swapped && (quarterTurn || !turn && swapped)) {
            const now = this.window.performance?.now() ?? Date.now();
            this.orientationWait ??= now;
            if (now - this.orientationWait < 180) return false;
        }
        this.orientationWait = undefined;
        if (turn) {
            const rotation = screenFrameRotation(previous, next);
            if (this.navSurface) for (const drop of this.runoff) this.releaseRunoff(this.navSurface, drop);
            this.runoff = [];
            this.clickables?.releaseForRotation?.();
            for (const item of this.released) {
                const point = rotation.point(item), velocity = rotation.vector({ x: item.vx ?? 0, y: item.vy ?? 0 });
                Object.assign(item, point, { vx: velocity.x, vy: velocity.y });
            }
            for (const p of this.particles) {
                const key=this.mode==="rain"?"rain":"air";
                if (p[`${key}X`] !== undefined) {
                    const point = rotation.point({ x: p[`${key}X`], y: p[`${key}Y`] });
                    p[`${key}X`] = point.x; p[`${key}Y`] = point.y;
                }
                const velocity = rotation.vector({ x: p.vx ?? 0, y: p.vy ?? 0 });
                p.vx = velocity.x; p.vy = velocity.y;
            }
            this.gravity = rotation.vector(this.gravity ?? { x: 0, y: 1 });
            if (rotateFloor) this.floor.rotateFrame?.(rotation, next);
        }
        this.orientationFrame = next;
        return true;
    }

    updateGravity(seconds) {
        // Orientation-only devices may stop emitting while held still. Keep
        // their last direction rather than silently flattening a tilted pool.
        const sample = (this.motionTime ?? -Infinity) >= (this.tiltTime ?? -Infinity)
            ? this.motionSample ?? this.tiltSample : this.tiltSample ?? this.motionSample;
        const angle = currentScreenAngle(this.window);
        const target = screenGravity(sample, angle);
        const current = this.gravity ?? { x: 0, y: 1 };
        const from = Math.atan2(current.x, current.y), to = Math.atan2(target.x, target.y);
        const difference = Math.atan2(Math.sin(to - from), Math.cos(to - from));
        const heading = from + difference * (1 - Math.exp(-seconds * 5));
        this.gravity = { x: Math.sin(heading), y: Math.cos(heading) };
        this.poolSlope = this.gravity.x / Math.max(0.05, Math.abs(this.gravity.y));
    }

    rainContact(x0, y0, x1, y1, width, height, reach) {
        const bottom = bottomContact(x0, y0, x1, y1, width, height, this.gravity ?? { x: 0, y: 1 });
        const water = this.floor.contact?.(x0, y0, x1, y1, reach);
        if (water && water.x >= 0 && water.x <= width && water.y >= 0 && water.y <= height &&
            (!bottom || water.t < bottom.t)) return water;
        return bottom;
    }

    renderRainParticle(ctx, p, seconds, width, height, camera, nav) {
        const g = this.gravity ?? { x: 0, y: 1 };
        if (p.rainX === undefined) {
            if (p.progress) { p.rainX = Math.random() * width; p.rainY = Math.random() * height; }
            else if (Math.random() * (Math.abs(g.y) * width + Math.abs(g.x) * height) < Math.abs(g.y) * width) {
                p.rainX = Math.random() * width; p.rainY = g.y >= 0 ? 0 : height;
            } else { p.rainX = g.x >= 0 ? 0 : width; p.rainY = Math.random() * height; }
        }
        const x0 = ((p.rainX + camera.x) % width + width) % width;
        const y0 = ((p.rainY + camera.y) % height + height) % height;
        // Only wrap during a camera pan; ordinary rain starts on its upstream edge.
        const oldX = camera.x && p.rainX >= 0 && p.rainX <= width ? x0 : p.rainX + camera.x;
        const oldY = camera.y && p.rainY >= 0 && p.rainY <= height ? y0 : p.rainY + camera.y;
        const speed = (height + 32) / p.duration;
        p.vx = g.x * speed; p.vy = g.y * speed;
        p.rainX = oldX + p.vx * seconds; p.rainY = oldY + p.vy * seconds;
        const reach = p.size / 2;
        const floor = this.rainContact(oldX, oldY, p.rainX, p.rainY, width, height, reach);
        let clickable = this.clickables?.hit(oldX, oldY, p.rainX, p.rainY, reach);
        let navHit;
        if (nav && !p.behindNav && p.rainY > oldY) {
            const t = (nav.base - reach - oldY) / (p.rainY - oldY), x = oldX + (p.rainX - oldX) * t;
            if (t >= 0 && t <= 1 && x >= nav.left && x < nav.left + nav.width) navHit = { t, x };
        }
        if (clickable && (!floor || clickable.t <= floor.t) && (!navHit || clickable.t <= navHit.t)) { this.clickables.land(clickable, p); return true; }
        if (navHit && (!floor || navHit.t <= floor.t)) { this.landOnNav(navHit.x - nav.left, p); return true; }
        if (floor) { if (!floor.discard) this.floor.land(floor.x, floor.y); return true; }
        this.drawFalling(ctx, p, p.rainX, p.rainY);
        return false;
    }

    renderSolidParticle(ctx,p,seconds,width,height,camera,nav,navDropping) {
        const g=this.gravity ?? {x:0,y:1};
        if(p.airX===undefined){
            if(p.progress){
                p.airX=p.start*width+p.drift*(this.mode==="snow"?p.progress:Math.sin(p.progress*7.5));
                p.airY=p.progress*(height+32)-24;
            }else if(Math.random()*(Math.abs(g.y)*width+Math.abs(g.x)*height)<Math.abs(g.y)*width){p.airX=Math.random()*width;p.airY=g.y>=0?0:height;}
            else{p.airX=g.x>=0?0:width;p.airY=Math.random()*height;}
        }
        const airX=p.airX,airY=p.airY;
        let x0=airX+camera.x,y0=airY+camera.y;
        if(camera.x&&p.airX>=0&&p.airX<=width&&(x0<0||x0>width))x0=((x0%width)+width)%width;
        if(camera.y&&p.airY>=0&&p.airY<=height&&(y0<0||y0>height-32))y0=wrapSceneOffset(y0,height);
        const previousAir=this.floor.platforms?.motions.size&&x0===airX+camera.x&&y0===airY+camera.y
            ? {x:airX,y:airY}:undefined;
        p.progress+=seconds/p.duration;
        const speed=(height+32)/p.duration;
        const flutter=this.mode==="snow"?p.drift/p.duration:p.drift*7.5*Math.cos(p.progress*7.5)/p.duration;
        p.vx=g.x*speed+g.y*flutter;p.vy=g.y*speed-g.x*flutter;
        p.airX=x0+p.vx*seconds;p.airY=y0+p.vy*seconds;
        p.angle=p.progress*7.7;p.turn=Math.cos(p.progress*6.6);
        const reach = this.mode === "leaves" ? leafReach(p) : p.size / 2;
        const ground = this.floor.contact
            ? this.floor.contact(x0, y0, p.airX, p.airY, reach, this.mode === "snow", p.behindNav || navDropping,previousAir,this.mode,g)
            : bottomContact(x0, y0, p.airX, p.airY, width, height, g, reach);
        const control = this.floor.platforms ? null : this.clickables?.hit(x0,y0,p.airX,p.airY,reach);
        let bar;
        if(!this.floor.platforms&&nav&&!p.behindNav&&!navDropping&&p.airY>y0){
            const localX=p.airX-nav.left,lip=nav.base-(this.nav?.depthAt(localX)??0);
            const t=(lip-reach-y0)/(p.airY-y0),x=x0+(p.airX-x0)*t;
            if(t>=0&&t<=1&&x>=nav.left&&x<nav.left+nav.width)bar={t,x,y:lip-reach};
        }
        if(control&&(!ground||control.t<=ground.t)&&(!bar||control.t<=bar.t)){this.clickables.land(control,p);return true;}
        if(bar&&(!ground||bar.t<=ground.t)){p.landingY=bar.y-nav.base;this.landOnNav(bar.x-nav.left,p);return true;}
        if (ground) {
            if (!ground.discard) {
                if (this.floor.landAt) this.floor.landAt(ground, p,false,this.mode);
                else this.floor.land(ground.x, p, ground.y - height);
            }
            return true;
        }
        if (ctx) this.drawFalling(ctx,p,p.airX,p.airY);
        return false;
    }

    particle(progress = 0) {
        const duration=randomBetween(...this.effect.seconds);
        return {
            progress,
            start: randomBetween(0, this.mode === "rain" ? 1.08 : 1),
            drift: randomBetween(-65, 65),
            // Some of the weather falls behind the bar and reaches the floor.
            behindNav: Math.random() < (this.mode === "rain" ? 0.65 : 0.78),
            size: randomBetween(...this.effect.size),
            duration,
            opacity: randomBetween(0.3, 0.78),
            color: leafColors[Math.floor(Math.random() * leafColors.length)],
            curled: this.mode === "leaves" && Math.random() < 0.35
        };
    }

    dropFromNav(surface) {
        this.nav.drain((grain, x, depth) => this.released.push({
            grain,
            x: surface.left + x,
            y: surface.base - depth,
            vx: randomBetween(-18, 18),
            vy: randomBetween(12, 42)
        }));
    }

    updateNav(area) {
        const previous = this.navSurface;
        const surface = navigationSurface(this.doc, this.window, area);
        this.navSurface = surface;
        if (!this.nav) {
            if (!surface && previous) {
                for (const drop of this.runoff) this.releaseRunoff(previous, drop);
                this.runoff = [];
            }
            return;
        }
        if (!surface) {
            if (previous) this.dropFromNav(previous);
            return;
        }

        this.nav.resize(surface.width);
        this.nav.onSpill=(grain,x,y,g)=>this.released.push({grain,x:surface.left+x,y:surface.base+y,vx:g.x*25,vy:g.y*25});
        this.nav.setGravity?.(this.gravity ?? {x:0,y:1});
        // Measure motion relative to the floor, so a viewport resize alone
        // doesn't look like the bar sliding into or out of the pile.
        const position = surface.base - area.height;
        if (!previous) {
            if (this.navSeen) this.nav.liftFrom(this.floor, surface.left);
            this.navDirection = this.navSeen ? -1 : 0;
            this.navSeen = true;
            this.navAnchor = position;
            return;
        }

        const delta = position - this.navAnchor;
        if (delta > 6 && this.navDirection !== 1) {
            this.dropFromNav(surface);
            this.navDirection = 1;
            this.navAnchor = position;
        } else if (delta < -6 && this.navDirection !== -1) {
            this.nav.liftFrom(this.floor, surface.left);
            this.navDirection = -1;
            this.navAnchor = position;
        } else if (delta * this.navDirection > 0) {
            this.navAnchor = position;
        }
        return surface.base > previous.base + 0.5;
    }

    landOnNav(x, particle) {
        if(this.accumulate===false)return true;
        if(this.floor.isMaterialWorld){this.floor.landAt({x:this.navSurface.left+x,y:this.navSurface.base+(particle.landingY??0),owner:1},particle,false,this.mode);return true;}
        if (this.nav) return this.nav.land(x, particle, particle.landingY);
        this.runoff.push({ x, speed: randomBetween(150, 235) });
        return true;
    }

    releaseRunoff(surface, drop, direction = 0) {
        const x = surface.left + drop.x;
        const edge = Math.max(-drop.x, drop.x - surface.width, 0);
        this.released.push({
            x,
            y: surface.base + curvedTop(surface.shape, drop.x) + Math.min(edge * 0.65, surface.height / 2),
            vx: direction * 28 + (this.gravity?.x ?? 0) * 38,
            vy: (this.gravity?.y ?? 1) * 38
        });
    }

    drawRunoff(ctx, surface, seconds, drops = this.runoff) {
        if (!surface || !drops.length) return [];
        const remaining = [];
        const left = surface.edgeLeft - surface.left;
        const right = surface.edgeRight - surface.left;
        ctx.fillStyle = "rgba(166, 215, 240, 0.65)";
        for (const drop of drops) {
            if ((this.gravity?.y ?? 1) < 0) {
                this.releaseRunoff(surface, drop, Math.sign(this.gravity.x));
                continue;
            }
            const direction = Math.abs(this.poolSlope) > 0.025
                ? Math.sign(this.poolSlope) : (drop.x < surface.width / 2 ? -1 : 1);
            drop.x = Math.max(left, Math.min(right, drop.x + direction * drop.speed * seconds));
            if (drop.x <= left || drop.x >= right) {
                this.releaseRunoff(surface, drop, direction);
            } else {
                const edge = Math.max(-drop.x, drop.x - surface.width, 0);
                const y = surface.base + curvedTop(surface.shape, drop.x) + Math.min(edge * 0.65, surface.height / 2);
                ctx.fillRect(surface.left + drop.x - 1, y - 1, 3, 1.3);
                remaining.push(drop);
            }
        }
        return remaining;
    }

    drawReleased(ctx, width, height, seconds) {
        if (!this.released.length) return;
        const g=this.gravity??{x:0,y:1};
        this.released.sort((a,b)=>(b.x-a.x)*g.x+(b.y-a.y)*g.y);
        const falling = [];
        for (const item of this.released) {
            const oldX = item.x, oldY = item.y;
            item.vx += g.x * 620 * seconds;
            item.vy += g.y * 620 * seconds;
            item.x += item.vx * seconds;
            item.y += item.vy * seconds;
            const reach = this.mode === "rain" ? 2 : this.mode === "snow" ? 1 : leafReach(item.grain);
            const ground = this.mode === "rain"
                ? this.rainContact(oldX, oldY, item.x, item.y, width, height, reach)
                : this.floor.contact
                    ? this.floor.contact(oldX, oldY, item.x, item.y, reach, this.mode === "snow",false,undefined,this.mode,g)
                    : bottomContact(oldX, oldY, item.x, item.y, width, height, g, reach);
            const collision = this.floor.platforms || this.floor.leaves ? null : this.clickables?.hit(oldX, oldY, item.x, item.y, reach);
            if (collision && (!ground || collision.t <= ground.t)) {
                if (this.mode === "leaves") Object.assign(item.grain, { vx: item.vx, vy: item.vy });
                this.clickables.land(collision, item.grain, this.mode === "snow");
                continue;
            }
            if (ground) {
                if (ground.discard) continue;
                if (this.mode === "rain") this.floor.land(ground.x, ground.y);
                else if (this.floor.landAt) this.floor.landAt(ground, item.grain, this.mode === "snow",this.mode);
                else if (this.mode === "snow") this.floor.add(ground.x, item.grain, Infinity);
                else this.floor.land(ground.x, Object.assign(item.grain, { vx: item.vx, vy: item.vy }), ground.y - height);
                continue;
            }
            if (ctx) this.paintReleased(ctx,item);
            falling.push(item);
        }
        this.released = falling;
    }

    paintReleased(ctx,item) {
        if (this.mode === "rain") {
            this.drawFalling(ctx, { size: 4, opacity: 0.66 }, item.x, item.y);
        } else if (this.mode === "snow") {
            ctx.fillStyle = "rgba(239, 247, 255, 0.8)";
            ctx.fillRect(item.x - 1, item.y - 1, 2, 2);
        } else {
            const { size, angle, color } = item.grain;
            if (item.grain.dust) { ctx.fillStyle = color; ctx.fillRect(item.x - 1, item.y - 1, 2, 2); }
            else drawLeaf(ctx, item.x, item.y, size, angle, item.grain.turn, color, item.grain.opacity, item.grain.flatten, item.grain.curled);
        }
    }

    drawFalling(ctx, particle, x, y) {
        const { size, progress, opacity, color } = particle;
        if (this.mode === "rain") {
            ctx.strokeStyle = `rgba(158, 196, 230, ${opacity * 0.72})`;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            const g = this.gravity ?? { x: 0, y: 1 };
            ctx.moveTo(x - g.x * size / 2, y - g.y * size / 2);
            ctx.lineTo(x + g.x * size / 2, y + g.y * size / 2);
            ctx.stroke();
        } else if (this.mode === "snow") {
            ctx.fillStyle = `rgba(248, 252, 255, ${opacity})`;
            ctx.beginPath();
            ctx.arc(x, y, size / 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            drawLeaf(ctx, x, y, size, particle.angle ?? progress * 7.7, particle.turn ?? Math.cos(progress * 6.6), color, opacity, particle.flatten, particle.curled);
        }
    }

    populateParticles() {
        while (!this.onDrained && this.particles.length < this.effect.count) {
            const p=this.particle(), durations=this.effect.seconds??[1,1];
            p.startDelay=(this.particles.length+randomBetween(.25,.75))*(durations[0]+durations[1])/2/this.effect.count;
            this.particles.push(p);
        }
    }

    advanceMaterialAir(emitters,seconds,width,height,cameras) {
        const airborne=[];
        for (const weather of emitters) {
            weather.populateParticles();
            const g=weather.gravity, camera=cameras.get(weather);
            for (const [index,particle] of weather.particles.entries()) {
                if ((particle.startDelay??0)>0) {
                    particle.startDelay=Math.max(0,particle.startDelay-seconds);
                    continue;
                }
                if (!seconds&&!camera?.x&&!camera?.y&&!this.floor.platforms.motions.size&&particle.airX!==undefined) continue;
                const depth=(particle.airX??particle.start*width)*g.x+(particle.airY??particle.progress*height)*g.y;
                airborne.push({weather,particle,index,depth,camera});
            }
        }
        airborne.sort((a,b)=>b.depth-a.depth);
        for (const {weather,particle,index,camera} of airborne) {
            if (weather.renderSolidParticle(null,particle,seconds,width,height,camera??{x:0,y:0},this.navSurface,false)) {
                weather.particles[index]=weather.onDrained?null:weather.particle();
            }
        }
        for (const weather of emitters) {
            if (weather.onDrained) weather.particles=weather.particles.filter(Boolean);
            weather.drawReleased(null,width,height,seconds);
        }
    }

    renderMaterial(area,scale,seconds,decaySeconds) {
        const floor=this.floor, {width,height}=area;
        const emitters=[...floor.emitters].filter(weather=>weather===this||weather.syncOrientation(width,height,false));
        const viewport=`${width}:${height}:${this.window.devicePixelRatio||1}`;
        floor.resize(width,height);
        if (floor.viewport!==viewport) {
            floor.viewport=viewport;
            floor.reflow();
            this.clickables?.reflow();
        }
        const cameras=new Map();
        for (const weather of emitters) {
            const camera=weather.sceneCamera.sample();
            cameras.set(weather,camera);
            if (camera.x||camera.y) {
                this.clickables?.invalidate();
                for (const item of weather.released) { item.x+=camera.x; item.y+=camera.y; }
            }
        }
        const elapsed=Math.min(seconds,solidCatchUpLimit);
        floor.stepRemainder=(floor.stepRemainder??0)+elapsed;
        const steps=Math.floor((floor.stepRemainder+1e-8)/solidTimeStep);
        floor.stepRemainder=Math.max(0,floor.stepRemainder-steps*solidTimeStep);
        // Normal decay follows simulated time. Retiring banks still age during
        // long presentation pauses, without integrating a large falling step.
        floor.decay(Math.max(0,decaySeconds-elapsed));
        const start=floor.grid.clock(), iterations=Math.max(1,steps);
        const deadline=start+1.2*iterations, bodyDeadline=start+4*iterations;
        for (let i=0;i<iterations;i++) {
            const dt=steps?solidTimeStep:0;
            for (const weather of emitters) weather.updateGravity(dt);
            floor.setGravity(this.gravity);
            if (!i) {
                const changed=this.clickables?.refresh(area);
                if (changed||floor.obstacleManager!==this.clickables) {
                    this.updateNav(area);
                    floor.updateSurfaces(this.clickables,this.navSurface);
                } else floor.platforms.clearMotion();
            }
            this.advanceMaterialAir(emitters,dt,width,height,cameras);
            cameras.clear();
            floor.platforms.clearMotion();
            this.bankBudget={remaining:900,bodies:96,deadline,bodyDeadline};
            if (dt) floor.step(dt,this.bankBudget);
        }

        const ctx=this.ctx;
        ctx.setTransform(scale,0,0,scale,0,0);
        ctx.clearRect(0,0,width,height);
        for (const weather of emitters) {
            for (const p of weather.particles) if (p.airX!==undefined) weather.drawFalling(ctx,p,p.airX,p.airY);
            for (const item of weather.released) weather.paintReleased(ctx,item);
        }
        this.drawSettled(ctx,width,height,this.navSurface);
        for (const weather of floor.emitters) weather.checkDrained();
    }

    render(seconds, decaySeconds = seconds) {
        if (this.floor.driver&&this.floor.driver!==this) return;
        const area = this.canvas.getBoundingClientRect();
        const { width, height } = area;
        if (!width || !height) return;
        if (!this.syncOrientation(width, height)) return;
        const scale = Math.min(2, this.window.devicePixelRatio || 1);
        const pixelWidth = Math.ceil(width * scale);
        const pixelHeight = Math.ceil(height * scale);
        if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
            this.canvas.width = pixelWidth;
            this.canvas.height = pixelHeight;
        }
        if (this.floor.isMaterialWorld) {
            this.renderMaterial(area,scale,seconds,decaySeconds);
            return;
        }
        const camera = this.sceneCamera?.sample() ?? { x: 0, y: 0 };
        if ((camera.x || camera.y) && this.clickables) this.clickables.invalidate();
        if (camera.x || camera.y) {
            for (const item of this.released) { item.x += camera.x; item.y += camera.y; }
        }
        this.floor.resize(width, height);
        const viewport = `${width}:${height}:${this.window.devicePixelRatio || 1}`;
        if (this.viewport !== viewport) {
            this.viewport = viewport;
            this.floor.reflow?.();
            this.nav?.reflow?.();
            this.clickables?.reflow?.();
        }
        this.updateGravity(seconds);
        this.bankBudget={remaining:900,bodies:this.mode==="leaves"?96:24,releases:Math.max(0,Math.min(24,512-this.released.length))};
        if (this.mode === "rain"){
            const now=(this.window.performance?.now?.()??Date.now())/1000;
            this.waterAgeTime??=now;
            if(now-this.waterAgeTime>=1){this.floor.evaporate?.(now-this.waterAgeTime);this.waterAgeTime=now;}
            this.floor.flow(0,this.gravity);
        }
        else this.floor.setGravity?.(this.gravity);
        const supportsChanged=this.clickables?.refresh(area);
        const navDropping=!this.floor.platforms||supportsChanged?this.updateNav(area):false;
        const nav = this.navSurface;
        if (this.floor.platforms&&!supportsChanged) this.floor.platforms.clearMotion();
        else this.floor.updateSurfaces?.(this.clickables,nav,seconds);
        this.populateParticles();

        const ctx = this.ctx;
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, width, height);
        for (const {index,particle} of orderedWeatherParticles(this.particles,this.mode,width,height,this.gravity)) {
            if((particle.startDelay??0)>0){particle.startDelay=Math.max(0,particle.startDelay-seconds);continue;}
            const landed = this.mode === "rain"
                ? this.renderRainParticle(ctx, particle, seconds, width, height, camera, nav)
                : this.renderSolidParticle(ctx, particle, seconds, width, height, camera, nav, navDropping);
            if (landed) this.particles[index] = this.onDrained ? null : this.particle();
        }
        if (this.onDrained) this.particles = this.particles.filter(Boolean);
        if (this.mode === "rain") {
            this.runoff = this.drawRunoff(ctx, nav, seconds);
        }
        this.drawReleased(ctx, width, height, seconds);
        if (this.mode === "rain") this.floor.flow(this.onDrained && !this.hasMovingWeather() ? 0 : seconds, this.gravity);
        else { this.floor.step?.(seconds,this.bankBudget,decaySeconds); this.nav?.step?.(seconds,this.bankBudget); }

        this.drawSettled(ctx,width,height,nav);
        this.clickables?.draw(ctx, seconds, this.bankBudget);
        this.checkDrained();
    }

    drawSettled(ctx,width,height,nav) {
        // The floor pile can rise behind the bar. Keep the controls readable
        // while drawing material on the bar's top lip in front of it.
        if (nav) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, width, height);
            const barWidth = nav.edgeRight - nav.edgeLeft;
            if (ctx.roundRect) ctx.roundRect(nav.edgeLeft, nav.base, barWidth, nav.height, nav.radius);
            else ctx.rect(nav.edgeLeft, nav.base, barWidth, nav.height);
            ctx.clip("evenodd");
        }
        if (this.mode === "rain") this.floor.draw(ctx, height);
        else this.floor.draw(ctx, 0, height);
        if (nav) {
            ctx.restore();
            this.nav?.draw(ctx, nav.left, nav.base);
        }
    }

    wipe(clientX, clientY, radius) {
        if (this.floor.driver&&this.floor.driver!==this) return;
        const { left, top, bottom } = this.canvas.getBoundingClientRect();
        this.floor.wipe(clientX - left, clientY - bottom, radius);
        this.clickables?.wipe(clientX - left, clientY - top, radius);
        const nav = this.navSurface;
        if (nav && this.nav) this.nav.wipe(clientX - left - nav.left, clientY - top - nav.base, radius);
    }

    stop() {
        this.window.cancelAnimationFrame(this.frame);
        this.motion.removeEventListener("change", this.syncMotion);
        this.clickables?.stop();
        this.setGravityEnabled(false);
        this.floor.emitters?.delete(this);
    }
}

const pollenFilmCell = 5;
const pollenWipeRadius = 37;
const pollenBuildUp = 100_000;
const pollenFilmHalfLife = 180_000;
const pollenFilmFadeTime = 24_000;
const pollenAirFadeTime = 9_000;

class PollenFilm {
    constructor(overlay,capacity=accumulationBudget) {
        this.accumulationScale=capacity/accumulationBudget;
        this.doc = overlay.ownerDocument;
        this.window = this.doc.defaultView;
        this.canvas = this.doc.createElement("canvas");
        this.canvas.className = "seasonal-ambience-pollen-film";
        overlay.appendChild(this.canvas);
        this.ctx = this.canvas.getContext("2d");
        this.time = this.window.performance.now();
        this.interval = this.window.setInterval(() => {
            if (this.fadeEnd !== undefined) {
                if (this.visible && this.window.performance.now() >= this.fadeEnd) {
                    this.coverage?.fill(0);
                    this.paint();
                }
                return;
            }
            if (!this.accumulationScale && !this.visible) return;
            this.advance();
            this.paint();
        }, 1000);

        this.input = new this.window.AbortController();
        const options = { capture: true, passive: true, signal: this.input.signal };
        this.doc.addEventListener("touchstart", event => {
            if (this.touch || event.touches.length !== 1) return;
            const touch = event.changedTouches[0];
            if (!touch) return;
            this.touch = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
            this.wipe(touch.clientX, touch.clientY);
        }, options);
        this.doc.addEventListener("touchmove", event => {
            if (!this.touch || event.touches.length !== 1) return;
            const touch = Array.from(event.changedTouches).find(item => item.identifier === this.touch.id);
            if (!touch) return;
            this.wipe(touch.clientX, touch.clientY, this.touch);
            this.touch.x = touch.clientX;
            this.touch.y = touch.clientY;
        }, options);
        const finishTouch = event => {
            if (this.touch && Array.from(event.changedTouches).some(item => item.identifier === this.touch.id)) {
                this.touch = null;
            }
        };
        this.doc.addEventListener("touchend", finishTouch, options);
        this.doc.addEventListener("touchcancel", finishTouch, options);

        this.doc.addEventListener("pointerdown", event => {
            if (event.pointerType === "touch" || event.button !== 0) return;
            this.pointer = { x: event.clientX, y: event.clientY };
        }, options);
        this.doc.addEventListener("pointermove", event => {
            if (event.pointerType === "touch" || !(event.buttons & 1) || !this.pointer) return;
            this.wipe(event.clientX, event.clientY, this.pointer);
            this.pointer = { x: event.clientX, y: event.clientY };
        }, options);
        const finishPointer = event => {
            if (event.pointerType !== "touch") this.pointer = null;
        };
        this.doc.addEventListener("pointerup", finishPointer, options);
        this.doc.addEventListener("pointercancel", finishPointer, options);
    }

    resize(width, height) {
        if (!this.ctx) return;
        const columns = Math.ceil(width / pollenFilmCell);
        const rows = Math.ceil(height / pollenFilmCell);
        if (this.image && this.canvas.width === columns && this.canvas.height === rows) return;
        const previous = this.coverage;
        const oldWidth = this.canvas.width;
        const oldHeight = this.canvas.height;
        this.canvas.width = columns;
        this.canvas.height = rows;
        this.image = this.ctx.createImageData(columns, rows);
        this.coverage = new Float32Array(columns * rows);
        for (let row = 0; row < rows; row++) {
            for (let column = 0; column < columns; column++) {
                const index = row * columns + column;
                const previousIndex = Math.floor(row * oldHeight / rows) * oldWidth
                    + Math.floor(column * oldWidth / columns);
                this.coverage[index] = previous?.[previousIndex] ?? 0;
                this.image.data[index * 4] = 241;
                this.image.data[index * 4 + 1] = 204;
                this.image.data[index * 4 + 2] = 87;
            }
        }
        this.paint();
    }

    advance(now = this.window.performance.now()) {
        if (this.fadeEnd !== undefined) return;
        const elapsed = Math.max(0, now - this.time);
        const depositRate = (this.accumulationScale ?? 1) / pollenBuildUp;
        const decayRate = Math.LN2 / pollenFilmHalfLife;
        const equilibrium = depositRate / (depositRate + decayRate);
        const amount = 1 - Math.exp(-elapsed * (depositRate + decayRate));
        this.time = now;
        if (!this.coverage || !amount) return;
        for (let index = 0; index < this.coverage.length; index++) {
            this.coverage[index] += (equilibrium - this.coverage[index]) * amount;
        }
    }

    setCapacity(capacity, { retiring = false } = {}) {
        const scale = capacity / accumulationBudget;
        const wasRetiring = this.fadeEnd !== undefined;
        if (scale === this.accumulationScale && retiring === wasRetiring) return;
        const now = this.window.performance.now();
        if (wasRetiring) {
            // Keep the visible strength when returning to Summer mid-fade.
            const remaining = Math.max(0, Math.min(1, (this.fadeEnd - now) / pollenFilmFadeTime));
            for (let i = 0; i < (this.coverage?.length ?? 0); i++) this.coverage[i] *= remaining;
            this.time = now;
        } else this.advance(now);
        this.accumulationScale = scale;
        this.fadeEnd = retiring ? now + pollenFilmFadeTime : undefined;
        if (retiring || wasRetiring) {
            this.paint();
            this.canvas.style.animation = retiring
                ? `seasonal-ambience-pollen-film-fade ${pollenFilmFadeTime}ms linear forwards`
                : "";
        }
    }

    wipe(clientX, clientY, previous = { x: clientX, y: clientY }) {
        if (!this.image) return;
        const rect = this.canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        this.advance();

        const x = clientX - rect.left;
        const y = clientY - rect.top;
        const fromX = previous.x - rect.left;
        const fromY = previous.y - rect.top;
        const dx = x - fromX;
        const dy = y - fromY;
        const lengthSquared = dx * dx + dy * dy;
        const columns = this.canvas.width;
        const stepX = rect.width / columns;
        const stepY = rect.height / this.canvas.height;
        const radius = pollenWipeRadius;
        const left = Math.max(0, Math.floor((Math.min(x, fromX) - radius) / stepX));
        const right = Math.min(columns - 1, Math.floor((Math.max(x, fromX) + radius) / stepX));
        const top = Math.max(0, Math.floor((Math.min(y, fromY) - radius) / stepY));
        const bottom = Math.min(this.canvas.height - 1, Math.floor((Math.max(y, fromY) + radius) / stepY));

        for (let row = top; row <= bottom; row++) {
            for (let column = left; column <= right; column++) {
                const offsetX = (column + 0.5) * stepX - fromX;
                const offsetY = (row + 0.5) * stepY - fromY;
                const fraction = lengthSquared
                    ? Math.max(0, Math.min(1, (offsetX * dx + offsetY * dy) / lengthSquared))
                    : 0;
                const distance = Math.hypot(offsetX - fraction * dx, offsetY - fraction * dy);
                const edge = Math.max(0, Math.min(1, (distance / radius - 0.48) / 0.52));
                this.coverage[row * columns + column] *= edge * edge * (3 - 2 * edge);
            }
        }
        if (this.frame === undefined) {
            this.frame = this.window.requestAnimationFrame(() => {
                this.frame = undefined;
                this.paint();
            });
        }
    }

    paint() {
        if (!this.image) return;
        const { data } = this.image;
        let visible = 0;
        for (let index = 0; index < this.coverage.length; index++) {
            const alpha = Math.round(this.coverage[index] * 255);
            data[index * 4 + 3] = alpha;
            visible |= alpha;
        }
        this.ctx.putImageData(this.image, 0, 0);
        this.visible = !!visible;
        this.onPaint?.();
    }

    stop() {
        this.input.abort();
        this.window.clearInterval(this.interval);
        this.window.cancelAnimationFrame(this.frame);
    }
}

const driftBandHeight = 720;
const pollenAirDamping = 0.9;

// Each scroll sample gives a direct velocity kick after the short air-travel delay.
class PollenAir {
    constructor() { this.queue = []; this.velocity = 0; this.offset = 0; }
    push(delta, now) {
        this.queue.push({ at: now + 120, impulse: -Math.max(-180, Math.min(180, delta)) * 0.12 });
    }
    step(dt, now) {
        while (this.queue.length && this.queue[0].at <= now) {
            this.velocity = Math.max(-48, Math.min(48, this.velocity + this.queue.shift().impulse));
        }
        const decay = Math.exp(-pollenAirDamping * dt);
        this.offset += this.velocity * (1 - decay) / pollenAirDamping;
        this.velocity *= decay;
    }
}

class DriftingField {
    constructor(overlay, workspace, effect, accumulate = true, { scrollInfluence = true } = {}) {
        this.overlay = overlay;
        this.workspace = workspace;
        this.doc = overlay.ownerDocument;
        this.window = this.doc.defaultView;

        this.clip = this.doc.createElement("div");
        this.clip.className = "seasonal-ambience-drift-clip";
        this.field = this.doc.createElement("div");
        this.field.className = "seasonal-ambience-drift-field";
        this.clip.appendChild(this.field);
        this.overlay.appendChild(this.clip);
        this.layers = (effect.layers ?? [effect]).map((profile, index) => {
            const layer = this.doc.createElement("div");
            layer.className = "seasonal-ambience-drift-layer";
            if (profile.depth) layer.dataset.depth = profile.depth;
            if (effect.film) layer.style.setProperty("--pollen-depth", profile.motion ?? 1);
            this.field.appendChild(layer);
            return { profile, index, element: layer, bands: new Map() };
        });
        this.effect = effect;
        this.wind = scrollInfluence && effect.wind;
        this.scrollInfluence = scrollInfluence;
        this.isPollen = !!effect.film;
        // Markdown scrolling is sampled from scroll events. Canvas still has a
        // continuously animated camera that cannot be inferred from DOM scroll.
        if (this.isPollen) this.sceneCamera = new SceneCamera(workspace, false);
        if (effect.film && accumulationLimit(accumulate)>0) this.film = new PollenFilm(overlay,accumulationLimit(accumulate));

        this.schedule = () => {
            this.layoutPending = true;
            // The pollen tick measures layout before it writes transforms.
            if (this.frame !== undefined || (this.isPollen && this.windFrame !== undefined)) return;
            this.frame = this.window.requestAnimationFrame(() => {
                this.frame = undefined;
                this.render();
            });
        };
        this.events = [
            workspace.on("active-leaf-change", this.schedule),
            workspace.on("layout-change", this.schedule)
        ];
        this.onScroll = event => {
            if (this.isPollen && event.target === this.scroller && this.windFrame !== undefined) {
                if (this.wind) this.pollenScrollPending = true;
            } else this.schedule();
        };
        this.doc.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
        this.resize = new this.window.ResizeObserver(this.schedule);
        this.resize.observe(overlay);
        this.schedule();
        if (this.isPollen) {
            this.motion = this.window.matchMedia("(prefers-reduced-motion: reduce)");
            this.syncPollen = () => {
                if (this.motion.matches) {
                    this.clearGust();
                    if (this.layoutPending) this.schedule();
                } else this.startPollen();
            };
            this.motion.addEventListener("change", this.syncPollen);
        }
    }

    configure(accumulation, { scrollInfluence = true } = {}) {
        this.onDrained = null;
        this.drained = false;
        if (this.airFadeTimer !== undefined) {
            this.window.clearTimeout(this.airFadeTimer);
            this.airFadeTimer = undefined;
        }
        this.clip.style.opacity = "";
        this.wind = scrollInfluence && this.effect.wind;
        this.scrollInfluence = scrollInfluence;
        const capacity = accumulationLimit(accumulation);
        if (capacity && this.isPollen && !this.film) this.film = new PollenFilm(this.overlay, capacity);
        if (this.film) {
            this.film.onPaint = null;
            this.film.setCapacity(capacity);
        }
        this.schedule();
    }

    retire(onDrained) {
        this.onDrained = onDrained;
        this.drained = false;
        this.clip.style.transition = `opacity ${pollenAirFadeTime}ms ease-out`;
        this.clip.style.opacity = "0";
        if (this.film) {
            this.film.setCapacity(0, { retiring: true });
            this.film.onPaint = () => this.checkDrained();
        }
        this.airFadeTimer = this.window.setTimeout(() => {
            this.airFadeTimer = undefined;
            this.clearGust();
            this.checkDrained();
        }, pollenAirFadeTime);
    }

    checkDrained() {
        if (!this.onDrained || this.drained || this.airFadeTimer !== undefined || this.film?.visible) return;
        this.drained = true;
        this.onDrained();
    }

    getScroller(view) {
        if (view?.getViewType() !== "markdown") return null;
        const selector = view.getMode() === "preview" ? ".markdown-preview-view" : ".cm-scroller";
        const scroller = view.containerEl.querySelector(selector);
        return scroller?.clientHeight ? scroller : null;
    }

    render() {
        this.layoutPending = false;
        const area = this.overlay.getBoundingClientRect();
        if (!area.width || !area.height) return;
        if (this.onDrained) {
            this.film?.resize(area.width, area.height);
            return;
        }
        const view = this.workspace.getMostRecentLeaf()?.view;
        const scroller = this.getScroller(view);
        const canvasRect = view?.getViewType() === "canvas" ? view.canvas?.wrapperEl?.getBoundingClientRect() : null;
        const rect = scroller?.getBoundingClientRect() ?? canvasRect ?? area;
        const left = Math.max(area.left, rect.left);
        const top = Math.max(area.top, rect.top);
        const width = Math.max(0, Math.min(area.right, rect.right) - left);
        const height = Math.max(0, Math.min(area.bottom, rect.bottom) - top);
        const note = view?.file?.path ?? "";
        const scrollTop = scroller?.scrollTop ?? 0;
        this.pollenScrollPending = false;
        // Finish measuring before resizing the film or writing clip styles.
        this.film?.resize(area.width, area.height);

        if (scroller !== this.scroller || note !== this.note) {
            if (this.scroller) this.resize.unobserve(this.scroller);
            if (scroller) this.resize.observe(scroller);
            this.scroller = scroller;
            this.note = note;
            this.seed = 0;
            for (const char of note) this.seed = (Math.imul(this.seed, 31) + char.charCodeAt(0)) | 0;
            for (const { element, bands } of this.layers) {
                element.replaceChildren();
                bands.clear();
            }
            this.scrollSampleTime = undefined;
            this.scrollVelocity = 0;
            this.clearGust();
        } else if (this.wind && scroller && scrollTop !== this.scrollTop) {
            this.sampleScroll(scrollTop - this.scrollTop);
        }
        this.scrollTop = scrollTop;

        const bounds = `${left}:${top}:${width}:${height}:${area.left}:${area.top}`;
        if (bounds !== this.clipBounds) {
            this.clipBounds = bounds;
            this.clipWidth = width;
            this.clipHeight = height;
            this.clip.style.left = `${left - area.left}px`;
            this.clip.style.top = `${top - area.top}px`;
            this.clip.style.width = `${width}px`;
            this.clip.style.height = `${height}px`;
        }
        for (const layer of this.layers) {
            // Pollen's depth comes from different impulse responses; it stays free
            // of document anchoring so scroll cannot override the delayed drift.
            const camera = this.scrollInfluence && !this.isPollen && layer.profile.depth ? scrollTop * layer.profile.scroll + top - rect.top : 0;
            this.renderLayer(layer, camera, height);
        }
        if (this.isPollen) this.startPollen();
    }

    renderLayer(layer, camera, height) {
        const { bands } = layer;
        const first = Math.max(0, Math.floor((camera - 24) / driftBandHeight));
        const last = Math.floor((camera + height + 24) / driftBandHeight);
        for (const [index, band] of bands) {
            if (index >= first && index <= last) continue;
            band.remove();
            bands.delete(index);
        }
        for (let index = first; index <= last; index++) {
            const band = bands.get(index) ?? this.createBand(layer, index);
            band.style.transform = `translateY(${index * driftBandHeight - camera}px)`;
        }
    }

    createBand(layer, index) {
        const band = this.doc.createElement("div");
        band.className = "seasonal-ambience-drift-band";
        // Each depth has independent anchors that survive scrolling away and back.
        let seed = (this.seed + Math.imul(index + 1, 0x9e3779b9) + Math.imul(layer.index, 0x85ebca6b)) >>> 0;
        const between = (min, max) => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return min + (max - min) * (seed / 4294967296);
        };
        const profile = layer.profile;
        for (let i = 0; i < profile.count; i++) {
            const particle = this.doc.createElement("span");
            const duration = between(...profile.seconds);
            particle.style.left = `${between(2, 98)}%`;
            particle.style.top = `${between(0, driftBandHeight)}px`;
            particle.style.setProperty("--particle-size", `${between(...profile.size)}px`);
            particle.style.setProperty("--particle-duration", `${duration}s`);
            particle.style.setProperty("--particle-delay", `-${between(0, duration)}s`);
            const drift = this.isPollen ? 13 : profile.drift ?? (profile.depth ? 5 : 13);
            particle.style.setProperty("--particle-drift", `${between(-drift, drift)}px`);
            particle.style.setProperty("--particle-opacity", between(...(profile.opacity ?? [0.23, 0.52])));
            particle.style.setProperty("--wind-response", between(0.4, 1.25));
            if (this.isPollen) particle.dust = { x: 0, y: 0, vx: 0, vy: 0, response: between(0.85, 1.15), cross: between(-0.45, 0.45) };
            band.appendChild(particle);
        }
        layer.element.appendChild(band);
        layer.bands.set(index, band);
        return band;
    }

    sampleScroll(delta, now = this.window.performance.now()) {
        if (this.motion?.matches) return;
        this.air ??= new PollenAir();
        this.air.push(delta, now);
        this.startPollen();
    }

    startPollen() {
        if (this.motion?.matches || this.windFrame !== undefined || this.onDrained) return;
        this.air ??= new PollenAir();
        this.windTime = this.window.performance.now();
        this.nextFrame = undefined;
        const tick = time => {
            this.windFrame = this.window.requestAnimationFrame(tick);
            const interval = 1000 / (this.frameRate ?? defaultFrameRate);
            const next = nextAnimationDeadline(time, this.nextFrame, interval);
            if (next === null) return;
            this.nextFrame = next;
            const dt = Math.min(Math.max(0.06, (interval + 1) / 1000), (time - this.windTime) / 1000);
            this.windTime = time;
            if (this.doc.hidden) { this.air = new PollenAir(); this.airX = new PollenAir(); return; }
            if (this.layoutPending) this.render();
            this.movePollen(dt, time);
        };
        this.windFrame = this.window.requestAnimationFrame(tick);
    }

    movePollen(dt, now) {
        if (this.pollenScrollPending) {
            this.pollenScrollPending = false;
            const scrollTop = this.scroller.scrollTop;
            if (this.wind && scrollTop !== this.scrollTop) this.sampleScroll(scrollTop - this.scrollTop, now);
            this.scrollTop = scrollTop;
        }
        this.airX ??= new PollenAir();
        const camera = this.sceneCamera?.sample() ?? { x: 0, y: 0 };
        if (camera.kind === "canvas") {
            // Camera deltas already point opposite the pan. PollenAir inverts
            // input like note scrolls, so reverse the input once here.
            if (camera.x) this.airX.push(-camera.x, now);
            if (camera.y) this.air.push(-camera.y, now);
        }
        this.air.step(dt, now);
        this.airX.step(dt, now);
        const clipWidth = this.clipWidth ?? this.clip.clientWidth;
        const width = clipWidth + 48, height = (this.clipHeight ?? this.clip.clientHeight) + 48;
        const wrap = (value, span) => ((value + 24) % span + span) % span - 24;
        for (const layer of this.layers) for (const [index, band] of layer.bands) {
            for (const p of band.children) {
                const dust = p.dust;
                const depth = layer.profile?.motion ?? 1;
                if (camera.reset) { dust.cameraX = 0; dust.cameraY = 0; }
                dust.cameraX = (dust.cameraX ?? 0) + camera.x * depth;
                dust.cameraY = (dust.cameraY ?? 0) + camera.y * depth;
                // Smoothed random motion adds a gentle, nonrepeating wandering drift.
                const damping = Math.exp(-0.8 * dt);
                dust.vx = dust.vx * damping + (Math.random() - 0.5) * 1.8 * Math.sqrt(dt);
                dust.vy = dust.vy * damping + (Math.random() - 0.5) * 1.8 * Math.sqrt(dt);
                dust.x += dust.vx * dt * depth;
                dust.y += dust.vy * dt * depth;
                const x = parseFloat(p.style.left) / 100 * clipWidth;
                const y = index * driftBandHeight + parseFloat(p.style.top);
                const response = dust.response * depth * (layer.profile?.impulse ?? 1);
                const windY = this.air.offset * response;
                const windX = this.airX.offset * response;
                p.style.translate = `${wrap(x + dust.x + dust.cameraX + windX + windY * dust.cross, width) - x}px ${wrap(y + dust.y + dust.cameraY + windY + windX * dust.cross, height) - y}px`;
            }
        }
    }

    clearGust() {
        this.window.clearTimeout(this.gustTimer);
        this.field.classList.remove("is-gusting");
        this.window.cancelAnimationFrame(this.windFrame);
        this.windFrame = undefined;
        this.air = new PollenAir();
        this.airX = new PollenAir();
        this.scrollSampleTime = undefined;
        this.field.style.removeProperty("--pollen-wind-x");
        this.field.style.removeProperty("--pollen-wind-y");
    }

    wipe(clientX, clientY) {
        this.film?.wipe(clientX, clientY);
    }

    stop() {
        if (this.airFadeTimer !== undefined) this.window.clearTimeout(this.airFadeTimer);
        this.window.cancelAnimationFrame(this.frame);
        this.clearGust();
        this.motion?.removeEventListener("change", this.syncPollen);
        this.film?.stop();
        this.film?.canvas.remove();
        this.clip.remove();
        this.resize.disconnect();
        this.doc.removeEventListener("scroll", this.onScroll, true);
        for (const event of this.events) this.workspace.offref(event);
    }
}

const summerGroundHeight = 38;
const grassTileWidth = 320;
const grassGroups = 4;
const cloverColors = ["#47783d", "#639549", "#7aa657", "#528847"];
const dandelionStages = [
    ["ground", 5],
    ["sprout", 9],
    ["flower", 10],
    ["seedHead", 8],
    ["dispersal", 5],
    ["wither", 8]
];
const dandelionLifetime = dandelionStages.reduce((total, [, duration]) => total + duration, 0);

function dandelionStage(age) {
    for (const [stage, duration] of dandelionStages) {
        if (age < duration) return { stage, progress: age / duration };
        age -= duration;
    }
}

function plantGrowth(plant) {
    return Math.max(0, Math.min(1, plant.age / plant.growTime));
}

function plantOpacity(plant) {
    return Math.max(0, 1 - Math.max(0, plant.age - plant.growTime - plant.holdTime) / plant.fadeTime);
}

class SummerGroundCover {
    constructor(overlay) {
        this.overlay = overlay;
        this.doc = overlay.ownerDocument;
        this.window = this.doc.defaultView;
        this.sprigs = [];
        this.dandelions = [];
        this.grassTiles = [];
        this.capacity = 0;
        this.canvas = this.doc.createElement("canvas");
        this.canvas.className = "seasonal-ambience-ground-cover";
        this.ctx = this.canvas.getContext("2d");
        overlay.appendChild(this.canvas);
        this.motion = this.window.matchMedia("(prefers-reduced-motion: reduce)");
        this.motionChanged = () => {
            if (this.motion.matches) {
                if (this.onDrained) this.finishRetirement();
                else this.stopAnimation();
            } else this.start();
        };
        this.motion.addEventListener("change", this.motionChanged);
        this.resize = new this.window.ResizeObserver(() => this.measure());
        this.resize.observe(overlay);
        this.measure();
    }

    get target() {
        const density = Math.sqrt(this.capacity / accumulationBudget);
        return Math.min(this.capacity, Math.ceil(this.width * density / 3));
    }

    get dandelionTarget() {
        return Math.round(this.target * 2 / 5);
    }

    get cloverTarget() {
        return this.target - this.dandelionTarget;
    }

    measure() {
        this.area = this.overlay.getBoundingClientRect();
        this.width = this.area.width;
        this.height = Math.min(summerGroundHeight, this.area.height);
        this.scale = Math.min(2, this.window.devicePixelRatio || 1);
        this.canvas.style.height = `${this.height}px`;
        this.canvas.width = Math.ceil(this.width * this.scale);
        this.canvas.height = Math.ceil(this.height * this.scale);
        this.trim();
        this.draw();
        this.start();
    }

    configure(capacity) {
        this.onDrained = null;
        if (capacity !== this.capacity) this.grassTiles = [];
        this.capacity = capacity;
        this.active = capacity > 0;
        if (this.active && !this.grassTiles.length) {
            for (let group = 0; group < grassGroups; group++) {
                const tile = this.createGrassTile(group);
                if (tile) this.grassTiles.push(tile);
            }
        }
        this.trim();
        this.draw();
        if (this.active) this.start();
        else this.pause();
    }

    trim() {
        this.sprigs.length = Math.min(this.sprigs.length, this.cloverTarget);
        this.dandelions.length = Math.min(this.dandelions.length, this.dandelionTarget);
    }

    start() {
        if ((!this.active && !this.onDrained) || this.frame !== undefined || !this.width || !this.height
            || this.motion.matches || !this.ctx) return;
        let lastTime = this.window.performance.now();
        this.nextFrame = undefined;
        const tick = time => {
            this.frame = this.window.requestAnimationFrame(tick);
            const interval = 1000 / (this.frameRate ?? defaultFrameRate);
            const next = nextAnimationDeadline(time, this.nextFrame, interval);
            if (next === null) return;
            this.nextFrame = next;
            const elapsed = Math.min(Math.max(0.25, (interval + 1) / 1000), Math.max(0, (time - lastTime) / 1000));
            lastTime = time;
            if (this.doc.hidden) return;
            this.grow(elapsed);
            this.draw();
            if (!this.active && !this.hasLivingPlants) this.finishRetirement();
        };
        this.frame = this.window.requestAnimationFrame(tick);
    }

    get hasLivingPlants() {
        return this.sprigs.length > 0 || this.dandelions.length > 0 || this.grassTiles.some(plantOpacity);
    }

    grow(elapsed) {
        for (const grass of this.grassTiles) {
            grass.age += elapsed;
            if (this.active && !plantOpacity(grass)) {
                grass.age = 0;
                grass.holdTime = randomBetween(18, 36);
            }
        }
        for (let i = this.sprigs.length - 1; i >= 0; i--) {
            const sprig = this.sprigs[i];
            sprig.age += elapsed;
            if (!plantOpacity(sprig)) this.sprigs.splice(i, 1);
        }
        for (let i = this.dandelions.length - 1; i >= 0; i--) {
            const plant = this.dandelions[i];
            plant.age += elapsed * plant.rate;
            if (plant.age >= dandelionLifetime) {
                if (this.active) Object.assign(plant, this.newDandelion(plant.age - dandelionLifetime));
                else this.dandelions.splice(i, 1);
            }
        }
        if (!this.active) return;
        // Keep planting at the same pace as the plants begin drawing every frame.
        this.birthTime = (this.birthTime ?? 0) + elapsed;
        const plantingSteps = Math.floor((this.birthTime + 1e-9) * 10);
        this.birthTime -= plantingSteps / 10;
        const count = Math.min(this.cloverTarget - this.sprigs.length, Math.ceil(this.cloverTarget / 120) * plantingSteps);
        for (let i = 0; i < count; i++) {
            this.sprigs.push({
                root: Math.random(),
                height: randomBetween(2, 8),
                lean: randomBetween(-2, 2),
                size: randomBetween(0.75, 1.6),
                angle: randomBetween(-0.45, 0.45),
                color: cloverColors[Math.floor(Math.random() * cloverColors.length)],
                blooms: Math.random() < 0.25,
                age: 0,
                growTime: randomBetween(3, 8),
                holdTime: randomBetween(24, 40),
                fadeTime: randomBetween(7, 12)
            });
        }
        const newPlants = Math.min(this.dandelionTarget - this.dandelions.length,
            Math.ceil(this.dandelionTarget / 120) * plantingSteps);
        for (let i = 0; i < newPlants; i++) this.dandelions.push(this.newDandelion(0));
    }

    newDandelion(age) {
        return {
            age,
            root: Math.random(),
            height: randomBetween(9, 19),
            lean: randomBetween(-3, 3),
            size: randomBetween(1.8, 3),
            rate: randomBetween(0.6, 1.5)
        };
    }

    createGrassTile(group) {
        const tile = this.doc.createElement("canvas");
        const density = Math.sqrt(this.capacity / accumulationBudget);
        const height = Math.round(15 + 2 * density);
        const scale = 2;
        tile.width = grassTileWidth * scale;
        tile.height = height * scale;
        const ctx = tile.getContext("2d");
        if (!ctx) return null;
        ctx.scale(scale, scale);

        const layers = [
            { color:"#476f33", min:0.38, max:0.95, spacing:2.7, overlapRoots:true },
            { color:"#5a863b", min:0.28, max:0.79, spacing:2.2 },
            { color:"#749b48", min:0.16, max:0.63, spacing:2.8 }
        ];
        for (const layer of layers) {
            const count = Math.ceil(grassTileWidth / (layer.spacing + 1 / density));
            const step = grassTileWidth / count;
            ctx.fillStyle = layer.color;
            ctx.beginPath();
            for (let i = group; i < count; i += grassGroups) {
                const root = (i + randomBetween(0.2, 0.8)) * step;
                const length = height * randomBetween(layer.min, layer.max);
                const lean = randomBetween(-4.5, 4.5);
                const halfWidth = layer.overlapRoots ? step * 0.85 : randomBetween(0.45, 1.15);
                this.traceGrassBlade(ctx, root, height, length, lean, halfWidth);
                // Wrap blades across the tile boundary so repeats join cleanly.
                if (root < 6) this.traceGrassBlade(ctx, root + grassTileWidth, height, length, lean, halfWidth);
                if (root > grassTileWidth - 6) this.traceGrassBlade(ctx, root - grassTileWidth, height, length, lean, halfWidth);
            }
            ctx.fill();
        }
        return {
            tile, height, age: -group * 0.6, growTime: randomBetween(4, 8),
            holdTime: randomBetween(18, 36), fadeTime: randomBetween(7, 12)
        };
    }

    traceGrassBlade(ctx, root, ground, length, lean, halfWidth) {
        ctx.moveTo(root - halfWidth, ground);
        ctx.quadraticCurveTo(root + lean * 0.2 - halfWidth, ground - length * 0.62, root + lean, ground - length);
        ctx.quadraticCurveTo(root + lean * 0.55 + halfWidth, ground - length * 0.48, root + halfWidth, ground);
        ctx.closePath();
    }

    draw() {
        const ctx = this.ctx;
        if (!ctx || !this.width || !this.height) return;
        ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
        ctx.clearRect(0, 0, this.width, this.height);
        if (!this.capacity) return;
        const nav = navigationSurface(this.doc, this.window, this.area);
        if (nav) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, this.width, this.height);
            const top = nav.base - (this.area.height - this.height);
            const width = nav.edgeRight - nav.edgeLeft;
            if (ctx.roundRect) ctx.roundRect(nav.edgeLeft, top, width, nav.height, nav.radius);
            else ctx.rect(nav.edgeLeft, top, width, nav.height);
            ctx.clip("evenodd");
        }
        for (const grass of this.grassTiles) {
            const growth = plantGrowth(grass), opacity = plantOpacity(grass);
            if (!growth || !opacity) continue;
            const height = grass.height * growth ** 2 * (3 - 2 * growth) * (0.7 + opacity * 0.3);
            ctx.globalAlpha = opacity;
            for (let x = 0; x < this.width; x += grassTileWidth) {
                ctx.drawImage(grass.tile, x, this.height - height, grassTileWidth, height);
            }
        }
        for (const sprig of this.sprigs) {
            const fraction = plantGrowth(sprig);
            const growth = fraction ** 2 * (3 - 2 * fraction);
            if (!growth) continue;
            ctx.globalAlpha = plantOpacity(sprig);
            const root = sprig.root * this.width;
            const x = root + sprig.lean * growth;
            const y = this.height - sprig.height * growth;
            const size = sprig.size * growth;
            ctx.strokeStyle = "#557e42";
            ctx.lineWidth = 0.45;
            ctx.beginPath();
            ctx.moveTo(root, this.height);
            ctx.quadraticCurveTo(root, y + 2, x, y);
            ctx.stroke();
            ctx.fillStyle = sprig.color;
            for (const angle of [-1.12, 0, 1.12]) {
                ctx.save();
                ctx.translate(x, y);
                ctx.rotate(sprig.angle + angle);
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.bezierCurveTo(-size * 2, -size * 1.7, -size, -size * 2.6, 0, -size * 1.9);
                ctx.bezierCurveTo(size, -size * 2.6, size * 2, -size * 1.7, 0, 0);
                ctx.fill();
                ctx.restore();
            }
            if (sprig.blooms && fraction > 0.65) {
                const bloom = (fraction - 0.65) / 0.35;
                const tip = y - 2.2 * bloom;
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(x + 0.7, tip);
                ctx.stroke();
                ctx.fillStyle = "#f7f1d9";
                this.drawFlorets(x + 0.7, tip, 0.85 * bloom, 5);
            }
        }
        ctx.globalAlpha = 1;
        for (const plant of this.dandelions) this.drawDandelion(plant);
        if (nav) ctx.restore();
    }

    drawFlorets(x, y, radius, count) {
        const ctx = this.ctx;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
            const angle = i * Math.PI * 2 / count;
            const cx = x + Math.cos(angle) * radius, cy = y + Math.sin(angle) * radius;
            const floret = radius * 0.62;
            ctx.moveTo(cx + floret, cy);
            ctx.arc(cx, cy, floret, 0, Math.PI * 2);
        }
        ctx.fill();
    }

    drawDandelion(plant) {
        const { stage, progress } = dandelionStage(plant.age);
        if (stage === "ground") return;
        const ctx = this.ctx;
        const root = plant.root * this.width;
        const growing = stage === "sprout" ? progress : 1;
        const fading = stage === "wither" ? 1 - progress : 1;
        const stem = plant.height * growing * fading;
        const x = root + plant.lean * growing + (1 - fading) * plant.height / 2;
        const y = this.height - stem;
        const leaves = Math.min(1, growing * 3) * fading;
        ctx.globalAlpha = fading;
        ctx.fillStyle = stage === "wither" ? "#887745" : "#517c39";
        ctx.beginPath();
        ctx.moveTo(root, this.height);
        for (const direction of [-1, 1]) {
            const tip = root + direction * 4.5 * leaves;
            ctx.lineTo(tip, this.height - 3.7 * leaves);
            ctx.lineTo(root + direction * 2.6 * leaves, this.height - 1.1 * leaves);
            ctx.lineTo(root + direction * 3.8 * leaves, this.height - 2.3 * leaves);
            ctx.lineTo(root, this.height);
        }
        ctx.fill();
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(root, this.height);
        ctx.quadraticCurveTo(root, y + stem * 0.3, x, y);
        ctx.stroke();
        ctx.globalAlpha = 1;

        if (stage === "flower") {
            const opening = Math.min(1, progress / 0.55);
            this.drawDandelionBloom(x, y, plant.size, opening, 1);
        }
        if (stage === "seedHead") {
            const ripening = Math.min(1, progress / 0.5);
            if (ripening < 1) this.drawDandelionBloom(x, y, plant.size, 1, 1 - ripening);
            this.drawSeeds(x, y, plant.size, 0, ripening);
        }
        if (stage === "dispersal") {
            this.drawSeeds(x, y, plant.size, progress, 1);
        }
    }

    createDandelionBloom() {
        const bloom = this.doc.createElement("canvas");
        bloom.width = bloom.height = 32;
        const ctx = bloom.getContext("2d");
        if (!ctx) return null;
        const center = 16, radius = 13.5;
        const step = 2 * Math.PI / 18;
        ctx.fillStyle = "#ffc400";
        ctx.beginPath();
        ctx.moveTo(center + radius, center);
        for (let i = 0; i < 18; i++) {
            const crest = (i + 0.5) * step, end = (i + 1) * step;
            ctx.quadraticCurveTo(center + 17 * Math.cos(crest), center + 17 * Math.sin(crest),
                center + radius * Math.cos(end), center + radius * Math.sin(end));
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#ffe126";
        ctx.beginPath();
        ctx.ellipse(center, center - 1, 9.5, 8, 0, 0, 2 * Math.PI);
        ctx.fill();
        return bloom;
    }

    drawDandelionBloom(x, y, size, opening, opacity) {
        if (opening === 0) return;
        this.dandelionBloom ??= this.createDandelionBloom();
        if (!this.dandelionBloom) return;
        const spread = opening ** 2 * (3 - 2 * opening);
        const width = size * 2.25 * spread;
        const height = width * (1.1 - 0.28 * spread);
        const ctx = this.ctx;
        ctx.globalAlpha = opacity;
        ctx.drawImage(this.dandelionBloom, x - width / 2, y - height * 0.65, width, height);
        ctx.globalAlpha = 1;
    }

    drawSeeds(x, y, size, progress, opacity) {
        const ctx = this.ctx;
        ctx.strokeStyle = "#fcf7e8";
        ctx.fillStyle = "#fcf7e8";
        ctx.lineWidth = 0.45;
        for (let i = 0; i < 8; i++) {
            const flight = Math.max(0, (progress - i * 0.045) / (1 - i * 0.045));
            const angle = i * Math.PI / 4;
            const cx = x + Math.cos(angle) * size * 0.8 + flight * (15 + i * 3);
            const cy = y + Math.sin(angle) * size * 0.8 - flight * (8 + (i % 4) * 3);
            const tilt = angle + flight * 2;
            ctx.globalAlpha = opacity * (1 - flight);
            ctx.beginPath();
            ctx.moveTo(cx - Math.cos(tilt) * 1.5, cy - Math.sin(tilt) * 1.5);
            ctx.lineTo(cx, cy);
            ctx.stroke();
            ctx.beginPath();
            ctx.ellipse(cx, cy, 0.65, 0.95, tilt, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    wipe(clientX, clientY, radius) {
        const x = clientX - this.area.left, y = this.area.bottom - clientY;
        if (y < 0 || y > this.height + radius) return;
        const count = this.sprigs.length + this.dandelions.length;
        const outside = plant => Math.hypot(plant.root * this.width - x, y - plant.height / 2) > radius;
        this.sprigs = this.sprigs.filter(outside);
        this.dandelions = this.dandelions.filter(outside);
        if (this.sprigs.length + this.dandelions.length === count) return;
        this.draw();
        this.start();
    }

    stopAnimation() {
        if (this.frame !== undefined) this.window.cancelAnimationFrame(this.frame);
        this.frame = undefined;
    }

    pause() {
        this.active = false;
        this.stopAnimation();
    }

    retire(onDrained) {
        this.active = false;
        this.onDrained = onDrained;
        for (const grass of this.grassTiles) {
            if (grass.age <= 0) grass.age = grass.growTime + grass.holdTime + grass.fadeTime;
        }
        this.sprigs = this.sprigs.filter(sprig => sprig.age > 0);
        this.dandelions = this.dandelions.filter(plant => plant.age > dandelionStages[0][1]);
        if (this.motion.matches || !this.ctx || !this.width || !this.height || !this.hasLivingPlants) {
            this.finishRetirement();
        } else this.start();
    }

    finishRetirement() {
        const done = this.onDrained;
        this.onDrained = null;
        this.stopAnimation();
        done?.();
    }

    stop() {
        this.onDrained = null;
        this.pause();
        this.resize.disconnect();
        this.motion.removeEventListener("change", this.motionChanged);
        this.canvas.remove();
    }
}

class AmbienceSettings extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        this.containerEl.replaceChildren();
        const doc = this.containerEl.ownerDocument;
        const header = doc.createElement("header");
        header.className = "seasonal-ambience-settings-header";
        const link = doc.createElement("a");
        link.className = "seasonal-ambience-kofi";
        link.href = "https://ko-fi.com/Q5B526RC8J";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "support me on ko-fi!";
        header.appendChild(link);
        this.containerEl.appendChild(header);

        const global = this.addSection("global settings");
        const seasonDescription = doc.createDocumentFragment();
        seasonDescription.append(
            "automatic activates the current season’s saved profile.",
            doc.createElement("br"),
            "choose a season to keep it active year-round."
        );
        new Setting(global)
            .setName("season")
            .setDesc(seasonDescription)
            .addDropdown(dropdown => {
                dropdown.addOption("auto", "automatic");
                dropdown.addOption("off", "off");
                for (const [mode, effect] of Object.entries(effects)) {
                    dropdown.addOption(mode, effect.label);
                }
                dropdown.setValue(this.plugin.seasonPreference ?? this.plugin.mode).onChange(async mode => {
                    dropdown.setDisabled(true);
                    try {
                        await this.plugin.savePreferences({mode});
                        this.plugin.seasonPreference = mode;
                        this.plugin.updateSeason();
                        this.display();
                    } catch {
                        dropdown.setValue(this.plugin.seasonPreference ?? this.plugin.mode);
                        new Notice("seasonal ambience could not save the season.");
                    } finally {
                        dropdown.setDisabled(false);
                    }
                });
            });

        new Setting(global)
            .setName("frame rate")
            .setDesc("applies to animations in every season.")
            .addDropdown(dropdown => {
                for (const [rate, label] of frameRatePresets) dropdown.addOption(String(rate), label);
                dropdown.setValue(String(this.plugin.frameRate)).onChange(async value => {
                    dropdown.setDisabled(true);
                    try {
                        await this.plugin.savePreferences({ frameRate: Number(value) });
                    } catch {
                        dropdown.setValue(String(this.plugin.frameRate));
                        new Notice("seasonal ambience could not save the frame rate.");
                    } finally {
                        dropdown.setDisabled(false);
                    }
                });
            });

        const mode = this.plugin.mode;
        const effect = effects[mode];
        if (!effect) return;
        const profile = this.addSection(`${effect.label} profile`);
        if (effect.settles) {
            this.addAccumulation(profile, mode, "accumulation", mode === "rain"
                ? "choose how much material can build up for this effect."
                : "choose how many particles accumulate.");
            this.addWeatherToggle(profile, mode, "gravity", "gravity", "let device tilt change the direction of gravity.");
            this.addWeatherToggle(profile, mode, "scrollInfluence", "scroll-influenced weather", "let scrolling affect weather effects.");
        }
        if (mode === "summer") {
            this.addAccumulation(profile, "summer", "ground cover accumulation", "choose how much grass, micro clover, and dandelions grow along the bottom.");
            if (this.plugin.summerPollen) {
                this.addAccumulation(profile, "pollen", "pollen accumulation", "choose how much pollen film can build up.");
                this.addWeatherToggle(profile, "pollen", "scrollInfluence", "scroll-influenced weather", "let scrolling a note move the pollen.");
            }
            this.addSummerToggle(profile, "summerSunshine", "sunshine");
            this.addSummerToggle(profile, "summerPollen", "pollen");
        }
    }

    addSection(title) {
        const doc = this.containerEl.ownerDocument;
        const section = doc.createElement("section");
        const heading = doc.createElement("h3");
        heading.textContent = title;
        section.appendChild(heading);
        this.containerEl.appendChild(section);
        return section;
    }

    addAccumulation(profile, mode, name, description) {
        new Setting(profile).setName(name).setDesc(description).addDropdown(dropdown => {
            dropdown.addOption("none", "none").addOption("little", "a little")
                .addOption("some", "some").addOption("lot", "a lot")
                .setValue(accumulationLevel(this.plugin.accumulation[mode])).onChange(async level => {
                    dropdown.setDisabled(true);
                    try {
                        await this.plugin.savePreferences(preferences => ({
                            accumulation: { ...preferences.accumulation, [mode]: level }
                        }));
                        if (this.plugin.mode === (mode === "pollen" ? "summer" : mode)) this.plugin.renderEffect();
                    } catch {
                        dropdown.setValue(accumulationLevel(this.plugin.accumulation[mode]));
                        new Notice("could not save the accumulation preference.");
                    } finally {
                        dropdown.setDisabled(false);
                    }
                });
        });
    }

    addSummerToggle(profile, key, name) {
        new Setting(profile).setName(name).addToggle(toggle =>
            toggle.setValue(this.plugin[key]).onChange(async enabled => {
                toggle.setDisabled(true);
                try {
                    await this.plugin.savePreferences({ [key]: enabled });
                    if (this.plugin.mode === "summer") {
                        this.plugin.renderEffect();
                        if (key === "summerPollen") this.display();
                    }
                } catch {
                    toggle.setValue(this.plugin[key]);
                    new Notice(`seasonal ambience could not save ${name}.`);
                } finally {
                    toggle.setDisabled(false);
                }
            }));
    }

    addWeatherToggle(profile, mode, key, name, description) {
        new Setting(profile).setName(name).setDesc(description)
            .addToggle(toggle => toggle.setValue(this.plugin.weatherProfiles[mode][key]).onChange(async enabled => {
                toggle.setDisabled(true);
                try {
                    if (key === "gravity" && enabled) {
                        const win = this.containerEl.ownerDocument.defaultView;
                        const needsPermission = [win.DeviceOrientationEvent, win.DeviceMotionEvent]
                            .some(api => typeof api?.requestPermission === "function");
                        if (needsPermission && !await requestRainMotion(win)) {
                            new Notice("motion access was denied or unavailable.");
                        }
                    }
                    await this.plugin.savePreferences(preferences => ({
                        weatherProfiles: {
                            ...preferences.weatherProfiles,
                            [mode]: { ...preferences.weatherProfiles[mode], [key]: enabled }
                        }
                    }));
                    if (this.plugin.mode === (mode === "pollen" ? "summer" : mode)) this.plugin.renderEffect();
                } catch {
                    toggle.setValue(this.plugin.weatherProfiles[mode][key]);
                    new Notice(`seasonal ambience could not save ${name}.`);
                } finally {
                    toggle.setDisabled(false);
                }
            }));
    }
}

module.exports = class SeasonalAmbience extends Plugin {
    async onload() {
        this.unloaded = false;
        const saved = await this.loadData();
        if (this.unloaded) return;
        const savedMode = ["clouds", "pollen"].includes(saved?.mode) ? "summer" : saved?.mode;
        this.summerSunshine = saved?.summerSunshine !== false;
        this.summerPollen = saved?.summerPollen !== false;
        const savedFrameRate = saved?.frameRate;
        this.frameRate = legacyFrameRates.includes(savedFrameRate) ? 15 : defaultFrameRate;
        if (frameRatePresets.has(savedFrameRate)) this.frameRate = savedFrameRate;
        this.accumulation = Object.fromEntries(["rain", "snow", "leaves", "summer", "pollen"]
            .map(mode => [mode, accumulationLevel(saved?.accumulation?.[mode])]));
        this.weatherProfiles = Object.fromEntries(Object.keys(this.accumulation).map(mode => [mode, {
            gravity: saved?.weatherProfiles?.[mode]?.gravity !== false,
            scrollInfluence: saved?.weatherProfiles?.[mode]?.scrollInfluence !== false
        }]));
        const retiredMode = ["cosmos", "mountains", "noita", "noita-start", "noita-caverns"].includes(savedMode);
        this.seasonPreference = savedMode === "off" || retiredMode ? "off"
            : Object.prototype.hasOwnProperty.call(effects, savedMode) ? savedMode : "auto";
        this.mode = this.seasonPreference === "auto" ? localSeason(new Date()) : this.seasonPreference;
        if (saved && ("summerLocation" in saved || "summerLighting" in saved || savedMode !== saved.mode)) {
            await this.savePreferences().catch(() => {});
            if (this.unloaded) return;
        }
        this.seasonSettings = new AmbienceSettings(this.app, this);
        this.addSettingTab(this.seasonSettings);
        const doc = this.app.workspace.containerEl.ownerDocument;
        const refreshSeason = () => {
            if (this.updateSeason() && this.seasonSettings.containerEl?.isConnected) this.seasonSettings.display();
        };
        this.refreshSeason = refreshSeason;
        this.registerDomEvent(doc.defaultView, "focus", refreshSeason);
        this.registerDomEvent(doc, "visibilitychange", () => {
            if (!doc.hidden) refreshSeason();
        });
        this.registerDomEvent(doc, "pointerdown", event => this.wipeAtPointer(event), {
            capture: true,
            passive: true
        });
        this.app.workspace.onLayoutReady(() => {
            if (this.unloaded) return;
            this.ready = true;
            if (!this.updateSeason()) this.renderEffect();
        });
    }

    updateSeason(now = new Date()) {
        if (this.unloaded) return false;
        const win = this.app.workspace.containerEl.ownerDocument.defaultView;
        if (this.seasonTimer !== undefined) win.clearTimeout(this.seasonTimer);
        this.seasonTimer = undefined;
        const automatic = this.seasonPreference === "auto";
        const mode = automatic ? localSeason(now) : this.seasonPreference;
        if (automatic && this.ready) {
            // Use local midnight so daylight-saving changes do not shift the boundary.
            const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
            this.seasonTimer = win.setTimeout(this.refreshSeason, midnight - now);
        }
        if (mode === this.mode) return false;
        this.mode = mode;
        this.renderEffect();
        return true;
    }

    savePreferences(changes={}) {
        const save = (this.preferenceSave ?? Promise.resolve()).then(async () => {
            const current = this.savedPreferences ?? {
                mode: this.seasonPreference ?? this.mode,
                summerSunshine: this.summerSunshine,
                summerPollen: this.summerPollen,
                frameRate: this.frameRate,
                accumulation: this.accumulation,
                weatherProfiles: this.weatherProfiles
            };
            const preferences = { ...current, ...(typeof changes === "function" ? changes(current) : changes) };
            await this.saveData(preferences);
            this.savedPreferences = preferences;
            this.weatherProfiles = preferences.weatherProfiles;
            this.accumulation = preferences.accumulation;
            this.summerSunshine = preferences.summerSunshine;
            this.summerPollen = preferences.summerPollen;
            this.frameRate = preferences.frameRate;
            for (const scene of this.scenes?.values() ?? []) this.applyFrameRate(scene);
        });
        this.preferenceSave = save.catch(() => {});
        return save;
    }

    renderEffect() {
        if (!this.ready) return;
        const doc = this.app.workspace.containerEl.ownerDocument;
        this.scenes ??= new Map();
        const old = this.activeScene;
        let scene = this.scenes.get(this.mode);
        if (!scene && this.mode !== "off") scene = this.createScene(doc);
        this.activeScene = scene;
        this.overlay = scene?.overlay;
        this.updateMaterialDriver(scene?.weather);
        if (old && old !== scene) this.retireScene(old, doc.defaultView);
        if (!scene) {
            this.weather = undefined;
            return;
        }

        if (scene.fadeTimer !== undefined) {
            doc.defaultView.clearTimeout(scene.fadeTimer);
            scene.fadeTimer = undefined;
            scene.overlay.style.opacity = "";
        }
        if (scene.mode === "summer") this.configureSummer(scene);
        else scene.weather?.configure(this.accumulation?.[scene.mode], this.weatherProfiles?.[scene.mode]);
        this.applyFrameRate(scene);
        this.weather = scene.weather;
    }

    applyFrameRate(scene) {
        for (const animation of [scene.weather, scene.groundCover]) {
            if (!animation || animation.frameRate === this.frameRate) continue;
            animation.frameRate = this.frameRate;
            animation.nextFrame = undefined;
        }
    }

    createScene(doc) {
        const mode = this.mode, effect = effects[mode], overlay = doc.createElement("div");
        overlay.className = `seasonal-ambience seasonal-ambience--${mode}`;
        overlay.setAttribute("aria-hidden", "true");
        const accumulation = this.accumulation?.[mode], profile = this.weatherProfiles?.[mode];
        const scene = { mode, overlay };
        if (effect.settles) {
            const materialWorld=mode==="rain"?undefined:(this.materialWorld??=new MaterialWorld(mode));
            scene.weather = new SettlingWeather(overlay,mode,effect,this.app.workspace,accumulation,profile,materialWorld);
        }
        this.scenes.set(mode, scene);

        if (!doc.body.classList.contains("is-mobile")) {
            if (!this.titlebarResize) {
                const titlebar = doc.querySelector(".titlebar");
                // Preserve the desktop drag region above every live overlay.
                this.fitOverlays = () => {
                    const top = `${Math.max(40, titlebar?.getBoundingClientRect().bottom ?? 0)}px`;
                    for (const { overlay } of this.scenes.values()) overlay.style.top = top;
                };
                this.titlebarResize = new doc.defaultView.ResizeObserver(this.fitOverlays);
                this.titlebarResize.observe(titlebar ?? doc.documentElement);
            }
            this.fitOverlays();
        }
        doc.body.appendChild(overlay);
        return scene;
    }

    updateMaterialDriver(preferred) {
        const world=this.materialWorld;
        if (!world) return;
        const {emitters,driver:previous}=world;
        if (!emitters.size) {
            this.materialWorld=null;
            return;
        }
        const driver=emitters.has(preferred)?preferred:emitters.has(previous)?previous:emitters.values().next().value;
        world.driver=driver;
        world.setMode(driver.mode);
        if (previous!==driver) {
            const time=previous?.lastTime;
            driver.orientationFrame=previous?.orientationFrame??driver.orientationFrame;
            if (emitters.has(previous)) previous.syncMotion();
            driver.syncMotion();
            driver.lastTime=time;
            driver.clickables.invalidate();
        }
        for (const weather of emitters) weather.canvas.style.visibility=weather===driver?"":"hidden";
    }

    retireScene(scene, win) {
        const finish = () => {
            if (this.activeScene !== scene) this.removeScene(scene, win);
        };
        if (scene.mode === "summer") {
            scene.overlay.dataset.retiring = "true";
            let remaining = 1 + Number(!!scene.weather) + Number(!!scene.groundCover);
            const finishedLayer = () => {
                remaining--;
                if (!remaining) finish();
            };
            scene.fadeTimer = win.setTimeout(() => {
                scene.fadeTimer = undefined;
                finishedLayer();
            }, 1000);
            scene.weather?.retire(finishedLayer);
            scene.groundCover?.retire(finishedLayer);
            return;
        }
        if (scene.weather) {
            scene.weather.retire(finish);
        } else {
            scene.overlay.style.transition = "opacity 1s linear";
            scene.overlay.style.opacity = "0";
            scene.fadeTimer = win.setTimeout(finish, 1000);
        }
    }

    removeScene(scene, win) {
        if (scene.fadeTimer !== undefined) win.clearTimeout(scene.fadeTimer);
        scene.groundCover?.stop();
        scene.weather?.stop();
        scene.overlay.remove();
        this.scenes.delete(scene.mode);
        this.updateMaterialDriver(this.activeScene?.weather);
        if (!this.scenes.size) {
            this.titlebarResize?.disconnect();
            this.titlebarResize = null;
            this.fitOverlays = null;
        }
    }

    wipeAtPointer(event) {
        if (event.button !== 0) return;
        for (const scene of this.scenes?.values() ?? []) {
            scene.weather?.wipe(event.clientX, event.clientY, 66);
            if (scene === this.activeScene) scene.groundCover?.wipe(event.clientX, event.clientY, 66);
        }
    }

    configureSummer(scene) {
        const { overlay } = scene;
        delete overlay.dataset.retiring;
        scene.rays ??= this.createSummerRays(overlay);
        scene.rays.hidden = this.summerSunshine === false;

        const groundCoverLimit = accumulationLimit(this.accumulation?.summer);
        if (groundCoverLimit && !scene.groundCover) scene.groundCover = new SummerGroundCover(overlay);
        scene.groundCover?.configure(groundCoverLimit);

        const pollenEnabled = this.summerPollen !== false;
        overlay.classList.toggle("seasonal-ambience--pollen", pollenEnabled);
        if (pollenEnabled) {
            const amount = this.accumulation?.pollen, profile = this.weatherProfiles?.pollen;
            scene.weather ??= new DriftingField(overlay, this.app.workspace, pollenEffect, amount, profile);
            scene.weather.configure(amount, profile);
        } else if (scene.weather) {
            scene.weather.stop();
            scene.weather = undefined;
        }
    }

    createSummerRays(overlay) {
        const doc = overlay.ownerDocument;
        const rays = doc.createElement("div");
        rays.className = "seasonal-ambience-rays";

        for (let i = -2; i <= 2; i++) {
            const ray = doc.createElement("span");
            ray.style.setProperty("--ray-width", `${randomBetween(15, 21)}vw`);
            ray.style.setProperty("--ray-offset", `${i * 12 + randomBetween(-2.5, 2.5)}vw`);
            ray.style.setProperty("--ray-lean", `${i * 2 + randomBetween(-2, 2)}deg`);
            ray.style.setProperty("--ray-opacity", randomBetween(0.045, 0.09));
            rays.appendChild(ray);
        }

        overlay.appendChild(rays);
        return rays;
    }

    onunload() {
        this.unloaded = true;
        this.ready = false;
        const win = this.app?.workspace.containerEl.ownerDocument.defaultView;
        if (this.seasonTimer !== undefined) win?.clearTimeout(this.seasonTimer);
        this.seasonTimer = undefined;
        for (const scene of this.scenes?.values() ?? []) this.removeScene(scene, win);
        this.activeScene = this.weather = this.overlay = null;
    }
};
