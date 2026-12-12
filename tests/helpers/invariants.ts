// In-repo copies of the exact drawing-command semantics shared by the Renderer,
// so the equivalence check can live in the test suite (no ad-hoc scripts needed).
import { makeScene } from "../../scripts/workloads.mjs";

export interface RecordedOps {
  ops: string[];
  globalAlpha: number;
}

/** Records every 2D-canvas command and style write made by a renderer. */
export const recordingContext = (): { ctx: any; state: RecordedOps } => {
  const state: RecordedOps = { ops: [], globalAlpha: 1 };
  const style = new Map<string, unknown>();
  const ctx = new Proxy(
    {},
    {
      get: (_t, prop: string | symbol) => {
        if (prop === "globalAlpha") return state.globalAlpha;
        if (style.has(prop as string)) return style.get(prop as string);
        if (prop === "canvas") return { width: 1600, height: 1200 };
        return (...args: unknown[]) => {
          state.ops.push(`${String(prop)}(${args.map(fmt).join(",")})`);
        };
      },
      set: (_t, prop: string | symbol, value: unknown) => {
        let v: unknown = value;
        if (prop === "globalAlpha") state.globalAlpha = Number(value);
        if ((prop === "strokeStyle" || prop === "fillStyle") && typeof value === "string") v = normalizeColor(value);
        style.set(prop as string, v);
        state.ops.push(`set:${String(prop)}=${prop === "globalAlpha" ? state.globalAlpha : v}`);
        return true;
      },
    },
  );
  return { ctx, state };
};

const fmt = (a: unknown) => (typeof a === "number" ? Math.round(a * 100) / 100 : String(a));
const normalizeColor = (v: string) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
  return m ? `rgb(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)})` : v;
};

export const APP_STATE = {
  viewBackgroundColor: "#f8f9fa",
  zoom: { value: 1 },
  offsetLeft: 0,
  offsetTop: 0,
  width: 1600,
  height: 1200,
  selectedElementIds: {},
  scrollX: 0,
  scrollY: 0,
  gridSize: 20,
  showGrid: false,
};

export { makeScene };
