import type { ExcalidrawElement } from '../../../types';

/**
 * AI 绘图步骤的操作类型。
 * - create: 在画布上创建新元素
 * - update: 修改已有元素的属性（颜色、文字、尺寸等）
 * - move: 将已有元素移动/平移
 * - delete: 删除已有元素
 * - connect: 用绑定箭头连接两个元素（几何由 arrowRouting 计算，模型不写坐标）
 * - wait: 纯解说步骤，只停顿展示文案
 */
export type AIStepAction =
  | 'create'
  | 'update'
  | 'move'
  | 'delete'
  | 'connect'
  | 'wait';

/** 新增元素时可指定 id，供后续步骤引用 */
export interface AIStepElementTemplate {
  /** AI 内部使用的引用别名（推荐），例如 "sun"、"arrow1" */
  ref?: string;
  /** 显式指定元素 id（可选，缺省时自动生成） */
  id?: string;
  type?: ExcalidrawElement['type'];
  /** create 步骤可以直接携带完整元素（推荐） */
  element?: Partial<ExcalidrawElement>;
  /** 或者把属性平铺在模板上 */
  [key: string]: unknown;
}

/** 单条结构化绘图步骤 */
export interface AIStep {
  id: string;
  /** 操作类型，wait 为无副作用的解说帧 */
  action: AIStepAction;
  /** 该步骤的解说文案 */
  narration: string;
  /**
   * 可选动作文案，展示“AI 正在做什么”，例如“正在画一个太阳”。
   * 缺省时根据 action 自动生成。
   */
  actionText?: string;
  /** 目标元素引用（别名或元素 id） */
  target?: string;
  /**
   * create 步骤：要创建的元素，支持 1..n 个（同一帧批量创建）
   */
  elements?: AIStepElementTemplate[];
  /** create 步骤：是否画笔迹/描绘动画（默认 true） */
  animate?: boolean;
  /** update / move 步骤：新的属性增量 */
  changes?: Record<string, unknown>;
  /** move 步骤：位移 */
  dx?: number;
  dy?: number;
  /** connect 步骤：起点元素（id 或 ref） */
  from?: string;
  /** connect 步骤：终点元素（id 或 ref） */
  to?: string;
  /** connect 步骤：箭头旁的简短文字（可选） */
  label?: string;
  /** 该步骤在 1x 速度下的时长（毫秒） */
  duration?: number;
  /** wait 步骤停留时长（毫秒） */
  wait?: number;
  /** 原始的 AI 输出（保留用于调试） */
  raw?: unknown;
}

/** AI 返回的完整绘图计划 */
export interface AIDrawPlan {
  summary: string;
  steps: AIStep[];
}

/** 一步执行后产生的结果，用于撤销 */
export interface StepApplyResult {
  /** 被创建出来的元素 id（含描边动画期间的占位元素） */
  createdIds: string[];
  /** 被更新的元素及其旧状态 */
  updated: { id: string; previous: ExcalidrawElement }[];
  /** 被删除的元素及其旧状态 */
  deleted: ExcalidrawElement[];
  /** 需要在协同房间中广播的操作 */
  broadcasts: BroadcastOp[];
  /** 是否需要触发选中态高亮 */
  focusId?: string;
  /** 额外的清理函数（例如动画结束后删除占位） */
  cleanup?: () => void;
}

export type BroadcastOp =
  | { type: 'add'; element: ExcalidrawElement }
  | { type: 'update'; id: string; updates: Partial<ExcalidrawElement> }
  | { type: 'delete'; id: string };

/** 执行器需要的宿主能力，便于与画布解耦和测试 */
export interface PlaybackHost {
  addElement: (element: ExcalidrawElement) => void;
  updateElement: (id: string, updates: Partial<ExcalidrawElement>) => void;
  deleteElement: (id: string) => void;
  getElement: (id: string) => ExcalidrawElement | undefined;
  /**
   * 画布上的全部元素（可选）。connect 步骤用它避障、并在端点移动后重算箭头路径；
   * 缺省时只有被连接的两个元素参与路由。
   */
  getAllElements?: () => readonly ExcalidrawElement[];
  /** 批量操作开始（例如记录一次撤销点） */
  beginBatch?: () => void;
  /** 批量操作结束 */
  endBatch?: () => void;
  broadcast?: (op: BroadcastOp) => void;
  /** 生成元素 id */
  createId?: () => string;
  /** 将元素加入当前选区（用于高亮 AI 正在绘制的对象） */
  setFocus?: (id: string | null) => void;
  /**
   * 绘制完成（或停止）时调用，参数是本次涉及的元素 id。
   * 画布据此检查内容是否都在视口内，必要时自动居中。
   */
  onArtworkComplete?: (elementIds: readonly string[]) => void;
  /**
   * 播放开始前调用，参数是计划中所有元素的预估外接盒。
   * 画布据此在 AI 开始落笔前就把视图移到作品位置，避免「什么都看不到」。
   */
  onPlanBounds?: (bounds: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }) => void;
}

export type PlaybackStatus =
  | 'idle'
  | 'playing'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'error';

/** AI “笔尖/抓手”的当前位置（画布坐标） */
export interface PenState {
  x: number;
  y: number;
  color: string;
  kind: 'pen' | 'hand';
}

export interface PlaybackState {
  status: PlaybackStatus;
  /** 已经完整执行完成的步骤数 */
  currentIndex: number;
  /** 总步骤数 */
  total: number;
  /** 当前正在执行的步骤索引（-1 表示尚未开始） */
  activeIndex: number;
  /** 0..1 当前步骤进度 */
  progress: number;
  /** 播放倍速 */
  speed: number;
  /** 当前解说 */
  narration: string;
  /** 当前动作描述 */
  actionText: string;
  /** 错误信息 */
  error?: string;
  /** 当前笔尖 / 抓手位置 */
  pen: PenState | null;
  /** 计划仍在流式接收中，用完了已到达的步骤在等后续 */
  awaitingMore?: boolean;
}
