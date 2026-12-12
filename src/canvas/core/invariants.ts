import type { ExcalidrawElement } from '../types';
import { parseHexColor } from './color';

/** A property every element in the scene must satisfy. */
export interface Invariant {
  id: string;
  description: string;
  check: (el: ExcalidrawElement) => boolean;
}

export interface Violation {
  elementId: string;
  invariantId: string;
  description: string;
}

const isNum = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n);
const inRange = (n: unknown, lo: number, hi: number) =>
  isNum(n) && n >= lo && n <= hi;
const isPositiveInt = (n: unknown) => Number.isInteger(n) && (n as number) >= 1;

/**
 * The implicit contract the renderer, exporter, hit-test and collaboration layer all
 * rely on. Each entry is paired with a property test in tests/invariants.probe.test.ts.
 */
export const invariants: Invariant[] = (
  [
    [
      'I1.id',
      'element ids are non-empty and safe as object keys / URLs',
      (el: ExcalidrawElement) =>
        typeof el.id === 'string' &&
        el.id.length > 0 &&
        /^[A-Za-z0-9_-]+$/.test(el.id),
    ],
    [
      'I2.geometry',
      'x, y, width, height are finite numbers',
      (el: ExcalidrawElement) => [el.x, el.y, el.width, el.height].every(isNum),
    ],
    [
      'I3.size',
      'width and height are non-negative (a negative box renders mirrored)',
      (el: ExcalidrawElement) => el.width >= 0 && el.height >= 0,
    ],
    [
      'I4.angle',
      'angle is a finite number of radians',
      (el: ExcalidrawElement) => isNum(el.angle),
    ],
    [
      'I5.opacity',
      'opacity is a percentage in [0, 100]',
      (el: ExcalidrawElement) => inRange(el.opacity, 0, 100),
    ],
    [
      'I6.color',
      'backgroundColor parses as #rgb, #rrggbb, rgb(a) or transparent',
      (el: ExcalidrawElement) => parseHexColor(el.backgroundColor) !== null,
    ],
    [
      'I7.strokeColor',
      'strokeColor parses as #rgb, #rrggbb, rgb(a) or transparent',
      (el: ExcalidrawElement) => parseHexColor(el.strokeColor) !== null,
    ],
    [
      'I8.fillStyle',
      'fillStyle is one of solid | hachure | cross-hatch',
      (el: ExcalidrawElement) =>
        el.fillStyle === 'solid' ||
        el.fillStyle === 'hachure' ||
        el.fillStyle === 'cross-hatch',
    ],
    [
      'I9.strokeWidth',
      'strokeWidth is non-negative and finite',
      (el: ExcalidrawElement) => isNum(el.strokeWidth) && el.strokeWidth >= 0,
    ],
    [
      'I10.roughness',
      'roughness is non-negative and finite',
      (el: ExcalidrawElement) => isNum(el.roughness) && el.roughness >= 0,
    ],
    [
      'I11.seed',
      'seed, when present, is an integer (deterministic rough rendering)',
      (el: ExcalidrawElement) =>
        el.seed === undefined || (isNum(el.seed) && Number.isInteger(el.seed)),
    ],
    [
      'I12.points',
      'points, when present, are finite [x, y] tuples',
      (el: ExcalidrawElement) =>
        el.points === undefined ||
        el.points.every(
          (p) =>
            Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]),
        ),
    ],
    [
      'I13.text',
      'text elements carry a string text value',
      (el: ExcalidrawElement) =>
        el.type !== 'text' || typeof el.text === 'string',
    ],
    [
      'I14.image',
      'image elements carry a dataURL and a fileType',
      (el: ExcalidrawElement) =>
        el.type !== 'image' ||
        (typeof el.dataURL === 'string' && typeof el.fileType === 'string'),
    ],
    [
      'I15.binding',
      'arrow bindings, when present, name an element and carry a finite focus',
      (el: ExcalidrawElement) =>
        [el.startBinding, el.endBinding].every(
          (b) =>
            b == null ||
            (typeof b.elementId === 'string' &&
              b.elementId.length > 0 &&
              isNum(b.focus)),
        ),
    ],
    [
      'I16.version',
      'version, when present, is a positive integer',
      (el: ExcalidrawElement) =>
        el.version === undefined || isPositiveInt(el.version),
    ],
  ] as const
).map(([id, description, check]) => ({ id, description, check }));

/** Every invariant violated by `elements` (empty when the scene is well-formed). */
export const checkInvariants = (
  elements: readonly ExcalidrawElement[],
): Violation[] => {
  const out: Violation[] = [];
  for (const el of elements) {
    for (const inv of invariants) {
      let ok = false;
      try {
        ok = inv.check(el);
      } catch {
        ok = false;
      }
      if (!ok)
        out.push({
          elementId: String(el?.id),
          invariantId: inv.id,
          description: inv.description,
        });
    }
  }
  return out;
};

export const checkInvariant = (id: string, el: ExcalidrawElement): boolean => {
  const inv = invariants.find((i) => i.id === id || i.id.startsWith(`${id}.`));
  if (!inv) throw new Error(`unknown invariant ${id}`);
  return inv.check(el);
};
