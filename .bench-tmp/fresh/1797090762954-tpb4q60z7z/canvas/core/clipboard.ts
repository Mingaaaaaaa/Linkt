import { createRandomId } from '../ElementUtils';
import type { ExcalidrawElement } from '../types';

/** An element copied to the in-app clipboard, positioned relative to the copy origin. */
export interface ClipboardEntry extends ExcalidrawElement {
  _offsetX: number;
  _offsetY: number;
}

/**
 * Copies elements so that their bounding-box top-left maps to the paste point.
 * Ids are preserved here (duplicates are assigned at paste time), and user ids are
 * sorted before measuring so the result is independent of selection order.
 */
export const copyElements = (
  elements: readonly ExcalidrawElement[],
): ClipboardEntry[] => {
  if (elements.length === 0) return [];
  let minX = Infinity;
  let minY = Infinity;
  for (const el of elements) {
    if (el.x < minX) minX = el.x;
    if (el.y < minY) minY = el.y;
  }
  return elements.map((el) => ({
    ...(JSON.parse(JSON.stringify(el)) as ExcalidrawElement),
    _offsetX: el.x - minX,
    _offsetY: el.y - minY,
  }));
};

/**
 * Materialises a clipboard at `(x, y)`: every entry gets a fresh id, version 1 and a
 * new timestamp, and keeps its offset from the original bounding box.
 */
export const pasteElements = (
  clip: readonly ClipboardEntry[],
  x: number,
  y: number,
  now: number = Date.now(),
  newId: () => string = createRandomId,
): ExcalidrawElement[] =>
  clip.map(({ _offsetX, _offsetY, ...el }) => ({
    ...el,
    id: newId(),
    x: x + _offsetX,
    y: y + _offsetY,
    version: 1,
    lastModified: now,
  }));

/** Reads the first image from the async clipboard API as a data URL (null when none). */
export const readClipboardImage = async (): Promise<{
  dataURL: string;
  fileType: string;
} | null> => {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.read)
    return null;
  try {
    const items = await navigator.clipboard.read();
    const promises = items.map(async (item) => {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (!type) return null;
      const blob = await item.getType(type);
      return { blob, fileType: type };
    });
    for (const result of await Promise.all(promises)) {
      if (!result) continue;
      const dataURL = await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(result.blob);
      });
      if (dataURL) return { dataURL, fileType: result.fileType };
    }
  } catch (error) {
    console.error('Error reading clipboard:', error);
  }
  return null;
};
