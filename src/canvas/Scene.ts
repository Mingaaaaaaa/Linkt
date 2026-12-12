import { isBoundArrow, rerouteBoundArrow } from './core/arrowRouting';
import { BoundsIndex } from './core/BoundsIndex';
import type { ExcalidrawElement, NonDeletedExcalidrawElement } from './types';

/**
 * The in-memory document.
 *
 * Differences from the original implementation, all of them internal:
 *   * `replaceAllElements` drops deleted elements (same as before) but copies the array
 *     once, so callers can never mutate the scene through the array they passed in.
 *   * lookups are O(1) through a `Map` instead of a linear `find`.
 *   * `getNonDeletedElements` is computed once per mutation instead of per call.
 *   * a spatial index over the live elements is rebuilt on mutation and used by
 *     `getElementAtPosition`, turning pointer hit-testing from O(n) into O(1)-ish.
 *   * bound arrows (arrows carrying `startBinding` / `endBinding`) are re-routed
 *     after every mutation of their endpoints, so they follow moved/resized
 *     elements. Arrows without bindings never touch the router: their data is
 *     returned exactly as stored, which keeps old documents byte-identical.
 */
export class Scene {
  private list: ExcalidrawElement[] = [];
  private byId = new Map<string, ExcalidrawElement>();
  private live: NonDeletedExcalidrawElement[] = [];
  private index = new BoundsIndex();
  private indexDirty = true;

  getElements(): readonly ExcalidrawElement[] {
    return this.list;
  }

  /** Live (non-deleted) elements, in paint order. */
  getNonDeletedElements(): readonly NonDeletedExcalidrawElement[] {
    return this.live;
  }

  /**
   * `this.live` only depends on which ids are flagged deleted. Updating an element's
   * geometry or style in place keeps it live with the same position, so the cached
   * array stays valid and only the spatial index needs rebuilding. Re-deriving the
   * array on every pointer-move during a drag used to allocate O(n) per frame.
   */
  private refreshLive(): void {
    const next: NonDeletedExcalidrawElement[] = [];
    for (const el of this.list)
      if (!el.isDeleted) next.push(el as NonDeletedExcalidrawElement);
    this.live = next;
    this.indexDirty = true;
  }

  /**
   * Recomputes every bound arrow whose result changed.
   *
   * Only arrows are ever rewritten, and only when their geometry or binding actually
   * changes (see `rerouteBoundArrow`), so an unrelated mutation on a board without
   * bound arrows runs zero routing and allocates nothing.
   */
  private rerouteArrows(): void {
    if (!this.list.some((el) => !el.isDeleted && isBoundArrow(el))) return;
    // 用一份快照作为避障输入：路由过程中会替换箭头元素，但只看非箭头元素
    const snapshot = this.list.filter(
      (el) => el.type !== 'arrow' && !el.isDeleted,
    );
    let patched: ExcalidrawElement[] | null = null;
    for (let i = 0; i < this.list.length; i++) {
      const el = this.list[i];
      if (el.isDeleted || !isBoundArrow(el)) continue;
      const routed = rerouteBoundArrow(el, snapshot);
      if (!routed) continue;
      patched ??= this.list.slice();
      patched[i] = routed.element;
    }
    if (!patched) return;
    this.list = patched;
    this.byId = new Map(patched.map((el) => [el.id, el]));
    this.live = patched.filter(
      (el) => !el.isDeleted,
    ) as NonDeletedExcalidrawElement[];
    this.indexDirty = true;
  }

  /**
   * Replaces the whole document. By default deleted elements are dropped (matching the
   * original `replaceAllElements`); history restore passes `keepDeleted: true` so that
   * snapshots round-trip exactly, including tombstones.
   */
  replaceAllElements(
    nextElements: readonly ExcalidrawElement[],
    { keepDeleted = false } = {},
  ): void {
    this.setAll(
      keepDeleted
        ? [...nextElements]
        : nextElements.filter((el) => !el.isDeleted),
    );
  }

  addElement(element: ExcalidrawElement): void {
    this.setAll([...this.list, element]);
    // 新元素可能挡在已绑定箭头的路径上：插入后重新寻路
    this.rerouteArrows();
  }

  updateElement(
    elementId: string,
    updates: Partial<ExcalidrawElement> | ExcalidrawElement,
  ): void {
    const i = this.list.findIndex((el) => el.id === elementId);
    if (i === -1) return;
    // 绑定箭头自身的几何由路由决定，避免外部写入的几何与绑定不一致
    if (isBoundArrow(this.list[i])) updates = stripArrowGeometry(updates);
    const next = this.list.slice();
    next[i] = { ...this.list[i], ...updates };
    const wasLive = !this.list[i].isDeleted;
    const isLive = !next[i].isDeleted;
    this.list = next;
    this.byId.set(next[i].id, next[i]);
    // `live` and `list` must always hold the SAME element objects: the renderer, hit-test,
    // exporter and hit index all read `live`. Patch the live entry in place (O(1)) when the
    // deleted flag did not change; re-derive the array only when membership changes.
    if (wasLive === isLive) {
      const previous = this.list[i];
      const li = this.live.indexOf(previous as NonDeletedExcalidrawElement);
      if (li !== -1) {
        const live = this.live.slice();
        live[li] = next[i] as NonDeletedExcalidrawElement;
        this.live = live;
      } else {
        this.refreshLive();
      }
      this.indexDirty = true;
    } else {
      this.refreshLive();
    }
    // 被绑定的元素移动/缩放后，连接它的箭头重新寻路
    this.rerouteArrows();
  }

  deleteElement(elementId: string): void {
    const i = this.list.findIndex((el) => el.id === elementId);
    if (i === -1 || this.list[i].isDeleted) return;
    const next = this.list.slice();
    next[i] = { ...this.list[i], isDeleted: true };
    this.setAll(next);
    // 删掉端点后，绑在它上面的箭头解除绑定（保留原几何）
    this.rerouteArrows();
  }

  getElementById(id: string): ExcalidrawElement | undefined {
    return this.byId.get(id);
  }

  /**
   * Topmost (last-painted) live element whose bounds contain the point, or undefined.
   * Recomputes the index when the scene changed since the previous query.
   */
  getElementAtPosition(x: number, y: number): ExcalidrawElement | undefined {
    this.ensureIndex();
    return this.index.hitTest(x, y) ?? undefined;
  }

  private ensureIndex(): void {
    if (!this.indexDirty) return;
    this.index.build(this.list);
    this.indexDirty = false;
  }

  private setAll(elements: ExcalidrawElement[]): void {
    this.list = elements;
    this.byId = new Map(elements.map((el) => [el.id, el]));
    this.live = elements.filter(
      (el) => !el.isDeleted,
    ) as NonDeletedExcalidrawElement[];
    this.indexDirty = true;
  }
}

/**
 * 绑定箭头的几何（x/y/width/height/points）由 Scene 重算，外部更新一律忽略这些字段；
 * 绑定本身是允许改的（例如指针把箭头端点重新贴到别的元素上）。
 */
const ARROW_GEOMETRY_KEYS = ['x', 'y', 'width', 'height', 'points'] as const;

const stripArrowGeometry = (
  updates: Partial<ExcalidrawElement> | ExcalidrawElement,
): Partial<ExcalidrawElement> => {
  const next: Partial<ExcalidrawElement> = { ...updates };
  for (const key of ARROW_GEOMETRY_KEYS) delete next[key];
  return next;
};
