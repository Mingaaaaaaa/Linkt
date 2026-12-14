import type { ArrowBinding, ExcalidrawElement } from '../types';

export type { ArrowBinding } from '../types';

/**
 * 箭头绑定 + 障碍感知正交路由。
 *
 * 设计目标（参考 Smart Excalidraw / exca-mcp）：
 * - 模型只表达「A 连到 B」的语义，几何全部由这里算；
 * - 箭头端点垂直吸附在矩形/菱形/椭圆的上下左右四边（中点附近），不斜插；
 * - 拐点用 Manhattan A* 在网格上寻路，绕开其它元素并保持 15px 间隙，尽量少转弯。
 *
 * 本模块是纯函数：不读写全局状态、不碰 canvas、相同输入永远得到相同输出，
 * 因此可以直接在 Node 里做单元测试。
 */

// ---------------------------------------------------------------- 常量

/** 箭头与被绑定元素、障碍元素之间保留的默认间隙（px） */
export const ARROW_CLEARANCE = 15;
/** A* 网格步长（px）：只影响搜索精度，不影响最终几何 */
export const ROUTER_GRID = 10;
/** 寻路代价：每走一步 1，拐一个弯额外付出（让路径尽量少转弯） */
const TURN_COST = 2;
/** 首次搜索越出起终点包围盒的最大外扩步数 */
const ROUTER_PADDING = 10;
/** 首次失败后外扩重试的额外步数（目标元素被外层「框」围住时需要绕出去） */
const ROUTER_PADDING_GROWTH = 8;
/** 最多搜索次数（含首次） */
const ROUTER_ATTEMPTS = 4;
/** 网格单轴最大格数，超出后放弃搜索 */
const ROUTER_MAX_CELLS = 2000;

/** 可选边的组合：先「面对面」的上下/左右，再相邻边 */
export const SIDE_COMBINATIONS: ReadonlyArray<readonly [RouteSide, RouteSide]> =
  [
    ['top', 'bottom'],
    ['right', 'left'],
    ['top', 'left'],
    ['top', 'right'],
    ['bottom', 'left'],
    ['bottom', 'right'],
  ];

// ---------------------------------------------------------------- 类型

/** 元素的四条边 */
export type RouteSide = 'top' | 'right' | 'bottom' | 'left';

/** 场景坐标中的一个点（与 ExcalidrawElement.points 的元素结构一致） */
export type RoutePoint = [number, number];

/** 固定某一端（边 + 锚点），用于「拖动中的一端重新选边」 */
export interface FixedEndpoint {
  side: RouteSide;
  focus: number;
}

export interface RouteContext {
  /** 参与避障的元素；调用方负责排除箭头自身、被绑定的两端以及隐藏/删除元素 */
  obstacles?: readonly ExcalidrawElement[];
  /** 与障碍、被绑定元素之间的间隙，缺省 `ARROW_CLEARANCE` */
  clearance?: number;
  /** 固定 a 端（start 连着的元素那一端）的边与锚点 */
  fixedStart?: FixedEndpoint;
  /** 固定 b 端（end 连着的元素那一端）的边与锚点 */
  fixedEnd?: FixedEndpoint;
}

export interface RouteEnd {
  elementId: string;
  side: RouteSide;
  focus: number;
  /** 箭头端点：紧贴元素边、位于边的中点区域 */
  point: RoutePoint;
  /** 出入方向：上/左边为 -1，下/右边为 +1（箭头垂直进出该边） */
  direction: 1 | -1;
}

/** 计算出的连接几何 */
export interface ArrowRoute {
  start: RouteEnd;
  end: RouteEnd;
  /** 正交折线（场景坐标，start → end），首尾为两个端点，没有重复点 */
  points: RoutePoint[];
  /** 路径长度 */
  length: number;
  /** 转弯次数 */
  turns: number;
}

/** 绑定目标：元素 + 可选锚点（缺省自动取中点） */
export interface BindingTarget {
  element: ExcalidrawElement;
  focus?: number;
  side?: RouteSide;
}

/** 路由结果写回箭头元素的几何 */
export interface BoundArrowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  points: RoutePoint[];
}

// ---------------------------------------------------------------- 基础工具

