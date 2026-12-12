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

const solidTimeStep = 1 / 60;
const solidCatchUpLimit = 8 * solidTimeStep;
// A conservative shared workload ceiling: grains cost one unit; intact leaves
// reserve more for their body collisions and eventual conversion into mulch.
const accumulationAmounts = {none:0,little:500,some:1000,lot:5000};
function accumulationLevel(value){
    if(value===false||value===0)return "none";
    if(value===500)return "little";if(value===5000)return "lot";
    return typeof value==="string"&&Object.prototype.hasOwnProperty.call(accumulationAmounts,value)?value:"some";
}
function accumulationLimit(value){return accumulationAmounts[accumulationLevel(value)];}
/* MATERIAL COMPONENTS */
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
    if (length < 0.04) return { x: 0, y: 1 };
    // The in-plane component is sin(tilt). Turn from screen-down toward
    // the measured heading as the phone moves from flat to vertical.
    const tilt = Math.asin(Math.min(1, length));
    const heading = Math.atan2(gx, gy) * tilt / (Math.PI / 2);
    return { x: Math.sin(heading), y: Math.cos(heading) };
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

function needsMotionPermission(win) {
    return [win?.DeviceOrientationEvent, win?.DeviceMotionEvent]
        .some(api => typeof api?.requestPermission === "function");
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

    scrollDisplacement(scroller) {
        if(!this.nextScrollOffsets)return {x:0,y:0};
        const cached=this.nextScrollOffsets.get(scroller);
        if(cached)return cached.delta;
        const x=scroller.scrollLeft??0,y=scroller.scrollTop??0;
        const previous=this.scrollOffsets?.get(scroller);
        const delta=previous?{x:previous.x-x,y:previous.y-y}:{x:0,y:0};
        this.nextScrollOffsets.set(scroller,{x,y,delta});
        return delta;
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
        let scrollX=0,scrollY=0;
        for (let parent = element.parentElement; parent && parent !== this.doc.body; parent = parent.parentElement) {
            const css = this.window.getComputedStyle(parent);
            const box = parent.getBoundingClientRect();
            if (/auto|scroll|hidden|clip/.test(css.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
            if (/auto|scroll|hidden|clip/.test(css.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
            if (offscreen) {
                const delta=this.scrollDisplacement(parent);
                scrollX+=delta.x;scrollY+=delta.y;
            }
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
            const surface={left:x-area.left,width:end-x,base:ledge-area.top,
                physicalHeight:isDivider?1:Math.max(1,rect.bottom-ledge),
                clipTop:top-area.top,clipBottom:bottom-area.top,fragmentIndex,
                originLeft:rect.left-area.left,shape,ledgeOnly,shapeKey:JSON.stringify(shape)};
            // Keep the same physical edge when scrolling takes it out of
            // the pane. Offscreen geometry never becomes a static collider.
            if (ledge<top||ledge>=bottom) {
                offscreen?.push({...surface,height:surface.physicalHeight});
                continue;
            }
            const visibleTop = Math.max(top, rect.top), visibleBottom = Math.min(bottom, rect.bottom);
            const hit = this.doc.elementFromPoint((x + end) / 2,isDivider?ledge:visibleTop + Math.min(2, (visibleBottom - visibleTop) / 2));
            if (hit && hit !== element && !element.contains(hit) && !(isDivider&&hit.contains?.(element))) continue;
            const previousLedge=ledge-scrollY;
            surface.entryFrom=undefined;
            // A virtualized fragment may have no rect in the prior sample.
            // Reconstruct only a proven entry from outside the clip band.
            if(offscreen&&((scrollY<0&&previousLedge>=bottom)||(scrollY>0&&previousLedge<top))){
                surface.entryFrom={left:surface.left-scrollX,base:previousLedge-area.top};
            }
            result.push({...surface,height:isDivider?1:Math.max(1,Math.min(rect.bottom,bottom)-ledge),
                edgeLeft:x-area.left,edgeRight:end-area.left,rect});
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
        const view=this.workspace?.getMostRecentLeaf()?.view, note=view?.file?.path;
        if(this.scrollView!==view||this.scrollNote!==note)this.scrollOffsets=undefined;
        this.scrollView=view;this.scrollNote=note;
        this.nextScrollOffsets=new Map();
        // Remember an empty/virtualized editor's scroll position before it
        // has any measurable candidates. This is independent of visual wind.
        if(view?.getViewType?.()==="markdown"){
            const selector=view.getMode?.()==="preview"?".markdown-preview-view":".cm-scroller";
            const scroller=view.containerEl?.querySelector?.(selector);
            if(scroller)this.scrollDisplacement(scroller);
        }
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
        this.scrollOffsets=this.nextScrollOffsets;
        this.nextScrollOffsets=undefined;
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

const weatherBindings=new WeakMap();
function bindingForWeather(world){
    let binding=weatherBindings.get(world);
    if(!binding){
        binding={emitters:new Set(),driver:null,stepRemainder:0,viewport:null};
        weatherBindings.set(world,binding);
    }
    return binding;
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
        this.floor = mode === "rain" ? new WaterPool() : materialWorld??new MaterialSimulation({mode,capacity,clock:()=>this.window.performance.now()});
        if (this.floor.isMaterialWorld) {
            this.materialBinding=bindingForWeather(this.floor);
            this.materialBinding.emitters.add(this);
            this.materialBinding.driver??=this;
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
            if (!this.motion.matches && this.ctx && (!this.materialBinding?.driver||this.materialBinding.driver===this)) {
                this.frame = this.window.requestAnimationFrame(this.tick);
            }
        };
        this.motion.addEventListener("change", this.syncMotion);
        this.tick = time => {
            this.frame = this.window.requestAnimationFrame(this.tick);
            const elapsed = time - (this.lastTime ?? time);
            const interval = 1000 / (this.frameRate ?? defaultFrameRate);
            const sleeping=this.onDrained&&!this.hasMovingWeather();
            const supportsChanged=sleeping&&(this.floor.depositCount||this.floor.platforms?.groups.size)&&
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
        return this.hasAirborneWeather() || this.materialBinding?.driver===this && (
            this.floor.hasMovingMaterial ||
            [...this.materialBinding.emitters].some(weather=>weather.hasAirborneWeather()));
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
            rotateWeatherFlight(this.particles,this.released,this.mode,rotation);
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
        const {oldX,oldY,reach}=advanceRainFlight(p,seconds,width,height,camera,this.gravity);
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
        const g=this.gravity??{x:0,y:1};
        if(this.floor instanceof MaterialSimulation){
            const landed=this.floor.advanceAirborne(p,seconds,{camera,mode:this.mode,gravity:g,skipNav:p.behindNav||navDropping});
            if(!landed&&ctx)this.drawFalling(ctx,p,p.airX,p.airY);
            return landed;
        }
        const {x0,y0,reach,previousAir}=advanceSolidFlight(p,seconds,width,height,camera,g,this.mode,this.floor.platforms?.motions.size);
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
        return createWeatherParticle(this.mode,this.effect,progress,this.floor.random);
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
            if(this.floor instanceof MaterialSimulation){
                if(this.floor.advanceReleased(item,seconds,{mode:this.mode,gravity:g}))continue;
                if(ctx)this.paintReleased(ctx,item);
                falling.push(item);
                continue;
            }
            const {oldX,oldY,reach}=advanceReleasedFlight(item,seconds,g,this.mode);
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

    paintReleased(ctx,item) { drawReleasedWeather(ctx,item,this.mode,this.gravity); }

    drawFalling(ctx,particle,x,y) { drawWeatherParticle(ctx,particle,x,y,this.mode,this.gravity); }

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
        const floor=this.floor, binding=this.materialBinding, {width,height}=area;
        const emitters=[...binding.emitters].filter(weather=>weather===this||weather.syncOrientation(width,height,false));
        const viewport=`${width}:${height}:${this.window.devicePixelRatio||1}`;
        floor.resize(width,height);
        if (binding.viewport!==viewport) {
            binding.viewport=viewport;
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
        binding.stepRemainder=(binding.stepRemainder??0)+elapsed;
        const steps=Math.floor((binding.stepRemainder+1e-8)/solidTimeStep);
        binding.stepRemainder=Math.max(0,binding.stepRemainder-steps*solidTimeStep);
        // Normal decay follows simulated time. Retiring banks still age during
        // long presentation pauses, without integrating a large falling step.
        floor.decay(Math.max(0,decaySeconds-elapsed));
        const iterations=Math.max(1,steps);
        for (let i=0;i<iterations;i++) {
            const dt=steps?solidTimeStep:0;
            for (const weather of emitters) weather.updateGravity(dt);
            floor.setGravity(this.gravity);
            if (!i) {
                const changed=this.clickables?.refresh(area);
                if (changed||!materialSurfaceAdapter.current(floor,this.clickables)) {
                    this.updateNav(area);
                    floor.updateSurfaces(this.clickables,this.navSurface);
                } else floor.platforms.clearMotion();
            }
            this.advanceMaterialAir(emitters,dt,width,height,cameras);
            cameras.clear();
            floor.platforms.clearMotion();
            if (dt) {
                if(floor instanceof MaterialSimulation)floor.stepBudgeted(dt);
                else floor.step(dt,{remaining:Infinity,bodies:96});
            }
        }

        const ctx=this.ctx;
        ctx.setTransform(scale,0,0,scale,0,0);
        ctx.clearRect(0,0,width,height);
        for (const weather of emitters) {
            for (const p of weather.particles) if (p.airX!==undefined) weather.drawFalling(ctx,p,p.airX,p.airY);
            for (const item of weather.released) weather.paintReleased(ctx,item);
        }
        this.drawSettled(ctx,width,height,this.navSurface);
        for (const weather of binding.emitters) weather.checkDrained();
    }

    render(seconds, decaySeconds = seconds) {
        if (this.materialBinding?.driver&&this.materialBinding.driver!==this) return;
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
        this.bankBudget={remaining:Infinity,bodies:this.mode==="leaves"?96:24,releases:Math.max(0,Math.min(24,512-this.released.length))};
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
        if (this.mode === "rain" && this.floor instanceof WaterPool) settledWaterRenderer.draw(ctx,this.floor.getWorldState());
        else if(this.mode==="rain")this.floor.draw(ctx,height);
        else if(this.floor instanceof MaterialSimulation) materialRendererFor(this.floor).draw(ctx,this.floor.getWorldState());
        else this.floor.draw(ctx, 0, height);
        if (nav) {
            ctx.restore();
            this.nav?.draw(ctx, nav.left, nav.base);
        }
    }

    wipe(clientX, clientY, radius) {
        if (this.materialBinding?.driver&&this.materialBinding.driver!==this) return;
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
        this.materialBinding?.emitters.delete(this);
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
        for (const layer of this.layers) for (const [index, band] of layer.bands) {
            for (const p of band.children) {
                const x = parseFloat(p.style.left) / 100 * clipWidth;
                const y = index * driftBandHeight + parseFloat(p.style.top);
                const offset=advancePollenDust(p.dust,dt,layer.profile,camera,this.airX.offset,this.air.offset,{x,y,width,height});
                p.style.translate = `${offset.x}px ${offset.y}px`;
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
        const scrollPositions = new Map();
        // Obsidian can place the settings scrollbar on a parent of the tab.
        for (let element = this.containerEl; element; element = element.parentElement) {
            if (element.scrollTop) scrollPositions.set(element, element.scrollTop);
        }
        this.renderSettings();
        for (const [element, scrollTop] of scrollPositions) {
            element.scrollTop = scrollTop;
        }
    }

    renderSettings() {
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
            this.addSummerToggle(profile, "summerGroundCover", "greenery ground cover");
            if (this.plugin.summerGroundCover) {
                this.addAccumulation(profile, "summer", "ground cover accumulation", "choose how much grass, micro clover, and dandelions grow along the bottom.");
            }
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
                        if (key === "summerPollen" || key === "summerGroundCover") this.display();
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
                        if (needsMotionPermission(win) && !await this.plugin.enableMotionAccess(win)) {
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
        this.summerGroundCover = saved?.summerGroundCover !== false;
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
        const win = doc.defaultView;
        if (needsMotionPermission(win)) {
            this.registerDomEvent(doc, "click", event => {
                if (event.isTrusted && win.navigator?.userActivation?.isActive !== false &&
                    !this.unloaded && !this.motionAccessAttempted &&
                    effects[this.mode]?.settles && this.weatherProfiles[this.mode].gravity) {
                    return this.enableMotionAccess(win);
                }
            }, { capture: true });
        }
        this.app.workspace.onLayoutReady(() => {
            if (this.unloaded) return;
            this.ready = true;
            if (!this.updateSeason()) this.renderEffect();
        });
    }

    enableMotionAccess(win) {
        this.motionAccessAttempted = true;
        this.motionAccess ??= requestRainMotion(win).then(granted => {
            if (!granted) this.motionAccess = undefined;
            return granted;
        });
        return this.motionAccess;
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
                summerGroundCover: this.summerGroundCover,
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
            this.summerGroundCover = preferences.summerGroundCover;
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
            const materialWorld=mode==="rain"?undefined:(this.materialWorld??=new MaterialSimulation({mode,clock:()=>this.app.workspace.containerEl.ownerDocument.defaultView.performance.now()}));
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
        const {emitters,driver:previous}=bindingForWeather(world);
        if (!emitters.size) {
            this.materialWorld=null;
            return;
        }
        const driver=emitters.has(preferred)?preferred:emitters.has(previous)?previous:emitters.values().next().value;
        bindingForWeather(world).driver=driver;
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

        if (this.summerGroundCover !== false) {
            const groundCoverLimit = accumulationLimit(this.accumulation?.summer);
            if (groundCoverLimit && !scene.groundCover) scene.groundCover = new SummerGroundCover(overlay);
            scene.groundCover?.configure(groundCoverLimit);
        } else if (scene.groundCover) {
            scene.groundCover.stop();
            scene.groundCover = undefined;
        }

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
