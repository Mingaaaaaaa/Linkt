// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import React, { act } from 'react';
import fc from 'fast-check';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Scene } from '../src/canvas/Scene';
import { BoundsIndex } from '../src/canvas/core/BoundsIndex';
import type { ExcalidrawElement } from '../src/canvas/types';

/**
 * Regressions reported by the second review round. Each test FAILS on the code as it was
 * before the fix, and asserts the user-visible property that was broken.
 */

const el = (over: Partial<ExcalidrawElement>): ExcalidrawElement => ({
  id: 'a',
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  angle: 0,
  strokeColor: '#000000',
  backgroundColor: '#ffffff',
  fillStyle: 'solid',
  strokeWidth: 1,
  roughness: 1,
  opacity: 100,
  ...over,
});

describe('BLOCKER: getNonDeletedElements must reflect updates immediately', () => {
  it('returns the updated object after updateElement (what the renderer paints)', () => {
    const scene = new Scene();
    scene.replaceAllElements([el({ id: 'a', x: 10, y: 10 })]);
    scene.updateElement('a', { x: 500, y: 600 });
    expect(scene.getElements()[0].x).toBe(500); // list
    expect(scene.getNonDeletedElements()[0].x).toBe(500); // live list (was stale: 10)
  });

  it('property: live and list expose the same element objects after any update', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ id: fc.constantFrom('a', 'b', 'c'), dx: fc.integer({ min: -99, max: 99 }), del: fc.boolean() }),
          { maxLength: 20 },
        ),
        (ops) => {
          const scene = new Scene();
          scene.replaceAllElements([el({ id: 'a' }), el({ id: 'b' }), el({ id: 'c' })]);
          for (const op of ops) {
            if (op.del) scene.deleteElement(op.id);
            else scene.updateElement(op.id, { x: op.dx });
            for (const liveEl of scene.getNonDeletedElements()) {
              const inList = scene.getElements().find((e) => e.id === liveEl.id)!;
              expect(liveEl).toBe(inList); // same object, same values
            }
          }
        },
      ),
    );
  });
});

describe('MAJOR: one creation = one undo entry', () => {
  beforeAll(() => {
    const ctx = new Proxy({}, { get: (_t, p) => (p === 'canvas' ? {} : () => undefined), set: () => true });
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

  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(async () => {
    localStorage.clear();
    vi.resetModules();
    const { default: App } = await import('../src/App');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(App));
      await new Promise((r) => setTimeout(r, 20));
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('creating 3 elements adds exactly 3 undo steps and clears the recording flag', async () => {
    const { useCanvasStore } = await import('../src/store');
    const canvas = container.querySelector('canvas') as HTMLCanvasElement;
    const tool = Array.from(document.querySelectorAll('button')).find((b) =>
      (b.getAttribute('aria-label') ?? '').startsWith('矩形'),
    )!;
    await act(async () => {
      tool.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    const before = useCanvasStore.getState().undoStack.length;
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: 500 + i * 40, clientY: 600, button: 0, buttons: 1, bubbles: true }));
        canvas.dispatchEvent(new MouseEvent('mouseup', { clientX: 500 + i * 40, clientY: 600, button: 0, bubbles: true }));
        await new Promise((r) => setTimeout(r, 15));
      });
    }
    expect(useCanvasStore.getState().undoStack.length - before).toBe(3);
    expect(useCanvasStore.getState().isCurrentlyRecording).toBe(false);
    // one undo reverts exactly one creation
    const count = useCanvasStore.getState().elements.length;
    await act(async () => useCanvasStore.getState().undo());
    expect(useCanvasStore.getState().elements.length).toBe(count - 1);
  });
});

describe('MINOR: spatial index exactness is recomputed per build', () => {
  it('an inexact build does not poison later builds', () => {
    const index = new BoundsIndex();
    // sub-cell element sitting exactly on a cell border -> index marks itself inexact
    index.build([el({ id: 'tiny', x: 256, y: 0, width: 1, height: 1 })]);
    expect(index.hitTest(256, 0)?.id).toBe('tiny');
    // rebuild with ordinary geometry: the index must be exact again
    index.build([el({ id: 'big', x: 10, y: 10, width: 200, height: 200 })]);
    expect(index.isExact).toBe(true);
    expect(index.hitTest(20, 20)?.id).toBe('big');
  });
});