const SIDE_NORMAL: Record<RouteSide, readonly [number, number]> = {
  top: [0, -1],
  right: [1, 0],
  bottom: [0, 1],
  left: [-1, 0],
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const isValidBox = (el: ExcalidrawElement) =>
  [el.x, el.y, el.width, el.height].every(Number.isFinite) &&
  el.width >= 0 &&
  el.height >= 0;

/** 元素是否隐藏（AI 逐帧落笔前）或已删除：既不避障也不可绑定 */
const isHiddenOrDeleted = (el: ExcalidrawElement) =>
  el.isDeleted === true ||
  (el as ExcalidrawElement & { __aiHidden?: boolean }).__aiHidden === true;

/** 箭头是否有任一端绑定着元素；未绑定箭头与普通线条完全不受路由影响 */
export const isBoundArrow = (el: ExcalidrawElement): boolean =>
  el.type === 'arrow' && (el.startBinding != null || el.endBinding != null);

/** 能否作为绑定目标：可见、几何合法、非箭头（矩形/菱形/椭圆/文字/图片都行） */
/** 能否作为箭头的绑定目标：除箭头本身以外的可见、几何有效的元素 */
export const isBindable = (el: ExcalidrawElement) =>
  el.type !== 'arrow' && !isHiddenOrDeleted(el) && isValidBox(el);

const validFocus = (focus: number | undefined): number | undefined =>
  typeof focus === 'number' && Number.isFinite(focus)
    ? clamp(focus, -1, 1)
    : undefined;

/**
 * 归一化锚点 → 局部坐标：focus ∈ [-1, 1] 映射到 [0, size]。
 * 注意在这里**不做夹取**：元素缩小后原来的 focus 可能指向角点之外，
 * 此时仍按原方向在边的延长线上取点（与 Excalidraw 的「按边延展」一致），
 * 再由 edgePoint 夹到元素边界内。
 */
const localCoord = (focus: number, size: number) => (size * (focus + 1)) / 2;

/**
 * 某条边在 focus 处的接触点（场景坐标）= 箭头端点要垂直贴住的点。
 *
 * 矩形/菱形：边是直线，(0, ±1) 恰好是角点，因此 focus 夹在 [0, 1]；
 * 椭圆：边是曲线，focus 按四分之一弧参数映射，focus = 0 落在弧的极值点，
 * 保证端点始终在外接盒边界上，箭头在附近保持水平/竖直。
 */
const edgePoint = (
  el: ExcalidrawElement,
  side: RouteSide,
  focus: number,
): RoutePoint => {
  const w = el.width;
  const h = el.height;
  const t = (clamp(focus, -1, 1) * Math.PI) / 2;
  if (el.type === 'ellipse') {
    if (side === 'top' || side === 'bottom')
      return [
        el.x + w / 2 + (w / 2) * Math.sin(t),
        side === 'top' ? el.y : el.y + h,
      ];
    return [
      side === 'left' ? el.x : el.x + w,
      el.y + h / 2 + (h / 2) * Math.sin(t),
    ];
  }
  // 锚点可能落在角点之外：夹到该边范围内，保证端点仍在边上
  const ux = clamp(localCoord(focus, w), 0, w);
  const uy = clamp(localCoord(focus, h), 0, h);
  switch (side) {
    case 'top':
      return [el.x + ux, el.y];
    case 'bottom':
      return [el.x + ux, el.y + h];
    case 'left':
      return [el.x, el.y + uy];
    default:
      return [el.x + w, el.y + uy];
  }
};

/** 入口/出口方向：下/右边为 +1，上/左边为 -1 */
const directionOf = (side: RouteSide): 1 | -1 =>
  side === 'right' || side === 'bottom' ? 1 : -1;

const makeEnd = (
  el: ExcalidrawElement,
  side: RouteSide,
  focus: number,
): RouteEnd => ({
  elementId: el.id,
  side,
  focus,
  point: edgePoint(el, side, focus),
  direction: directionOf(side),
});

/**
 * 候选边的枚举顺序：先试几何上最「正对」的组合，连不通再换下一个。
 *
 *  1. 上→下、右→左：面对面的正对边（两端取边中点附近，最短最自然）；
 *  2. 下→右、上→右、上→左、下→左：相邻边，对方偏在某个斜向时使用
 *     （与阅读方向右上→左下一致，避免斜向时绕到目标背后）；
 *  3. 反方向（从对方背面绕出去）与同一侧的兜底组合：只在元素互相包含、
 *     前两类都连不通时才会用到。
 *
 * 选择完全由这张固定表与「是否连得通」决定：同一张表在任何运行时、
 * 任何元素位置下结果都一致，不会出现「同样布局有时选上边、有时选左边」。
 */
const ROUTE_ORDERS: ReadonlyArray<readonly [RouteSide, RouteSide]> = [
  // 正对面
  ['top', 'bottom'],
  ['right', 'left'],
  // 相邻边
  ['bottom', 'right'],
  ['top', 'right'],
  ['top', 'left'],
  ['bottom', 'left'],
  // 反方向
  ['bottom', 'top'],
  ['left', 'right'],
  ['left', 'top'],
  ['right', 'top'],
  ['left', 'bottom'],
  ['right', 'bottom'],
  // 同一侧（兜底）
  ['top', 'top'],
  ['bottom', 'bottom'],
  ['left', 'left'],
  ['right', 'right'],
];

/** 表里「正对面 + 相邻边」的数量：前这么多个候选是首选 */
const PRIMARY_PAIRS = SIDE_COMBINATIONS.length;

interface Candidate {
  start: RouteEnd;
  end: RouteEnd;
}

/** 按 ROUTE_ORDERS 枚举边组合（固定端优先） */
const buildCandidates = (
  a: ExcalidrawElement,
  b: ExcalidrawElement,
  aFocus: number | undefined,
  bFocus: number | undefined,
  fixedStart?: FixedEndpoint,
  fixedEnd?: FixedEndpoint,
): Candidate[] => {
  const out: Candidate[] = [];
  for (const [sa, sb] of ROUTE_ORDERS) {
    if (fixedStart && fixedStart.side !== sa) continue;
    if (fixedEnd && fixedEnd.side !== sb) continue;
    const start = makeEnd(a, sa, fixedStart?.focus ?? aFocus ?? 0);
    const end = makeEnd(b, sb, fixedEnd?.focus ?? bFocus ?? 0);
    out.push({ start, end });
  }
  return out;
};

// ---------------------------------------------------------------- A* 网格

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 方向索引：右/下/左/上 为 0..3，斜向为 4..7；4..7 的反向是 (dir + 2) % 4 + 4 */
type Direction = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

const DIR_COUNT = 8;

/**
 * 8 个行进方向：0..3 为右/下/左/上，4..7 为 45° 斜向。
 * 斜向只是网格内部的「近路」，最终的折线会被拉直成正交线段（见 straighten）。
 */
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
];

/** 方向的反向 */
const oppositeDir = (dir: number): Direction =>
  (dir < 4 ? (dir + 2) % 4 : ((dir - 4 + 2) % 4) + 4) as Direction;

/** 边 → 出发方向 */
const dirIndex = (side: RouteSide): Direction => {
  switch (side) {
    case 'right':
      return 0;
    case 'bottom':
      return 1;
    case 'left':
      return 2;
    default:
      return 3;
  }
};

