/**
 * 箭头某一端的绑定信息（参考 Excalidraw 的 startBinding / endBinding）。
 *
 * 箭头通过它「记住」自己连着哪个元素：元素移动/缩放后由
 * `core/arrowRouting.ts` 重新计算路径。字段全部是可选的，旧数据没有它时
 * 箭头就是一条普通直线，行为与原来完全一致。
 */
export type ArrowBinding = {
  /** 被绑定的元素 id */
  elementId: string;
  /**
   * 归一化锚点：元素外接盒内的 [-1, 1]，(0, 0) 为中心、
   * (0, -1) 为上边中点、(-1, 0) 为左边中点
   */
  focus: number;
  /** 当前所在的边（交互固定端点时使用；自动路由会刷新它） */
  side?: 'top' | 'right' | 'bottom' | 'left';
  pinned?: boolean;
  /** 端点与元素之间的间隙（px），缺省 15 */
  gap?: number;
};

export type ExcalidrawElement = {
  id: string;
  type:
    | 'rectangle'
    | 'diamond'
    | 'ellipse'
    | 'line'
    | 'arrow'
    | 'text'
    | 'freeDraw'
    | 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  strokeColor: string;
  backgroundColor: string;
  fillStyle: 'solid' | 'hachure' | 'cross-hatch';
  strokeWidth: number;
  roughness: number;
  opacity: number;
  isDeleted?: boolean;
  seed?: number;
  groupIds?: string[];
  locked?: boolean;
  link?: string;
  boundElements?: { id: string; type: 'arrow' | 'text' }[];
  version?: number;
  lastModified?: number;
  originalVersion?: number; // 添加原始版本号，用于冲突检测
  /**
   * 路径点的数组。
   * - freeDraw：相对元素 x/y；
   * - 绑定箭头：相对元素外接盒、**场景坐标**的正交折线（与 Excalidraw 约定一致），
   *   即点 = (场景坐标 - x, 场景坐标 - y)，首尾为箭头两端。
   *   未绑定箭头不会写这个字段，仍沿用 (0,0) → (width,height) 的直线。
   */
  points?: Array<[number, number]>;
  text?: string;
  fontSize?: number;
  fontFamily?: string;
  textAlign?: 'left' | 'center' | 'right';
  /** 绑定箭头：起点连接的证据（未绑定/旧数据为 undefined） */
  startBinding?: ArrowBinding;
  /** 绑定箭头：终点连接的证据（未绑定/旧数据为 undefined） */
  endBinding?: ArrowBinding;
  // 图片元素特有属性
  dataURL?: string; // 图片数据URL
  fileType?: string; // 图片文件类型（如image/png, image/jpeg等）
  fileName?: string; // 图片文件名称
};

export type NonDeletedExcalidrawElement = ExcalidrawElement & {
  isDeleted?: false;
};

export type ExcalidrawRectangleElement = ExcalidrawElement & {
  type: 'rectangle';
};

export type ExcalidrawEllipseElement = ExcalidrawElement & {
  type: 'ellipse';
};

export type ExcalidrawLineElement = ExcalidrawElement & {
  type: 'line';
  startArrowhead?: 'arrow' | 'bar' | 'dot' | 'triangle' | null;
  endArrowhead?: 'arrow' | 'bar' | 'dot' | 'triangle' | null;
};

export type ExcalidrawTextElement = ExcalidrawElement & {
  type: 'text';
  text: string;
  verticalAlign?: 'top' | 'middle' | 'bottom';
};

export type ExcalidrawDiamondElement = ExcalidrawElement & {
  type: 'diamond';
};

export type ExcalidrawArrowElement = ExcalidrawElement & {
  type: 'arrow';
  startBinding?: ArrowBinding;
  endBinding?: ArrowBinding;
};

export type ExcalidrawFreeDrawElement = ExcalidrawElement & {
  type: 'freeDraw';
  points: Array<[number, number]>; // 路径点的数组 [x, y]
  simulatePressure: boolean; // 是否模拟压力
  strokeWidth: number;
  roughness: number;
  strokeColor: string;
  backgroundColor?: string;
};

export type ExcalidrawImageElement = ExcalidrawElement & {
  type: 'image';
  dataURL: string;
  fileType: string;
  fileName?: string;
};

export type AppState = {
  viewBackgroundColor: string;
  zoom: {
    value: number;
  };
  offsetLeft: number;
  offsetTop: number;
  width: number;
  height: number;
  selectedElementIds: Record<string, boolean>;
  scrollX: number;
  scrollY: number;
  currentTool?: ToolType;
  editingElement?: string | null;
  penMode?: boolean;
  penDetected?: boolean;
  exportBackground?: boolean;
  gridSize: number; // 更改为必需属性
  showGrid: boolean; // 更改为必需属性
};

export type ToolType =
  | 'selection'
  | 'rectangle'
  | 'diamond'
  | 'polyline'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'text'
  | 'freeDraw' // 添加自由绘制工具
  | 'hand'
  | 'eraser'
  | 'image'; // 添加图片工具

export interface Device {
  isMobile: boolean;
  isTouchScreen: boolean;
}

export type Zoom = {
  value: number;
};

export type Offsets = {
  offsetLeft: number;
  offsetTop: number;
};

export type PointerCoords = {
  x: number;
  y: number;
};

export type Dimensions = {
  width: number;
  height: number;
};

export type SceneData = {
  elements: readonly ExcalidrawElement[];
  appState: AppState;
  scrollToContent?: boolean;
};
