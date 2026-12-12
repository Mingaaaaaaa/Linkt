import type {
  ExcalidrawElement,
  ExcalidrawFreeDrawElement,
} from '../../../types';

export type Pt = [number, number];

/** 菱形（四边形）的笔顺序列，从顶点开始顺时针 */
const diamondPath = (width: number, height: number): Pt[] => [
  [width / 2, 0],
  [width, height / 2],
  [width / 2, height],
  [0, height / 2],
  [width / 2, 0],
];

/** 按闭合顺序采样形状轮廓（相对元素左上角） */
const sampleEllipse = (
  width: number,
  height: number,
  startAngle = -Math.PI / 2,
): Pt[] => {
  const rx = width / 2;
  const ry = height / 2;
  const cx = rx;
  const cy = ry;
  const steps = Math.max(24, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / 6));
  const points: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = startAngle + (i / steps) * Math.PI * 2;
    points.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
  }
  return points;
};

/**
 * 一个元素（含填充）被“画出”时的笔顺序列，每段是相对元素左上角的连续路径。
 * 返回空数组表示无法生成动画，直接瞬时出现。
 */
export const getElementDrawPaths = (element: ExcalidrawElement): Pt[][] => {
  const { width, height } = element;

  switch (element.type) {
    case 'diamond':
      return [diamondPath(width, height)];
    case 'rectangle': {
      const rect: Pt[] = [
        [0, 0],
        [width, 0],
        [width, height],
        [0, height],
        [0, 0],
      ];
      return [rect];
    }
    case 'ellipse':
      return [sampleEllipse(width, height)];
    case 'line':
    case 'arrow':
      // 绑定箭头带路由折线（相对外接盒），笔迹沿真实路径走一遍
      if (
        element.type === 'arrow' &&
        element.points &&
        element.points.length >= 2
      )
        return [element.points.map(([x, y]) => [x, y] as Pt)];
      return [
        [
          [0, 0],
          [width, height],
        ],
      ];
    case 'freeDraw': {
      const element2 = element as ExcalidrawFreeDrawElement;
      const points = (element2.points || []) as Pt[];
      return points.length > 1 ? [points] : [];
    }
    case 'text': {
      // 文字用一条“下划线”笔迹示意书写过程
      const lineY = Math.max(8, height - 6);
      return [
        [
          [0, lineY],
          [width * 0.98, lineY],
        ],
      ];
    }
    default:
      return [];
  }
};

/** 路径总长度 */
export const pathLength = (points: Pt[]) => {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
  }
  return total;
};

/** 按比例截取路径前 t（0..1）的部分 */
export const slicePath = (points: Pt[], t: number): Pt[] => {
  if (points.length === 0) return [];
  const clamped = Math.min(1, Math.max(0, t));
  if (clamped <= 0) return [points[0]];
  if (clamped >= 1) return points;

  const total = pathLength(points);
  const target = total * clamped;
  const result: Pt[] = [points[0]];
  let walked = 0;

  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const segment = Math.hypot(x1 - x0, y1 - y0);
    if (walked + segment >= target) {
      const local = segment === 0 ? 0 : (target - walked) / segment;
      result.push([x0 + (x1 - x0) * local, y0 + (y1 - y0) * local]);
      return result;
    }
    walked += segment;
    result.push(points[i]);
  }
  return result;
};

/** 路径中点（用于“笔尖”位置） */
export const pathTip = (points: Pt[]): Pt =>
  points.length > 0 ? points[points.length - 1] : [0, 0];

const easeInOut = (t: number) =>
  t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
export const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
export const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

/** 根据路径长度估计时长（毫秒），1x 速度 */
export const estimateDrawDuration = (paths: Pt[][]) => {
  const total = paths.reduce((sum, p) => sum + pathLength(p), 0);
  // 基础 260ms + 每 0.55px 1ms，限制在 400..2600ms
  return Math.round(Math.min(2600, Math.max(400, 260 + total * 1.8)));
};

export { easeInOut };