/** 每个网格点有 8 个「来向」槽位：状态 = 位置 + 行进方向，这样拐弯能计入代价 */
const STATE_STRIDE = DIR_COUNT;

/** 斜向的代价倍率：比正交略贵，使「对称的 Z 形」优于斜向绕行 */
const DIAGONAL_COST = 1.3;

/** 二叉最小堆：A* 开放集 */
class MinHeap {
  private items: number[] = [];
  private keys: number[] = [];

  get size() {
    return this.items.length;
  }

  push(item: number, key: number) {
    this.items.push(item);
    this.keys.push(key);
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent] <= this.keys[i]) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): number {
    const top = this.items[0];
    const lastItem = this.items.pop() as number;
    const lastKey = this.keys.pop() as number;
    if (this.items.length > 0) {
      this.items[0] = lastItem;
      this.keys[0] = lastKey;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let best = i;
        if (l < this.items.length && this.keys[l] < this.keys[best]) best = l;
        if (r < this.items.length && this.keys[r] < this.keys[best]) best = r;
        if (best === i) break;
        this.swap(i, best);
        i = best;
      }
    }
    return top;
  }

  private swap(i: number, j: number) {
    [this.items[i], this.items[j]] = [this.items[j], this.items[i]];
    [this.keys[i], this.keys[j]] = [this.keys[j], this.keys[i]];
  }
}

/**
 * Manhattan A* 正交路由。
 *
 * - 障碍是元素按 `clearance` 膨胀后的矩形（含边界），落在其中的网格点不可走；
 * - 起点是箭头从 a 边垂直伸出 `clearance` 后的点，终点是进入 b 边之前的点，
 *   两端由调用方拼上直达 stub，从而保证「垂直出入」；
 * - 搜索范围只在两个端点包围盒外扩 `padding` 步的矩形内，
 *   画布很大时也只生成小面积的网格；
 * - 无解返回 null（调用方不会绕过障碍硬连）。
 */
const astar = (
  start: RoutePoint,
  startDir: Direction,
  end: RoutePoint,
  blocked: readonly Box[],
  padding: number,
): { points: RoutePoint[]; goalDir: Direction } | null => {
  const g = ROUTER_GRID;
  const pad = padding * g;
  const minX = Math.floor(Math.min(start[0], end[0]) - pad);
  const maxX = Math.ceil(Math.max(start[0], end[0]) + pad);
  const minY = Math.floor(Math.min(start[1], end[1]) - pad);
  const maxY = Math.ceil(Math.max(start[1], end[1]) + pad);
  const cols = Math.floor((maxX - minX) / g) + 1;
  const rows = Math.floor((maxY - minY) / g) + 1;
  if (cols <= 0 || rows <= 0) return null;
  if (cols > ROUTER_MAX_CELLS || rows > ROUTER_MAX_CELLS) return null;

  // 可行走表：1 = 可走
  const free = new Uint8Array(cols * rows).fill(1);
  for (const b of blocked) {
    const x1 = Math.max(0, Math.floor((b.x1 - minX) / g));
    const x2 = Math.min(cols - 1, Math.ceil((b.x2 - minX) / g));
    const y1 = Math.max(0, Math.floor((b.y1 - minY) / g));
    const y2 = Math.min(rows - 1, Math.ceil((b.y2 - minY) / g));
    for (let y = y1; y <= y2; y++)
      for (let x = x1; x <= x2; x++) free[y * cols + x] = 0;
  }

  const sx = Math.round((start[0] - minX) / g);
  const sy = Math.round((start[1] - minY) / g);
  const ex = Math.round((end[0] - minX) / g);
  const ey = Math.round((end[1] - minY) / g);
  if (sx < 0 || sy < 0 || sx >= cols || sy >= rows) return null;
  if (ex < 0 || ey < 0 || ex >= cols || ey >= rows) return null;
  // 端点落在障碍里（例如被别的元素压住）时无解
  if (!free[sy * cols + sx] || !free[ey * cols + ex]) return null;

  const total = cols * rows * STATE_STRIDE;
  const gScore = new Float64Array(total).fill(Infinity);
  const parent = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const heap = new MinHeap();
  const heuristic = (cx: number, cy: number) =>
    Math.max(Math.abs(cx - ex), Math.abs(cy - ey));

  const startState = (sy * cols + sx) * STATE_STRIDE + startDir;
  gScore[startState] = 0;
  heap.push(startState, heuristic(sx, sy));

  let goalState = -1;
  while (heap.size > 0) {
    const state = heap.pop();
    if (closed[state]) continue;
    closed[state] = 1;
    const dir = (state % STATE_STRIDE) as Direction;
    const cell = (state - dir) / STATE_STRIDE;
    const cx = cell % cols;
    const cy = (cell - cx) / cols;
    if (cx === ex && cy === ey) {
      goalState = state;
      break;
    }
    for (let nd = 0 as Direction; nd < DIR_COUNT; nd = (nd + 1) as Direction) {
      if (nd === oppositeDir(dir)) continue; // 不走回头路
      const nx = cx + DIRS[nd][0];
      const ny = cy + DIRS[nd][1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      if (!free[ny * cols + nx]) continue;
      const next = (ny * cols + nx) * STATE_STRIDE + nd;
      if (closed[next]) continue;
      const step = nd < 4 ? 1 : DIAGONAL_COST;
      const tentative = gScore[state] + step + (nd === dir ? 0 : TURN_COST);
      if (tentative < gScore[next]) {
        gScore[next] = tentative;
        parent[next] = state;
        heap.push(next, tentative + DIAGONAL_COST * heuristic(nx, ny));
      }
    }
  }

  if (goalState === -1) return null;
  const path: RoutePoint[] = [];
  for (let state = goalState; state !== -1; state = parent[state]) {
    const cell = (state - (state % STATE_STRIDE)) / STATE_STRIDE;
    const cx = cell % cols;
    const cy = (cell - cx) / cols;
    path.push([cx * g + minX, cy * g + minY]);
  }
  path.reverse();
  return { points: path, goalDir: (goalState % STATE_STRIDE) as Direction };
};

// ---------------------------------------------------------------- 折线整理

/** 去掉重复点（保留首尾） */
const dedupe = (points: readonly RoutePoint[]): RoutePoint[] => {
  const out: RoutePoint[] = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (!last || !samePoint(last, point)) out.push([point[0], point[1]]);
  }
  return out;
};

