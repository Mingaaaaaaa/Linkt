import { afterEach, expect, it, vi } from 'vitest';
import { snapshotCanvas } from '../src/canvas/components/ai/frame/snapshot';
import { type PaintTarget, paintElement } from '../src/canvas/Renderer';
import type { NonDeletedExcalidrawElement } from '../src/canvas/types';
import {
  copySelectedToSVG,
  exportBounds,
  exportToPNG,
  exportToSVG,
} from '../src/canvas/utils/exportUtils';
import { currentCanvasBackground } from '../src/ui/theme';

const sample: NonDeletedExcalidrawElement = {
  id: 'sample',
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 80,
  height: 40,
  angle: 0,
  backgroundColor: '#72be85',
  strokeColor: '#112233',
  fillStyle: 'solid',
  strokeWidth: 2,
  opacity: 100,
  roughness: 0,
  seed: 42,
};
const appState = {
  scrollX: 0,
  scrollY: 0,
  zoom: { value: 1 },
  viewBackgroundColor: '',
  showGrid: false,
  selectedElementIds: {},
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function svgOf(...elements: NonDeletedExcalidrawElement[]) {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  expect(
    await copySelectedToSVG({
      elements,
      exportBackground: false,
      appState: {
        scrollX: 0,
        scrollY: 0,
        zoom: { value: 1 },
        viewBackgroundColor: '#ffffff',
        showGrid: false,
        selectedElementIds: {},
      },
    }),
  ).toBe(true);
  const svg = new DOMParser().parseFromString(
    writeText.mock.calls[0][0],
    'image/svg+xml',
  );
  expect(svg.querySelector('parsererror')).toBeNull();
  expect(svg.documentElement.getAttribute('style')).toBeNull();
  return svg;
}

it.each(['rectangle', 'diamond', 'ellipse'] as const)(
  '%s 节点先画形状再居中绘制多行文字',
  async (type) => {
    const node = {
      ...sample,
      type,
      width: 220,
      height: 132,
      fontSize: 19,
      text: '退款审核\n是否通过？',
    };
    const calls: string[] = [];
    paintElement(
      {
        drawShape: () => calls.push('shape'),
        renderTextElement: () => calls.push('label'),
      } as unknown as PaintTarget,
      node,
    );
    expect(calls).toEqual(['shape', 'label']);
    const svg = await svgOf(node);
    const spans = [...svg.querySelectorAll('text[text-anchor="middle"] tspan')];
    expect(spans.map((span) => span.textContent)).toEqual([
      '退款审核',
      '是否通过？',
    ]);
    expect(spans[0].getAttribute('x')).toBe('110');
    expect(Number(spans[0].getAttribute('y'))).toBeCloseTo(43.2);
    expect(Number(spans[1].getAttribute('y'))).toBeCloseTo(66);
  },
);

it('无标签的节点和路径不生成占位文字', async () => {
  const svg = await svgOf(
    sample,
    { ...sample, type: 'ellipse', text: ' ' },
    { ...sample, type: 'line', text: '额外标注' },
  );
  expect(svg.querySelector('text')).toBeNull();
});

it('未落笔的元素不出现在 SVG 中，也不撑大画面', async () => {
  const hidden = { ...sample, id: 'future', x: 2000, __aiHidden: true };
  const svg = await svgOf(sample, hidden);
  expect(svg.documentElement.getAttribute('width')).toBe('100');
  expect(svg.querySelectorAll('path[fill="#72be85"]')).toHaveLength(1);
});

it('纯隐藏画面不生成 AI 截图', async () => {
  const hidden = { ...sample, __aiHidden: true };
  const create = vi.spyOn(document, 'createElement');
  expect(await snapshotCanvas([hidden])).toBeNull();
  expect(create).not.toHaveBeenCalledWith('canvas');
});

it('无可见内容时导出失败，不触发成功提示', async () => {
  const options = { elements: [], exportBackground: true, appState };
  await expect(exportToSVG(options)).rejects.toThrow('没有可导出的元素');
  await expect(exportToPNG(options)).rejects.toThrow('没有可导出的元素');
});

it.each([
  [false, false, 300],
  [true, false, 100],
  [true, true, 300],
] as const)(
  '选择状态 %s，忽略选区 %s，导出宽度 %s',
  async (selected, exportWithoutSelection, width) => {
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const elements = [sample, { ...sample, id: 'other', x: 200 }];
    expect(
      await copySelectedToSVG({
        elements,
        exportBackground: false,
        appState: { ...appState, selectedElementIds: { sample: selected } },
        exportWithoutSelection,
      }),
    ).toBe(true);
    const svg = new DOMParser().parseFromString(
      writeText.mock.calls[0][0],
      'image/svg+xml',
    );
    expect(svg.documentElement.getAttribute('width')).toBe(String(width));
  },
);

it('SVG 和画板使用同一主题背景', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await copySelectedToSVG({
    elements: [sample],
    exportBackground: true,
    appState,
  });
  const svg = new DOMParser().parseFromString(
    writeText.mock.calls[0][0],
    'image/svg+xml',
  );
  expect(svg.querySelector('rect')?.getAttribute('fill')).toBe(
    currentCanvasBackground(),
  );
});

it('SVG 包含菱形、图片、旋转与透明度', async () => {
  const dataURL = 'data:image/png;base64,AA==';
  const svg = await svgOf(
    { ...sample, type: 'diamond', angle: Math.PI / 2, opacity: 60 },
    { ...sample, type: 'image', dataURL },
  );
  expect(svg.querySelector('path[fill="#72be85"]')).not.toBeNull();
  expect(svg.querySelector('image')?.getAttribute('href')).toBe(dataURL);
  expect(svg.querySelector('[transform*="rotate(90"]')).not.toBeNull();
  expect(svg.querySelector('[opacity="0.6"]')).not.toBeNull();
});

it('闭合三角形经过所有顶点，不把底边平滑成水滴', async () => {
  const svg = await svgOf({
    ...sample,
    type: 'freeDraw',
    points: [
      [70, 0],
      [140, 160],
      [0, 160],
      [70, 0],
    ],
  });
  expect(svg.querySelector('path')?.getAttribute('d')).toBe(
    'M70 0 L140 160 L0 160 L70 0',
  );
});

it('SVG 保留开放折线两段、画笔曲线和多行居中文字', async () => {
  const points: [number, number][] = [
    [0, 40],
    [40, 0],
    [80, 40],
  ];
  const line = await svgOf({ ...sample, type: 'line', points });
  expect(line.querySelectorAll('path[stroke="#112233"]')).toHaveLength(2);
  const pen = await svgOf({ ...sample, type: 'freeDraw', points });
  expect(pen.querySelector('path')?.getAttribute('d')).toContain('Q');
  const text = {
    ...sample,
    type: 'text' as const,
    text: 'Linkt\n绘图',
    textAlign: 'center' as const,
  };
  const caption = await svgOf(text);
  expect(
    caption.querySelectorAll('text[text-anchor="middle"] tspan'),
  ).toHaveLength(2);
});

it('导出边界覆盖旋转后的矩形和越出尺寸的负坐标路径', () => {
  const rotated = exportBounds([{ ...sample, angle: Math.PI / 2 }], 0);
  expect(rotated?.width).toBeCloseTo(40);
  expect(rotated?.height).toBeCloseTo(80);
  expect(
    exportBounds(
      [
        {
          ...sample,
          type: 'line',
          points: [
            [-70, -40],
            [80, 60],
          ],
        },
      ],
      0,
    ),
  ).toEqual({ x: -70, y: -40, width: 150, height: 100 });
});
