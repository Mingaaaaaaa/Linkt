import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 定位 esbuild。不同安装方式路径不同，这里按优先级依次尝试：
 * 1. 直接依赖          node_modules/esbuild
 * 2. pnpm 普通扁平布局  node_modules/.pnpm/esbuild@x/node_modules/esbuild
 * 3. 构建环境的 .pnpm-virtual
 * 找不到时返回 null，由调用方跳过依赖它的测试。
 */
const ESBUILD = (() => {
  const candidates: string[] = [path.resolve("node_modules/esbuild/lib/main.js")];

  const pnpmDir = path.resolve("node_modules/.pnpm");
  if (fs.existsSync(pnpmDir)) {
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (entry.startsWith("esbuild@")) {
        candidates.push(path.resolve(pnpmDir, entry, "node_modules/esbuild/lib/main.js"));
      }
    }
  }

  const virtualDir = path.resolve(".pnpm-virtual");
  if (fs.existsSync(virtualDir)) {
    for (const entry of fs.readdirSync(virtualDir)) {
      if (entry.startsWith("esbuild@")) {
        candidates.push(path.resolve(virtualDir, entry, "node_modules/esbuild/lib/main.js"));
      }
    }
  }

  return candidates.find((c) => fs.existsSync(c)) ?? null;
})();

/** esbuild 是否可用于加载模块（不可用时相关测试应跳过） */
export const hasEsbuild = ESBUILD !== null;

/**
 * Loads a TypeScript app module (and its relative imports) as ESM, the way a bundler
 * would: extensionless relative imports are resolved and types are stripped.
 * `srcRoot` lets the same helper load a different copy of the app (e.g. the original).
 */
export async function loadAppModule(srcRoot: string, entry: string): Promise<any> {
  if (!ESBUILD) throw new Error("esbuild not installed");
  const esbuild = await import(pathToFileURL(ESBUILD).href);
  const transform = esbuild.transformSync ?? esbuild.default.transformSync;
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "linkt-load-"));

  const resolve = (fromFile: string, spec: string): string => {
    const base = spec.startsWith("/") ? spec : path.resolve(path.dirname(fromFile), spec);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return base; // bare package specifier: leave for Node's resolver
  };

  const outOf = (file: string) => path.join(outRoot, path.relative(srcRoot, file).replace(/\.tsx?$/, ".mjs"));

  const compile = (file: string): string => {
    const out = outOf(file);
    if (fs.existsSync(out)) return out;
    let code = fs.readFileSync(file, "utf8");
    code = code.replace(/(\bfrom\s*|\bimport\s*\(\s*)(["'])(\.[^"']+)\2/g, (_m, pre, q, spec) => {
      const resolved = resolve(file, spec);
      if (fs.existsSync(resolved)) {
        compile(resolved);
        let rel = path.relative(path.dirname(out), outOf(resolved)).replace(/\.mjs$/, "");
        if (!rel.startsWith(".")) rel = `./${rel}`;
        return `${pre}${q}${rel}.mjs${q}`;
      }
      return `${pre}${q}${spec}${q}`;
    });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(
      out,
      transform(code, { loader: file.endsWith(".tsx") ? "tsx" : "ts", format: "esm", target: "es2022" }).code,
    );
    return out;
  };

  const entryPath = path.join(srcRoot, entry);
  const file = fs.existsSync(entryPath) ? entryPath : resolve(srcRoot, `./${entry}`);
  return import(pathToFileURL(compile(file)).href);
}
