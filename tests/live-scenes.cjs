const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { drawing } = require("./grid-helpers.cjs");

let now = 0, nextId = 0;
const timeouts = new Map(), intervals = new Map(), frames = new Map();
const schedule = (queue, callback) => { queue.set(++nextId, callback); return nextId; };
const observer = class { observe() {} unobserve() {} disconnect() {} };
const media = { matches:false, addEventListener() {}, removeEventListener() {} };
const win = {
    performance:{ now:() => now }, matchMedia:() => media, AbortController,
    ResizeObserver:observer, MutationObserver:observer,
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame:callback => schedule(frames, callback),
    cancelAnimationFrame:id => frames.delete(id),
    setTimeout:callback => schedule(timeouts, callback), clearTimeout:id => timeouts.delete(id),
    setInterval:callback => schedule(intervals, callback), clearInterval:id => intervals.delete(id)
};
const rect = { left:0, top:0, right:600, bottom:480, width:600, height:480 };
const doc = {
    defaultView:win, createElement:() => element(), querySelector:() => null, querySelectorAll:() => [],
    addEventListener() {}, removeEventListener() {}
};
function element() {
    const ctx = drawing().ctx;
    ctx.createImageData = (w, h) => ({ data:new Uint8ClampedArray(w * h * 4) });
    return {
        ownerDocument:doc, children:[], dataset:{},
        classList:{ contains:() => true, remove() {}, toggle() {} },
        style:{ setProperty() {}, removeProperty() {} },
        setAttribute() {}, appendChild(child) { this.children.push(child); },
        replaceChildren() { this.children.length = 0; }, remove() { this.removed = true; },
        getBoundingClientRect:() => rect, getContext:() => ctx
    };
}
doc.body = element();
const env = { window:win, require:() => ({ Plugin:class {}, PluginSettingTab:class {} }), module:{} };
vm.createContext(env);
vm.runInContext(fs.readFileSync("main.js", "utf8") +
    ";Object.assign(this,{dandelionStage,SettlingWeather,effects});", env);
const plugin = new env.module.exports();
const workspace = { containerEl:doc.body, on:() => 1, offref() {}, getMostRecentLeaf:() => null };
Object.assign(plugin, {
    ready:true, app:{ workspace }, mode:"snow",
    accumulation:{ snow:"some", rain:"some", leaves:"some", pollen:"none" },
    weatherProfiles:{}, summerSunshine:true, summerPollen:true
});
const setMode = mode => { plugin.mode = mode; plugin.renderEffect(); };
setMode("snow");
const snow = plugin.weather, snowOverlay = plugin.overlay;
snow.render(0);
for (let i = 0; i < 501; i++) snow.floor.grid.add((i % 200 + 0.5) * 3, (Math.floor(i / 200) + 0.5) * 3);
const grain = snow.floor.deposits[0];
const snowflake = snow.particles[0];
Object.assign(snowflake, { startDelay:0, airX:70, airY:200 });
plugin.accumulation.snow = "little";
plugin.weatherProfiles.snow = { gravity:false, scrollInfluence:false };
plugin.renderEffect();
assert.equal(plugin.overlay, snowOverlay);
assert.equal(plugin.weather, snow);
assert.equal(snow.particles[0], snowflake);
assert.equal(snow.floor.accumulationUsed, 501);
assert.equal(snow.floor.deposits[0], grain);
assert(snow.floor.grid.add(100, 40));
assert.equal(snow.gravityEnabled, false);
assert.equal(snow.sceneCamera.scrollInfluence, false);

