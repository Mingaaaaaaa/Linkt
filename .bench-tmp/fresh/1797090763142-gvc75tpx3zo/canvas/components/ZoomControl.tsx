import type React from 'react';
import { useCanvasStore } from '../../store';
import './ZoomControl.css';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 10;
const STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

/** 以画布可视区域中心为锚点缩放 */
const zoomTo = (
  next: number,
  getViewport: () => { width: number; height: number },
) => {
  const store = useCanvasStore.getState();
  const current = store.zoom.value;
  const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
  if (Math.abs(target - current) < 1e-6) return;

  const { width, height } = getViewport();
  const cx = width / 2;
  const cy = height / 2;
  const sceneX = (cx - store.scrollX) / current;
  const sceneY = (cy - store.scrollY) / current;

  store.setScrollPosition(cx - sceneX * target, cy - sceneY * target);
  store.setZoom(target);
};

const nextStep = (current: number, direction: 1 | -1) => {
  if (direction === 1) return STEPS.find((s) => s > current + 1e-6) ?? MAX_ZOOM;
  return [...STEPS].reverse().find((s) => s < current - 1e-6) ?? MIN_ZOOM;
};

interface ZoomControlProps {
  /** 画布可视区域尺寸，用于以中心为锚点缩放 */
  getViewport: () => { width: number; height: number };
}

/** 右下角缩放控件：缩小 / 当前百分比 / 放大 / 复位 */
export const ZoomControl: React.FC<ZoomControlProps> = ({ getViewport }) => {
  const zoom = useCanvasStore((state) => state.zoom);

  const percent = Math.round(zoom.value * 100);
  const atMin = zoom.value <= MIN_ZOOM + 1e-6;
  const atMax = zoom.value >= MAX_ZOOM - 1e-6;

  return (
    <div className="lk-zoom" data-lk-floating>
      <button
        type="button"
        className="lk-zoom-btn"
        onClick={() => zoomTo(nextStep(zoom.value, -1), getViewport)}
        disabled={atMin}
        title="缩小 (Ctrl/⌘ + −)"
        aria-label="缩小"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M5 12h14" />
        </svg>
      </button>

      <button
        type="button"
        className="lk-zoom-value"
        onClick={() => zoomTo(1, getViewport)}
        title="点击复位到 100%"
        aria-label={`当前缩放 ${percent}%，点击复位到 100%`}
      >
        {percent}%
      </button>

      <button
        type="button"
        className="lk-zoom-btn"
        onClick={() => zoomTo(nextStep(zoom.value, 1), getViewport)}
        disabled={atMax}
        title="放大 (Ctrl/⌘ + +)"
        aria-label="放大"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
    </div>
  );
};

/** 供快捷键复用：按方向缩放（以视图中心为锚点） */
export const zoomByShortcut = (
  direction: 1 | -1,
  getViewport: () => { width: number; height: number },
) => {
  zoomTo(
    nextStep(useCanvasStore.getState().zoom.value, direction),
    getViewport,
  );
};

/** 复位到 100% */
export const resetZoom = (
  getViewport: () => { width: number; height: number },
) => {
  zoomTo(1, getViewport);
};
