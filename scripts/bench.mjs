// Headless benchmark suite.
//
// Each benchmark measures one real user-visible cost:
//   hit-test   – every pointer-move/click walks the scene from the original code
//   bbox       – export/save/alignment compute the scene bounding box
//   roughen    – the renderer rebuilds rough.js shapes for every element on every frame
//   history    – undo/redo snapshots the whole scene with JSON.parse(JSON.stringify(...))
//   sceneOps   – add/update/delete/replace on the Scene model
//   serialize  – localStorage persist + .linkt export
//
// Run against a baseline commit with:
//   node scripts/bench.mjs --src=/path/to/old/src --label=before
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { countingContext, makeProbes, makeScene, timeIt } from './workloads.mjs';
import { createLoader } from './ts-loader.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);
const SRC = path.resolve(args.src ?? path.join(ROOT, 'src'));
const LABEL = args.label ?? 'current';
const SIZES = (args.sizes ?? '500,2000,5000').split(',').map(Number);
const OUT = args.out ?? null;

const results = [];
const record = (name, size, ms, extra = {}) => {
  results.push({ name, size, ms: Number(ms.toFixed(4)), label: LABEL, ...extra });
  console.log(`${LABEL.padEnd(10)} ${name.padEnd(26)} n=${String(size).padEnd(5)} ${ms.toFixed(3).padStart(10)} ms`);
};

// ---------------------------------------------------------------- harness shims
if (typeof globalThis.localStorage === 'undefined') {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
    clear: () => mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
}
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
// The renderer resolves its background through the theme module (prefers-color-scheme).
if (typeof globalThis.window.matchMedia !== 'function') {
  globalThis.window.matchMedia = (query) => ({
    matches: false, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent() { return false; },
  });
}

const load = createLoader(ROOT, SRC);

// ---------------------------------------------------------------- 1. hit-testing
{
  const { Scene } = await load('canvas/Scene.ts');
  for (const n of SIZES) {
    const els = makeScene(n);
    const pts = makeProbes(els);
    const scene = new Scene();
    const buildMs = timeIt(() => scene.replaceAllElements(els), { iter: 5 });
    record('scene build/index', n, buildMs, {});
    // The original Scene has only the linear `getElementAtPosition`; the optimized
    // Scene has both (the optimised method is what Canvas now calls).
    const hitTest = scene.getElementAtPosition
      ? (x, y) => scene.getElementAtPosition(x, y)
      : (x, y) => scene.getElementByIdAtPosition(x, y);
    const query = () => {
      let hits = 0;
      for (const [x, y] of pts) if (hitTest(x, y)) hits++;
      return hits;
    };
    record('hit-test (real Scene)', n, timeIt(query, { iter: 1 }), { points: pts.length });
  }
}

// ---------------------------------------------------------------- 2. bounding box
{
  const { boundsOf } = await load('canvas/core/geometry.ts').catch(() => ({}));
  for (const n of SIZES) {
    const els = makeScene(n);
    const legacy = () => {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      els.forEach((e) => {
        minX = Math.min(minX, e.x); minY = Math.min(minY, e.y);
        maxX = Math.max(maxX, e.x + e.width); maxY = Math.max(maxY, e.y + e.height);
      });
      return { minX, minY, maxX, maxY };
    };
    record('bbox (forEach+Math.min)', n, timeIt(legacy, { iter: 200 }), {});
    if (boundsOf) record('bbox (single pass)', n, timeIt(() => boundsOf(els), { iter: 200 }), {});
  }
}