/**
 * 合并重复点与共线点，压成「拐点序列」。
 * stub 与网格路径首尾相接时必然出现重复的共线点，这里统一整理。
 */
export const simplifyPath = (points: readonly RoutePoint[]): RoutePoint[] => {
  const out = dedupe(points);
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1];
    const b = out[i];
    const c = out[i + 1];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const along = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
    if (Math.abs(cross) < 1e-6 && along > 0) out.splice(i, 1);
  }
  return out;
};

const samePoint = (p: RoutePoint, q: RoutePoint) =>
  Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;

/** 正交折线长度（Manhattan，相邻点之间的 L1 距离之和） */
export const routeLength = (points: readonly RoutePoint[]) => {
  let total = 0;
  for (let i = 1; i < points.length; i++)
    total +=
      Math.abs(points[i][0] - points[i - 1][0]) +
      Math.abs(points[i][1] - points[i - 1][1]);
  return total;
};

/**
 * 路径的真实路程：相邻点之间的 L1 距离之和。
 * 对折线而言它就是「起终点 Manhattan 距离 + 每次绕行多走的路」，
 * 用来在不同边组合之间选最短的那条。
 */
export const routeTravel = (points: readonly RoutePoint[]) =>
  routeLength(simplifyPath(points));

/** 折线的拐弯次数 */
export const routeTurns = (points: readonly RoutePoint[]) =>
  countTurns(simplifyPath(points));

/** 已整理的折线的拐弯次数 */
const countTurns = (clean: readonly RoutePoint[]) => {
  let turns = 0;
  for (let i = 1; i < clean.length - 1; i++) {
    const inHorizontal = clean[i][1] === clean[i - 1][1];
    const outHorizontal = clean[i + 1][1] === clean[i][1];
    if (inHorizontal !== outHorizontal) turns++;
  }
  return turns;
};

// ---------------------------------------------------------------- 折线拉直

/**
 * 正交路径的坐标表示：轨迹依次经过 `xs[0] ↓ ys[0] → xs[1] ↓ ys[1] …`
 * （竖线开头），或 `ys[0] → xs[0] ↓ ys[1] → xs[1] …`（横线开头）。
 *
 * 实际用到的输入总是竖线开头（首段是竖直 stub），但两种都支持，
 * 这样函数本身是通用的，也方便单独测试。
 */
interface OrthoPath {
  xs: number[];
  ys: number[];
  startVertical: boolean;
  origin: RoutePoint;
}

const sameNumber = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/**
 * 解析折线。首段方向由调用方给出（箭头的边决定），不能按「点 0→1」猜：
 * 首段短到被并掉之后，第 0、1 个点的连线可能已经换了方向。
 * 含斜段（兜底 L 形）时返回 null。
 */
const parseOrtho = (
  points: readonly RoutePoint[],
  startVertical: boolean,
): OrthoPath | null => {
  const clean = simplifyPath(points);
  if (clean.length < 2) return null;
  for (let i = 1; i < clean.length; i++)
    if (clean[i][0] !== clean[i - 1][0] && clean[i][1] !== clean[i - 1][1])
      return null;
  if ((clean[0][0] === clean[1][0]) !== startVertical) return null;
  const xs: number[] = [clean[0][0]];
  const ys: number[] = [clean[0][1]];
  for (let i = 1; i < clean.length - 1; i++) {
    if (clean[i][0] === clean[i - 1][0]) xs.push(clean[i][0]);
    else ys.push(clean[i][1]);
  }
  if (startVertical) ys.push(clean[clean.length - 1][1]);
  else xs.push(clean[clean.length - 1][0]);
  return { xs, ys, startVertical, origin: clean[0] };
};

/** 坐标表示 → 折线 */
const toPolyline = (path: OrthoPath): RoutePoint[] => {
  const { xs, ys, startVertical } = path;
  const out: RoutePoint[] = [[path.origin[0], path.origin[1]]];
  if (startVertical) {
    for (let i = 0; i < ys.length; i++) {
      out.push([xs[i] ?? path.origin[0], ys[i]]);
      out.push([xs[i + 1] ?? path.origin[0], ys[i]]);
    }
  } else {
    for (let i = 0; i < xs.length; i++) {
      out.push([xs[i], ys[i] ?? path.origin[1]]);
      out.push([xs[i], ys[i + 1] ?? path.origin[1]]);
    }
  }
  return out;
};

/**
 * 折线的「端点约束」：首尾两个 stub 的方向与长度。拉直只允许改动中间的线，
 * 结束时把这两段原样接回去，这样箭头在元素边附近始终垂直。
 */
interface StubEnds {
  startDir: number;
  startLen: number;
  endDir: number;
  endLen: number;
}

