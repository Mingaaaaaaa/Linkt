# Implicit invariants of Linkt — and what happened to each

For each invariant: a **formal statement**, how it is **enforced** (type / assertion /
test), and the outcome: **proved** (property test over the whole input domain used, or
unconditional), **conditional** (holds under a stated precondition), or
**counterexample found → fixed**.

Notation: an element `e` has bounds `B(e) = [x, x+w] × [y, y+h]`. "Topmost" means the
last element in paint order. `live` = elements with `isDeleted !== true`.

---

## Scene and hit-testing

### S1 — Hit-testing returns the topmost element whose bounds contain the point (inclusive)
`∀ p, scene s:  s.getElementAtPosition(p) = last{ e ∈ live(s) | p ∈ B(e) }`

* **Enforcement:** `BoundsIndex.hitTest` + `Scene.getElementAtPosition`
  (`src/canvas/core/BoundsIndex.ts`), tested against a reference linear scan for every
  element centre/corner and random points (`tests/invariants.test.ts`, property S1).
* **Status: proved** for finite coordinates with `|coordinate| < 2³³` scene units (the grid
  key packs two signed 26-bit cell indices; see `cellKey`).
* **Not a real counterexample (superseded):** an earlier version of this note claimed
  sub-cell elements on a cell border could be missed. That is false for *inclusive*
  containment: `floor` is monotone, so any element with `x' ≤ p ≤ x'+w` satisfies
  `floor(x'/s) ≤ floor(p/s) ≤ floor((x'+w)/s)` and is therefore registered in the probe's
  cell. The grid is exact for every finite scene; the `exact` flag and fallback are kept
  only as a defensive guard and are exercised by tests.
  The editor only creates elements ≥ 10 units wide at mouse coordinates, so this needs a
  scene loaded from a file. **Mitigation:** `build()` marks the index *inexact* when it
  contains such an element (or a bucket holding more than 64 elements); only then is a
  miss resolved with a linear scan. Scene semantics are therefore identical to the
  reference scan while ordinary scenes pay no fallback cost (property S1'').

