import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemeMode = 'light' | 'dark' | 'system';

interface ThemeStore {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

const prefersDark = () =>
  typeof window !== 'undefined' &&
  window.matchMedia('(prefers-color-scheme: dark)').matches;

/** 计算出实际生效的主题并写入 <html data-theme> */
const applyTheme = (mode: ThemeMode) => {
  if (typeof document === 'undefined') return;
  const resolved =
    mode === 'system' ? (prefersDark() ? 'dark' : 'light') : mode;
  document.documentElement.dataset.theme = resolved;
};

export const useThemeStore = create<ThemeStore>()(
  persist(
    (set) => ({
      mode: 'system',
      setMode: (mode) => {
        applyTheme(mode);
        set({ mode });
      },
    }),
    {
      name: 'linkt-theme',
      onRehydrateStorage: () => (state) => {
        applyTheme(state?.mode ?? 'system');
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
    if (useThemeStore.getState().mode === 'system') applyTheme('system');
  };
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
};

export const resolvedTheme = (mode: ThemeMode): 'light' | 'dark' =>
  mode === 'system' ? (prefersDark() ? 'dark' : 'light') : mode;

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