/** 从折线（或网格路径）里读出首尾两段的方向与长度 */
const stubEndsOf = (points: readonly RoutePoint[]): StubEnds | null => {
  if (points.length < 3) return null;
  const [a, b] = points;
  const startVertical = a[0] === b[0];
  const startLen = startVertical ? b[1] - a[1] : b[0] - a[0];
  const endPoint = points[points.length - 1];
  const beforeEnd = points[points.length - 2];
  const endVertical = beforeEnd[0] === endPoint[0];
  const endLen = endVertical
    ? endPoint[1] - beforeEnd[1]
    : endPoint[0] - beforeEnd[0];
  return {
    startDir: Math.sign(startLen),
    startLen: Math.abs(startLen),
    endDir: Math.sign(endLen),
    endLen: Math.abs(endLen),
  };
};

/**
 * 把 A* 的网格折线拉直成正交折线（L1 平滑 + 矩形拐角吸附）。
 *
 * 网格是 8 连通的，原始路径里因此有 45° 斜段和跟随障碍的锯齿。
 * 在**网格坐标**上做两种「线段方向不变」的操作，反复到稳定：
 *
 * 1. **对齐压实**：把一条线挪到隔一位的同向线上（`xs[i] → xs[i±2]`），
 *    斜向近路留下的一整排小步被压成直线；
 * 2. **矩形拐角吸附**：绕过矩形障碍时，拐角会被网格对齐到障碍边沿外一格，
 *    这里把它吸到障碍角落（`clearance` 外沿）上，路径变成贴着障碍的直角。
 *
 * 网格只负责判断「哪里能走」，最终坐标交给连续几何决定；首尾 stub
 * 的方向与长度最后被原样恢复，箭头因此始终垂直出入元素。
 */
const straighten = (
  points: readonly RoutePoint[],
  startVertical: boolean,
): RoutePoint[] => {
  const ends = stubEndsOf(points);
  const parsed = parseOrtho(points, startVertical);
  if (!ends || !parsed) return simplifyPath([...points]);
  // 路径只有一条「同向线」时不可能再压实，直接返回网格路径
  if (parsed.xs.length <= 1 || parsed.ys.length <= 1)
    return simplifyPath([...points]);
  const limit = (parsed.xs.length + parsed.ys.length) * 4 + 8;
  for (let pass = 0; pass < limit; pass++) {
    if (collapsePass(parsed)) continue;
    break;
  }
  return simplifyPath(restoreStubs(parsed, ends));
};

/**
 * 对齐压实：`xs[i]` 滑到 `xs[i±2]`、`ys[i]` 滑到 `ys[i±2]`。
 * 两条同向线重合后中间那对拐点消失；首尾 stub 所在的线不参与。
 */
const collapsePass = (path: OrthoPath): boolean => {
  const axes = [
    { lines: path.xs, stubAt: path.startVertical ? 'start' : 'end' },
    { lines: path.ys, stubAt: path.startVertical ? 'end' : 'start' },
  ] as const;
  for (const { lines, stubAt } of axes) {
    for (let i = 0; i < lines.length; i++) {
      if (!canMove(i, lines.length, stubAt)) continue;
      for (const j of [i - 2, i + 2]) {
        if (j < 0 || j >= lines.length) continue;
        if (sameNumber(lines[j], lines[i])) continue;
        lines[i] = lines[j];
        return true;
      }
    }
  }
  return false;
};

/**
 * 恢复首尾 stub：拉直可能把首段 / 末段与相邻线对齐，这里按原方向、原长度
 * 重新伸出。首段方向由起点所在的边决定，末段方向由终点所在的边决定，
 * 因此箭头始终垂直出入元素；若拉直后末段与终点共轴，则在终点前补一个
 * 拐点形成垂直的最后一段。
 *
 * 首段与末段方向不同的两种情况（竖线开头 ↔ 横线开头）分别处理。
 */
const restoreStubs = (path: OrthoPath, ends: StubEnds): RoutePoint[] => {
  const poly = toPolyline(path);
  if (poly.length === 0) return poly;
  const verticalStart = path.startVertical;
  const origin = poly[0];
  const last = poly[poly.length - 1];
  // 1. 首段：poly[1] 的另一个坐标与 origin 相同，只沿一个轴延伸
  if (poly.length > 1) {
    poly[1] = verticalStart
      ? [origin[0], origin[1] + ends.startDir * ends.startLen]
      : [origin[0] + ends.startDir * ends.startLen, origin[1]];
  }
  // 2. 末段：竖线开头时末段沿 x，否则沿 y
  if (poly.length >= 3) {
    const beforeLast = poly[poly.length - 2];
    const endAlongX = verticalStart;
    const collinear = endAlongX
      ? beforeLast[1] === last[1]
      : beforeLast[0] === last[0];
    if (collinear) {
      const junction: RoutePoint = endAlongX
        ? [last[0] - ends.endDir * ends.endLen, last[1]]
        : [last[0], last[1] - ends.endDir * ends.endLen];
      poly.splice(poly.length - 1, 0, junction);
    } else if (endAlongX) {
      beforeLast[0] = last[0] - ends.endDir * ends.endLen;
    } else {
      beforeLast[1] = last[1] - ends.endDir * ends.endLen;
    }
  }
  return poly;
};

/** 线 i 能否移动：首条线在「竖线开头 / 横线结尾」等组合里由 stub 钉死 */
const canMove = (i: number, length: number, stubAt: 'start' | 'end') =>
  !(stubAt === 'start' && i === 0) && !(stubAt === 'end' && i === length - 1);

/** stub：箭头从接触点沿边的法线向外伸出的第一段 */
const stubOf = (
  point: RoutePoint,
  side: RouteSide,
  clearance: number,
): RoutePoint => {
  const [nx, ny] = SIDE_NORMAL[side];
  return [point[0] + nx * clearance, point[1] + ny * clearance];
};

