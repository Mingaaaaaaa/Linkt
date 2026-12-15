// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Interaction-level regression tests for the Canvas. They mount the real App (store,
 * Canvas, hooks) in jsdom and drive real DOM events, asserting on the store — the
 * behaviour a user sees.
 */

beforeAll(() => {
  // jsdom has no 2D canvas: give it a no-op context so the Renderer can run.
  const ctx = new Proxy(
    {},
    { get: (_t, p) => (p === 'canvas' ? {} : () => undefined), set: () => true },
  );
  HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
  // jsdom lacks matchMedia, which the theme store reads at module scope.
  if (typeof window !== 'undefined' && !window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0) as unknown as number) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => clearTimeout(id)) as typeof cancelAnimationFrame;
});

type Store = typeof import('../src/store')['useCanvasStore'];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let useCanvasStore: Store;
let canvas: HTMLCanvasElement;

const mouse = (type: string, x: number, y: number, extra: MouseEventInit = {}) =>
  act(async () => {
    canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, ...extra }));
    await new Promise((r) => setTimeout(r, 10));
  });

/**
 * Picks a toolbar tool by its label prefix (e.g. "选择", "矩形"). Selecting by label
 * rather than by index keeps the test valid when the toolbar gains or reorders buttons.
 */
const pickTool = async (title: string) => {
  const button = Array.from(document.querySelectorAll('button')).find((b) =>
    (b.getAttribute('aria-label') ?? b.getAttribute('title') ?? '').startsWith(title),
  );
  if (!button) throw new Error(`tool ${title} not found; have: ${Array.from(document.querySelectorAll('button')).map((b) => b.getAttribute('aria-label')).join(',')}`);
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
  });
};

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  const React = await import('react');
  const { default: App } = await import('../src/App');
  ({ useCanvasStore } = await import('../src/store'));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(App));
    await new Promise((r) => setTimeout(r, 20));
  });
  canvas = container.querySelector('canvas') as HTMLCanvasElement;
  expect(canvas).toBeTruthy();

  // 空白画布不再自动塞示例元素，这里显式放一个已知矩形作为被测对象
  const { createRectangle } = await import('../src/canvas/ElementUtils');
  await act(async () => {
    useCanvasStore.getState().addElement(
      createRectangle(100, 100, 200, 100, { strokeColor: '#000000' }),
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(useCanvasStore.getState().elements.length).toBe(1);
  await pickTool('选择');
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const rect = () => useCanvasStore.getState().elements.find((e) => e.type === 'rectangle')!;

describe('Canvas pointer interactions', () => {
describe('画板工具', () => {
  const key = (value: string) => act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
  });

  it('菱形支持反向拖拽，默认透明', async () => {
    await pickTool('菱形');
    await mouse('mousedown', 600, 500);
    await mouse('mousemove', 400, 350);
    await mouse('mouseup', 400, 350);
    expect(useCanvasStore.getState().elements.at(-1)).toMatchObject({
      type: 'diamond', x: 400, y: 350, width: 200, height: 150, backgroundColor: 'transparent',
    });
  });

  it('折线单次入栈，Enter 结束，点首点闭合，Esc 取消', async () => {
    await pickTool('折线');
    const vertices = async () => {
      await mouse('mousedown', 500, 400);
      await mouse('mousedown', 400, 300);
      await mouse('mousedown', 600, 300);
    };
    await vertices();
    expect(useCanvasStore.getState().elements).toHaveLength(1);
    await key('Enter');
    const points = [[100, 100], [0, 0], [200, 0]];
    expect(useCanvasStore.getState().elements.at(-1)).toMatchObject({ type: 'line', points });
    await act(async () => { useCanvasStore.getState().undo(); });
    expect(useCanvasStore.getState().elements).toHaveLength(1);
    await vertices();
    await mouse('mousedown', 501, 400);
    expect(useCanvasStore.getState().elements.at(-1)?.points).toEqual([...points, points[0]]);
    await vertices();
    await key('Escape');
    expect(useCanvasStore.getState().elements).toHaveLength(2);
  });

  it('拖动闭合折线起点不丢中间点，首尾仍重合', async () => {
    await pickTool('折线');
    for (const [left, top] of [[500, 400], [400, 300], [600, 300], [500, 400]]) {
      await mouse('mousedown', left, top);
      await mouse('mouseup', left, top);
    }
    await pickTool('选择');
    await mouse('mousedown', 500, 400);
    await mouse('mousemove', 510, 420);
    await mouse('mouseup', 510, 420);
    expect(useCanvasStore.getState().elements.at(-1)?.points).toEqual([[110,120],[0,0],[200,0],[110,120]]);
  });

  it('旋转后缩放固定对角', async () => {
    await mouse('mousedown', 200, 150);
    await mouse('mouseup', 200, 150);
    await pickTool('顺时针旋转');
    await mouse('mousedown', 146, 254);
    await mouse('mousemove', 126, 294);
    await mouse('mouseup', 126, 294);
    expect(rect()).toMatchObject({x:70, y:110, width:240, height:120});
  });

  it('旋转后可点中突出部分，撤销恢复', async () => {
    await mouse('mousedown', 200, 150);
    await mouse('mouseup', 200, 150);
    await pickTool('顺时针旋转');
    expect(rect().angle).toBeCloseTo(Math.PI / 2);
    await mouse('mousedown', 500, 500);
    await mouse('mouseup', 500, 500);
    await mouse('mousedown', 200, 75);
    await mouse('mouseup', 200, 75);
    expect(useCanvasStore.getState().selectedElementIds[rect().id]).toBe(true);
    await act(async () => { useCanvasStore.getState().undo(); });
    expect(rect().angle).toBe(0);
  });

  it('锁定防拖动、删除、擦除和 AI 编辑，解锁后可操作', async () => {
    const { resolveScope } = await import('../src/canvas/components/ai/chat/scope');
    await mouse('mousedown', 200, 150);
    await mouse('mouseup', 200, 150);
    await pickTool('锁定');
    expect(rect().locked).toBe(true);
    const state = useCanvasStore.getState();
    expect(() => resolveScope('board', state.getNonDeletedElements(), [], state)).toThrow();
    await mouse('mousedown', 200, 150);
    await mouse('mousemove', 300, 250);
    await mouse('mouseup', 300, 250);
    await key('Delete');
    await pickTool('橡皮擦');
    await mouse('mousedown', 200, 150);
    await mouse('mouseup', 200, 150);
    expect(useCanvasStore.getState().getNonDeletedElements()[0]).toMatchObject({x:100, y:100, locked:true});
    await pickTool('选择');
    await mouse('mousedown', 200, 150);
    await mouse('mouseup', 200, 150);
    await pickTool('解锁');
    expect(rect().locked).toBe(false);
    await key('Delete');
    expect(useCanvasStore.getState().getNonDeletedElements()).toHaveLength(0);
  });
});

  it('右键菜单使用统一的整行按钮和独立的快捷键列', async () => {
    await mouse('contextmenu', 200, 150, { button: 2 });
    const menu = container.querySelector('.context-menu');
    expect(menu?.querySelectorAll('button.lk-menu-item')).toHaveLength(5);
    expect(menu?.querySelectorAll('.lk-menu-label')).toHaveLength(5);
    expect(menu?.querySelectorAll('.lk-menu-shortcut')).toHaveLength(3);
  });

  it('selects the topmost element under the pointer', async () => {
    await mouse('mousedown', 200, 150, { button: 0, buttons: 1 });
    await mouse('mouseup', 200, 150, { button: 0 });
    const sel = Object.keys(useCanvasStore.getState().selectedElementIds);
    expect(sel).toEqual([rect().id]);
  });

  it('drags the selected element and records one undo step', async () => {
    await mouse('mousedown', 200, 150, { button: 0, buttons: 1 });
    await mouse('mouseup', 200, 150, { button: 0 });
    const before = { x: rect().x, y: rect().y, undo: useCanvasStore.getState().undoStack.length };
    await mouse('mousedown', 200, 150, { button: 0, buttons: 1 });
    await mouse('mousemove', 260, 200, { buttons: 1 });
    await mouse('mouseup', 260, 200, { button: 0 });
    const moved = rect();
    expect(moved.x).toBeCloseTo(before.x + 60, 5);
    expect(moved.y).toBeCloseTo(before.y + 50, 5);
    expect(useCanvasStore.getState().undoStack.length).toBe(before.undo + 1);
  });

  it('undo restores the position and redo re-applies it', async () => {
    await mouse('mousedown', 200, 150, { button: 0, buttons: 1 });
    await mouse('mouseup', 200, 150, { button: 0 });
    const origin = { x: rect().x, y: rect().y };
    await mouse('mousedown', 200, 150, { button: 0, buttons: 1 });
    await mouse('mousemove', 250, 190, { buttons: 1 });
    await mouse('mouseup', 250, 190, { button: 0 });
    await act(async () => useCanvasStore.getState().undo());
    expect([rect().x, rect().y]).toEqual([origin.x, origin.y]);
    await act(async () => useCanvasStore.getState().redo());
    expect(rect().x).toBeCloseTo(origin.x + 50, 5);
  });

  it('creating an element with a tool adds it and selects it', async () => {
    await pickTool('矩形');
    const n = useCanvasStore.getState().elements.length;
    await mouse('mousedown', 900, 700, { button: 0, buttons: 1 });
    await mouse('mouseup', 900, 700, { button: 0 });
    const s = useCanvasStore.getState();
    expect(s.elements.length).toBe(n + 1);
    const created = s.elements[s.elements.length - 1];
    expect(created.type).toBe('rectangle');
    expect(Object.keys(s.selectedElementIds)).toEqual([created.id]);
  });

  it('dragging with a shape tool sizes the element to the drag (not a fixed default)', async () => {
    await pickTool('矩形');
    await mouse('mousedown', 300, 300, { button: 0, buttons: 1 });
    await mouse('mousemove', 480, 420, { buttons: 1 });
    await mouse('mouseup', 480, 420, { button: 0 });
    const s = useCanvasStore.getState();
    const created = s.elements[s.elements.length - 1];
    expect(created.type).toBe('rectangle');
    expect(created.x).toBeCloseTo(300, 0);
    expect(created.y).toBeCloseTo(300, 0);
    expect(created.width).toBeCloseTo(180, 0);
    expect(created.height).toBeCloseTo(120, 0);
  });

  it('dragging an ellipse sizes it to the drag', async () => {
    await pickTool('椭圆');
    await mouse('mousedown', 500, 300, { button: 0, buttons: 1 });
    await mouse('mousemove', 650, 400, { buttons: 1 });
    await mouse('mouseup', 650, 400, { button: 0 });
    const s = useCanvasStore.getState();
    const created = s.elements[s.elements.length - 1];
    expect(created.type).toBe('ellipse');
    expect(created.width).toBeCloseTo(150, 0);
    expect(created.height).toBeCloseTo(100, 0);
  });

  it('eraser deletes the element under the pointer', async () => {
    await pickTool('橡皮擦');
    const n = useCanvasStore.getState().getNonDeletedElements().length;
    await mouse('mousedown', 200, 150, { button: 0, buttons: 1 });
    await mouse('mouseup', 200, 150, { button: 0 });
    expect(useCanvasStore.getState().getNonDeletedElements().length).toBe(n - 1);
  });

  it('marquee selection selects intersecting elements', async () => {
    // 需要至少两个元素才能验证“框选多个”
    const { createEllipse } = await import('../src/canvas/ElementUtils');
    await act(async () => {
      useCanvasStore.getState().addElement(createEllipse(330, 120, 80, 60));
      await new Promise((r) => setTimeout(r, 10));
    });
    await mouse('mousedown', 50, 50, { button: 0, buttons: 1 });
    await mouse('mousemove', 420, 230, { buttons: 1 });
    await mouse('mouseup', 420, 230, { button: 0 });
    const sel = Object.keys(useCanvasStore.getState().selectedElementIds);
    expect(sel.length).toBeGreaterThanOrEqual(2);
  });
});
