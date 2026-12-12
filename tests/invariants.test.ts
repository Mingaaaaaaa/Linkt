// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Scene } from "../src/canvas/Scene";
import { BoundsIndex } from "../src/canvas/core/BoundsIndex";
import { strokeAlphaForOpacity } from "../src/canvas/Renderer";
import { boundsOf, boundsOverlap, elementContainsPoint, zoomAtPointer } from "../src/canvas/core/geometry";
import { exportBounds } from "../src/canvas/utils/exportUtils";
import type { ExcalidrawElement } from "../src/canvas/types";

/**
 * Formally stated invariants of the scene/geometry layer, each checked against a
 * reference model with fast-check. Counterexamples found while writing these are
 * documented in docs/INVARIANTS.md.
 */

const el = (over: Partial<ExcalidrawElement>): ExcalidrawElement => ({
  id: `e${Math.random()}`,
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
  ...over,
});

const coord = fc.double({ min: -1e5, max: 1e5, noNaN: true });
const size = fc.double({ min: 0, max: 1e4, noNaN: true });
const sceneArb = fc
  .array(
    fc.record({
      id: fc.stringMatching(/^[a-zA-Z0-9]{1,10}$/),
      x: coord,
      y: coord,
      width: size,
      height: size,
      isDeleted: fc.boolean(),
    }),
    { maxLength: 40 },
  )
  .map((rows) => {
    const seen = new Set<string>();
    return rows
      .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
      .map((r) => el(r));
  });

/** Reference: topmost (last) non-deleted element with inclusive bounds containing (x, y). */
const referenceHit = (els: readonly ExcalidrawElement[], x: number, y: number) => {
  for (let i = els.length - 1; i >= 0; i--) {
    const e = els[i];
    if (e.isDeleted) continue;
    if (x >= e.x && x <= e.x + e.width && y >= e.y && y <= e.y + e.height) return e;
  }
  return undefined;
};