/** 障碍矩形（已按 clearance 膨胀），供寻路与冲突判断复用 */
const inflatedBoxes = (
  obstacles: readonly ExcalidrawElement[],
  skip: ReadonlySet<string>,
  clearance: number,
): Box[] => {
  const out: Box[] = [];
  for (const el of obstacles) {
    // 文本标签（节点标题、连线标注等）不当作硬障碍物膨胀，避免把正常连线逼到背面绕大圈
    if (skip.has(el.id) || el.type === 'text' || !isBindable(el)) continue;
    out.push({
      x1: el.x - clearance,
      y1: el.y - clearance,
      x2: el.x + el.width + clearance,
      y2: el.y + el.height + clearance,
    });
  }
  return out;
};

/** 折线是否完全不与障碍相交（stub 与拉直后的线段不受网格约束，必须单独校验） */
const pathAvoidsBoxes = (
  points: readonly RoutePoint[],
  boxes: readonly Box[],
) => {
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    const bx1 = Math.min(x1, x2);
    const bx2 = Math.max(x1, x2);
    const by1 = Math.min(y1, y2);
    const by2 = Math.max(y1, y2);
    for (const b of boxes) {
      // 只有「穿过」才算冲突：贴着障碍外沿（线段与盒子边界重合）是允许的
      if (bx2 > b.x1 && bx1 < b.x2 && by2 > b.y1 && by1 < b.y2) return false;
    }
  }
  return true;
};

/**
 * 把含斜段的折线转成纯正交折线：每一段斜线拆成「先横后竖」的阶梯。
 * A* 用 45° 斜向步做近路、由 straighten 压实；少量斜段仍会残留，
 * 这里做最后一道兜底，保证连接线永远是直角折线。
 */
const forceOrthogonal = (points: readonly RoutePoint[]): RoutePoint[] => {
  const clean = dedupe(points);
  if (clean.length < 2) return [...clean];
  const out: RoutePoint[] = [clean[0]];
  for (let i = 1; i < clean.length; i++) {
    const [px, py] = out[out.length - 1];
    const [cx, cy] = clean[i];
    // 斜段：先走横再走竖；若已经在同一水平/垂直线上则直接相连
    if (px !== cx && py !== cy) out.push([cx, py]);
    out.push([cx, cy]);
  }
  return simplifyPath(out);
};

/**
 * 为一个候选计算完整折线：接触点 → stub → 网格路径 → stub → 接触点。
 * 返回 null 表示障碍太复杂、没有不穿越障碍的路径。
 */
const routeCandidate = (
  candidate: Candidate,
  boxes: readonly Box[],
  clearance: number,
): { grid: RoutePoint[]; straightened: RoutePoint[] } | null => {
  const { start, end } = candidate;
  const startVertical = start.side === 'top' || start.side === 'bottom';
  const endVertical = end.side === 'top' || end.side === 'bottom';

  // 快速通道：面对面的正对边无障碍时直接生成干净直线或对称中点 Z 折线，
  // 彻底避免 10px 网格取整带来的端点微小折钩
  if (startVertical === endVertical && start.direction === -end.direction) {
    const sp = start.point;
    const ep = end.point;
    const forward = startVertical
      ? (ep[1] - sp[1]) * start.direction > 0
      : (ep[0] - sp[0]) * start.direction > 0;
    if (forward) {
      const aligned = startVertical
        ? Math.abs(sp[0] - ep[0]) < 1e-3
        : Math.abs(sp[1] - ep[1]) < 1e-3;
      if (aligned) {
        const direct: RoutePoint[] = [sp, ep];
        if (pathAvoidsBoxes(direct, boxes)) {
          return { grid: direct, straightened: direct };
        }
      } else {
        const zPath: RoutePoint[] = startVertical
          ? [sp, [sp[0], (sp[1] + ep[1]) / 2], [ep[0], (sp[1] + ep[1]) / 2], ep]
          : [
              sp,
              [(sp[0] + ep[0]) / 2, sp[1]],
              [(sp[0] + ep[0]) / 2, ep[1]],
              ep,
            ];
        if (pathAvoidsBoxes(zPath, boxes)) {
          const clean = simplifyPath(zPath);
          return { grid: clean, straightened: clean };
        }
      }
    }
  }

  const startStub = stubOf(start.point, start.side, clearance);
  const endStub = stubOf(end.point, end.side, clearance);
  for (let attempt = 0; attempt < ROUTER_ATTEMPTS; attempt++) {
    const grid = astar(
      startStub,
      dirIndex(start.side),
      endStub,
      boxes,
      ROUTER_PADDING + attempt * ROUTER_PADDING_GROWTH,
    );
    if (!grid) continue;
    const joined = dedupe([start.point, ...grid.points, end.point]);
    const straightened = forceOrthogonal(straighten(joined, startVertical));
    const gridPoints = simplifyPath(joined);
    // 拉直与 stub 偶尔会擦到别的障碍：这一轮不算数，直接换候选
    if (!pathAvoidsBoxes(straightened, boxes)) continue;
    return { grid: gridPoints, straightened };
  }
  return null;
};

// ---------------------------------------------------------------- 网格朝向

/**
 * 判断两个元素应该从哪一侧相连。
 *
 * 不需要建整张网格：只看「A 的中心沿一轴朝 B 走」的那条直线通道，
 * 中间是否被障碍挡住。三种可能：
 *
 * 1. 两条通道都通：取「两个元素在该轴向的间距」更短的那个轴——并排时横向
 *    间距短，选右→左；上下叠放时纵向间距短，选下→上；斜向时两轴都通，
 *    取实际更近的一侧；
 * 2. 只有一条通道通：选通的那条（例如正对方向被一堵墙挡住时改从相邻边走）；
 * 3. 都被挡住：退回「先上后右」的固定顺序，由「连不通就换下一条」兜底。
 *
 * 只看格点覆盖：通道两端各放宽一格，避免元素自身的边把通道「堵住」。
 */