setMode("leaves");
const autumn = plugin.weather;
assert.equal(autumn.floor,snow.floor,"winter and autumn use the same world");
assert.equal(autumn.materialBinding.driver,autumn,"the incoming solid scene drives the shared grid");
assert.equal(snow.frame,undefined,"the outgoing emitter has no second simulation clock");
autumn.render(0);
const leaf = { size:16, color:"#ce702e" };
autumn.floor.landAt({ boundary:true, x:200, y:476 }, leaf);
plugin.accumulation.leaves = "lot";
plugin.renderEffect();
assert.equal(plugin.weather, autumn);
assert(autumn.floor.grid.particles.size>0);
assert.deepEqual(Array.from(snow.particles), [snowflake], "only visible falling snow survives the switch");
snow.render(1 / 60);
assert.deepEqual(Array.from(snow.particles), [snowflake], "retiring snow does not spawn replacements");
assert.equal(snowOverlay.removed, undefined);

const sharedFloor = autumn.floor;
const bottomRow = sharedFloor.grid.rows-1;
for (const [column,kind] of [[100,"snow"],[140,"mulch"]]) {
    for (let x = column-1; x <= column+1; x++) sharedFloor.grid.add((x+.5)*3,478.5,{kind,color:"#ce702e"});
}
const liveLeaf = autumn.particles[0];
Object.assign(liveLeaf,{startDelay:0,airX:301.5,airY:475,size:8,drift:0,color:"#ce702e"});
Object.assign(snowflake,{airX:421.5,airY:475,size:4,drift:0});
const beforeSharedStep = sharedFloor.grid.time;
autumn.render(1 / 60);
assert.equal(sharedFloor.grid.time-beforeSharedStep,1 / 60,"one step advances both emitters");
assert.equal(sharedFloor.grid.grainAt(100,bottomRow-1).kind,"mulch","the incoming emitter lands mulch on snow");
assert.equal(sharedFloor.grid.grainAt(140,bottomRow-1).kind,"snow","outgoing snow still lands on mulch");

setMode("snow");
assert(autumn.floor.material("leaves").deposits.length>0, "switched-away mulch stays in the shared pile");
assert.equal(plugin.weather, snow, "returning before the old scene drains reuses its particles");
assert.equal(snow.onDrained, null);

setMode("leaves");
setMode("rain");
const retiringDivider = {};
const surfaces = base => new Map([[retiringDivider, [{left:12,width:270,base,height:1,ledgeOnly:true}]]]);
const autumnGeometry=autumn.clickables;
autumnGeometry.records=surfaces(120);
autumnGeometry.revision++;
autumn.floor.updateSurfaces(autumnGeometry,null);
const oldMulch=autumn.floor.grid.add(61.5,118.5,{color:"#ce702e"});
autumn.floor.platforms.catchOnDivider(oldMulch,autumn.floor.idFor(retiringDivider,0));
assert.equal(autumn.floor.grid.localGrain(oldMulch.x,oldMulch.y),oldMulch);
autumn.particles=[];
snow.particles=[];
autumn.floor.grid.active.clear();
assert(!autumn.hasMovingWeather());
autumn.lastTime=now;
autumnGeometry.dirty=false;
const oldRefresh=autumnGeometry.refresh;
const oldDecay=autumn.floor.decay;
autumn.floor.decay=()=>{};
autumnGeometry.refresh=()=>{
    autumnGeometry.records=surfaces(150);
    autumnGeometry.revision++;
    autumnGeometry.dirty=false;
    return true;
};
const queuedFrame=autumn.frame;
frames.delete(queuedFrame);
autumnGeometry.invalidate();
autumn.tick(now+100);
assert(autumn.floor.grid.active.has(oldMulch.id),
    "scrolling wakes a retiring pile before its idle decay tick");
assert.equal(oldMulch.y,39,"a newly released grain starts falling from its previous row");
autumnGeometry.refresh=oldRefresh;
autumn.floor.decay=oldDecay;
snow.particles.length = 0;
for (let i = 0; i < 300 && !snowOverlay.removed; i++) { now += 1000; autumn.materialBinding.driver.render(0, 1); }
assert.equal(snowOverlay.removed, true, "an expired scene stops and drops its overlay");

