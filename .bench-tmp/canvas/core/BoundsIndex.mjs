import { boundsContain, elementBounds } from "./geometry.mjs";
const MAX_BUCKET = 64;
class BoundsIndex {
  cellSize;
  cells = /* @__PURE__ */ new Map();
  overflow = [];
  elements = [];
  maxCellSpan;
  constructor({ cellSize = 256, maxCellSpan = 1024 } = {}) {
    this.cellSize = cellSize;
    this.maxCellSpan = maxCellSpan;
  }
  get size() {
    return this.elements.length;
  }
  build(elements) {
    this.elements = elements;
    this.cells.clear();
    this.overflow = [];
    this.exact = true;
    this.maxBucket = 0;
    const span = this.cellSize;
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      if (el.isDeleted) continue;
      this.insert(i, elementBounds(el), span);
    }
    if (this.maxBucket > MAX_BUCKET) this.exact = false;
    for (const el of elements) {
      if (el.isDeleted) continue;
      if (el.width > 0 && el.width < this.cellSize && el.x % this.cellSize === 0 || el.height > 0 && el.height < this.cellSize && el.y % this.cellSize === 0) {
        this.exact = false;
        break;
      }
    }
  }
  insert(index, b, cellSize) {
    if (![b.x1, b.y1, b.x2, b.y2].every(Number.isFinite)) return;
    const cx1 = Math.floor(b.x1 / cellSize);
    const cy1 = Math.floor(b.y1 / cellSize);
    const cx2 = Math.floor(b.x2 / cellSize);
    const cy2 = Math.floor(b.y2 / cellSize);
    const area = (cx2 - cx1 + 1) * (cy2 - cy1 + 1);
    if (area > this.maxCellSpan) {
      this.overflow.push(index);
      return;
    }
    for (let cy = cy1; cy <= cy2; cy++) {
      for (let cx = cx1; cx <= cx2; cx++) {
        const key = cellKey(cx, cy);
        const bucket = this.cells.get(key);
        if (bucket) {
          bucket.push(index);
          if (bucket.length > this.maxBucket) this.maxBucket = bucket.length;
        } else {
          this.cells.set(key, [index]);
        }
      }
    }
  }
  /** Highest per-cell element count seen at build time (drives the safety fallback). */
  maxBucket = 0;
  /** Set by `build` when the grid cannot be trusted to be complete. */
  exact = true;
  /**
   * Topmost non-deleted element at (x, y), or null.
   *
   * The grid is exact for every element whose bounds cover at least one whole cell edge;
   * an element narrower than a cell can land in a neighbouring bucket if its bounds
   * fall exactly on a border (only reachable through imported files, since the editor
   * creates elements at least 10 units wide). When one bucket holds more elements than
   * the cap, the index marks itself inexact and every query falls back to a linear scan,
   * so correctness never depends on the grid. Ordinary scenes keep the exact grid
   * semantics: a miss in the grid is a miss.
   */
  hitTest(x, y) {
    const fromGrid = this.hitTestCell(x, y);
    if (fromGrid || this.exact) return fromGrid;
    return this.hitTestScan(x, y);
  }
  /** Whether the grid is trusted to be complete (see `build`). */
  get isExact() {
    return this.exact;
  }
  hitTestScan(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    for (let i = this.elements.length - 1; i >= 0; i--) {
      const el = this.elements[i];
      if (!el.isDeleted && boundsContain(elementBounds(el), x, y)) return el;
    }
    return null;
  }
  hitTestCell(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const key = cellKey(
      Math.floor(x / this.cellSize),
      Math.floor(y / this.cellSize)
    );
    const bucket = this.cells.get(key);
    let best = -1;
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const idx = bucket[i];
        if (idx > best && boundsContain(elementBounds(this.elements[idx]), x, y))
          best = idx;
      }
    }
    for (let i = 0; i < this.overflow.length; i++) {
      const idx = this.overflow[i];
      if (idx > best && boundsContain(elementBounds(this.elements[idx]), x, y))
        best = idx;
    }
    return best === -1 ? null : this.elements[best];
  }
  /** All non-deleted elements whose bounds overlap the rectangle, in scene order. */
  query(rect) {
    if (![rect.x1, rect.y1, rect.x2, rect.y2].every(Number.isFinite)) return [];
    const seen = /* @__PURE__ */ new Set();
    const cx1 = Math.floor(rect.x1 / this.cellSize);
    const cy1 = Math.floor(rect.y1 / this.cellSize);
    const cx2 = Math.floor(rect.x2 / this.cellSize);
    const cy2 = Math.floor(rect.y2 / this.cellSize);
    if ((cx2 - cx1 + 1) * (cy2 - cy1 + 1) > 1e5) {
      return this.elements.filter((el) => !el.isDeleted && overlaps(el, rect));
    }
    for (let cy = cy1; cy <= cy2; cy++) {
      for (let cx = cx1; cx <= cx2; cx++) {
        const bucket = this.cells.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (const idx of bucket) seen.add(idx);
      }
    }
    for (const idx of this.overflow) seen.add(idx);
    return [...seen].filter((idx) => overlaps(this.elements[idx], rect)).sort((a, b) => a - b).map((idx) => this.elements[idx]);
  }
  /** Number of (index → cell) entries; used by tests to reason about build cost. */
  get cellEntries() {
    let n = 0;
    for (const b of this.cells.values()) n += b.length;
    return n;
  }
}
const overlaps = (el, r) => {
  const b = elementBounds(el);
  return !(el.width < 0 || el.height < 0) && !(b.x2 < r.x1 || b.x1 > r.x2 || b.y2 < r.y1 || b.y1 > r.y2);
};
function cellKey(cx, cy) {
  return (cx + 33554432) * 67108864 + (cy + 33554432);
}
export {
  BoundsIndex
};
