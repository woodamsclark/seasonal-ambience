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

    getWorldState(){
        return {origin:this.origin,gravity:this.gravity,bins:this.bins,polygons:this.polygons};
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

