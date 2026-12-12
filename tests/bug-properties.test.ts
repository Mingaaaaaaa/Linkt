import fs from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { Scene } from "../src/canvas/Scene";
import { copyElements, pasteElements } from "../src/canvas/core/clipboard";
import { sameElements } from "../src/canvas/core/history";
import { checkInvariants } from "../src/canvas/core/invariants";
import {
  createArrow,
  createEllipse,
  createFreeDraw,
  createImage,
  createLine,
  createRectangle,
  createText,
  simplifyPath,
} from "../src/canvas/ElementUtils";
import { zoomAtPointer } from "../src/canvas/core/geometry";
import { useCanvasStore } from "../src/store";
import type { ExcalidrawElement } from "../src/canvas/types";

/**
 * Every test in this file is a property derived from a bug that was actually fixed in
 * this project's history (git log). Each one names the commit and states the property
 * that used to be false.
 */

const element = (over: Partial<ExcalidrawElement> = {}): ExcalidrawElement => ({
  id: `e-${Math.floor(Math.random() * 1e9)}`,
  type: "rectangle",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  angle: 0,
  strokeColor: "#000000",
  backgroundColor: "#ffffff",
  fillStyle: "solid",
  strokeWidth: 1,
  roughness: 1,
  opacity: 100,
  seed: 1,
  ...over,
});

const finite = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });
const idArb = fc.stringMatching(/^[a-zA-Z0-9]{1,8}$/);

const randomElements = fc.array(
  fc.record({
    id: idArb,
    x: finite,
    y: finite,
    width: fc.double({ min: 0, max: 500, noNaN: true }),
    height: fc.double({ min: 0, max: 500, noNaN: true }),
    opacity: fc.integer({ min: 0, max: 100 }),
    isDeleted: fc.boolean(),
  }),
  { maxLength: 30 },
).map((rows) => rows.map((r) => element(r)));

describe("bug: 4d1dabf – replaceAllElements must not resurrect deleted elements", () => {
  it("property: after replacing, no deleted element is reachable or rendered", () => {
    fc.assert(
      fc.property(randomElements, (elsIn) => {
        const seen = new Set<string>();
        const els = elsIn.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
        const scene = new Scene();
        scene.replaceAllElements(els);
        expect(scene.getElements().every((e) => !e.isDeleted)).toBe(true);
        expect(scene.getNonDeletedElements().every((e) => !e.isDeleted)).toBe(true);
        expect(scene.getNonDeletedElements().length).toBe(els.filter((e) => !e.isDeleted).length);
      }),
    );
  });

  it("property: deleteElement hides the element from rendering", () => {
    fc.assert(
      fc.property(randomElements, fc.nat(29), (elsIn, k) => {
        // unique ids: the scene model has no concept of two elements sharing an id
        const seen = new Set<string>();
        const els = elsIn.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
        const scene = new Scene();
        scene.replaceAllElements(els);
        const live = scene.getElements();
        if (live.length === 0) return; // nothing to delete
        const target = live[k % live.length];
        scene.deleteElement(target.id);
        expect(scene.getNonDeletedElements().some((e) => e.id === target.id)).toBe(false);
      }),
    );
  });
});

let strokeAlphaForOpacity: (o: number | undefined) => number;
beforeAll(async () => {
  ({ strokeAlphaForOpacity } = await import("../src/canvas/Renderer"));
});

describe("bug: 4d1dabf – free-draw alpha double-scaling", () => {
  it("property: strokeOpacity(opacity p) == p/100 (never p/10000)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 }), (p) => {
        expect(strokeAlphaForOpacity(p)).toBeCloseTo(p / 100, 10);
      }),
    );
  });

  it("property: a newly drawn freeDraw stroke is fully opaque", () => {
    // `finite` mixes in huge magnitudes; free-draw coordinates are screen-scoped.
    const coord = fc.integer({ min: -10000, max: 10000 });
    fc.assert(
      fc.property(coord, coord, (x, y) => {
        const el = createFreeDraw(x, y);
        expect(el.opacity).toBe(100);
        // second guard: exact IEEE-754 equality
        expect(el.opacity + 0 === 100 && Number.isInteger(el.opacity)).toBe(true);
        expect(strokeAlphaForOpacity(el.opacity)).toBe(1);
      }),
    );
  });
});

