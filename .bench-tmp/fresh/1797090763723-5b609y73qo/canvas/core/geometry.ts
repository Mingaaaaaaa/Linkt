import type { ExcalidrawElement } from '../types';

/**
 * Axis-aligned bounds of an element. `x1`/`y1` are inclusive, `x2`/`y2` exclusive-ish
 * (the original application uses `<=` on both edges, which this preserves).
 */
export interface Bounds {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** The hit-test rectangle used by every pointer interaction in the app. */
export const elementBounds = (el: ExcalidrawElement): Bounds => ({
  x1: el.x,
  y1: el.y,
  x2: el.x + el.width,
  y2: el.y + el.height,
});

/** Point-in-rectangle test, inclusive on both boundaries (matches legacy behaviour). */
export const boundsContain = (b: Bounds, x: number, y: number): boolean =>
  x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2;

/** Does a point hit an element? */
export const elementContainsPoint = (
  el: ExcalidrawElement,
  x: number,
  y: number,
): boolean => boundsContain(elementBounds(el), x, y);

/**
 * Bounding box of a set of elements. Returns `null` for an empty set.
 * Unlike the legacy code this never returns `Infinity`/`-Infinity`.
 */
export const boundsOf = (
  elements: readonly ExcalidrawElement[],
): Bounds | null => {
  if (elements.length === 0) return null;
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const el of elements) {
    if (el.x < x1) x1 = el.x;
    if (el.y < y1) y1 = el.y;
    const ex = el.x + el.width;
    const ey = el.y + el.height;
    if (ex > x2) x2 = ex;
    if (ey > y2) y2 = ey;
  }
  return { x1, y1, x2, y2 };
};

/**
 * Wheel-zoom geometry: new zoom level (clamped to [0.1, 10]) together with the scroll
 * offset that keeps the scene point under the cursor stationary.
 * `null` means the zoom limit was already reached and nothing should change.
 */
export const zoomAtPointer = (
  zoom: number,
  scrollX: number,
  scrollY: number,
  pointerX: number,
  pointerY: number,
  deltaY: number,
  factor = 0.1,
): { zoom: number; scrollX: number; scrollY: number } | null => {
  const direction = Math.sign(deltaY);
  const next = Math.min(10, Math.max(0.1, zoom * (1 - direction * factor)));
  if (next === zoom) return null;
  // Keep the scene point under the cursor fixed. Solving
  //   (pointerX - scrollX) / zoom = (pointerX - scrollX') / next
  // for scrollX' gives scrollX' = pointerX + (scrollX - pointerX) * (next / zoom).
  const ratio = next / zoom;
  return {
    zoom: next,
    scrollX: pointerX + (scrollX - pointerX) * ratio,
    scrollY: pointerY + (scrollY - pointerY) * ratio,
  };
};

/**
 * Do two axis-aligned rectangles overlap? Touch counts as overlap (the legacy tests in
 * the marquee selection and the AI "find a free spot" search both used `!(a.right < b.left || ...)`).
 */
export const boundsOverlap = (a: Bounds, b: Bounds): boolean =>
  !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
