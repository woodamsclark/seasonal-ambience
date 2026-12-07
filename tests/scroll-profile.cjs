const fs = require('node:fs');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const source = fs.readFileSync(process.argv[2] ?? 'main.js', 'utf8');
const width = 400, height = 800, frames = 240;
const rect = (left, top, width, height) => ({ left, top, width, height, right:left + width, bottom:top + height });
const area = rect(0, 0, width, height);
const observer = class { observe() {} unobserve() {} disconnect() {} };
const css = { visibility:'visible', display:'block', opacity:'1', overflowX:'visible', overflowY:'visible' };
const noop = () => {};
const ctx = new Proxy({ getTransform: () => ({ a:1, b:0 }), createImageData: (w,h) => ({ data:new Uint8ClampedArray(w*h*4) }), createLinearGradient: () => ({ addColorStop:noop }) },
    { get: (obj, key) => obj[key] ?? noop });
let doc, callbacks, timers, now, scroll;
const win = {
    performance:{ now:() => now }, AbortController,
    setTimeout(fn,ms) { const timer={fn,when:now+ms}; timers.add(timer); return timer; },
    clearTimeout:timer => timers.delete(timer),
    setInterval(fn,ms) { timers.add({fn,when:now+ms,repeat:ms}); }, devicePixelRatio:1, MutationObserver:observer, ResizeObserver:observer,
    matchMedia:() => ({ matches:false, addEventListener:noop }), requestAnimationFrame:fn => callbacks.set(fn, fn) && fn,
    cancelAnimationFrame:fn => callbacks.delete(fn), addEventListener:noop,
    getComputedStyle:element => ({ ...css, ...element.css })
};
function element() {
    const children=[];
    return {
        children, style:{ setProperty:noop, removeProperty:noop }, dataset:{},
        classList:{ add:noop, remove:noop, toggle:noop },
        appendChild:child => children.push(child), append:(...nodes) => children.push(...nodes),
        replaceChildren:() => { children.length=0; }, remove:noop, setAttribute:noop,
        getBoundingClientRect:() => area, ownerDocument:doc, getContext:() => ctx
    };
}
const listeners = [];
const surfaces = Array.from({ length:32 }, (_, i) => {
    const left = 20 + i % 4 * 95, top = 72 + Math.floor(i / 4) * 80;
    return {
        tagName:'BUTTON', isConnected:true, get parentElement() { return doc.body; },
        getAttribute:() => null, closest:() => null, contains:() => false, matches:() => true,
        getClientRects:() => [rect(left, top - scroll, 60, 10)]
    };
});
doc = {
    body:{}, defaultView:win, createElement:element, querySelector:() => null, querySelectorAll:() => surfaces,
    elementFromPoint:() => null, addEventListener:(name, fn) => { if (name === 'scroll') listeners.push(fn); }
};
ctx.canvas = { ownerDocument:doc };
const scroller = { clientHeight:height, get scrollTop() { return scroll; }, scrollLeft:0, getBoundingClientRect:() => area };
const view = { getViewType:() => 'markdown', getMode:() => 'preview', file:{ path:'Test.md' }, containerEl:{ querySelector:() => scroller } };
const workspace = { getMostRecentLeaf:() => ({ view }), on:noop };
function run(mode, moving) {
    now = scroll = 0;
    callbacks = new Map();
    timers = new Set();
    listeners.length = 0;
    const env = { require:() => ({ Plugin:class {}, PluginSettingTab:class {}, Platform:{} }),
        module:{}, performance, seed:319 };
    vm.createContext(env);
    vm.runInContext(`Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);\n${source}
        this.api={SettlingWeather,DriftingField,SummerGroundCover,effects,pollenEffect};`, env);
    const { SettlingWeather, DriftingField, SummerGroundCover, effects, pollenEffect } = env.api;
    let weather;
    if (mode === 'summer') {
        new DriftingField(element(), workspace, pollenEffect);
        new SummerGroundCover(element()).configure(1000);
    } else {
        weather = new SettlingWeather(element(), mode, effects[mode], workspace, 'some');
        weather.render(0);
        if (weather.floor.grid) {
            for (let i = 0; i < 900; i++) {
                weather.floor.grid.add(22.5 + i % 120 * 3, 760.5 + Math.floor(i / 120) * 3);
            }
            for (let i = 0; i < surfaces.length; i++) {
                const box = surfaces[i].getClientRects()[0];
                for (let n = 0; n < 12; n++) weather.floor.grid.add(box.left + 3 + n * 4, box.top - 2);
            }
        } else {
            for (let i = 0; i < 900; i++) weather.floor.land(2 + i % 396, height);
        }
    }
    function frame() {
        now += 1000 / 60;
        for (const timer of timers) {
            if (timer.when>now) continue;
            if (timer.repeat) timer.when+=timer.repeat;
            else timers.delete(timer);
            timer.fn();
        }
        const pending = [...callbacks.keys()];
        callbacks.clear();
        for (const fn of pending) fn(now);
    }
    for (let i = 0; i < 180; i++) frame();
    const groups=weather?.floor.platforms?.groups;
    const attachedGrains=groups ? [...groups].reduce((count,group)=>count+group.grains.size,0) : undefined;
    const times = [];
    for (let i = 0; i < frames; i++) {
        const start = performance.now();
        if (moving) {
            scroll = 30 + 30 * Math.sin(i / 12);
            for (const fn of listeners) fn({ target:scroller });
        }
        frame();
        times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return { mode, scenario:moving ? 'scroll' : 'still', attachedGrains, median:+times[frames / 2].toFixed(3),
        p95:+times[Math.floor(frames * .95)].toFixed(3) };
}
for (const mode of ['rain', 'summer', 'leaves', 'snow']) {
    for (const moving of [false, true]) console.log(JSON.stringify(run(mode, moving)));
}
