import { currentCanvasBackground } from '../../../../ui/theme';
import type { NonDeletedExcalidrawElement } from '../../../types';
import { exportBounds } from '../../../utils/exportUtils';

/** 自检截图的默认设置 */
export interface SnapshotOptions {
  /** 输出图片的最长边（像素）；过长会拖慢上传和计费 */
  maxSize?: number;
  /** 元素外接框四周留白 */
  padding?: number;
}

const DEFAULT_MAX_SIZE = 1024;
const DEFAULT_PADDING = 48;

export interface SnapshotResult {
  /** data:image/png;base64,... */
  dataURL: string;
  width: number;
  height: number;
}

/**
 * 把当前画布渲染成一张 PNG 截图，供视觉模型检查。
 *
 * 只画元素本身（不含网格、选中框、缩放控件），这样模型看到的是
 * 用户眼中的"作品"，而不是编辑器界面。没有元素时返回 null。
 */
export const snapshotCanvas = async (
  elements: readonly NonDeletedExcalidrawElement[],
  options: SnapshotOptions = {},
): Promise<SnapshotResult | null> => {
  const live = elements.filter((el) => !el.isDeleted);
  if (live.length === 0) return null;

  const padding = options.padding ?? DEFAULT_PADDING;
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;

  const bounds = exportBounds(live, padding);
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;

  // 按最长边等比缩放，保证不会因为图太大而超时
  const scale = Math.min(1, maxSize / Math.max(bounds.width, bounds.height));
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = currentCanvasBackground();
  ctx.fillRect(0, 0, width, height);

  // 复用主渲染器：保证截图与用户看到的一致（含 roughjs 手绘风格）
  const { Renderer, loadRough } = await import('../../../Renderer');
  await loadRough();
  const renderer = new Renderer(canvas);
  renderer.render(live, {
    viewBackgroundColor: currentCanvasBackground(),
    zoom: { value: scale },
    scrollX: -bounds.x * scale,
    scrollY: -bounds.y * scale,
    selectedElementIds: {},
    showGrid: false,
  });

  return { dataURL: canvas.toDataURL('image/png'), width, height };
};