const facingByChannels = (
  a: ExcalidrawElement,
  b: ExcalidrawElement,
  blocked: readonly Box[],
): readonly [RouteSide, RouteSide] => {
  const aCenterX = a.x + a.width / 2;
  const aCenterY = a.y + a.height / 2;
  const bCenterX = b.x + b.width / 2;
  const bCenterY = b.y + b.height / 2;
  // 两个元素在各轴上的最近/最远边
  const span = (axis: 0 | 1, el: ExcalidrawElement): [number, number] =>
    axis === 0 ? [el.x, el.x + el.width] : [el.y, el.y + el.height];
  const apart = (x: [number, number], y: [number, number]) =>
    Math.abs(y[0] - x[1]) +
    Math.abs(x[0] - y[1]) -
    (y[1] - y[0]) -
    (x[1] - x[0]);
  const ax = span(0, a);
  const ay = span(1, a);
  const bx = span(0, b);
  const by = span(1, b);
  // 「不重叠」= 两段区间之间的间隙为正（用间距公式，全程绝对值）
  const horizontalApart = apart(ax, bx) > 0;
  const verticalApart = apart(ay, by) > 0;
  // 通道上是否有障碍（只需要判断元素之间那一段）
  const blockedBetween = (axis: 0 | 1) =>
    blocked.some((box) => {
      const start = axis === 0 ? ax[1] : ay[1];
      const end = axis === 0 ? bx[0] : by[0];
      if (start === end) return false;
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      const low = axis === 0 ? box.x1 : box.y1;
      const high = axis === 0 ? box.x2 : box.y2;
      const crossLo = axis === 0 ? box.y1 : box.x1;
      const crossHi = axis === 0 ? box.y2 : box.x2;
      const center = axis === 0 ? aCenterY : aCenterX;
      const inCross = center >= crossLo && center <= crossHi;
      const overlaps = Math.min(hi, high) > Math.max(lo, low);
      return inCross && overlaps;
    });
  const horizontalClear = !blockedBetween(0);
  const verticalClear = !blockedBetween(1);
  const towardRight = bCenterX >= aCenterX;
  const towardDown = bCenterY >= aCenterY;
  // 只有一轴「分开」时用它（并排 ↔ 横向，上下叠放 ↔ 纵向）；
  // 两轴都分开（斜向）或都重叠时：通道通的轴优先，再看哪轴更近。
  let preferVertical: boolean;
  if (verticalApart !== horizontalApart) preferVertical = verticalApart;
  else preferVertical = verticalClear || !horizontalClear;
  if (preferVertical) {
    if (!towardDown) return ['top', 'bottom'];
    return ['bottom', 'top'];
  }
  if (!towardRight) return ['left', 'right'];
  return ['right', 'left'];
};

/**
 * 计算两个元素之间箭头的最佳正交路径。
 *
 * 相比「枚举全部边组合再比较路程」，这里先做一次直接的几何判断：
 * 优先尝试面对面的两条边（右→左 / 下→上 等），中间没有障碍时直接得到
 * 一条直线；有障碍时交给 A* 绕行。两条正对边都连不通（元素嵌套、
 * 正对面被挡住）时，再依次尝试相邻边与反方向，最后仍无解返回 null。
 *
 * 返回 null 表示无法在不穿越障碍的前提下连接。
 */
export const computeArrowRoute = (
  a: BindingTarget,
  b: BindingTarget,
  options: RouteContext = {},
): ArrowRoute | null => {
  if (!isBindable(a.element) || !isBindable(b.element)) return null;
  if (a.element.id === b.element.id) return null;
  const clearance = Math.max(0, options.clearance ?? ARROW_CLEARANCE);
  const boxes = inflatedBoxes(
    options.obstacles ?? [],
    new Set([a.element.id, b.element.id]),
    clearance,
  );

  const baseCandidates = buildCandidates(
    a.element,
    b.element,
    validFocus(a.focus),
    validFocus(b.focus),
    options.fixedStart,
    options.fixedEnd,
  );
  // 按两个元素的实际位置挑出「正对面」的两条边，把它们排到最前面；
  // 这两个组合无论间距多大都是连通的正交连接，直接决定结果。
  const [preferredA, preferredB] = facingByChannels(
    a.element,
    b.element,
    boxes,
  );
  const dominant = baseCandidates.filter(
    (c) => c.start.side === preferredA && c.end.side === preferredB,
  );
  const rest = baseCandidates.filter((c) => dominant.indexOf(c) === -1);
  const candidates = [...dominant, ...rest];

  for (const strict of [true, false]) {
    for (const candidate of candidates) {
      // 第一轮只尝试表里靠前的「正对面 + 相邻边」；全部连不通（例如元素
      // 互相包含、正对边被挡住）才放开反方向的组合
      if (strict && candidates.indexOf(candidate) >= PRIMARY_PAIRS) continue;
      const routed = routeCandidate(candidate, boxes, clearance);
      if (!routed) continue;
      // 拉直后的折线点更少、更接近直角；只在它同样不穿越障碍时采用
      const points = routed.straightened;
      return {
        start: candidate.start,
        end: candidate.end,
        points,
        length: routeTravel(points),
        turns: countTurns(points),
      };
    }
  }
  return null;
};

/**
 * 自动路径：把结果写回箭头元素的几何。
 * points 使用**场景坐标**，元素自身的原点是路径的外接盒左上角，
 * 这样 x / y / width / height 与外接盒一致，选中框与导出都正确。
 */
