// Shared scene history: one list of snapshots with a cursor and a compaction budget.
import type { ExcalidrawElement } from '../types';

export interface HistoryEntry {
  elements: ExcalidrawElement[];
}

/**
 * Snapshot identity: two snapshots are the same when they hold the same element
 * objects in the same order. Element objects are immutable (every store mutation
 * replaces them), so comparing references is exact and O(n) — no serialisation.
 */
export const sameElements = (
  a: readonly ExcalidrawElement[],
  b: readonly ExcalidrawElement[],
): boolean => a.length === b.length && a.every((el, i) => el === b[i]);

/** Deep copy of a snapshot; detached from later edits. */
export const cloneElements = (
  elements: readonly ExcalidrawElement[],
): ExcalidrawElement[] =>
  elements.map((el) => {
    const copy: ExcalidrawElement = { ...el };
    if (el.points) {
      copy.points = el.points.map(([x, y]) => [x, y]);
    }
    if (el.startBinding) copy.startBinding = { ...el.startBinding };
    if (el.endBinding) copy.endBinding = { ...el.endBinding };
    return copy;
  });

/**
 * Appends a snapshot and returns the new stack, truncated to `limit` newest entries.
 * A snapshot holding the same element array as the newest entry is dropped, so no-op
 * edits never stack up.
 */
export const pushSnapshot = (
  stack: readonly HistoryEntry[],
  elements: readonly ExcalidrawElement[],
  limit: number,
): HistoryEntry[] => {
  const last = stack[stack.length - 1];
  if (last && sameElements(last.elements, elements))
    return stack as HistoryEntry[];
  const next = [...stack, { elements: cloneElements(elements) }];
  return next.length > limit ? next.slice(next.length - limit) : next;
};