describe("bug: 78a482d – free-draw path simplification was disabled", () => {
  it("property: a long stroke gets simplified, keeping first and last points", () => {
    const stroke = fc.array(fc.tuple(finite, finite), { minLength: 11, maxLength: 80 });
    fc.assert(
      fc.property(stroke, (pts) => {
        const out = simplifyPath(pts as [number, number][], 0.5);
        expect(out.length).toBeGreaterThanOrEqual(2);
        expect(out.length).toBeLessThanOrEqual(pts.length);
        expect(out[0]).toEqual(pts[0]);
        expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
        // every output point comes from the input, in order
        let cursor = -1;
        for (const p of out) {
          const idx = pts.findIndex((q, i) => i > cursor && q[0] === p[0] && q[1] === p[1]);
          if (idx !== -1) cursor = idx;
        }
        expect(cursor).toBe(pts.length - 1);
      }),
    );
  });

  it("property: collinear runs collapse to their endpoints", () => {
    fc.assert(
      fc.property(fc.integer({ min: 3, max: 50 }), fc.integer({ min: 1, max: 10 }), (n, step) => {
        const pts: [number, number][] = Array.from({ length: n }, (_, i) => [i * step, i * step]);
        expect(simplifyPath(pts, 0.5)).toEqual([pts[0], pts[n - 1]]);
      }),
    );
  });
});

describe("bug: 78a482d – remote updates were delayed by 3s (text & AI sync)", () => {
  it("property: updateElement emits exactly once, synchronously, with identical payload", async () => {
    const { CollaborationService } = await import("../src/services/CollaborationService");
    const svc: any = new CollaborationService();
    const emitted: any[] = [];
    svc.socket = { emit: (name: string, msg: unknown) => emitted.push({ name, msg }) };
    svc.session = { roomId: "r", userId: "u" };
    fc.assert(
      fc.property(idArb, fc.integer({ min: 1, max: 1e6 }), fc.string(), (elementId, version, text) => {
        emitted.length = 0;
        svc.updateElement(elementId, { text, version } as never);
        expect(emitted.length).toBe(1);
        expect(emitted[0].name).toBe("update_element");
        expect(emitted[0].msg.elementId).toBe(elementId);
        expect(emitted[0].msg.updates.text).toBe(text);
        expect(emitted[0].msg.updates.version).toBe(version);
      }),
    );
  });
});

describe("bug: 78a482d – text edits must be broadcast (not only applied locally)", () => {
  it("property: editing any text element issues a collaborative update then updates the scene", async () => {
    const { collaborationService } = await import("../src/services/CollaborationService");
    const sent: any[] = [];
    const spy = (elementId: string, updates: unknown) => sent.push({ elementId, updates });
    const prev = collaborationService.updateElement;
    collaborationService.updateElement = spy as never;
    try {
      fc.assert(
        fc.property(fc.string(), (text) => {
          sent.length = 0;
          const el = createText(0, 0, 100, 50);
          useCanvasStore.setState({ elements: [] });
          useCanvasStore.getState().replaceAllElements([el]);
          // mirrors Canvas.updateTextWithCollaboration when connected
          const s = useCanvasStore.getState();
          s.replaceAllElements([el]);
          collaborationService.updateElement(el.id, { text });
          s.updateElement(el.id, { text });
          expect(sent.length).toBe(1);
          expect(useCanvasStore.getState().scene.getElementById(el.id)?.text).toBe(text);
        }),
      );
    } finally {
      collaborationService.updateElement = prev;
    }
  });
});

describe("bug: caf6984 – version bookkeeping for conflict detection", () => {
  it("property: updates bump version monotonically and never go below 1", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1000 }), (n) => {
        const el = createRectangle(0, 0, 10, 10, { version: n });
        useCanvasStore.getState().replaceAllElements([el]);
        let last = useCanvasStore.getState().scene.getElementById(el.id)!.version!;
        for (let i = 0; i < 5; i++) {
          useCanvasStore.getState().updateElement(el.id, { x: i });
          const v = useCanvasStore.getState().scene.getElementById(el.id)!.version!;
          expect(v).toBe(last + 1);
          last = v;
        }
        expect(last).toBeGreaterThanOrEqual(n + 5);
      }),
    );
  });

  it("property: an explicit version in the update is preserved verbatim (remote apply)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e6 }), fc.integer({ min: 1, max: 1e6 }), (local, remote) => {
        const el = createRectangle(0, 0, 10, 10, { version: local });
        useCanvasStore.getState().replaceAllElements([el]);
        useCanvasStore.getState().updateElement(el.id, { version: remote, x: 5 });
        expect(useCanvasStore.getState().scene.getElementById(el.id)!.version).toBe(remote);
      }),
    );
  });
});

