# Baseline measurements (pre-optimization)

Captured on the untouched `main` logic (commit `78a482d`) on 2026-12-12, macOS arm64,
Node 24.22.3. Everything here is reproducible:

```sh
npm run bench -- --sizes=500,2000,5000 --out=bench/baseline.json
```

The scene mix used by every benchmark (`scripts/workloads.mjs`, seed 3/7) mirrors the
application's own defaults: rectangles, ellipses, lines, arrows, multi-line text and
free-draw paths, with rough fills (hachure / cross-hatch), 0–2 roughness, seeds 0–1999.

## Headless micro-benchmarks (`bench/baseline.json`)

| workload | n=500 | n=2000 | n=5000 | where it runs in the app |
| --- | ---: | ---: | ---: | --- |
| hit-test (linear scan) | 2.07 ms / 2000 probes | 20.90 ms | 105.92 ms | every `mousedown`, `mousemove`, eraser stroke |
| hit-test (spatial index) | 0.37 ms | 0.62 ms | 1.25 ms | prototype of the fix |
| render full frame | 6.14 ms | 25.44 ms | 63.73 ms | every store change (`useEffect` → `render`) |
| roughen (regenerate all shapes) | 4.29 ms (155 shapes) | 18.07 ms (675) | 44.69 ms (1716) | every frame |
| roughen (cached shapes) | ~0 ms | ~0 ms | ~0 ms | after fix |
| history push (`JSON.parse(JSON.stringify)`) | 2.28 ms | 8.56 ms | 21.47 ms | every add / undo / redo |
| serialize `JSON.stringify` | 1.32 ms | 4.91 ms | 13.97 ms | localStorage persist on every store change |

Per-probe hit-test cost grows linearly: **1.0 µs (n=500) → 10 µs (n=2000) → 21 µs (n=5000)**.
The spatial index stays flat at **0.19 µs → 0.31 µs → 0.25 µs** (33×–85× faster).

## Real-browser measurements (Chrome, 2× DPR, 3000-element scene)

Loaded the built app at `http://127.0.0.1:8899` with a 3000-element scene in
`localStorage`, then dispatched real DOM events:

| user action | measured latency | cause |
| --- | ---: | --- |
| one element creation, click → painted frame | **58.7 ms** | `Scene.updateElement` maps the whole array + `JSON` history clone + full re-render |
| drag, 20 pointer-move events | **61.3 ms** | 2 × `set()` per move → 40 full re-renders (`useEffect` + `forceRender`) |
| 5 × undo | 66.5 ms | each undo does `JSON.parse(JSON.stringify)` of the scene + full re-render |
| single pointer-move event (no store write) | 0.008 ms | hit-test is fast at this size |
| median frame interval while idle | 6.9 ms | screen is not the bottleneck; **JS work is** |

The last row matters: idle rendering is GPU-cheap, but every *edit* costs 59–61 ms,
which is where the "feels slow" comes from. Fixing the hit-test alone would not change
this, so the optimization targets store churn and shape caching as well.

## rough.js shape generation (per shape)

| shape | cost |
| --- | ---: |
| rectangle (hachure fill, roughness 1) | 0.057 ms |
| ellipse | 0.038 ms |
| line | 0.0015 ms |

A 3000-element scene contains ~1470 rectangles/ellipses → **~70 ms is spent inside
`generator.rectangle`/`ellipse` alone on every repaint**, which is why caching shapes
per (element version, style) is the single largest rendering win.

## What was NOT a bottleneck

* `scene.getNonDeletedElements()` (0.015 ms at n=2000) — but callers allocated a new
  array per call, which inflated downstream scans.
* `scene.getElementById` — a linear `find`, 0.006 ms at n=2000.
* Serialization for `.linkt` export (6 ms at n=2000) — acceptable, untouched.
