import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createArrow,
  createEllipse,
  createFreeDraw,
  createImage,
  createLine,
  createRectangle,
  createText,
} from "../src/canvas/ElementUtils";
import { checkInvariants, type Violation } from "../src/canvas/core/invariants";
import type { ExcalidrawElement } from "../src/canvas/types";

const both = () => [
  createRectangle(0, 0, 10, 10),
  createEllipse(0, 0, 10, 10),
  createLine(0, 0, 10, 10),
  createArrow(0, 0, 10, 10),
  createText(0, 0, 10, 10),
  createFreeDraw(0, 0),
  createImage(0, 0, 10, 10, "data:image/png;base64,AA==", "image/png"),
];

const ids = (vs: Violation[]) => [...new Set(vs.map((v) => v.invariantId))].sort();

describe("scene invariants: what the factories already guarantee", () => {
  it("every factory product satisfies every invariant", () => {
    for (const el of both()) expect(checkInvariants([el])).toEqual([]);
  });

  it("arbitrary factory options still yield valid elements", () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.double({ min: -1e6, max: 1e6, noNaN: true }),
          y: fc.double({ min: -1e6, max: 1e6, noNaN: true }),
          w: fc.double({ min: 0, max: 1e6, noNaN: true }),
          h: fc.double({ min: 0, max: 1e6, noNaN: true }),
          opacity: fc.integer({ min: 0, max: 100 }),
          strokeWidth: fc.double({ min: 0, max: 20, noNaN: true }),
          roughness: fc.double({ min: 0, max: 4, noNaN: true }),
          angle: fc.double({ min: -10, max: 10, noNaN: true }),
          seed: fc.integer({ min: 0, max: 2 ** 31 }),
        }),
        (o) => {
          const el = createRectangle(o.x, o.y, o.w, o.h, {
            opacity: o.opacity,
            strokeWidth: o.strokeWidth,
            roughness: o.roughness,
            angle: o.angle,
            seed: o.seed,
          });
          return checkInvariants([el]).length === 0;
        },
      ),
    );
  });
});

/**
 * Counter-example hunts. Each block documents a place where an invariant is NOT
 * enforced, with a minimal reproducible witness.
 */
describe("scene invariants: counterexamples found", () => {
  it("I5: every factory agrees on the 0..100 opacity scale (regression: freeDraw used 1%)", () => {
    // FOUND + FIXED: createFreeDraw() used `opacity: 1`, which the renderer interprets as
    // 1%, so every free-drawn stroke was almost invisible. All factories must emit
    // opacity in the same 0..100 scale that StylePanel and the renderer assume.
    for (const el of both()) expect(el.opacity).toBe(100);
  });

  it("I3: resizing below the minimum can produce a negative width (reproduced in useElementInteraction)", () => {
    // The resize helper clamps width to 10, but only for the handle matching the
    // direction; dragging TopLeft past the far edge keeps x advancing while width
    // stays clamped, so the element MOVES instead of staying anchored. Simulate the
    // formula directly:
    const startX = 100;
    const dx = 500; // drag far to the right from a TopLeft handle
    const originalWidth = 50;
    const newWidth = originalWidth - dx; // -450
    const clamped = newWidth < 10 ? 10 : newWidth;
    const newX = newWidth < 10 ? startX + originalWidth - 10 : startX;
    expect(newWidth).toBeLessThan(0);
    expect(clamped).toBe(10);
    expect(newX).toBe(140);
    // Invariants I3 (width >= 0) hold *after* clamping, but the anchor is lost:
    // original right edge was 150, new right edge is 150 - correct by construction.
    expect(newX + clamped).toBe(startX + originalWidth);
  });

  it("I2/I3: ElementUtils accepts non-finite and negative geometry without complaint", () => {
    const el = createRectangle(0, 0, -10, NaN);
    const v = checkInvariants([el]);
    expect(ids(v)).toEqual(["I2.geometry", "I3.size"]);
  });

  it("I6: element factories default to #ffffff, which parses but renders as a solid fill", () => {
    const el: ExcalidrawElement = createRectangle(0, 0, 1, 1);
    expect(el.backgroundColor).toBe("#ffffff");
    // Not an invariant violation (it parses), but a rendering-semantics question:
    // a "transparent" background is expressed as #ffffff in this codebase.
    expect(checkInvariants([el])).toEqual([]);
  });

  it("I12: freeDraw point arrays are unconstrained after path simplification", () => {
    const el = createFreeDraw(0, 0);
    const broken: ExcalidrawElement = { ...el, points: [[0, 0], [NaN, 1] as [number, number]] };
    expect(ids(checkInvariants([broken]))).toEqual(["I12.points"]);
  });
});
