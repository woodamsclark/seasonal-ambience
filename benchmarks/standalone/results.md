# Standalone material baseline

The simulation and Canvas renderer ran in the same realm. Obsidian uses an actual detached Canvas and animation-frame pacing; no installed plugin files are replaced. The Node matrix uses a mocked Canvas. Each strategy received the same sequence of inputs. Final state fingerprints and update totals matched across strategies within every fixture. Timed runs contained no per-grain instrumentation.

## Obsidian, 5,000-grain scenes

Median across three trials for each statistic, milliseconds per tick. The frame p95 includes numerical environment updates, fixed physics, rendering preparation, and Canvas calls. It excludes Obsidian's layout and display compositing. Journal writes count toward physics, and journal consumption counts toward preparation.

| Scene | Strategy | Environment mean | Physics mean | Preparation mean | Draw mean | Frame p95 | Updates / trial |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| fall | direct | 0.00 | 4.08 | 0.00 | 10.46 | 18.50 | 120000 |
| fall | comparison | 0.00 | 4.22 | 0.96 | 3.31 | 9.30 | 120000 |
| fall | journal | 0.00 | 4.14 | 0.59 | 3.22 | 9.20 | 120000 |
| sleep | direct | 0.00 | 0.00 | 0.00 | 10.60 | 12.50 | 0 |
| sleep | comparison | 0.00 | 0.01 | 0.05 | 0.18 | 0.20 | 0 |
| sleep | journal | 0.00 | 0.03 | 0.05 | 0.27 | 0.30 | 0 |
| scroll | direct | 0.25 | 1.45 | 0.00 | 8.87 | 11.80 | 49477 |
| scroll | comparison | 0.25 | 1.44 | 0.98 | 3.04 | 7.60 | 49477 |
| scroll | journal | 0.26 | 1.51 | 0.95 | 3.05 | 7.80 | 49477 |
| rapid | direct | 0.18 | 1.63 | 0.00 | 9.94 | 14.00 | 46053 |
| rapid | comparison | 0.15 | 1.69 | 0.95 | 3.09 | 7.20 | 46053 |
| rapid | journal | 0.13 | 1.70 | 0.95 | 3.12 | 8.10 | 46053 |

A separate synthetic DOM fixture read 48 real rectangles inside Obsidian. Median geometry collection was 0.10 ms, p95 0.40 ms. It does not measure real note discovery or every Obsidian layout.

## Moving ledge query options

The candidate sets matched. Tests queried the same prebuilt grid and static boundary buckets in randomized-by-alternation order. The bucket timings omit the ongoing maintenance cost of keeping an index current, so the flat scan remains the default. Build numbers describe a one-time complete index from this fixture.

| Grains | Boundary candidates | Flat scan median ms | Bucket query median ms | Build once ms |
| --- | ---: | ---: | ---: | ---: |
| 500 | 500 | 0.10 | 0.00 | 2.00 |
| 5000 | 821 | 0.10 | 0.00 | 0.80 |
| 10000 | 438 | 0.10 | 0.00 | 1.00 |

A same-realm Node replay also maintained boundary buckets on every occupancy write. Each path processed equivalent work and ended in the same state. These medians include upkeep and query work.

| Scene | Boundary approach | Physics mean ms | Environment mean ms |
| --- | ---: | ---: | ---: |
| fall | Flat scan | 3.42 | 0.00 |
| fall | Maintained index | 4.77 | 0.00 |
| scroll | Flat scan | 4.18 | 0.61 |
| scroll | Maintained index | 4.73 | 0.68 |

## Budgeted scheduling in Obsidian

Each trial has 90 ticks, a 1.2 ms grain clock and 900 grain work units per tick. Maximum observed update delay and the age of outstanding work are in ticks. The wake observation is at tick boundaries and reports waiting rather than crediting deferred work as throughput.

| Scene | Trial | Total grain updates | Physics p95 ms | Max eligible backlog | Max update delay | Oldest outstanding |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| fall | 1 | 25896 | 1.40 | 4872 | 38 | 39 |
| lift | 1 | 28315 | 1.30 | 4100 | 6 | 0 |
| fall | 2 | 18936 | 1.40 | 4888 | 34 | 34 |
| lift | 2 | 27443 | 1.30 | 4152 | 8 | 0 |

## Node workload matrix and correctness

162 trials covered 100, 500, 1,000, 3,000, 5,000, and 10,000 particles. Scenes included sleeping, accumulation, unsupported fall, dense impact, bidirectional scrolling, moving ledge, sustained tilt, rapid tilt and sparse activity. The files include mean, median, p95, p99, throughput and heap deltas. Ordinary workload samples use a short timing window. The longer one-shot settling results below exclude live inputs after setup.

| Count | Scene | Ticks to rest | Grain updates |
| --- | ---: | ---: | ---: |
| 5000 | fall | 65 | 325000 |
| 5000 | impact | 6 | 17901 |
| 10000 | fall | 65 | 650000 |
| 10000 | impact | 10 | 55402 |

The matrix recorded 570 process-wide garbage-collection events, including fixture creation and rendering. In a separate dense Node run, V8 sampled 24020 allocation records (201.7 MiB sampled across 28 ticks). The CPU and allocation profilers increased the mean from 3.15 to 4.44 ms for the same 140000 updates. The raw CPU profile summary groups explicitly named methods and leaves inline integration/collision together. It is diagnostic rather than an exact cost breakdown.

The rebuilt adapter passed a live smoke test in Obsidian for rain, leaves, snow, summer. The test created temporary scenes and stopped their animations after exercising them. The repository regression suite also passed.
