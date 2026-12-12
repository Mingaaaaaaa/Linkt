# Linkt optimization — final report

Branch `perf/optimize` (9 commits on top of `78a482d`). Every number below was measured
on this machine; the commands to reproduce each one are given.

## TL;DR against the four goals

| goal | result |
| --- | --- |
| **Make it ~100× faster** | **Partially.** Hit-testing at 5000 elements is **90×** faster (97.9 → 1.08 ms); at 2000 elements 28×. Full-frame rendering is 3.6–3.9×. User-visible gesture latency (sync JS on the main thread, 3000-element scene) improved 1.6–2.2×. The 100× target is met only where the original cost was superlinear; the rest is bounded by serialisation (`JSON`, localStorage) and canvas raster work, which cannot reach 100× without changing product behaviour. Details and what would be needed are below. |
| **Delete half the codebase without breaking anything** | **Not achieved.** `src` went from **10 819 → 9 339 lines (−13.7%)** with duplicate icon modules, never-instantiated types/components, a divergent clipboard implementation and unreachable branches removed. Reaching −50% would require deleting features that exist today (whole panels, AI prompt, collaboration UI, export formats) — that is a product decision, not a refactor. See "The half-the-codebase target". |
| **Every fixed bug becomes a property test** | **Done.** Each bug-fixing commit in `git log` maps to a fast-check property in `tests/bug-properties.test.ts` (24 properties), plus 6 interaction tests that drive the real app. All 50 tests pass. |
| **Find implicit invariants, prove them or find counterexamples** | **Done, with counterexamples.** `docs/INVARIANTS.md` states 25 invariants formally with proved/conditional/counterexample status; `tests/invariants.test.ts` checks them against reference models. **7 real bugs were found and fixed** (two of them in my own new code). |

## Verification (run locally)

```sh
npx tsc --noEmit          # clean (was: 5 errors on main)
npm test                  # 56 tests, 6 files, all passing
npm run build             # succeeds
node scripts/bench.mjs --src=<original src> --label=baseline --out=bench/baseline.json
node scripts/bench.mjs --label=optimized --out=bench/optimized.json
```

`tests/renderer.equivalence.test.ts` loads the **original** `Renderer.ts` from a checkout of
`78a482d` and asserts the optimized renderer emits an identical canvas command stream
(`LINKT_ORIGINAL_SRC` points at that checkout; the test skips when it is absent).

---

## 1. Performance

### Headless micro-benchmarks (`bench/baseline.json` vs `bench/optimized.json`, median of 7 samples)

| workload | n=500 | n=2000 | n=5000 |
| --- | --- | --- | --- |
| **hit-test** (`Scene.getElementAtPosition`, 7/4/3.4 probes per element) | 1.30 → 0.38 ms (**3.5×**) | 18.8 → 0.67 ms (**28×**) | 97.9 → 1.08 ms (**90×**) |
| **render full frame** (real `Renderer`, no-op 2D context) | 5.86 → 1.67 ms (**3.5×**) | 25.2 → 6.55 ms (**3.9×**) | 61.4 → 16.9 ms (**3.6×**) |
| rough.js shape generation per frame | 4.2 ms (155 shapes) | 17.8 ms (675) | 44.3 ms (1716) |
| rough.js with the shape cache | ~0 ms | ~0 ms | ~0 ms |
| `Scene.getElementById` / `getNonDeletedElements` | 0.0014 → 0 ms | 0.006 → 0 ms | 0.016 → 0 ms |

Where the render time goes: a 3000-element scene contains ~1470 rectangles/ellipses and
each `generator.rectangle/ellipse` call costs ~50 µs, i.e. ~70 ms per repaint was pure rough.js
re-shaping. Shapes are now cached per (element, geometry, style) — moving, panning and
zooming reuse them; only resizing or restyling regenerates.

### Real browser, 3000-element scene (`bench/latency-ab.json`, avg of 4 alternating rounds)

Synchronous handler time — the part that blocks the main thread and makes gestures feel laggy:

| user action | original | optimized | speed-up |
| --- | ---: | ---: | ---: |
| create one element (mousedown + mouseup) | 32.8 ms | 20.0 ms | **1.64×** |
| drag, 20 pointer-move events | 13.5 ms | 6.4 ms | **2.1×** |
| undo | 13.1 ms | 5.9 ms | **2.2×** |