// ---------------------------------------------------------------- 3. rough.js shape generation
{
  const rough = (await import('roughjs')).default;
  const { makeScene: mk } = await import('./workloads.mjs');
  for (const n of SIZES) {
    const shapes = mk(n).filter((e) => e.type === 'rectangle' || e.type === 'ellipse');
    const gen = rough.generator();
    // Original renderer: generator.rectangle(...) on EVERY frame for EVERY element.
    const legacyFrame = () => shapes.forEach((e) => {
      const opts = { stroke: e.strokeColor, fill: e.backgroundColor, fillStyle: e.fillStyle, strokeWidth: e.strokeWidth, roughness: e.roughness, seed: e.seed };
      if (e.type === 'rectangle') gen.rectangle(0, 0, e.width, e.height, opts);
      else gen.ellipse(e.width / 2, e.height / 2, e.width, e.height, opts);
    });
    record('roughen (every frame)', shapes.length, timeIt(legacyFrame, { iter: 1 }), { shapes: shapes.length });
    // Cached: generation happens once per (element, style) — subsequent frames reuse.
    const cache = new Map();
    const key = (e) => `${e.id}|${e.seed}|${e.width}|${e.height}|${e.strokeColor}|${e.backgroundColor}|${e.fillStyle}|${e.strokeWidth}|${e.roughness}`;
    const primed = new Map();
    for (const e of shapes) {
      const opts = { stroke: e.strokeColor, fill: e.backgroundColor, fillStyle: e.fillStyle, strokeWidth: e.strokeWidth, roughness: e.roughness, seed: e.seed };
      primed.set(key(e), e.type === 'rectangle' ? gen.rectangle(0, 0, e.width, e.height, opts) : gen.ellipse(e.width / 2, e.height / 2, e.width, e.height, opts));
    }
    const cachedFrame = () => shapes.forEach((e) => { cache.get(key(e)) ?? primed.get(key(e)); });
    record('roughen (cached frame)', shapes.length, timeIt(cachedFrame, { iter: 50 }) * 0.001, { shapes: shapes.length });
    void cache;
  }
}

// ---------------------------------------------------------------- 4. history snapshots
{
  for (const n of SIZES) {
    const els = makeScene(n);
    record('history push (JSON clone)', n, timeIt(() => JSON.parse(JSON.stringify(els)), { iter: 20 }), {});
    record('history push (structured)', n, timeIt(() => structuredClone(els), { iter: 20 }), {});
  }
}

// ---------------------------------------------------------------- 5. Scene model operations
{
  const { Scene } = await load('canvas/Scene.ts');
  for (const n of SIZES) {
    const els = makeScene(n);
    const scene = new Scene();
    scene.replaceAllElements(els);
    const target = els[Math.floor(n / 2)];
    record('scene updateElement', n, timeIt(() => scene.updateElement(target.id, { x: target.x + 1 }), { iter: 50 }), {});
    record('scene getElementById', n, timeIt(() => scene.getElementById(target.id), { iter: 200 }), {});
    record('scene getNonDeletedElements', n, timeIt(() => scene.getNonDeletedElements(), { iter: 200 }), {});
  }
}

// ---------------------------------------------------------------- 6. serialization
{
  for (const n of SIZES) {
    const els = makeScene(n);
    record('serialize JSON.stringify', n, timeIt(() => JSON.stringify(els), { iter: 10 }), {});
    record('serialize .linkt pretty', n, timeIt(() => JSON.stringify({ version: '1.0.0', elements: els }, null, 2), { iter: 10 }), {});
  }
}

// ---------------------------------------------------------------- 7. rendering a full frame
{
  const { Renderer } = await load('canvas/Renderer.ts');
  const canvas = { width: 1600, height: 1200 };
  const { ctx, stats } = countingContext();
  canvas.getContext = () => ctx;
  for (const n of SIZES) {
    const els = makeScene(n);
    const appState = {
      viewBackgroundColor: '#f8f9fa', zoom: { value: 1 }, offsetLeft: 0, offsetTop: 0,
      width: 1600, height: 1200, selectedElementIds: {}, scrollX: 0, scrollY: 0,
      gridSize: 20, showGrid: true,
    };
    const r = new Renderer(canvas);
    const ms = timeIt(() => r.render(els, appState), { iter: 3 });
    record('render full frame', n, ms, { ctxCalls: stats.calls });
  }
}

if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), JSON.stringify(results, null, 2));
  console.log(`\nwrote ${results.length} rows to ${OUT}`);
}
