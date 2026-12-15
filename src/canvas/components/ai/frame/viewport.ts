import type { ExcalidrawElement } from '../../../types';

/** 把 -0 归一成 0（避免比较与序列化时的意外差异） */
const norm = (value: number): number => (value === 0 ? 0 : value);

/** 视口（屏幕像素） */
export interface ViewportBox {
  width: number;
  height: number;
}

/** 视口在场景坐标中的可见矩形 */
export interface SceneBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 当前视图状态 */
export interface ViewState {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

/** 一组元素的场景坐标外接盒（已删除元素不计） */
export const artworkBounds = (
  elements: readonly ExcalidrawElement[],
): SceneBox | null => {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  let found = false;
  for (const el of elements) {
    if (el.isDeleted) continue;
    found = true;
    if (el.points && el.points.length > 0) {
      for (const [px, py] of el.points) {
        const absX = el.x + px;
        const absY = el.y + py;
        if (absX < x1) x1 = absX;
        if (absX > x2) x2 = absX;
        if (absY < y1) y1 = absY;
        if (absY > y2) y2 = absY;
      }
    } else {
      x1 = Math.min(x1, el.x, el.x + el.width);
      x2 = Math.max(x2, el.x, el.x + el.width);
      y1 = Math.min(y1, el.y, el.y + el.height);
      y2 = Math.max(y2, el.y, el.y + el.height);
    }
  }
  return found ? { x1, y1, x2, y2 } : null;
};

/**
 * 视口覆盖的场景矩形。
 *
 * 渲染器是 `translate(scrollX, scrollY)` 之后 `scale(zoom)`，
 * 所以屏幕坐标 = scroll + 场景坐标 × zoom，反解即可。
 */
export const visibleSceneBox = (
  view: ViewState,
  viewport: ViewportBox,
): SceneBox => ({
  x1: norm(-view.scrollX / view.zoom),
  y1: norm(-view.scrollY / view.zoom),
  x2: norm((viewport.width - view.scrollX) / view.zoom),
  y2: norm((viewport.height - view.scrollY) / view.zoom),
});

/** 内容是否完全落在视口内（留一点边距，避免贴着边缘） */
export const isFullyVisible = (
  content: SceneBox,
  visible: SceneBox,
  margin = 0,
): boolean =>
  content.x1 >= visible.x1 + margin &&
  content.y1 >= visible.y1 + margin &&
  content.x2 <= visible.x2 - margin &&
  content.y2 <= visible.y2 - margin;

/**
 * 计算让内容居中的新视图状态。
 *
 * 只平移、不改变缩放：缩放突然变化会让用户失去方位感。
 * 如果内容本身就比视口大，居中后仍会超出——这时把内容的中点对齐到视口中心，
 * 至少保证用户看到的是画面主体而不是边缘空白。
 */
export const centerOnContent = (
  content: SceneBox,
  view: ViewState,
  viewport: ViewportBox,
): ViewState => {
  const centerX = (content.x1 + content.x2) / 2;
  const centerY = (content.y1 + content.y2) / 2;
  return {
    ...view,
    // 屏幕坐标 = scroll + 场景坐标 × zoom → scroll = 屏幕中心 - 内容中心 × zoom
    scrollX: viewport.width / 2 - centerX * view.zoom,
    scrollY: viewport.height / 2 - centerY * view.zoom,
  };
};

/**
 * 决定是否需要自动居中。
 *
 * 策略：
 * - 内容完全可见 → 不动（用户可能正看着别的区域，不要打断）
 * - 内容部分或全部在视口外 → 居中
 *
 * 返回 null 表示不需要移动。
 */
export const maybeCenter = (
  content: SceneBox | null,
  view: ViewState,
  viewport: ViewportBox,
  margin = 24,
): ViewState | null => {
  if (!content || viewport.width <= 0 || viewport.height <= 0) return null;
  const width = content.x2 - content.x1;
  const height = content.y2 - content.y1;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  const padding = Math.min(margin, viewport.width / 4, viewport.height / 4);
  const visible = visibleSceneBox(view, viewport);
  if (isFullyVisible(content, visible, padding / view.zoom)) return null;
  const zoom = Math.min(
    view.zoom,
    (viewport.width - 2 * padding) / Math.max(1, width),
    (viewport.height - 2 * padding) / Math.max(1, height),
  );
  return centerOnContent(content, { ...view, zoom }, viewport);
};

/** 三次缓出曲线：起步干脆、落地柔和 */
export const easeOutCubic = (t: number): number => {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 3;
};

export interface ScrollAnimationOptions {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  fromZoom?: number;
  toZoom?: number;
  durationMs?: number;
  /** 每帧应用新滚动位置；返回 false 时主动中止动画（例如用户接管了画布拖拽） */
  onStep: (left: number, top: number, zoom: number) => boolean | undefined;
  onDone?: () => void;
}

/**
 * 平滑平移视口到目标位置，返回可随时取消的中止函数。
 * 距离小于 1px 或无 requestAnimationFrame 时直接落地。
 */
export const animateScrollTo = ({
  fromX,
  fromY,
  toX,
  toY,
  fromZoom = 1,
  toZoom = fromZoom,
  durationMs = 420,
  onStep,
  onDone,
}: ScrollAnimationOptions): (() => void) => {
  const dx = toX - fromX;
  const dy = toY - fromY;
  if (
    (Math.hypot(dx, dy) < 1 && fromZoom === toZoom) ||
    durationMs <= 0 ||
    typeof requestAnimationFrame !== 'function'
  ) {
    onStep(toX, toY, toZoom);
    onDone?.();
    return () => undefined;
  }

  let rafId = 0;
  let cancelled = false;
  let startedAt: number | null = null;

  const tick = (now: number) => {
    if (cancelled) return;
    if (startedAt === null) startedAt = now;
    const progress = Math.min(1, (now - startedAt) / durationMs);
    const eased = easeOutCubic(progress);
    const keepGoing = onStep(
      fromX + dx * eased,
      fromY + dy * eased,
      fromZoom + (toZoom - fromZoom) * eased,
    );
    if (keepGoing === false) {
      cancelled = true;
      return;
    }
    if (progress < 1) {
      rafId = requestAnimationFrame(tick);
    } else {
      onDone?.();
    }
  };

  rafId = requestAnimationFrame(tick);
  return () => {
    if (cancelled) return;
    cancelled = true;
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
  };
};