const rain = plugin.weather;
rain.render(0);
rain.floor.land(200, 479);
const water = rain.floor.volume;
plugin.accumulation.rain = "none";
plugin.renderEffect();
assert.equal(plugin.weather, rain);
assert.equal(rain.floor.volume, water);
rain.floor.land(200, 479);
assert.equal(rain.floor.volume, water);
setMode("summer");
assert.equal(rain.floor.volume, water, "switching away preserves accumulated water");

const pollen = plugin.weather;
pollen.render();
const band = pollen.layers[0].bands.get(0);
assert(band);
plugin.accumulation.pollen = "lot";
plugin.renderEffect();
pollen.render();
const film = pollen.film;
film.coverage[0] = 0.5;
film.paint();
plugin.accumulation.pollen = "little";
plugin.renderEffect();
assert.equal(pollen.layers[0].bands.get(0), band);
assert.equal(pollen.film, film);
assert.equal(film.coverage[0], 0.5);
assert.equal(film.accumulationScale, 0.5);
const summer = plugin.overlay, { rays, groundCover } = plugin.activeScene;
assert.equal(rays.hidden, false);
assert.equal(groundCover.sprigs.length, 0);
assert.equal(groundCover.dandelions.length, 0);
assert(groundCover.frame, "ground cover begins growing on entry to Summer");
const grassTiles = groundCover.grassTiles;
assert(grassTiles.length > 1, "grass sprouts in staggered groups");
const drawnGrass = [];
groundCover.ctx.drawImage = (tile, x, y, width, height) => {
    assert.equal(y + height, groundCover.height);
    if (grassTiles.some(grass => grass.tile === tile)) drawnGrass.push({ tile, x, width, height });
};
groundCover.draw();
assert.equal(drawnGrass.length, 0, "grass initially has zero height");
const growGroundCover = ticks => {
    for (let i = 0; i < ticks; i++) {
        const next = now + 100;
        for (let frame = 1; frame <= 6; frame++) {
            const id = groundCover.frame, callback = frames.get(id);
            now = next - (6 - frame) * 1000 / 60;
            if (!callback) continue;
            frames.delete(id);
            callback(now);
        }
    }
};
growGroundCover(10);
const firstGrass = drawnGrass.find(grass => grass.tile === grassTiles[0].tile);
assert(firstGrass && firstGrass.height > 0 && firstGrass.height < grassTiles[0].height);
drawnGrass.length = 0;
groundCover.draw();
let coveredWidth = 0;
for (const { x, width } of drawnGrass.filter(grass => grass.tile === grassTiles[0].tile)) {
    assert.equal(x, coveredWidth, "grass tiles meet without gaps");
    coveredWidth += width;
}
assert(coveredWidth >= rect.width, "grass reaches the far edge");
groundCover.ctx.drawImage = () => {};
growGroundCover(250);
assert(groundCover.sprigs.every(sprig => sprig.age >= sprig.growTime && sprig.height <= 8 && sprig.size <= 1.6));
assert.equal(groundCover.sprigs.length, groundCover.cloverTarget);
assert.equal(groundCover.dandelions.length, groundCover.dandelionTarget);
assert.equal(groundCover.dandelions.length * 3, groundCover.sprigs.length * 2);

for (const hz of [60, 120]) for (const rate of [1, 2, 3, 5, 10, 15, 30, 60]) {
    plugin.frameRate = rate;
    plugin.applyFrameRate(plugin.activeScene);
    const animated = [[groundCover, "frame", "draw"], [pollen, "windFrame", "movePollen"]];
    const begin = now;
    const counts = new Map();
    const originals = animated.map(([scene, , method]) => {
        const original = scene[method];
        scene[method] = function (...args) {
            counts.set(method, (counts.get(method) ?? 0) + 1);
            return original.apply(this, args);
        };
        return original;
    });
    for (let i = 1; i <= hz; i++) {
        now = begin + i * 1000 / hz;
        for (const [scene, frame] of animated) {
            const id = scene[frame], callback = frames.get(id);
            frames.delete(id);
            callback(now);
        }
    }
    for (const [i, [scene, , method]] of animated.entries()) {
        scene[method] = originals[i];
        assert.equal(counts.get(method), rate, `${method} targets ${rate} fps on a ${hz} Hz display`);
    }
}