export const boundArrowGeometry = (route: ArrowRoute): BoundArrowGeometry =>
  boundBox(route.points);

/** 从绑定的 `focus` 取合法的归一化锚点；缺省为 undefined（自动取中点） */
const bindingFocus = (binding: ArrowBinding | null | undefined) =>
  validFocus(binding?.focus);

/** 从一个箭头读取两端的绑定（未绑定的那端为 null） */
const bindingsOf = (arrow: ExcalidrawElement) => ({
  start: arrow.startBinding ?? null,
  end: arrow.endBinding ?? null,
});

/** 绑定 → 路由目标（元素不存在或不可绑定则返回 null） */
export const resolveBindingTarget = (
  binding: ArrowBinding | null | undefined,
  elements: readonly ExcalidrawElement[],
): BindingTarget | null => {
  if (!binding || typeof binding.elementId !== 'string') return null;
  const element = elements.find((el) => el.id === binding.elementId);
  if (!element || !isBindable(element)) return null;
  return {
    element,
    focus: bindingFocus(binding),
    side: binding.side,
  };
};

/**
 * 两个元素之间的初始箭头几何（创建绑定箭头时调用）。
 *
 * 路由失败（目标不存在/拓扑无解）时退化为两端中点的「从上到下」直连，
 * 保证绑定箭头在数据层永远有合法几何，绝不会画到原点。
 */
export const initialBoundArrowGeometry = (
  a: BindingTarget,
  b: BindingTarget,
  options: RouteContext = {},
): BoundArrowGeometry => {
  const route = computeArrowRoute(a, b, options);
  if (route) return boundArrowGeometry(route);
  // 路由失败（目标不可绑定等）：退化为 A 底边中点 → B 顶边中点的直连
  const routeStart = edgePoint(a.element, 'bottom', validFocus(a.focus) ?? 0);
  const routeEnd = edgePoint(b.element, 'top', validFocus(b.focus) ?? 0);
  return pointsGeometry([routeStart, routeEnd]);
};

/** 一组场景坐标点的外接盒几何（兜底路径专用） */
const pointsGeometry = (raw: readonly RoutePoint[]): BoundArrowGeometry => {
  return boundBox(raw);
};

/** 一组场景坐标点 → 外接盒几何（不做共线合并：两点路径本身就是直线） */
const boundBox = (raw: readonly RoutePoint[]): BoundArrowGeometry => {
  const clean = simplifyPath(raw);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of clean) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    points: clean.map(([x, y]) => [x - minX, y - minY] as RoutePoint),
  };
};

/**
 * 按绑定重新计算一个箭头元素（纯函数）。
 *
 * 返回新的箭头对象或 null（null 表示不是绑定箭头、端点元素缺失、
 * 或结果没有任何变化，调用方据此避免无意义的写入与广播）。
 *
 * - 每条绑定的 `focus` 在元素被拖拽/缩放后重新夹到元素内，因此仍然垂直贴在边上；
 * - `side` 被刷新为本次选中的边，供指针交互固定端点使用；
 * - 路径写入 `points`（相对元素外接盒），x/y/width/height 与外接盒一致。
 */
export const rerouteBoundArrow = (
  arrow: ExcalidrawElement,
  elements: readonly ExcalidrawElement[],
  options: RouteContext = {},
): {
  element: ExcalidrawElement;
  startBinding: ArrowBinding;
  endBinding: ArrowBinding;
} | null => {
  if (!isBoundArrow(arrow)) return null;
  const { start, end } = bindingsOf(arrow);
  const a = resolveBindingTarget(start, elements);
  const b = resolveBindingTarget(end, elements);
  const route =
    a && b
      ? computeArrowRoute(a, b, {
          ...options,
          obstacles: options.obstacles ?? elements,
        })
      : null;
  // 目标被删除/不可见时：保留原几何，仅按端点可见性去掉失效的绑定
  if (!route) {
    const nextStart = a ? start : null;
    const nextEnd = b ? end : null;
    if (nextStart === start && nextEnd === end) return null;
    return {
      element: {
        ...arrow,
        startBinding: nextStart ?? undefined,
        endBinding: nextEnd ?? undefined,
      },
      startBinding: (nextStart ?? undefined) as ArrowBinding,
      endBinding: (nextEnd ?? undefined) as ArrowBinding,
    };
  }

  const startBinding: ArrowBinding = {
    ...start,
    elementId: route.start.elementId,
    focus: route.start.focus,
    side: route.start.side,
  };
  const endBinding: ArrowBinding = {
    ...end,
    elementId: route.end.elementId,
    focus: route.end.focus,
    side: route.end.side,
  };
  const geometry = boundArrowGeometry(route);
  const unchanged =
    sameGeometry(arrow, geometry) &&
    sameBinding(arrow.startBinding, startBinding) &&
    sameBinding(arrow.endBinding, endBinding);
  if (unchanged) return null;
  return {
    element: {
      ...arrow,
      ...geometry,
      startBinding,
      endBinding,
    },
    startBinding,
    endBinding,
  };
};

const sameGeometry = (el: ExcalidrawElement, next: BoundArrowGeometry) => {
  if (el.x !== next.x || el.y !== next.y) return false;
  if (el.width !== next.width || el.height !== next.height) return false;
  const points = el.points;
  if (!points || points.length !== next.points.length) return false;
  for (let i = 0; i < points.length; i++)
    if (
      points[i][0] !== next.points[i][0] ||
      points[i][1] !== next.points[i][1]
    )
      return false;
  return true;
};

const sameBinding = (
  current: ArrowBinding | null | undefined,
  next: ArrowBinding,
) =>
  current != null &&
  current.elementId === next.elementId &&
  current.focus === next.focus &&
  current.side === next.side &&
  current.gap === next.gap;
