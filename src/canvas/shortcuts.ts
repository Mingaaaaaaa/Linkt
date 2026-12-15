import type { ToolType } from './types';

/**
 * 工具快捷键的默认映射。
 * 用户可在「快捷键」设置里改键，改动存到 localStorage。
 */
export const DEFAULT_TOOL_KEYS: Record<ToolType, string> = {
  selection: 'v',
  hand: 'h',
  rectangle: 'r',
  diamond: 'd',
  polyline: 'b',
  ellipse: 'o',
  line: 'l',
  arrow: 'a',
  text: 't',
  freeDraw: 'p',
  eraser: 'e',
  image: 'i',
} as Record<ToolType, string>;

/** 工具的中文名，用于设置界面与帮助面板 */
export const TOOL_LABELS: Record<ToolType, string> = {
  selection: '选择',
  hand: '抓手',
  rectangle: '矩形',
  diamond: '菱形',
  polyline: '折线',
  ellipse: '椭圆',
  line: '直线',
  arrow: '箭头',
  text: '文本',
  freeDraw: '画笔',
  eraser: '橡皮擦',
  image: '图片',
} as Record<ToolType, string>;

const STORAGE_KEY = 'linkt_tool_shortcuts';

/** 读取用户的工具快捷键；缺项用默认值补齐，非法值回退默认 */
export const getToolKeys = (): Record<ToolType, string> => {
  const result = { ...DEFAULT_TOOL_KEYS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const tool of Object.keys(DEFAULT_TOOL_KEYS) as ToolType[]) {
      const value = parsed[tool];
      // 只接受单个字母/数字，避免把 Ctrl 之类写进来
      if (typeof value === 'string' && /^[a-z0-9]$/i.test(value)) {
        result[tool] = value.toLowerCase();
      }
    }
  } catch {
    // 数据损坏时用默认值
  }
  return result;
};

/** 保存工具快捷键（会去除重复绑定：后设置的覆盖先前的） */
export const saveToolKeys = (keys: Record<ToolType, string>): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('linkt-shortcuts-changed'));
    }
  } catch {
    // 存储不可用时忽略
  }
};

/** 恢复默认 */
export const resetToolKeys = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('linkt-shortcuts-changed'));
    }
  } catch {
    // 忽略
  }
};

/**
 * 检查某个键是否已被其它工具占用。
 * 返回占用它的工具，未占用返回 null。
 */
export const findConflict = (
  keys: Record<ToolType, string>,
  key: string,
  except?: ToolType,
): ToolType | null => {
  const lower = key.toLowerCase();
  for (const tool of Object.keys(keys) as ToolType[]) {
    if (tool !== except && keys[tool] === lower) return tool;
  }
  return null;
};

/** 由键名反查工具 */
export const toolForKey = (key: string): ToolType | undefined => {
  const lower = key.toLowerCase();
  const keys = getToolKeys();
  for (const tool of Object.keys(keys) as ToolType[]) {
    if (keys[tool] === lower) return tool;
  }
  return undefined;
};
