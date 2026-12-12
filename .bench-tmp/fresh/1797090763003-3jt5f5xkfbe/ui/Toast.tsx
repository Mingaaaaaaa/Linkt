import type React from 'react';
import { create } from 'zustand';
import './Toast.css';

export type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  /** 可选的操作按钮，如「撤销」 */
  action?: { label: string; onClick: () => void };
}

interface ToastStore {
  toasts: ToastItem[];
  push: (
    kind: ToastKind,
    message: string,
    action?: ToastItem['action'],
  ) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

/** 全局轻提示 */
export const useToastStore = create<ToastStore>()((set, get) => ({
  toasts: [],
  push: (kind, message, action) => {
    const id = nextId++;
    set((state) => ({
      toasts: [...state.toasts, { id, kind, message, action }],
    }));
    // 有操作按钮时停留更久，方便点击
    const timeout = action ? 6000 : 3200;
    timers.set(
      id,
      setTimeout(() => get().dismiss(id), timeout),
    );
  },
  dismiss: (id) => {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.delete(id);
    }
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  },
}));

/** 在组件外调用 */
export const toast = {
  success: (message: string, action?: ToastItem['action']) =>
    useToastStore.getState().push('success', message, action),
  error: (message: string, action?: ToastItem['action']) =>
    useToastStore.getState().push('error', message, action),
  info: (message: string, action?: ToastItem['action']) =>
    useToastStore.getState().push('info', message, action),
};

const ICONS: Record<ToastKind, string> = {
  success: 'M20 6L9 17l-5-5',
  error:
    'M12 8v5M12 16.5v.5M10.3 3.9 2.4 17.4A1.5 1.5 0 0 0 3.7 19.8h16.6a1.5 1.5 0 0 0 1.3-2.4L13.7 3.9a1.5 1.5 0 0 0-2.6 0z',
  info: 'M12 8v.5M12 11v5',
};

/** 提示容器：挂在应用根节点 */
export const ToastViewport: React.FC = () => {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);

  return (
    <div className="lk-toast-viewport" aria-live="polite" aria-atomic="false">
      {toasts.map((item) => (
        <div
          key={item.id}
          className={`lk-toast lk-toast-${item.kind}`}
          role="status"
        >
          <svg
            className="lk-toast-icon"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d={ICONS[item.kind]} />
          </svg>
          <span className="lk-toast-message">{item.message}</span>
          {item.action ? (
            <button
              type="button"
              className="lk-toast-action"
              onClick={() => {
                item.action?.onClick();
                dismiss(item.id);
              }}
            >
              {item.action.label}
            </button>
          ) : null}
          <button
            type="button"
            className="lk-toast-close"
            onClick={() => dismiss(item.id)}
            aria-label="关闭提示"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
};
