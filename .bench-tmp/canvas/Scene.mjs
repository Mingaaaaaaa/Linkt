import { BoundsIndex } from "./core/BoundsIndex.mjs";
class Scene {
  list = [];
  byId = /* @__PURE__ */ new Map();
  live = [];
  index = new BoundsIndex();
  indexDirty = true;
  getElements() {
    return this.list;
  }
  /** Live (non-deleted) elements, in paint order. */
  getNonDeletedElements() {
    return this.live;
  }
  /**
   * `this.live` only depends on which ids are flagged deleted. Updating an element's
   * geometry or style in place keeps it live with the same position, so the cached
   * array stays valid and only the spatial index needs rebuilding. Re-deriving the
   * array on every pointer-move during a drag used to allocate O(n) per frame.
   */
  refreshLive() {
    const next = [];
    for (const el of this.list)
      if (!el.isDeleted) next.push(el);
    this.live = next;
    this.indexDirty = true;
  }
  /**
   * Replaces the whole document. By default deleted elements are dropped (matching the
   * original `replaceAllElements`); history restore passes `keepDeleted: true` so that
   * snapshots round-trip exactly, including tombstones.
   */
  replaceAllElements(nextElements, { keepDeleted = false } = {}) {
    this.setAll(
      keepDeleted ? [...nextElements] : nextElements.filter((el) => !el.isDeleted)
    );
  }
  addElement(element) {
    this.setAll([...this.list, element]);
  }
  updateElement(elementId, updates) {
    const i = this.list.findIndex((el) => el.id === elementId);
    if (i === -1) return;
    const next = this.list.slice();
    next[i] = { ...this.list[i], ...updates };
    const wasLive = !this.list[i].isDeleted;
    const isLive = !next[i].isDeleted;
    this.list = next;
    this.byId.set(next[i].id, next[i]);
    if (wasLive === isLive) {
      const previous = this.list[i];
      const li = this.live.indexOf(previous);
      if (li !== -1) {
        const live = this.live.slice();
        live[li] = next[i];
        this.live = live;
      } else {
        this.refreshLive();
      }
      this.indexDirty = true;
    } else {
      this.refreshLive();
    }
  }
  deleteElement(elementId) {
    const i = this.list.findIndex((el) => el.id === elementId);
    if (i === -1 || this.list[i].isDeleted) return;
    const next = this.list.slice();
    next[i] = { ...this.list[i], isDeleted: true };
    this.setAll(next);
  }
  getElementById(id) {
    return this.byId.get(id);
  }
  /**
   * Topmost (last-painted) live element whose bounds contain the point, or undefined.
   * Recomputes the index when the scene changed since the previous query.
   */
  getElementAtPosition(x, y) {
    this.ensureIndex();
    return this.index.hitTest(x, y) ?? void 0;
  }
  ensureIndex() {
    if (!this.indexDirty) return;
    this.index.build(this.list);
    this.indexDirty = false;
  }
  setAll(elements) {
    this.list = elements;
    this.byId = new Map(elements.map((el) => [el.id, el]));
    this.live = elements.filter(
      (el) => !el.isDeleted
    );
    this.indexDirty = true;
  }
}
export {
  Scene
};