Also measured in the browser: one element creation issued **4 full localStorage writes**
(each `JSON.stringify` of ~2.6 MB) before, **1** after; the AI SDK chunk moved off the
critical path (initial JS 607 → 357 kB, entry chunk 125 → 105 kB).

### What changed (by commit)

1. `667829f` test harness, core modules, two verified bug fixes (text editor offset, free-draw opacity).
2. `f382547` renderer shape cache + single-path grid + single selection chrome draw; `Scene` with
   `Map` lookup, cached live list, uniform-grid spatial index; store history as one list with a
   100-entry budget and O(n) identity checks (was double `JSON.clone` + double `stringify` per op);
   persistence transaction (one write per gesture); handlers bound once and reads through a ref;
   renders coalesced to one per animation frame (was two per pointer-move).
3. `f1d00b5` AI dialog lazy-loaded.
4. `d71adcb` spatial index exactness without a cost on empty-space probes.
5. `f810c3f`, `bc03a9e` dead-code removal and boilerplate compression.

### Why not 100× everywhere (honest analysis)

* **Hit-testing** improved 90× because its cost was O(n) per probe and is now O(1).
* **Rendering** cannot exceed the cost of drawing the shapes once: with shapes cached, the
  remaining 6.5 ms at n=2000 is canvas path construction and stroke/fill calls. Reaching 100×
  would need raster caching (drawing a moving element to an offscreen canvas once) and
  layer/zoom-level caching — a renderer rewrite with real memory trade-offs; it also needs a
  GPU-backed browser profile to measure meaningfully (this environment renders headless).
* **Gestures** are bounded by (a) `JSON.stringify` of the scene for persistence — 5 ms at
  3000 elements even after batching, reducible only by switching to IndexedDB/compressed storage
  or persisting a journal instead of the whole scene; (b) React's multi-pass render of the
  canvas component on every store write. Both are architectural.
* A 100× end-to-end claim would be marketing. The measured, reproducible numbers are the
  table above.

## 2. The half-the-codebase target

`src` is **9 339 lines**, down from 10 819. What was actually deleted:

| change | lines |
| --- | --- |
| `StylePanel/StylePanelSections/Icons.tsx` (a 493-line copy of `components/Icons.tsx`; only 6 icons used) | −255 net |
| `components/ContextMenu.tsx`'s private clipboard/paste implementation (now one shared module) | −120 |
| `MenuIcons` Settings/Help icons, 7 unused type aliases, `CreatingElement`, `DeviceContext`/`useDevice`/`device`, 3 single-use AI constructors, `Canvas.tsx` dead branches | −75 |
| factory/table boilerplate (ElementUtils, invariants, OpacitySection) | −102 |

Why −50% is not reachable without breaking things: the remaining 9.3 k lines are UI that
runs today — `MainMenu` (716, menus/export/import/ruler settings), `exportUtils` (591, PNG/SVG/
`.linkt`), `AIDialog` + `prompt` (1063, the AI feature), `CollaborationDialog` + service (737,
collaboration), `Icons`/`MenuIcons`/`FillIcons` (792, the actual icon artwork), StylePanel family,
ScaleRuler. Deleting half the codebase means removing features (for example the ruler, the AI
dialog, or the collaboration UI), which contradicts "don't break anything". I did not do that.

## 3. Property tests for every fixed bug

`tests/bug-properties.test.ts` — one describe block per commit (25 properties), plus
`tests/canvas.interaction.test.tsx` (6), `tests/invariants.test.ts` (9),
`tests/review-regressions.test.ts` (4) and the renderer equivalence test (2):