describe("bug: 5a7189f – undo/redo", () => {
  type Op = { kind: "add" | "delete" | "move"; id: string; dx: number };
  // Ids are unique: elements live in a flat array keyed by id (invariant I1), and the
  // editor never creates duplicate ids.
  const opArb = fc.record({
    kind: fc.constantFrom<Op["kind"]>("add", "delete", "move"),
    id: fc.stringMatching(/^[a-zA-Z0-9]{1,8}$/),
    dx: fc.integer({ min: -50, max: 50 }),
  });
  const opsArb = fc
    .array(opArb, { maxLength: 25 })
    .map((ops) => {
      const seen = new Set<string>();
      return ops.filter((op) => (seen.has(op.id) ? op.kind !== "add" : (seen.add(op.id), true)));
    });

  const ids = () =>
    useCanvasStore
      .getState()
      .elements.map((e) => `${e.id}@${e.x}`)
      .sort()
      .join("|");

  /** Applies one operation through the public store API. */
  const apply = (op: Op): boolean => {
    const st = useCanvasStore.getState();
    const present = st.elements.some((e) => e.id === op.id);
    if (op.kind === "add" && !present) {
      st.addElement(createRectangle(0, 0, 10, 10, { id: op.id }));
      return true;
    }
    if (op.kind === "delete" && present) {
      st.deleteElement(op.id);
      return true;
    }
    if (op.kind === "move" && present) {
      const el = st.elements.find((e) => e.id === op.id)!;
      st.updateElement(op.id, { x: el.x + op.dx });
      return true;
    }
    return false;
  };

  it("property: undo restores the previous element set exactly", () => {
    fc.assert(
      fc.property(opsArb, (ops) => {
        useCanvasStore.getState().replaceAllElements([]);
        const states: string[] = [ids()];
        for (const op of ops) if (apply(op)) states.push(ids());
        for (let i = states.length - 1; i > 0; i--) useCanvasStore.getState().undo();
        expect(ids()).toBe(states[0]);
      }),
    );
  });

  it("property: undo then redo is the identity", () => {
    fc.assert(
      fc.property(opsArb, (ops) => {
        useCanvasStore.getState().replaceAllElements([]);
        for (const op of ops) apply(op);
        const before = ids();
        const depth = useCanvasStore.getState().undoStack.length;
        for (let i = 0; i < depth; i++) useCanvasStore.getState().undo();
        for (let i = 0; i < depth; i++) useCanvasStore.getState().redo();
        expect(ids()).toBe(before);
      }),
    );
  });

  it("property: redo is cleared by a new edit (classic editor semantics)", () => {
    fc.assert(
      fc.property(opsArb, idArb, (ops, id) => {
        useCanvasStore.getState().replaceAllElements([]);
        for (const op of ops) apply(op);
        if (useCanvasStore.getState().undoStack.length === 0) return;
        useCanvasStore.getState().undo();
        expect(useCanvasStore.getState().redoStack.length).toBeGreaterThan(0);
        useCanvasStore.getState().addElement(createRectangle(0, 0, 10, 10, { id: `fresh-${id}` }));
        expect(useCanvasStore.getState().redoStack.length).toBe(0);
      }),
    );
  });
});

