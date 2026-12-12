// Deterministic headless workloads that mirror what the Linkt UI actually does.
// Every workload is (a) seeded, (b) independent of React, (c) measurable in isolation.

/** mulberry32 — tiny deterministic PRNG so benchmarks are reproducible. */
export const rng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

const COLORS = ["#1864ab", "#e67700", "#c92a2a", "#2b8a3e", "#000000", "#5f3dc4"];
const FILLS = ["#a5d8ff", "#ffec99", "#ffffff", "#d3f9d8", "#transparent-placeholder"];
const TYPES = ["rectangle", "ellipse", "line", "arrow", "text", "freeDraw"];

/**
 * Builds `n` elements laid out on a grid, mimicking a busy board.
 * `coverage` controls how much of the scene area is occupied (hit-test difficulty).
 */
export const makeScene = (n, { seed = 7, spread = 1 } = {}) => {
  const r = rng(seed);
  const elements = [];
  const side = Math.ceil(Math.sqrt(n));
  for (let i = 0; i < n; i++) {
    const type = pick(r, TYPES);
    const gx = i % side;
    const gy = Math.floor(i / side);
    const cell = 200 * spread;
    const x = gx * cell + r() * 40;
    const y = gy * cell + r() * 40;
    const w = 40 + r() * 140;
    const h = 30 + r() * 110;
    const base = {
      id: `el-${i}`,
      type,
      x,
      y,
      width: w,
      height: h,
      angle: r() < 0.1 ? r() * Math.PI : 0,
      strokeColor: pick(r, COLORS),
      backgroundColor: r() < 0.5 ? pick(r, FILLS).replace("-placeholder", "") : "#ffffff",
      fillStyle: pick(r, ["solid", "hachure", "cross-hatch"]),
      strokeWidth: pick(r, [1, 2, 4]),
      roughness: pick(r, [0, 1, 2]),
      opacity: 100,
      seed: Math.floor(r() * 2000),
    };
    if (type === "text") {
      base.text = `Label ${i}\nsecond line`;
      base.fontSize = pick(r, [14, 16, 20, 24]);
    }
    if (type === "freeDraw") {
      const pts = [];
      const m = 30 + Math.floor(r() * 120);
      for (let k = 0; k < m; k++) pts.push([r() * w, r() * h]);
      base.points = pts;
    }
    elements.push(base);
  }
  return elements;
};

/** Points to probe: element centres, element corners, and random scene points. */
export const makeProbes = (elements, count = 2000, seed = 11) => {
  const r = rng(seed);
  const pts = [];
  for (const el of elements) {
    pts.push([el.x + el.width / 2, el.y + el.height / 2]);
    pts.push([el.x, el.y]);
    pts.push([el.x + el.width, el.y + el.height]);
  }
  for (let i = 0; i < count; i++) pts.push([r() * 3000 - 200, r() * 3000 - 200]);
  return pts;
};

/** Rough canvas context stub that records the work actually issued. */
export const countingContext = () => {
  const stats = { calls: 0, pathOps: 0, fill: 0, stroke: 0, drawImage: 0, fillText: 0, save: 0, restore: 0 };
  const enc = (fn, key) => (...a) => { stats.calls++; stats[key]++; return fn ? fn(...a) : undefined; };
  const ctx = new Proxy(
    {},
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "canvas") return { width: 1600, height: 1200 };
        const counted = ["beginPath", "moveTo", "lineTo", "bezierCurveTo", "quadraticCurveTo", "closePath"];
        if (counted.includes(prop)) return enc(undefined, "pathOps");
        if (prop === "fill") return enc(undefined, "fill");
        if (prop === "stroke") return enc(undefined, "stroke");
        if (prop === "drawImage") return enc(undefined, "drawImage");
        if (prop === "fillText") return enc(undefined, "fillText");
        if (prop === "save") return enc(undefined, "save");
        if (prop === "restore") return enc(undefined, "restore");
        // property writes / reads fall through
        return enc(undefined, "calls");
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      },
    },
  );
  return { ctx, stats };
};

export const timer = () => {
  const { performance } = globalThis;
  return () => performance.now();
};

/** Runs `fn` `iter` times and returns milliseconds per call (median of samples). */
export const timeIt = (fn, { iter = 1, samples = 7 } = {}) => {
  const now = timer();
  // warm-up
  for (let i = 0; i < Math.min(3, iter); i++) fn();
  const per = [];
  for (let s = 0; s < samples; s++) {
    const t0 = now();
    for (let i = 0; i < iter; i++) fn();
    per.push((now() - t0) / iter);
  }
  per.sort((a, b) => a - b);
  return per[Math.floor(per.length / 2)];
};
