// Resolves the application's TypeScript sources the way a bundler would:
// extensionless relative imports, TypeScript syntax stripped with esbuild.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 定位 esbuild：依次尝试直接依赖、pnpm 普通布局、以及构建环境的 .pnpm-virtual
const findEsbuild = () => {
  const candidates = [new URL('../node_modules/esbuild/lib/main.js', import.meta.url)];
  for (const base of ['../node_modules/.pnpm', '../.pnpm-virtual']) {
    const dir = new URL(base, import.meta.url);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith('esbuild@')) {
        candidates.push(new URL(`${base}/${entry}/node_modules/esbuild/lib/main.js`, import.meta.url));
      }
    }
  }
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error('esbuild not installed');
  return found;
};

const esbuildPath = findEsbuild();
const esbuild = (await import(pathToFileURL(esbuildPath.pathname).href)).default ?? (await import(pathToFileURL(esbuildPath.pathname).href));

let instanceCounter = 0;

export function createLoader(root, srcDir) {
  const cache = new Map();
  // Stable per-loader tag: every module imported through THIS loader shares it, and no
  // two loaders share it — so the original and the optimized trees never collapse into
  // one module instance (mixing them would silently compare code against itself).
  const tag = `L${++instanceCounter}`;

  const resolve = (fromFile, spec) => {
    const target = path.resolve(path.dirname(fromFile), spec);
    for (const cand of [target, `${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts')]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    throw new Error(`cannot resolve ${spec} from ${fromFile}`);
  };

  const outPath = (file) => path.join(root, '.bench-tmp', path.relative(srcDir, file).replace(/\.tsx?$/, '.mjs'));

  const compile = (file) => {
    if (cache.has(file)) return outPath(file);
    let code = fs.readFileSync(file, 'utf8');
    code = code.replace(/(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.[^'"]+)\2/g, (m, pre, q, spec) => {
      const resolved = resolve(file, spec);
      compile(resolved);
      let rel = path.relative(path.dirname(outPath(file)), outPath(resolved)).replace(/\.mjs$/, '');
      if (!rel.startsWith('.')) rel = `./${rel}`;
      return `${pre}${q}${rel}.mjs${q}`;
    });
    const out = outPath(file);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const stripped = esbuild.transformSync(code, {
      loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
      format: 'esm',
      target: 'es2022',
    }).code;
    fs.writeFileSync(out, stripped);
    cache.set(file, out);
    return out;
  };

  /** `rel` is relative to srcDir, e.g. "canvas/core/geometry.ts" */
  const modKey = () => process.env.LINKT_MODULE_KEY ?? tag;

  /**
   * `rel` is relative to srcDir. Pass `fresh: true` to get a new module graph instance
   * (a copied source tree is compiled, so module-level singletons are independent).
   */
  return async (rel, { fresh = false } = {}) => {
    const file = path.join(srcDir, rel);
    if (!fs.existsSync(file)) throw new Error(`missing ${file}`);
    if (!fresh) return import(`${pathToFileURL(compile(file)).href}?v=${modKey()}`);
    const copy = path.join(root, '.bench-tmp', 'fresh', `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    fs.cpSync(srcDir, copy, { recursive: true });
    const freshLoader = createLoader(root, copy);
    return freshLoader(rel);
  };
}
