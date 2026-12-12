import { useEffect, useRef } from 'react';

interface TouchHandlers {
  /** 单指拖动：平移画布 */
  onPan: (dx: number, dy: number) => void;
  /** 双指缩放：以两指中心为锚点 */
  onZoom: (scale: number, centerX: number, centerY: number) => void;
  /** 单指轻点（用于选择/绘制） */
  onTap: (clientX: number, clientY: number) => void;
  enabled: boolean;
}

/**
 * 触屏手势：单指平移、双指捏合缩放、轻点选择。
 * 只接管触摸事件，鼠标行为完全不变。
 */
export const useTouchGestures = (
  targetRef: React.RefObject<HTMLElement | null>,
  { onPan, onZoom, onTap, enabled }: TouchHandlers,
) => {
  // 用 ref 持有最新回调，避免频繁解绑/绑定
  const handlers = useRef({ onPan, onZoom, onTap });
  handlers.current = { onPan, onZoom, onTap };

  useEffect(() => {
    const el = targetRef.current;
    if (!el || !enabled) return;

    let mode: 'none' | 'pan' | 'pinch' = 'none';
    let startX = 0;
    let startY = 0;
    let startDist = 0;
    let startCenter = { x: 0, y: 0 };
    let moved = false;

    const distance = (t: TouchList) =>
      Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

    const center = (t: TouchList) => ({
      x: (t[0].clientX + t[1].clientX) / 2,
      y: (t[0].clientY + t[1].clientY) / 2,
    });

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        mode = 'pan';
        moved = false;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      } else if (e.touches.length === 2) {
        mode = 'pinch';
        startDist = distance(e.touches);
        startCenter = center(e.touches);
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === 'pan' && e.touches.length === 1) {
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        handlers.current.onPan(dx, dy);
        e.preventDefault();
      } else if (mode === 'pinch' && e.touches.length === 2) {
        const dist = distance(e.touches);
        if (startDist > 0) {
          handlers.current.onZoom(
            dist / startDist,
            startCenter.x,
            startCenter.y,
          );
        }
        startDist = dist;
        e.preventDefault();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      // 单指轻点：没有移动则视为点击
      if (mode === 'pan' && !moved && e.changedTouches.length === 1) {
        handlers.current.onTap(
          e.changedTouches[0].clientX,
          e.changedTouches[0].clientY,
        );
      }
      if (e.touches.length === 0) mode = 'none';
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, [targetRef, enabled]);
};
