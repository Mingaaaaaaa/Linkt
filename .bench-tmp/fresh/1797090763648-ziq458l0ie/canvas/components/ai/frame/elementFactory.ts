import { createRandomId } from '../../../ElementUtils';
import type { ExcalidrawElement } from '../../../types';

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

const isValidColor = (value: unknown): value is string =>
  typeof value === 'string' &&
  (HEX_COLOR.test(value) || value === 'transparent');

const num = (value: unknown, fallback: number) => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * 估算文字元素尺寸，避免 AI 只给出文字却宽高为 0。
 */
export const measureTextElement = (text: string, fontSize: number) => {
  const lines = text.split('\n');
  const maxLineLength = Math.max(...lines.map((line) => line.length), 1);
  return {
    width: Math.ceil(maxLineLength * fontSize * 0.6) + 4,
    height: Math.ceil(lines.length * fontSize * 1.2) + 4,
  };
};

/**
 * 把 AI 输出的任意元素数据整理成画布可以正确渲染和持久化的元素。
 * @param raw AI 元素数据
 * @param id 期望的元素 id
 * @param templateId 如果元素内部声明了 id，保留以保证后续步骤能引用
 */
export const createElementFromAI = (
  raw: Partial<ExcalidrawElement> & Record<string, unknown>,
  id: string,
  templateId?: string,
): ExcalidrawElement => {
  const type = (raw.type || 'rectangle') as ExcalidrawElement['type'];
  const x = num(raw.x, 0);
  const y = num(raw.y, 0);

  const text =
    typeof raw.text === 'string'
      ? raw.text
      : type === 'text'
        ? '文字'
        : undefined;
  const fontSize = raw.fontSize ? num(raw.fontSize, 20) : undefined;
  const textSize = text ? measureTextElement(text, fontSize || 20) : null;

  // freeDraw 的 points 是相对元素坐标
  let width = num(raw.width, 0);
  let height = num(raw.height, 0);
  if (
    type === 'freeDraw' &&
    Array.isArray(raw.points) &&
    raw.points.length > 1
  ) {
    const xs = raw.points.map((p) => num(p[0], 0));
    const ys = raw.points.map((p) => num(p[1], 0));
    width = Math.max(...xs) - Math.min(...xs);
    height = Math.max(...ys) - Math.min(...ys);
  }
  if (textSize && (width <= 0 || height <= 0)) {
    width = textSize.width;
    height = textSize.height;
  }

  const strokeColor = isValidColor(raw.strokeColor)
    ? raw.strokeColor
    : '#1e1e1e';
  const backgroundColor = isValidColor(raw.backgroundColor)
    ? raw.backgroundColor
    : 'transparent';
  const fillStyle =
    raw.fillStyle === 'solid' ||
    raw.fillStyle === 'hachure' ||
    raw.fillStyle === 'cross-hatch'
      ? raw.fillStyle
      : 'solid';

  const element: ExcalidrawElement & {
    fontSize?: number;
    simulatePressure?: boolean;
  } = {
    ...(raw as ExcalidrawElement),
    id: templateId || id,
    type,
    x,
    y,
    width: Math.max(width, type === 'text' || type === 'image' ? width : 0),
    height: Math.max(height, 0),
    angle: num(raw.angle, 0),
    strokeColor,
    backgroundColor,
    fillStyle,
    strokeWidth: clamp(num(raw.strokeWidth, 2), 1, 8),
    roughness: clamp(num(raw.roughness, 1), 0, 4),
    opacity: clamp(num(raw.opacity ?? 100, 100), 0, 100),
    seed: num(raw.seed, Math.floor(Math.random() * 2 ** 31)),
    version: 1,
    lastModified: Date.now(),
    isDeleted: false,
  };

  if (text !== undefined) element.text = text;
  if (fontSize) element.fontSize = fontSize;
  if (type === 'freeDraw') {
    element.simulatePressure = raw.simulatePressure !== false;
    element.points = Array.isArray(raw.points)
      ? (raw.points as Array<[number, number]>)
      : [
          [0, 0],
          [0, 0],
        ];
    element.roughness = 0; // 笔迹直接使用平滑路径
  }
  if (type === 'image') {
    element.opacity = clamp(num(raw.opacity ?? 100, 100), 0, 100);
  }

  return element;
};

export const makeElementId = () => `ai-${createRandomId()}`;

/**
 * 逐帧播放中的“未落笔”标记：元素已在数据中，但暂时不渲染，
 * 等笔迹扫到再显示。只写一个隐藏属性，不修改 opacity 等用户可见属性。
 */
export type HiddenElement = ExcalidrawElement & { __aiHidden?: boolean };

const hiddenKey = '__aiHidden';

export const markHidden = <T extends ExcalidrawElement>(element: T): T => {
  (element as HiddenElement)[hiddenKey] = true;
  return element;
};

export const markVisible = <T extends ExcalidrawElement>(element: T): T => {
  delete (element as HiddenElement)[hiddenKey];
  return element;
};

export const isHidden = (element: ExcalidrawElement) =>
  (element as HiddenElement)[hiddenKey] === true;
