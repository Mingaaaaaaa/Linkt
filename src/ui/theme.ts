import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemeMode = 'light' | 'dark' | 'system';

interface ThemeStore {
  mode: ThemeMode;
  resolved: 'light' | 'dark';
  setMode: (mode: ThemeMode) => void;
}

const prefersDark = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-color-scheme: dark)').matches;

/** 计算出实际生效的主题并写入 <html data-theme> */
const applyTheme = (mode: ThemeMode) => {
  const resolved = resolvedTheme(mode);
  if (typeof document !== 'undefined')
    document.documentElement.dataset.theme = resolved;
  return resolved;
};

export const resolvedTheme = (mode: ThemeMode): 'light' | 'dark' =>
  mode === 'system' ? (prefersDark() ? 'dark' : 'light') : mode;

export const useThemeStore = create<ThemeStore>()(
  persist(
    (set) => ({
      mode: 'system',
      resolved: resolvedTheme('system'),
      setMode: (mode) => set({ mode, resolved: applyTheme(mode) }),
    }),
    {
      name: 'linkt-theme',
      partialize: ({ mode }) => ({ mode }),
      merge: (stored, current) => {
        const mode =
          (stored as Pick<ThemeStore, 'mode'> | undefined)?.mode ??
          current.mode;
        return { ...current, mode, resolved: applyTheme(mode) };
      },
    },
  ),
);

/** 在应用启动时调用：应用主题并跟随系统变化 */
export const initTheme = () => {
  const mode = useThemeStore.getState().mode;
  applyTheme(mode);
  if (typeof window === 'undefined' || !window.matchMedia) return;
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    const theme = useThemeStore.getState();
    if (theme.mode === 'system') theme.setMode('system');
  };
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
};

/** 未单独选择画布颜色时，画布使用与主题一致的底色 */
export const THEME_CANVAS_BG: Record<'light' | 'dark', string> = {
  light: '#fafafc',
  dark: '#141419',
};

export const currentTheme = (): 'light' | 'dark' => {
  const html =
    typeof document !== 'undefined'
      ? document.documentElement.dataset.theme
      : undefined;
  if (html === 'dark' || html === 'light') return html;
  return resolvedTheme(useThemeStore.getState().mode);
};

/** 旧版本的默认画布色，视同“未设置” */
export const LEGACY_DEFAULT_BG = '#f8f9fa';

/**
 * 解析实际使用的画布背景色：
 * 用户选择过的颜色优先，否则（包括旧版本遗留的默认灰色）跟随主题。
 */
export const resolveCanvasBackground = (
  viewBackgroundColor?: string,
): string => {
  const value = viewBackgroundColor?.trim();
  if (value && value !== LEGACY_DEFAULT_BG) {
    return value;
  }
  return THEME_CANVAS_BG[currentTheme()];
};

export const currentCanvasBackground = () => resolveCanvasBackground();

/** 判断十六进制或 rgb 颜色是否偏暗（用于网格线与默认描边色适配） */
export const isDarkColor = (color: string): boolean => {
  const trimmed = color.trim().toLowerCase();
  let r = 255;
  let g = 255;
  let b = 255;
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      r = Number.parseInt(hex[0] + hex[0], 16);
      g = Number.parseInt(hex[1] + hex[1], 16);
      b = Number.parseInt(hex[2] + hex[2], 16);
    } else if (hex.length >= 6) {
      r = Number.parseInt(hex.slice(0, 2), 16);
      g = Number.parseInt(hex.slice(2, 4), 16);
      b = Number.parseInt(hex.slice(4, 6), 16);
    }
  } else {
    const match = trimmed.match(/rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (match) {
      r = Number(match[1]);
      g = Number(match[2]);
      b = Number(match[3]);
    }
  }
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.45;
};

/** 按当前生效主题给出高对比度默认描边色 */
export const defaultStrokeColor = (): string =>
  currentTheme() === 'dark' ? '#e6e6ed' : '#000000';
