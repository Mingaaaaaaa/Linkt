import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface TooltipProps {
  children: React.ReactNode;
  text: string;
  delay?: number;
  /** 浮窗出现时是否跟随指针 */
  placement?: 'bottom' | 'top';
}

/** 与目标元素之间的间距 */
const GAP = 8;

/**
 * 悬浮提示。
 *
 * 提示通过 portal 渲染到 body，而不是作为触发器子元素：
 * 工具栏用 `transform: translateX(-50%)` 居中，它同时会成为 fixed 定位的
 * 包含块，导致提示被算到错误的位置（曾表现为飘到右上角）。渲染到 body
 * 后坐标始终相对视口，且不再参与父级 flex 布局。
 */
export const Tooltip: React.FC<TooltipProps> = ({
  children,
  text,
  delay = 300,
  placement = 'bottom',
}) => {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<{
    x: number;
    y: number;
    above: boolean;
  }>({
    x: 0,
    y: 0,
    above: false,
  });
  const triggerRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const show = useCallback(() => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      // 有菜单/对话框打开时不再弹出工具栏提示，避免与浮层重叠
      if (document.querySelector('[data-lk-overlay-open="true"]')) return;
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();

      // 空间不足时翻到上方
      const wantAbove = placement === 'top';
      const above = wantAbove || rect.bottom + GAP + 32 > window.innerHeight;

      setCoords({
        x: rect.left + rect.width / 2,
        y: above ? rect.top - GAP : rect.bottom + GAP,
        above,
      });
      setVisible(true);
    }, delay);
  }, [delay, placement, clearTimer]);

  const hide = useCallback(() => {
    clearTimer();
    setVisible(false);
  }, [clearTimer]);

  // 滚动 / 窗口尺寸变化时收起，避免提示与目标脱节
  useEffect(() => {
    if (!visible) return;
    const onScrollOrResize = () => setVisible(false);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [visible]);

  useEffect(() => clearTimer, [clearTimer]);

  return (
    <>
      <div
        ref={triggerRef}
        role="none"
        style={{ display: 'inline-flex' }}
        onMouseEnter={show}
        onMouseLeave={hide}
        onPointerDown={hide}
        onFocus={show}
        onBlur={hide}
      >
        {children}
      </div>
      {visible
        ? createPortal(
            <div
              className="lk-tooltip"
              role="tooltip"
              style={{
                left: coords.x,
                top: coords.y,
                // 水平居中于目标；贴左右边缘时由 CSS 的 max-width 约束
                transform: `translate(-50%, ${coords.above ? '-100%' : '0'})`,
              }}
            >
              {text}
            </div>,
            document.body,
          )
        : null}
    </>
  );
};
