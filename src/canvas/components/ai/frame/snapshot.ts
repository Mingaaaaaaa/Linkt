import { currentCanvasBackground } from '../../../../ui/theme';
import type { NonDeletedExcalidrawElement } from '../../../types';
import { prepareScene, renderSceneCanvas } from '../../../utils/exportUtils';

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
  const scene = prepareScene(elements, options.padding ?? DEFAULT_PADDING);
  if (!scene) return null;
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
  const canvas = await renderSceneCanvas(
    scene,
    1,
    currentCanvasBackground(),
    maxSize,
  );
  return {
    dataURL: canvas.toDataURL('image/png'),
    width: canvas.width,
    height: canvas.height,
  };
};