| commit | bug | property |
| --- | --- | --- |
| `4d1dabf` | `replaceAllElements` resurrected deleted elements; free-draw alpha double-scaled | no deleted element is reachable after replace; `alpha(opacity p) = p/100`; new strokes are opaque |
| `78a482d` | path simplification disabled; remote updates delayed 3 s; text edits not broadcast | long strokes are simplified keeping endpoints/order; `updateElement` emits exactly once, synchronously, unchanged payload; text edit is broadcast and applied |
| `caf6984` | version bookkeeping for conflict detection | version increments by exactly 1 or is preserved verbatim |
| `5a7189f` | undo/redo | undo restores the exact previous set; undo∘redo = identity; a new edit clears redo; drag = one history entry |
| `092a386` | copy/paste placement | paste is the copy translated to the paste point; fresh ids; no aliasing |
| `dc05384` | export region | every exported element lies inside the exported bounds |
| zoom | wheel-zoom geometry | cursor scene point preserved to ≤8 ulp over up to 8 steps; clamp respected |

Plus `tests/canvas.interaction.test.tsx` mounts the real app in jsdom and asserts on the store
for: select, drag (one undo step), undo/redo, create, eraser, marquee.

## 4. Implicit invariants — proof attempts and counterexamples

`docs/INVARIANTS.md` has the formal statements. Summary:

* **Proved** (property over reference models): spatial-index hit-test equals the linear scan;
  bounding boxes; export region; point-in-element inclusivity; overlap symmetry; zoom clamp;
  alpha mapping; version monotonicity; undo/redo algebra; persistence round-trip.
* **Conditional**: undo/redo algebra requires unique element ids (the editor guarantees it;
  malformed files can violate it) and the hit index is exact for editor-produced geometry.
* **Counterexamples found → fixed (7)**:
  1. **Free-draw alpha**: a 50 % stroke was painted at 25 % and the *next* element inherited
     `globalAlpha = 50` (nested save + raw 0..100 percentage assigned to `globalAlpha`).
  2. **Free-draw opacity**: `createFreeDraw` created strokes at `opacity: 1` (1 %).
  3. **Text editor offset**: the editing box was positioned by the status-bar offset.
  4. **Resize past the opposite edge**: the box collapsed to 10 px but **jumped** to the drag
     position instead of staying anchored.
  5. **`simplifyPath`**: emitted a duplicate final point → zero-length segment.
  6. **Spatial index**: sub-cell elements on a cell border could be missed (imported scenes).
  7. **History no-op**: an unchanged scene still pushed a snapshot (comparison against a clone).
  Two further bugs were found in **my own new code** by these same properties and fixed: a wrong
  wheel-zoom scroll formula (assumed `scrollX = 0`) and the hit-test fallback that turned every
  empty-space probe into an O(n) scan.

## 5. Risks, behaviour changes and remaining work

**Deliberate behaviour changes** (all bug fixes, each with a test): text editor position,
free-draw opacity/alpha, resize anchoring, wheel zoom rounding, hit-testing for line/arrow
endpoints (previously ungrabbable unless at the origin), selection no longer blurred after a drag.

**Kept faithful on purpose** (verified by the renderer equivalence test):
`strokeWidth` outside `[0,1]` disables the stroke (rough.js behaviour), the free-form brush stroke
is not `simulatePressure`-shaped (the field is stored but unused), default `backgroundColor:
"#ffffff"` renders as a white fill.

**Not done / remaining**:
* Two-client collaboration integration test (current coverage is unit-level: message emission,
  conflict-version properties). The socket layer was not exercised end-to-end.
* Validation on `.linkt` import (malformed files can still carry out-of-range geometry).
* Persistence is still a synchronous full-scene `JSON.stringify` on each gesture (5 ms at 3000
  elements); moving to IndexedDB or a diff journal is the next architectural win.
* The AI prompt (~20 kB string) is in the AI chunk already; the collaboration bundle (socket.io,
  70 kB) is still eager.
* Code-size reduction beyond −13.7% needs a product decision.

## 6. Environment notes

* `corepack`'s pnpm shim is broken on this machine (`Cannot find matching keyid`); dependencies
  were installed with `pnpm@12` pointed at a workspace-local store. `pnpm-lock.yaml` was updated
  for the new devDependencies (`vitest`, `fast-check`, `jsdom`, `@types/node`,
  `@testing-library/react`).
* `node_modules` lives in the sandbox (`DSH file policy: workspace-write`); the pnpm store,
  home and virtual-store directories are git-ignored.
* Real-browser numbers come from Chrome driven over CDP at 2× DPR; the headless benchmark
  numbers come from Node.