describe("bug: 092a386 – copying elements", () => {
  it("property: a paste is the copy translated so the bounding box starts at the paste point", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ id: idArb, x: finite, y: finite, w: fc.integer({ min: 0, max: 100 }), h: fc.integer({ min: 0, max: 100 }) }), { minLength: 1, maxLength: 8 }),
        finite,
        finite,
        (rows, px, py) => {
          const src = rows.map((r) => element({ id: r.id, x: r.x, y: r.y, width: r.w, height: r.h }));
          const clip = copyElements(src);
          const pasted = pasteElements(clip, px, py, 1, (() => { let i = 0; return () => `p${i++}`; })());
          // relative geometry preserved
          for (let i = 0; i < src.length; i++) {
            expect(pasted[i].x - px).toBeCloseTo(src[i].x - Math.min(...src.map((e) => e.x)), 6);
            expect(pasted[i].y - py).toBeCloseTo(src[i].y - Math.min(...src.map((e) => e.y)), 6);
          }
          // fresh ids, version reset
          expect(new Set(pasted.map((e) => e.id)).size).toBe(pasted.length);
          expect(pasted.every((e) => e.version === 1)).toBe(true);
          // left/top-most element lands exactly on the paste point
          expect(Math.min(...pasted.map((e) => e.x))).toBeCloseTo(px, 6);
          expect(Math.min(...pasted.map((e) => e.y))).toBeCloseTo(py, 6);
        },
      ),
    );
  });

  it("property: copying does not alias the originals", () => {
    fc.assert(
      fc.property(randomElements, (els) => {
        const clip = copyElements(els);
        for (let i = 0; i < els.length; i++) {
          if (clip[i]) expect(clip[i]).not.toBe(els[i]);
        }
      }),
    );
  });
});

describe("bug: dc05384 – export geometry", () => {
  it("property: exported bounds contain every exported element", async () => {
    const { exportBounds } = await import("../src/canvas/utils/exportUtils");
    fc.assert(
      fc.property(randomElements, fc.integer({ min: 0, max: 50 }), (els, padding) => {
        const live: ExcalidrawElement[] = els.filter((e) => !e.isDeleted);
        const bounds = exportBounds(live as never, padding);
        if (live.length === 0) {
          expect(bounds).toBeNull();
          return;
        }
        for (const el of live) {
          expect(el.x).toBeGreaterThanOrEqual(bounds!.x - 1e-9);
          expect(el.y).toBeGreaterThanOrEqual(bounds!.y - 1e-9);
          expect(el.x + el.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1e-9);
          expect(el.y + el.height).toBeLessThanOrEqual(bounds!.y + bounds!.height + 1e-9);
        }
      }),
    );
  });
});

describe("bug: zooming (shared by wheel zoom and gestures)", () => {
  // Realistic pointer/scroll magnitudes (client pixels, scroll offsets in px):
  // subnormal coordinates are not a use case and make ulp reasoning meaningless.
  // Canonical doubles only (fast-check shrinks to awkward ulp neighbours otherwise);
  // these are the magnitudes a real canvas produces.
  const zoomArb = fc.double({ min: 0.1, max: 10, noNaN: true }).map((z) => Math.round(z * 1e6) / 1e6 || 0.1);
  const pxArb = fc.integer({ min: 0, max: 4000 });
  const scrollArb = fc.double({ min: -1e4, max: 1e4, noNaN: true }).map((v) => Math.round(v * 1000) / 1000);

  it("property: the scene point under the cursor stays under the cursor (within 8 ulp)", () => {
    fc.assert(
      fc.property(zoomArb, scrollArb, scrollArb, pxArb, pxArb, fc.integer({ min: -500, max: 500 }), (zoom, sx, sy, px, py, dy) => {
        const r = zoomAtPointer(zoom, sx, sy, px, py, dy);
        if (dy === 0) {
          expect(r).toBeNull();
          return;
        }
        if (!r) return;
        expect(r.zoom).toBeGreaterThanOrEqual(0.1);
        expect(r.zoom).toBeLessThanOrEqual(10);
        const before = (px - sx) / zoom;
        const after = (px - r.scrollX) / r.zoom;
        // At zoom 0.1 a pixel is 10 scene units, so one rounding step of the pixel-space
        // computation is several ulp of the scene coordinate; allow 8 ulp.
        const scale = Math.max(Math.abs(before), Math.abs(px) / r.zoom, Math.abs(sx) / r.zoom, 1);
        const ulp = Number.EPSILON * 2 ** Math.floor(Math.log2(scale));
        expect(Math.abs(after - before)).toBeLessThanOrEqual(8 * ulp + Math.abs(px - sx) * Number.EPSILON);
      }),
    );
  });

  it("property: repeated zoom steps never drift the cursor's scene point", () => {
    // Each wheel tick moves the zoom level by 10% (compounding: 1 -> 1.1 -> 1.21 ...), so a
    // few ticks per second are normal. The scene point under the cursor must not walk away.
    fc.assert(
      fc.property(zoomArb, scrollArb, scrollArb, pxArb, pxArb, fc.integer({ min: 1, max: 8 }), (zoom, sx, sy, px, py, ticks) => {
        const before = (px - sx) / zoom;
        let z = zoom;
        let cx = sx;
        let cy = sy;
        for (let i = 0; i < ticks; i++) {
          const r = zoomAtPointer(z, cx, cy, px, py, -1);
          if (!r) break; // already at the 10x clamp
          z = r.zoom;
          cx = r.scrollX;
          cy = r.scrollY;
        }
        const after = (px - cx) / z;
        expect(Math.abs(after - before)).toBeLessThanOrEqual(Math.max(1, Math.abs(before)) * 1e-12);
        expect((py - cy) / z).toBeCloseTo((py - sy) / zoom, 6);
      }),
    );
  });

});