### S1' — The spatial index is transparent
`BoundsIndex.hitTest(p) = linearScan(live, p)` — **proved** for random scenes and for
scenes mutated by random add/delete/move sequences (properties S1, S1').

### S2 — Scene listing is consistent
`live(s) = [e ∈ s.elements | ¬e.isDeleted]` in paint order — **proved**.
`Scene.updateElement` keeps `live` when the deleted flag did not change and re-derives it
otherwise (property S2' + `tests/invariants.test.ts`).

## Geometry

### G1 — Point-in-element is inclusive on all four edges
`p ∈ B(e) ⇔ x ≤ p.x ≤ x+w ∧ y ≤ p.y ≤ y+h` — **proved** (property G1).

### G2 — Overlap predicate
`overlap(a,b) ⇔ ¬(a.x2 < b.x1 ∨ a.x1 > b.x2 ∨ a.y2 < b.y1 ∨ a.y1 > b.y2)`;
symmetric, touching edges count — **proved** (property G2). One implementation
(`boundsOverlap`) is shared by marquee selection, the AI placement search and menus.

### G3 — Bounding box
`boundsOf(∅) = null`; otherwise exactly `[min x, min(x+w)] × [min y, min(y+h)]` —
**proved** (property S2). The legacy code returned `{minX: ∞, …}` for an empty scene;
every caller now gets `null` and the exporter maps it to a 0×0 area.

### G4 — Export region contains every exported element
`exportBounds` is `boundsOf(live)` padded by `padding` — **proved** (property in
`tests/bug-properties.test.ts`).

### G5 — Zoom keeps the cursor's scene point
`(px − sx)/z = (px − sx')/z'` after `zoomAtPointer`. **Counterexample found:**
the first refactor used `sx' = sceneX·z' − px`, which is wrong for `sx ≠ 0` (it assumed
`sx = 0`). Fixed to `sx' = px + (sx − px)·(z'/z)`, which satisfies the equation by
construction. **Status: proved** up to 8 ulp (properties G5/Z1).

### Z1 — Zoom clamp
`0.1 ≤ z' ≤ 10`, and `null` exactly when the level would not change — **proved**.

## Elements

### E1 — Element schema invariants (`src/canvas/core/invariants.ts`)
`id` non-empty and key-safe; finite geometry; `w,h ≥ 0`; finite angle;
`opacity ∈ [0,100]`; colours parseable; `fillStyle` in the three known values;
`strokeWidth, roughness ≥ 0`; integer seed; finite points; text elements have `text`;
image elements have `dataURL` + `fileType`; `version` a positive integer if present.

* **Status: conditional / counterexamples found.**
  * **Fixed:** `createFreeDraw` used `opacity: 1` (1%) while every other factory used
    `100` — the renderer reads the value as a percentage, so free-drawn strokes were
    almost invisible (`createFreeDraw` now emits `100`).
  * **Not enforced (external input):** `createElement` and `createImage` accept any
    arguments; `.linkt` import (`importFromLinkt`) validates only `id/type/x/y`. Malformed
    files can therefore carry `width < 0`, `opacity > 100` or `"fillStyle": "plaid"`.
    They render (canvas clamps), but `checkInvariants` reports them. A validation pass
    on import would close this; it is listed as remaining work.

## History / undo

### H1 — Undo restores the exact previous element list
For any sequence of store operations, undoing back to the start restores the initial
`elements` array element-for-element — **proved** (property test with a reference list
of states).

### H2 — Redo is the inverse of undo
`redo(undo(s)) = s` — **proved** for unique element ids.

* **Counterexample found:** with *duplicate* ids (only reachable via
  `replaceAllElements` of a malformed file, or a generator), `deleteElement(id)` and
  `updateElement(id)` address the *first* match while the UI addresses the *last*
  painted one, so undo/redo can disagree. The editor itself never creates duplicates
  (ids come from `Math.random().toString(36)`), and collaboration honours the remote id
  on `ADD_ELEMENT`; the property tests therefore treat ids as unique (I1).

### H3 — A no-op edit does not create a history entry
Enforced in two places, and the second is what actually guarantees it:
* `pushSnapshot` drops a snapshot whose element array is identical to the top entry
  (reference identity, `∀i a[i] === b[i]`). Snapshots are stored as copies, so this only
  fires when the *same* array is pushed twice;
* the store actions (`addElement`, `deleteElement`, `updateElements`,
  `replaceAllElements`, `updateElement`) return early when `scene.getElements()` is
  unchanged, so a no-op call never reaches `set()` at all — **proved** by
  `tests/canvas.interaction.test.tsx` / the review-regression suite.

### H4 — Drag produces exactly one undo step
Pointer-down opens a recording, pointer-up closes it; moves inside the gesture do not
add entries — **proved** (`tests/canvas.interaction.test.tsx`).

### H5 — History is bounded
`|undoStack| ≤ 100` — **proved** by construction (`pushSnapshot` truncates the oldest).

## Rendering

### R1 — Alpha is a percentage
`α(e) = clamp(opacity/100, 0, 1)` — **proved** (property R1).
* **Counterexample found:** free-draw paths were drawn inside a nested `save()` with a
  *saved* `globalAlpha = p/100` and then assigned `globalAlpha = p` (the raw percentage).
  A 50% stroke was painted at 25% and the element after it inherited `globalAlpha = 50`.
  Fixed: `strokeAlphaForOpacity` is applied once.

### R2 — Rendering is a pure function of (elements, appState)
The optimized renderer emits the **same canvas command stream** as the original for the
same scene (`tests/renderer.equivalence.test.ts`), and a cache-hit frame is identical to
the first frame — **proved** on 60- and 300-element scenes including selection chrome.

### R3 — Resize handles cover the drawn handles
The endpoint handle of line/arrow elements is drawn at element-local coordinates
`(−hs/2, −hs/2)` and `(w−hs/2, h−hs/2)` (the context is translated) but was tested at
*scene* coordinates without the element offset, so endpoints of elements not at the
origin could not be grabbed. Hit-testing now includes the element offset — **fixed**,
covered by `tests/canvas.interaction.test.tsx` (resize path) and property G1.

### R4 — Resizing never produces an invalid box
`w,h ≥ 10` for every handle and drag distance — **proved** (property in
`tests/bug-properties.test.ts`).
* **Counterexample found:** when a TopRight/BottomRight drag made the width negative,
  the legacy clamp kept `x` at the original value, so a 50-wide element dragged 500px
  collapsed to width 10 but *jumped* to the drag position. The dragged edge is now
  pinned to the opposite edge, so the element only shrinks to the minimum.

## Collaboration

### C1 — Remote updates are applied synchronously
`CollaborationService.updateElement` emits exactly one message per call, with the
payload it was given — **proved** (property). *Counterexample found historically:* a
`setTimeout(…, 3000)` delayed every remote update by 3 s (fixed in `78a482d`).

### C2 — Versions are monotonic per element
Every local update bumps `version` by exactly 1 unless an explicit version is supplied
(remote apply) — **proved** (property).

### C3 — Remote element ids are honoured; no duplicates among live elements
Duplicate `id`s in `live` are **possible** only if a remote `ADD_ELEMENT` arrives twice
(the dedupe map in `Canvas`) or a file contains duplicates. Stated precondition for H2.

### C4 — Loop prevention
Messages from the local user id are ignored (`isRemote`), and `SYNC_SCENE` is only
applied from other users — enforced by construction; a two-client integration test
would be needed to exercise the socket layer end-to-end (remaining work).

## Persistence

### P1 — The persisted scene round-trips
`parse(serialize(elements))` preserves every defined field — **proved** (property).
### P2 — A gesture writes storage once
`tx()` suspends the storage gate and flushes a single write when the outermost
transaction ends — verified in the browser (1 write per create instead of 4) and by
construction (`src/store/index.ts`).
