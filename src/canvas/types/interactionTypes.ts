import type { ResizeHandle } from '../Renderer';
import type {
  ExcalidrawElement,
  ExcalidrawFreeDrawElement,
  ExcalidrawTextElement,
  NonDeletedExcalidrawElement,
} from '../types';

// 拖动状态类型
export interface DragInfo {
  elementIds: string[];
  startX: number;
  startY: number;
  originalElements: NonDeletedExcalidrawElement[];
}

// 拉伸状态类型
export interface ResizeInfo {
  element: NonDeletedExcalidrawElement;
  handle: ResizeHandle;
  originalElement: NonDeletedExcalidrawElement;
  originalMouseX: number;
  originalMouseY: number;
}

// 选择框状态类型
export interface SelectionBox {
  startX: number;
  startY: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

// 元素创建状态类型
export interface CreatingElement {
  type: ExcalidrawElement['type'];
  startX: number;
  startY: number;
  elementId: string;
  /**
   * 最近一次拖拽到的场景坐标（松手位置）。
   * 元素矩形的对角不一定等于用户松手点（负宽高会被归一化），
   * 需要真实终点时（例如箭头吸附）应使用它。
   */
  endX?: number;
  endY?: number;
}

// 平移状态类型
export interface PanInfo {
  startX: number;
  startY: number;
  startScrollX: number;
  startScrollY: number;
}

// 文本编辑状态类型
export interface TextEditingInfo {
  element: ExcalidrawTextElement;
  inputValue: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FreeDrawingState {
  element: ExcalidrawFreeDrawElement;
  lastPoint: [number, number];
  lastTime: number;
  points: Array<[number, number]>;
}