const paintDandelion = age => {
    const ctx = groundCover.ctx, stemTips = [], heads = [], blooms = [];
    const { quadraticCurveTo, ellipse, drawImage } = ctx;
    ctx.quadraticCurveTo = (_cx, _cy, x, y) => stemTips.push({ x, y });
    ctx.ellipse = (x, y, radius) => heads.push({ x, y, radius, color:ctx.fillStyle, opacity:ctx.globalAlpha });
    ctx.drawImage = (image, _x, _y, width, height) => blooms.push({ image, width, height, opacity:ctx.globalAlpha });
    groundCover.drawDandelion({ age, root:0.5, height:16, lean:0, size:3 });
    Object.assign(ctx, { quadraticCurveTo, ellipse, drawImage });
    return { tip:stemTips[0], heads, blooms };
};
const sprout = paintDandelion(7);
const readyToBloom = paintDandelion(14);
const opening = paintDandelion(14.5);
const bloom = paintDandelion(20);
assert.equal(sprout.blooms.length, 0);
assert.equal(readyToBloom.blooms.length, 0);
assert(sprout.tip.y > opening.tip.y);
assert.equal(opening.tip.y, bloom.tip.y);
assert.equal(opening.blooms.length, 1);
assert.equal(bloom.blooms.length, 1);
assert.equal(opening.blooms[0].image, bloom.blooms[0].image);
assert(opening.blooms[0].width > 0 && opening.blooms[0].width < bloom.blooms[0].width / 10);
assert(bloom.blooms[0].width < 7);
assert(bloom.blooms[0].height < bloom.blooms[0].width);
const ripening = paintDandelion(26);
assert.equal(ripening.blooms[0].opacity, 0.5);
assert(ripening.heads.some(head => head.color === "#fcf7e8" && head.opacity === 0.5));
const white = paintDandelion(31);
const airborne = paintDandelion(35);
assert.deepEqual(paintDandelion(32).heads, white.heads);
assert(airborne.heads[0].x > white.heads[0].x && airborne.heads[0].y < white.heads[0].y);
assert.equal(paintDandelion(37).heads.length, 0);

const plant = groundCover.dandelions[0];
Object.assign(plant, { age:0, rate:1 });
const stages = [env.dandelionStage(plant.age).stage];
for (let i = 0; i < 451; i++) {
    growGroundCover(1);
    const stage = env.dandelionStage(plant.age).stage;
    if (stage !== stages.at(-1)) stages.push(stage);
}
assert.deepEqual(stages, ["ground", "sprout", "flower", "seedHead", "dispersal", "wither", "ground"]);
assert(plant.age < 0.2, "the next generation begins at ground level");

const originalCount = groundCover.sprigs.length + groundCover.dandelions.length;
plugin.wipeAtPointer({ button:0, clientX:300, clientY:rect.bottom });
assert(groundCover.sprigs.length < groundCover.cloverTarget);
assert(groundCover.dandelions.length < groundCover.dandelionTarget);
assert.equal(groundCover.grassTiles, grassTiles, "clearing plants preserves the grass layer");
growGroundCover(250);
assert(groundCover.sprigs.length + groundCover.dandelions.length >= originalCount * 0.9);

plugin.accumulation.summer = "little";
plugin.summerSunshine = false;
plugin.renderEffect();
assert.equal(plugin.overlay, summer);
assert.equal(plugin.weather, pollen);
assert.equal(rays.hidden, true);
assert(groundCover.target < originalCount);
assert.equal(groundCover.sprigs.length + groundCover.dandelions.length, groundCover.target);
plugin.accumulation.summer = "none";
plugin.renderEffect();
assert.equal(groundCover.sprigs.length, 0);
assert.equal(groundCover.dandelions.length, 0);
assert.equal(groundCover.grassTiles.length, 0);
assert.equal(groundCover.frame, undefined);

