# Standalone simulation and presentation

The generated Obsidian plugin remains a single `main.js` release asset. Build it and the standalone entry points from the same sources.

```sh
node scripts/build.cjs
node scripts/build.cjs --check
node tests/run.cjs
```

| Component | Responsibility |
| --- | --- |
| `src/obsidian-adapter.js`, `src/obsidian-surfaces.js` | Host lifecycle, geometry, input, airborne effects, and frame coordination |
| `src/environment-state.js` | Numeric viewport, gravity, wind, solid occupancy, and stable platform identities |
| `src/material-physics.js`, `src/material-simulation.js` | Snow, mulch, and intact leaf deposits, support, collisions, decay, fixed ticks and scheduling |
| `src/water-simulation.js` | Spring water, volume and gravity-driven redistribution |
| `src/weather-flight.js`, `src/ambient-motion.js` | Numerical rain, snow and leaf flight; delayed pollen motion |
| `src/material-renderer.js`, `src/water-renderer.js` | Canvas paths, material shading, shadows, and renderer-owned caches |
| `src/legacy-presentation.js` | Plugin-only compatibility for the previous grouped solver and reference tests |

```js
const {MaterialEnvironment, MaterialSimulation} = require("./engine/simulation.cjs");
const {MaterialRenderer} = require("./engine/renderer.cjs");

const engine = new MaterialSimulation({mode:"snow", changeCapacity:32768});
engine.setEnvironment(new MaterialEnvironment({
    width:480, height:360,
    gravity:{x:0, y:1},
    platforms:[{id:2, left:45, base:160, width:210, height:1, ledgeOnly:true}]
}));
engine.spawn(60, 35, {kind:"snow"});
engine.step();                           // One 1/60 s tick
engine.advance(1/30);                    // Two ticks, independent of drawing
const state = engine.getWorldState();    // Borrowed read-only view
const saved = engine.saveWorldState();   // Independent JSON-safe drawing state

// Given a Canvas 2D context, draw either state without advancing the engine.
const renderer = new MaterialRenderer({strategy:"journal"});
renderer.draw(context, state);
renderer.draw(context, saved);
```

The view reuses the current occupancy arrays. Treat its arrays, maps, and records as read-only while borrowed on the same thread. A resize replaces the dense arrays. Saved views copy them; they can cross a worker boundary or be decoded for replay. Grain color is fixed at creation and current settled grain drawing snaps to the 3 px cells. Leaf position, angle, opacity, and flattening are compared independently by the renderer.

The default plugin renderer uses world-state comparison. The alternative `journal` strategy accepts a bounded, neutral occupancy-write log and falls back to comparison on resize or overflow. `direct` builds drawing paths from completed state each time. All rendering tile and shadow decisions are made on the renderer side. Spring water exposes its physical surface polygons to a separate renderer. The host still owns emission timing, scroll sampling, and summer scene lifecycle. Snow and leaf flight/landing run through the material simulation; rain trajectories and pollen drift use standalone numeric functions. `engine/ambient.cjs` exposes the pollen model.

An uncapped material tick processes its entire starting awake set once. Fresh wakes join the next cohort. A budgeted tick preserves unfinished eligible work and reports the number updated and still eligible in `lastStep`. The Obsidian adapter gives each material tick 3 ms after collecting and applying environment and airborne changes. Grain updates have no fixed count limit. When intact leaves have work, the solver reserves a portion of the same deadline for them. The clock is checked between updates, so an in-flight operation can finish just past the deadline. Catch-up is capped at eight fixed ticks. Moving ledges scan the affected flat occupancy rectangle for physical boundary grains; the renderer's tile cache never participates.

## Benchmarks

```sh
node benchmarks/standalone/run.cjs
node benchmarks/standalone/run.cjs --physics
node benchmarks/standalone/run.cjs --physics --budget
node benchmarks/standalone/profile.cjs
node benchmarks/standalone/boundary.cjs
node benchmarks/standalone/run.cjs --bundle /tmp/seasonal-standalone-native.js
```

The native bundle evaluates to a benchmark function accepting `counts`, `scenes`, `modes`, `repeats`, `frames`, `real:true` for Canvas, and `pace:true` to use animation frames. See the [benchmark report](../benchmarks/standalone/results.md). Historical scalar experiments use the pre-refactor RC via `SEASONAL_SOURCE`, including source hook names specific to that version.
