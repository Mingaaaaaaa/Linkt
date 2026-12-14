import { afterEach, expect, it, vi } from 'vitest';
import { createElementFromAI } from '../src/canvas/components/ai/frame/elementFactory';
import { Renderer } from '../src/canvas/Renderer';
import type { NonDeletedExcalidrawElement } from '../src/canvas/types';
import { copySelectedToSVG } from '../src/canvas/utils/exportUtils';

const state = {
  scrollX: 0,
  scrollY: 0,
  zoom: { value: 1 },
  selectedElementIds: {},
  viewBackgroundColor: '#ffffff',
  showGrid: false,
};
const outline = (backgroundColor?: string) =>
  createElementFromAI(
    {
      type: 'freeDraw',
      points: [
        [0, 0],
        [80, 0],
        [40, 80],
        [0, 0],
      ],
      backgroundColor,
      opacity: 60,
    },
    backgroundColor ?? 'pen',
  ) as NonDeletedExcalidrawElement;

afterEach(() => vi.unstubAllGlobals());

it('SVG 导出闭合折线保留背景色', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await copySelectedToSVG({
    appState: state,
    exportBackground: false,
    elements: [{ ...outline('#229944'), type: 'line' }],
  });
  expect(writeText.mock.calls[0][0]).toContain('fill="#229944"');
});

it('画板只为显式填色的轮廓上色，填充在描边之前', () => {
  const calls: string[] = [];
  const context = new Proxy(
    {
      fill() {
        calls.push(`fill:${this.fillStyle}`);
      },
      fillStyle: '',
      stroke() {
        calls.push('stroke');
      },
    },
    { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) },
  );
  const canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  new Renderer(canvas).render(
    [
      outline('#67c874'),
      outline(),
      { ...outline('#229944'), type: 'line' },
      {
        ...outline('#77ff88'),
        type: 'line',
        points: [
          [0, 0],
          [40, 30],
          [80, 0],
        ],
      },
    ],
    state,
  );
  expect(calls.slice(0, 3)).toEqual(['fill:#67c874', 'stroke', 'stroke']);
  expect(calls.slice(3).filter((call) => call.startsWith('fill:'))).toEqual([
    'fill:#229944',
  ]);
});

it('SVG 导出保留轮廓的填色和透明度', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await copySelectedToSVG({
    appState: state,
    exportBackground: false,
    elements: [outline('#67c874'), outline()],
  });
  const svg = new DOMParser().parseFromString(
    writeText.mock.calls[0][0],
    'image/svg+xml',
  );
  const paths = [...svg.querySelectorAll('path')];
  expect(paths.map((path) => path.getAttribute('fill'))).toEqual([
    '#67c874',
    'none',
  ]);
  expect(paths[0].getAttribute('opacity')).toBe('0.6');
});