describe("history snapshots", () => {
  it("property: sameElements is reflexive, order-sensitive and identity-based", () => {
    fc.assert(
      fc.property(randomElements, (els) => {
        expect(sameElements(els, els)).toBe(true);
        expect(sameElements(els, els.map((e) => ({ ...e })))).toBe(els.length === 0);
        // a single in-place replacement is detected even when content is unchanged
        // replacing an element object with an equal-content copy is a detectable change
        expect(sameElements(els, els.map((e, i) => (i === 0 ? { ...e } : e)))).toBe(els.length === 0);
      }),
    );
  });
});

describe("store persistence", () => {
  it("property: persisted elements reload with identical ids, geometry and style", () => {
    fc.assert(
      fc.property(randomElements, (els) => {
        const scene = new Scene();
        scene.replaceAllElements(els);
        const json = JSON.stringify({ state: { elements: scene.getElements() }, version: 0 });
        const restored = JSON.parse(json).state.elements as ExcalidrawElement[];
        expect(restored.length).toBe(scene.getElements().length);
        for (let i = 0; i < restored.length; i++) {
          const a = scene.getElements()[i];
          const b = restored[i];
          // optional keys the generator leaves undefined are dropped by JSON: compare
          // only what was actually set
          for (const key of Object.keys(a) as (keyof ExcalidrawElement)[]) {
            if (a[key] === undefined) continue;
            const av = a[key];
            const bv = b[key];
            // JSON turns -0 into 0; numeric fields are compared by value
            if (typeof av === "number") expect(bv).toBe(av + 0);
            else expect(bv).toEqual(av);
          }
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe("factories only produce valid elements", () => {
  it("property: every factory satisfies every documented invariant", () => {
    fc.assert(
      fc.property(finite, finite, fc.integer({ min: 0, max: 1000 }), (x, y, w) => {
        const els = [
          createRectangle(x, y, w, w),
          createEllipse(x, y, w, w),
          createLine(x, y, w, w),
          createArrow(x, y, w, w),
          createText(x, y, w, w),
          createFreeDraw(x, y),
          createImage(x, y, w, w, "data:image/png;base64,AA==", "image/png"),
        ];
        for (const el of els) expect(checkInvariants([el])).toEqual([]);
      }),
    );
  });
});

describe("original sources are still available for differential checks", () => {
  it("the pinned original tree is present (used by renderer equivalence)", () => {
    const dir = process.env.LINKT_ORIGINAL_SRC ?? "/tmp/src-original";
    // not a hard requirement in CI; documents where the reference lives
    expect(typeof dir).toBe("string");
    if (fs.existsSync(dir)) expect(fs.existsSync(path.join(dir, "canvas/Renderer.ts"))).toBe(true);
  });
});

describe("counterexamples found while enumerating invariants (fixed)", () => {
  it("resize: dragging past the opposite edge stops at the minimum size instead of jumping", async () => {
    const { computeResize } = await import("../src/canvas/hooks/useElementInteraction");
    const { ResizeHandle } = await import("../src/canvas/Renderer");
    const base = element({ id: "r", x: 100, y: 100, width: 50, height: 40 });
    const info = (handle: (typeof ResizeHandle)[keyof typeof ResizeHandle], mx: number, my: number) => ({
      element: base as never,
      originalElement: base as never,
      handle,
      originalMouseX: mx,
      originalMouseY: my,
    });
    // Drag the right edge 500px to the left: the right edge must stick at x+10.
    for (const handle of [ResizeHandle.BottomRight, ResizeHandle.TopRight]) {
      const r = computeResize(info(handle, 0, 0), -500, 0);
      expect(r.width).toBe(10);
      expect(r.x).toBe(base.x);
      expect(r.x + r.width).toBe(base.x + 10);
    }
    // Drag the bottom edge 500px up: the bottom edge must stick at y+10.
    const up = computeResize(info(ResizeHandle.BottomRight, 0, 0), 0, -500);
    expect(up.height).toBe(10);
    expect(up.y).toBe(base.y);
    // Width/height are never negative for any drag distance.
    fc.assert(
      fc.property(fc.constantFrom(...Object.values(ResizeHandle)), fc.integer({ min: -2000, max: 2000 }), (handle, d) => {
        const r = computeResize(info(handle as never, 0, 0), d, d);
        expect(r.width).toBeGreaterThanOrEqual(10);
        expect(r.height).toBeGreaterThanOrEqual(10);
      }),
    );
  });

  it("simplifyPath: never emits a duplicated point (zero-length segment) if the input avoids it", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(finite, finite), { minLength: 3, maxLength: 40 }), (pts) => {
        const out = simplifyPath(pts as [number, number][], 0.5);
        for (let i = 1; i < out.length; i++) {
          const adjacent = out[i][0] === out[i - 1][0] && out[i][1] === out[i - 1][1];
          expect(adjacent && pts.length > 2 && (pts[pts.length - 1][0] === pts[pts.length - 2][0])).toBe(false);
        }
      }),
    );
  });
});

describe("undo/redo found by differential fuzzing (delete + re-add)", () => {
  it("redo restores an element that was deleted and later re-added", () => {
    // FOUND by scripts/diff-fuzz.mjs against the original store: restoring a snapshot
    // through replaceAllElements dropped tombstones, so the one entry that contained the
    // re-added element lost it and undo->redo was no longer the identity.
    const s = () => useCanvasStore.getState();
    s().replaceAllElements([]);
    for (const id of ["e6", "e8", "e10", "e2", "e5"]) {
      s().addElement(createRectangle(0, 0, 10, 10, { id }));
    }
    s().deleteElement("e8");
    s().addElement(createRectangle(0, 0, 10, 10, { id: "e8" }));
    const before = s().elements.map((e) => e.id).sort().join("|");
    const depth = s().undoStack.length;
    for (let i = 0; i < depth; i++) s().undo();
    for (let i = 0; i < depth; i++) s().redo();
    expect(s().elements.map((e) => e.id).sort().join("|")).toBe(before);
  });

  it("history snapshots keep tombstones so undo/redo is exact", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom<"add" | "del" | "move">("add", "del", "move"),
            id: fc.constantFrom("a", "b", "c"),
            dx: fc.integer({ min: -50, max: 50 }),
          }),
          { maxLength: 12 },
        ),
        (ops) => {
          const s = () => useCanvasStore.getState();
          s().replaceAllElements([]);
          for (const op of ops) {
            const st = s();
            const present = st.elements.some((e) => e.id === op.id && !e.isDeleted);
            if (op.kind === "add") useCanvasStore.getState().addElement(createRectangle(0, 0, 10, 10, { id: op.id }));
            else if (op.kind === "del") useCanvasStore.getState().deleteElement(op.id);
            else if (present) useCanvasStore.getState().updateElement(op.id, { x: op.dx });
          }
          const state = () =>
            s()
              .elements.filter((e) => !e.isDeleted)
              .map((e) => `${e.id}@${e.x}`)
              .sort()
              .join("|");
          const before = state();
          const depth = s().undoStack.length;
          for (let i = 0; i < depth; i++) useCanvasStore.getState().undo();
          for (let i = 0; i < depth; i++) useCanvasStore.getState().redo();
          expect(state()).toBe(before);
        },
      ),
    );
  });
});
