/** Colour handling shared by the renderer, the exporter and the invariant checker. */

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

const HEX3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HEX6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const RGBA_FN =
  /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

/**
 * Parses the colour formats the application can produce:
 * `#rgb`, `#rrggbb`, `rgb(...)`, `rgba(...)` and the CSS keyword `transparent`.
 * Returns null for anything else (the caller decides how to fall back).
 */
export const parseHexColor = (value: string): RGBA | null => {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (v.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const m3 = HEX3.exec(v);
  if (m3) {
    return {
      r: parseInt(m3[1] + m3[1], 16),
      g: parseInt(m3[2] + m3[2], 16),
      b: parseInt(m3[3] + m3[3], 16),
      a: 1,
    };
  }
  const m6 = HEX6.exec(v);
  if (m6) {
    return {
      r: parseInt(m6[1], 16),
      g: parseInt(m6[2], 16),
      b: parseInt(m6[3], 16),
      a: 1,
    };
  }
  const mr = RGBA_FN.exec(v);
  if (mr) {
    const [r, g, b] = [Number(mr[1]), Number(mr[2]), Number(mr[3])];
    const a = mr[4] === undefined ? 1 : Number(mr[4]);
    if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
  }
  return null;
};