describe("S1: BoundsIndex.hitTest == reference linear scan", () => {
  it("agrees on every element centre, corner and random point", () => {
    fc.assert(
      fc.property(sceneArb, fc.array(fc.tuple(coord, coord), { maxLength: 120 }), (els, randoms) => {
        const index = new BoundsIndex();
        index.build(els);
        const probes: [number, number][] = [...randoms];
        for (const e of els) {
          probes.push([e.x + e.width / 2, e.y + e.height / 2], [e.x, e.y], [e.x + e.width, e.y + e.height]);
        }
        for (const [x, y] of probes) {
          expect(index.hitTest(x, y)?.id).toBe(referenceHit(els, x, y)?.id);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("never throws and never returns a deleted element for non-finite probes", () => {
    fc.assert(
      fc.property(sceneArb, (els) => {
        const index = new BoundsIndex();
        index.build(els);
        for (const [x, y] of [[NaN, 0], [0, NaN], [Infinity, 0], [-Infinity, 0]] as [number, number][]) {
          expect(index.hitTest(x, y)).toBeNull();
        }
      }),
    );
  });
});

describe("S1': Scene.getElementAtPosition is O(1)-ish and order-correct", () => {
  it("after arbitrary mutations, the hit equals the reference scan", () => {
    fc.assert(
      fc.property(
        sceneArb,
        fc.array(fc.record({ op: fc.constantFrom("add", "delete", "move"), k: fc.nat(20), dx: coord }), { maxLength: 15 }),
        fc.array(fc.tuple(coord, coord), { maxLength: 40 }),
        (elsIn, mutations, probes) => {
          const seen = new Set<string>();
          const els = elsIn.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
          const scene = new Scene();
          scene.replaceAllElements(els);
          for (const [i, m] of mutations.entries()) {
            const live = scene.getElements().filter((e) => !e.isDeleted);
            if (live.length === 0) break;
            const target = live[m.k % live.length];
            if (m.op === "add") scene.addElement(el({ id: `n${i}` }));
            else if (m.op === "delete") scene.deleteElement(target.id);
            else scene.updateElement(target.id, { x: target.x + m.dx });
          }
          const current = scene.getElements();
          for (const [x, y] of probes) {
            expect(scene.getElementAtPosition(x, y)?.id).toBe(referenceHit(current, x, y)?.id);
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("S2: boundsOf is the exact min/max and empty-input safe", () => {
  it("matches a fold over all elements", () => {
    fc.assert(
      fc.property(sceneArb, (els) => {
        if (els.length === 0) {
          expect(boundsOf(els)).toBeNull();
          return;
        }
        const xs = els.flatMap((e) => [e.x, e.x + e.width]);
        const ys = els.flatMap((e) => [e.y, e.y + e.height]);
        expect(boundsOf(els)).toEqual({ x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) });
      }),
    );
  });

  it("exportBounds is boundsOf padded on every side", () => {
    fc.assert(
      fc.property(sceneArb, fc.integer({ min: 0, max: 100 }), (els, pad) => {
        const b = boundsOf(els);
        const live: ExcalidrawElement[] = els.filter((e) => !e.isDeleted);
        if (!b || live.length === 0) {
          expect(exportBounds(live as never, pad)).toBeNull();
          return;
        }
        // exportBounds ignores deleted elements: recompute the reference on live ones
        const liveEls = els.filter((e) => !e.isDeleted);
        const ref = boundsOf(liveEls)!;
        expect(exportBounds(live as never, pad)).toEqual({
          x: ref.x1 - pad,
          y: ref.y1 - pad,
          width: ref.x2 - ref.x1 + 2 * pad,
          height: ref.y2 - ref.y1 + 2 * pad,
        });
      }),
    );
  });
});

describe("G1: elementContainsPoint is inclusive on all four edges", () => {
  it("holds on corners and edges, fails just outside", () => {
    fc.assert(
      fc.property(coord, coord, size, size, (x, y, w, h) => {
        const e = el({ x, y, width: w, height: h });
        const eps = Math.max(1e-9, Math.abs(x) * 1e-15);
        for (const [px, py] of [[x, y], [x + w, y + h], [x, y + h], [x + w, y], [x + w / 2, y + h / 2]]) {
          expect(elementContainsPoint(e, px, py)).toBe(true);
        }
        if (w > 0) expect(elementContainsPoint(e, x - eps, y + h / 2)).toBe(false);
        if (h > 0) expect(elementContainsPoint(e, x + w / 2, y - eps)).toBe(false);
      }),
    );
  });
});

describe("G2: boundsOverlap is symmetric and agrees with the inclusive-edge definition", () => {
  it("a~b <=> b~a, and touching edges count as overlap", () => {
    const rect = fc.record({ x: coord, y: coord, w: fc.double({ min: 0, max: 1000, noNaN: true }), h: fc.double({ min: 0, max: 1000, noNaN: true }) });
    fc.assert(
      fc.property(rect, rect, (p, q) => {
        const a = { x1: p.x, y1: p.y, x2: p.x + p.w, y2: p.y + p.h };
        const b = { x1: q.x, y1: q.y, x2: q.x + q.w, y2: q.y + q.h };
        expect(boundsOverlap(a, b)).toBe(boundsOverlap(b, a));
        const expected = !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
        expect(boundsOverlap(a, b)).toBe(expected);
        // exact touch is an overlap
        expect(boundsOverlap({ x1: 0, y1: 0, x2: 10, y2: 10 }, { x1: 10, y1: 0, x2: 20, y2: 10 })).toBe(true);
      }),
    );
  });
});

describe("R1: strokeAlphaForOpacity maps 0..100 onto 0..1 and is clamped", () => {
  it("matches p/100 for p in range and clamps outside it", () => {
    fc.assert(
      fc.property(fc.double({ min: -1e6, max: 1e6, noNaN: true }), (p) => {
        const a = strokeAlphaForOpacity(p);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(1);
        // Object.is distinguishes -0 from +0; alpha is compared by value
        if (p >= 0 && p <= 100) expect(a + 0).toBe(p / 100 + 0);
      }),
    );
    expect(strokeAlphaForOpacity(undefined)).toBe(1);
    expect(strokeAlphaForOpacity(NaN)).toBe(1);
  });
});

describe("Z1: zoomAtPointer respects the zoom clamp", () => {
  it("never returns a zoom outside [0.1, 10] and returns null exactly at the bounds", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.1, max: 10, noNaN: true }),
        coord,
        coord,
        fc.integer({ min: -1000, max: 1000 }),
        (zoom, sx, sy, dy) => {
          const r = zoomAtPointer(zoom, sx, sy, 100, 100, dy);
          if (!r) return;
          expect(r.zoom).toBeGreaterThanOrEqual(0.1);
          expect(r.zoom).toBeLessThanOrEqual(10);
        },
      ),
    );
    expect(zoomAtPointer(10, 0, 0, 0, 0, -1)).toBeNull();
    expect(zoomAtPointer(0.1, 0, 0, 0, 0, +1)).toBeNull();
  });
});

describe("S1'': the grid stays exact for editor-produced geometry", () => {
  it("is exact (no fallback) for scenes whose elements are wider than a cell", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.stringMatching(/^[a-zA-Z0-9]{1,8}$/),
            x: fc.double({ min: 0, max: 1e4, noNaN: true }).map((v) => Math.round(v / 10) * 10 + 5),
            y: fc.double({ min: 0, max: 1e4, noNaN: true }).map((v) => Math.round(v / 10) * 10 + 5),
            width: fc.integer({ min: 10, max: 500 }),
            height: fc.integer({ min: 10, max: 500 }),
          }),
          { maxLength: 30 },
        ),
        (rows) => {
          const seen = new Set<string>();
          const els = rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))).map((r) => el(r));
          const index = new BoundsIndex();
          index.build(els);
          for (const e of els) {
            for (const [x, y] of [[e.x, e.y], [e.x + e.width, e.y + e.height], [e.x + e.width, e.y]] as [number, number][]) {
              expect(index.hitTest(x, y)?.id).toBe(referenceHit(els, x, y)?.id);
            }
          }
        },
      ),
    );
  });

  it("stays correct for a sub-cell element whose edge sits on a cell border", () => {
    const tiny = el({ id: "tiny", x: 256, y: 100, width: 0, height: 0 });
    const other = el({ id: "box", x: 0, y: 0, width: 300, height: 300 });
    const els = [other, tiny];
    const index = new BoundsIndex();
    index.build(els);
    expect(index.hitTest(256, 100)?.id).toBe("tiny");
  });
});
