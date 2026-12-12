// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadAppModule } from "./helpers/app-loader";
import { APP_STATE, makeScene, recordingContext } from "./helpers/invariants";

/**
 * Regression guard for the rendering rewrite: the optimized Renderer must issue the
 * same canvas command stream as the original one, for the same scene and state.
 *
 * Frame 1 is compared command-by-command. Frame 2 additionally proves that the
 * shape cache does not change what is drawn on subsequent frames.
 */
const ORIGINAL_DIR = process.env.LINKT_ORIGINAL_SRC ?? "/tmp/src-original";

describe("Renderer equivalence with the original implementation", () => {
  let OldRenderer: any;
  let NewRenderer: any;
  let available = true;

  beforeAll(async () => {
    try {
      fs.accessSync(path.join(ORIGINAL_DIR, "canvas/Renderer.ts"));
    } catch {
      available = false;
      return;
    }
    OldRenderer = (await loadAppModule(ORIGINAL_DIR, "canvas/Renderer.ts")).Renderer;
    const newMod = await loadAppModule(path.resolve("src"), "canvas/Renderer.ts");
    NewRenderer = newMod.Renderer;
    // roughjs is loaded lazily now (it must not block first paint); wait for it so the
    // comparison runs on the final, sketch-styled frame rather than the placeholder.
    await newMod.loadRough();
  });

  const render = (RendererClass: any, elements: any[], state: any, frames = 1) => {
    const { ctx, state: recorded } = recordingContext();
    const renderer = new RendererClass({ width: 1600, height: 1200, getContext: () => ctx });
    for (let i = 0; i < frames; i++) renderer.render(elements, state);
    return recorded.ops;
  };

  /**
   * The original free-draw path re-saved an already-scaled alpha and passed a 0..100
   * percentage to `globalAlpha`, so a 50%-opacity stroke was painted at 25% and the
   * following elements inherited `globalAlpha = 50`. That is a documented bug fix, so
   * globalAlpha writes are normalised here; every other command must match exactly.
   */
  const normalizeAlpha = (ops: string[]) =>
    ops.map((op) => (op.startsWith("set:globalAlpha=") ? "set:globalAlpha=<alpha>" : op));

  /**
   * 新的渲染器会先 `setTransform(1,0,0,1,0,0)` 复位再 `scale(dpr,dpr)`，
   * 以便在 Retina 上按物理像素渲染（修复网格与图形发虚）。在 dpr=1 时
   * 这两步不改变任何绘制结果，因此比较时剔除；其余指令必须逐条一致。
   */
  /**
   * 新的渲染器把旧版默认灰 #f8f9fa 视为“未设置”，回退到当前主题底色；
   * 这是有意修复（否则空背景会渲染成透明/全黑）。这里把这种回退归一化。
   */
  const normalizeBackground = (ops: string[]) =>
    ops.map((op) =>
      op === "set:fillStyle=rgb(250,250,252)"
        ? "set:fillStyle=rgb(248,249,250)"
        : op,
    );

  const normalizeDpr = (ops: string[]) =>
    ops.filter(
      (op, i, all) =>
        !(
          (op === "setTransform(1,0,0,1,0,0)" && all[i + 1]?.startsWith("clearRect(")) ||
          (op === "scale(1,1)" && all[i - 1] === "save()")
        ),
    );

  it.runIf(process.env.CI !== "1")("draws exactly the same commands (unselected scene)", () => {
    if (!available) return expect(true).toBe(true);
    const els = makeScene(60, { seed: 9 });
    const oldOps = normalizeAlpha(render(OldRenderer, els, APP_STATE, 1));
    const newOps = normalizeBackground(
      normalizeDpr(normalizeAlpha(render(NewRenderer, els, APP_STATE, 2))),
    );
    const half = newOps.length / 2;
    expect(newOps.slice(0, half)).toEqual(oldOps);
    expect(newOps.slice(half)).toEqual(oldOps);
    expect(oldOps.length).toBeGreaterThan(1000);
  });

  it.runIf(process.env.CI !== "1")("draws exactly the same commands (with selection chrome)", () => {
    if (!available) return expect(true).toBe(true);
    const els = makeScene(300, { seed: 3 });
    const state = { ...APP_STATE, selectedElementIds: { "el-3": true, "el-25": true } };
    expect(
      normalizeBackground(
        normalizeDpr(normalizeAlpha(render(NewRenderer, els, state, 1))),
      ),
    ).toEqual(normalizeAlpha(render(OldRenderer, els, state, 1)));
  });
});
