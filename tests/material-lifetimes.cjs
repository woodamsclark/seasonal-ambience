const assert = require("node:assert/strict");
const { load } = require("./grid-helpers.cjs");
const { WaterPool, PollenFilm } = load();

const fs = require("node:fs"), vm = require("node:vm");
let seed = 773;
const math = Object.create(Math);
math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const context = { Math:math, require:() => ({ Plugin:class {}, PluginSettingTab:class {} }), module:{} };
vm.createContext(context);
vm.runInContext(fs.readFileSync("main.js", "utf8") + ";this.World=MaterialWorld;", context);
for (const [target, rate] of [[500, 20], [500, 140], [1000, 140], [5000, 260]]) {
    for (const hz of [30, 60, 120]) {
        const snow = new context.World("snow", target);
        snow.resize(600, 900);
        const warmup = Math.ceil(target / rate * 7 * hz);
        const end = warmup * 3;
        let carry = 0, sum = 0, high = 0, low = Infinity;
        for (let frame = 0; frame < end; frame++) {
            carry += rate;
            while (carry >= hz) {
                carry -= hz;
                snow.grid.add(598 * math.random(), 898 * math.random());
            }
            snow.decay(1 / hz);
            if (frame >= warmup) {
                const count = snow.deposits.length;
                sum += count;
                high = Math.max(high, count);
                low = Math.min(low, count);
            }
        }
        const mean = sum / (end - warmup);
        assert(Math.abs(mean - target) < target * 0.06);
        assert(high > target && low < target, "population fluctuates on both sides of the target");
        console.log(JSON.stringify({target, birthsPerSecond:rate, hz, mean:+mean.toFixed(1), low, high}));
    }
}

const outgoing = new context.World("snow", 500);
outgoing.resize(90, 90);
for (let i = 0; i < 100; i++) outgoing.grid.add(30, 30);
outgoing.retiring = true;
for (let i = 0; i < 400; i++) outgoing.decay(1);
assert.equal(outgoing.deposits.length, 0, "an outgoing scene drains without more arrivals");

const water = new WaterPool();
water.resize(100, 100);
for (let i = 0; i < 100; i++) water.land(50, 100);
water.flow(0, { x:0, y:1 });
const initial = water.volume;
water.evaporate(120);
water.flow(0, { x:0, y:1 });
assert(Math.abs(water.volume - initial * 0.5) < 1e-9);
const film = Object.assign(Object.create(PollenFilm.prototype), { time:0, coverage:new Float32Array([0, 1]) });
film.advance(1000000);
assert(film.coverage[0] > 0 && film.coverage[0] < 1);
assert(film.coverage[1] < 1 && film.coverage[1] > 0);
console.log("Stochastic convergence, outgoing decay, water evaporation and pollen renewal passed");