plugin.summerPollen = false;
plugin.renderEffect();
assert.equal(plugin.weather, undefined);
assert.equal(pollen.clip.removed, true);
assert.equal(film.canvas.removed, true);
assert.equal(intervals.size, 0);
plugin.summerPollen = true;
plugin.summerSunshine = true;
plugin.accumulation.summer = "little";
plugin.renderEffect();
assert.equal(rays.hidden, false);
const newPollen = plugin.weather;
assert.notEqual(newPollen, pollen);
newPollen.render();
growGroundCover(100);
newPollen.film.advance();
newPollen.film.coverage[0] = 0.5;
newPollen.film.paint();
const matureSprig = groundCover.sprigs[0];
const grassBeforeSwitch = groundCover.grassTiles[0];

setMode("off");
assert.equal(summer.dataset.retiring, "true");
assert.equal(groundCover.active, false);
assert(groundCover.frame, "outgoing ground cover continues drawing");
const outgoingSprigs = new Set(groundCover.sprigs);
const outgoingDandelions = new Set(groundCover.dandelions);
growGroundCover(10);
assert(groundCover.sprigs.includes(matureSprig));
assert(groundCover.sprigs.every(sprig => outgoingSprigs.has(sprig)));
assert(groundCover.dandelions.every(plant => outgoingDandelions.has(plant)));
assert.equal(newPollen.film.accumulationScale, 0, "outgoing film stops receiving deposits");
assert.equal(newPollen.clip.style.transition, "opacity 9000ms ease-out");
assert.equal(newPollen.film.canvas.style.animation, "seasonal-ambience-pollen-film-fade 24000ms linear forwards");
for (const callback of [...intervals.values()]) callback();
assert.equal(newPollen.film.coverage[0], 0.5, "opacity handles the fade without changing the film pixels");
setMode("summer");
assert.equal(plugin.overlay, summer);
assert.equal(plugin.weather, newPollen);
assert.equal(summer.dataset.retiring, undefined);
assert.equal(groundCover.active, true);
assert.equal(groundCover.grassTiles[0], grassBeforeSwitch);
assert.equal(newPollen.film.accumulationScale, 0.5);
assert.equal(newPollen.film.fadeEnd, undefined, "returning to Summer cancels the outgoing fade");
assert.equal(newPollen.film.canvas.style.animation, "");
assert(Math.abs(newPollen.film.coverage[0] - 0.5 * 23 / 24) < 1e-6, "returning preserves the visible film strength");
const remainingPollen = newPollen.film.coverage[0];
setMode("off");
for (const [id, callback] of [...timeouts]) { timeouts.delete(id); callback(); }
assert.equal(summer.removed, undefined, "the retiring overlay preserves visible pollen film");
now += 12000;
for (const callback of [...intervals.values()]) callback();
assert.equal(newPollen.film.coverage[0], remainingPollen, "the fading film keeps its pixels until the animation ends");
assert.equal(newPollen.film.visible, true);
now += 12000;
for (const callback of [...intervals.values()]) callback();
assert.equal(newPollen.film.visible, false, "the film finishes fading after 24 seconds");
newPollen.checkDrained();
assert.equal(summer.removed, undefined, "visible plants outlast the film");
// Start partway through the grass and clover wilt phases. Keep one dandelion
// in its last stage so the test observes both the fade and eventual cleanup.
for (const grass of groundCover.grassTiles) grass.age = grass.growTime + grass.holdTime + grass.fadeTime / 2;
for (const sprig of groundCover.sprigs) sprig.age = sprig.growTime + sprig.holdTime + sprig.fadeTime / 2;
for (const plant of groundCover.dandelions) plant.age = 44;
const grassAlpha = [];
groundCover.ctx.drawImage = image => {
    if (image === grassBeforeSwitch.tile) grassAlpha.push(groundCover.ctx.globalAlpha);
};
growGroundCover(15);
assert(grassAlpha.length && grassAlpha[0] < 0.51 && grassAlpha.at(-1) < grassAlpha[0]);
growGroundCover(100);
assert.equal(summer.removed, true, "outgoing Summer is released when all plants wither");

plugin.summerPollen = false;
setMode("summer");
const groundOnlyScene = plugin.activeScene;
const groundOnly = groundOnlyScene.groundCover;
plugin.frameRate = 1;
plugin.applyFrameRate(groundOnlyScene);
const groundOnlyGrass = groundOnly.grassTiles[0];
const advanceGroundOnly = seconds => {
    now += seconds * 1000;
    const id = groundOnly.frame, callback = frames.get(id);
    frames.delete(id);
    callback(now);
};
advanceGroundOnly(1);
assert.equal(groundOnlyGrass.age, 1, "at 1 fps plants still age a second per second");
setMode("off");
for (const [id, callback] of [...timeouts]) { timeouts.delete(id); callback(); }
assert.equal(groundOnlyScene.overlay.removed, undefined, "ground cover survives the sunbeam fade without pollen");
for (const grass of groundOnly.grassTiles) grass.age = grass.growTime + grass.holdTime + grass.fadeTime - 0.25;
for (const sprig of groundOnly.sprigs) sprig.age = sprig.growTime + sprig.holdTime + sprig.fadeTime - 0.25;
advanceGroundOnly(1);
assert.equal(groundOnlyScene.overlay.removed, true);

plugin.summerPollen = true;
plugin.summerGroundCover = false;
setMode("summer");
const toggledScene = plugin.activeScene;
const toggledPollen = toggledScene.weather;
assert.equal(toggledScene.groundCover, undefined);
plugin.summerGroundCover = true;
plugin.renderEffect();
const toggledCover = toggledScene.groundCover;
assert.equal(toggledCover.capacity, 500);
const groundFrame = toggledCover.frame;
assert(frames.has(groundFrame));
plugin.summerGroundCover = false;
plugin.renderEffect();
assert.equal(toggledScene.groundCover, undefined);
assert.equal(toggledCover.canvas.removed, true);
assert.equal(frames.has(groundFrame), false);
assert.equal(toggledScene.weather, toggledPollen);
assert.equal(toggledScene.rays.hidden, false);
plugin.onunload();
assert.equal(frames.size, 0);
assert.equal(intervals.size, 0);

function solidStateAtRate(rate) {
    const {SettlingWeather,effects}=env;
    const solid=new SettlingWeather(element(),"snow",{...effects.snow,count:1},workspace,"some",{gravity:false});
    solid.frameRate=rate;
    solid.floor.decay=()=>{};
    solid.floor.grid.clock=()=>0;
    const flake={airX:300,airY:25,startDelay:0,duration:12,drift:0,progress:0,size:4,opacity:.6};
    solid.particles.push(flake);
    const begin=now;
    const render = i => {
        now=begin+i*1000/60;
        const frame=solid.frame, callback=frames.get(frame);
        frames.delete(frame);
        callback(now);
    };
    render(0);
    const grain=solid.floor.grid.add(100,60);
    grain.fallSpeed=0;
    for (let i=1;i<=8;i++) render(i);
    const state={flakeY:flake.airY, grainY:grain.y, grainPhase:grain.phaseY};
    solid.stop();
    return state;
}
const standard=solidStateAtRate(60);
assert.deepEqual(solidStateAtRate(30),standard,"30 FPS preserves the 60 FPS solid trajectories");
assert.deepEqual(solidStateAtRate(15),standard,"15 FPS preserves the 60 FPS solid trajectories");
assert.equal(frames.size,0);
console.log("Live accumulation, flowering ground cover, dandelion lifecycle and regrowth, independent Summer toggles, outgoing effects, scene reuse and cleanup passed");
