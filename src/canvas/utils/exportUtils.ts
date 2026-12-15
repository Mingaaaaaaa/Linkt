import type { RoughSVG } from 'roughjs/bin/svg';
import { resolveCanvasBackground } from '../../ui/theme';

import {
  arrowHalfAngle,
  arrowLength,
  isDrawable,
  loadRough,
  type PaintTarget,
  paintElement,
  Renderer,
  strokeAlphaForOpacity,
  textLayout,
  traceStroke,
} from '../Renderer';
import type {
  AppState,
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from '../types';

/** 导出只需要定位相关的状态字段 */
export type ExportAppState = Pick<
  AppState,
  | 'viewBackgroundColor'
  | 'zoom'
  | 'selectedElementIds'
  | 'scrollX'
  | 'scrollY'
  | 'showGrid'
>;

interface ExportOptions {
  elements: readonly NonDeletedExcalidrawElement[];
  appState: ExportAppState;
  exportBackground: boolean;
  exportPadding?: number;
  exportScale?: number;
  exportWithoutSelection?: boolean;
  filename?: string;
}

/**
 * Bounding box (in scene units) of the elements being exported, expanded by `padding`.
 * Returns null for an empty selection. Kept as a standalone export so the export
 * geometry can be property-tested without a canvas.
 */
export const exportBounds = (
  elements: readonly NonDeletedExcalidrawElement[],
  padding: number,
): { x: number; y: number; width: number; height: number } | null => {
  if (elements.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const element of elements) {
    const { x, y, width, height, angle, points } = element;
    if (!angle && !points?.length) {
      minX = Math.min(minX, x, x + width);
      minY = Math.min(minY, y, y + height);
      maxX = Math.max(maxX, x, x + width);
      maxY = Math.max(maxY, y, y + height);
      continue;
    }
    const cosine = Math.cos(angle || 0),
      sine = Math.sin(angle || 0);
    const vertices = points?.length
      ? points
      : [
          [0, 0],
          [width, 0],
          [width, height],
          [0, height],
        ];
    for (const [localX, localY] of vertices) {
      const deltaX = localX - width / 2,
        deltaY = localY - height / 2;
      const sceneX = x + width / 2 + deltaX * cosine - deltaY * sine;
      const sceneY = y + height / 2 + deltaX * sine + deltaY * cosine;
      minX = Math.min(minX, sceneX);
      minY = Math.min(minY, sceneY);
      maxX = Math.max(maxX, sceneX);
      maxY = Math.max(maxY, sceneY);
    }
  }
  return {
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + 2 * padding,
    height: maxY - minY + 2 * padding,
  };
};

const svgNS = 'http://www.w3.org/2000/svg';

export function prepareScene(
  elements: ExportOptions['elements'],
  padding: number,
  selected?: ExportAppState['selectedElementIds'],
) {
  const selectedOnly = selected && Object.values(selected).some(Boolean);
  const visible = elements.filter(
    (element) => isDrawable(element) && (!selectedOnly || selected[element.id]),
  );
  const bounds = exportBounds(visible, padding);
  return bounds ? { elements: visible, bounds } : null;
}

type Scene = NonNullable<ReturnType<typeof prepareScene>>;

function exportScene(options: ExportOptions) {
  const scene = prepareScene(
    options.elements,
    options.exportPadding ?? 10,
    options.exportWithoutSelection
      ? undefined
      : options.appState.selectedElementIds,
  );
  if (!scene) throw new Error('没有可导出的元素');
  return scene;
}

export async function renderSceneCanvas(
  { elements, bounds }: Scene,
  requestedScale: number,
  viewBackgroundColor: string,
  maxSize = Infinity,
) {
  const scale = Math.min(
    requestedScale,
    maxSize / Math.max(bounds.width, bounds.height),
  );
  const canvas = document.createElement('canvas');
  const pixels = (size: number) =>
    Math.max(1, Math.min(maxSize, Math.ceil(size * scale)));
  canvas.width = pixels(bounds.width);
  canvas.height = pixels(bounds.height);
  await Renderer.renderSnapshot(canvas, elements, {
    scrollX: -bounds.x * scale,
    scrollY: -bounds.y * scale,
    zoom: { value: scale },
    viewBackgroundColor,
    selectedElementIds: {},
    showGrid: false,
  });
  return canvas;
}

const arrowBack = -arrowLength * Math.cos(arrowHalfAngle);
const arrowSide = arrowLength * Math.sin(arrowHalfAngle);
const arrowPath = `M0 0 L${arrowBack} ${arrowSide} L${arrowBack} ${-arrowSide} Z`;
const renderSVGElements = (
  svg: SVGSVGElement,
  roughSVG: RoughSVG,
  elements: readonly NonDeletedExcalidrawElement[],
  exportArea: { x: number; y: number },
  scale: number,
) => {
  const layer = document.createElementNS(svgNS, 'g');
  layer.setAttribute(
    'transform',
    `scale(${scale}) translate(${-exportArea.x} ${-exportArea.y})`,
  );
  svg.appendChild(layer);
  let group: SVGGElement;
  let opacity: string;
  const append = (node: SVGElement) => {
    node.setAttribute('opacity', opacity);
    group.appendChild(node);
  };
  const target: PaintTarget = {
    drawShape(element) {
      for (const shape of Renderer.createShapes(element))
        append(roughSVG.draw(shape));
    },
    drawPlainPolyline(element) {
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute(
        'd',
        `M${Renderer.polylineOf(element)
          .map((point) => [point.x, point.y].join(' '))
          .join(' L')}`,
      );
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', element.strokeColor);
      path.setAttribute('stroke-width', String(element.strokeWidth));
      append(path);
    },
    renderFreeDrawElement(element) {
      const path = document.createElementNS(svgNS, 'path');
      const commands: string[] = [];
      traceStroke(element.points, {
        moveTo: (left, top) => commands.push(`M${left} ${top}`),
        lineTo: (left, top) => commands.push(`L${left} ${top}`),
        quadraticCurveTo: (controlX, controlY, left, top) =>
          commands.push(`Q${controlX} ${controlY} ${left} ${top}`),
      });
      path.setAttribute('d', commands.join(' '));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute(
        'fill',
        element.backgroundColor && element.backgroundColor !== 'transparent'
          ? element.backgroundColor
          : 'none',
      );
      path.setAttribute('stroke', element.strokeColor);
      path.setAttribute('stroke-width', String(element.strokeWidth));
      append(path);
    },
    renderImageElement(element) {
      if (!element.dataURL) throw new Error('图片缺少数据，无法导出');
      const image = document.createElementNS(svgNS, 'image');
      image.setAttribute('href', element.dataURL);
      image.setAttribute('width', String(element.width));
      image.setAttribute('height', String(element.height));
      image.setAttribute('preserveAspectRatio', 'none');
      append(image);
    },
    renderTextElement(element) {
      const layout = textLayout(element);
      const text = document.createElementNS(svgNS, 'text');
      text.setAttribute('font-size', String(layout.size));
      text.setAttribute('font-family', layout.family);
      text.setAttribute('fill', element.strokeColor);
      text.setAttribute('xml:space', 'preserve');
      text.setAttribute('dominant-baseline', 'text-before-edge');
      text.setAttribute(
        'text-anchor',
        layout.align === 'center'
          ? 'middle'
          : layout.align === 'right'
            ? 'end'
            : 'start',
      );
      layout.lines.forEach((line, index) => {
        const span = document.createElementNS(svgNS, 'tspan');
        span.setAttribute('x', String(layout.left));
        span.setAttribute('y', String(layout.top + index * layout.lineHeight));
        span.textContent = line;
        text.appendChild(span);
      });
      append(text);
    },
    drawArrowhead(element, head) {
      const arrow = document.createElementNS(svgNS, 'path');
      arrow.setAttribute(
        'transform',
        `translate(${head.x} ${head.y}) rotate(${(head.angle * 180) / Math.PI})`,
      );
      arrow.setAttribute('d', arrowPath);
      arrow.setAttribute('fill', element.strokeColor);
      append(arrow);
    },
  };
  for (const element of elements) {
    group = document.createElementNS(svgNS, 'g');
    group.setAttribute(
      'transform',
      `translate(${element.x} ${element.y}) rotate(${((element.angle || 0) * 180) / Math.PI} ${element.width / 2} ${element.height / 2})`,
    );
    layer.appendChild(group);
    opacity = String(strokeAlphaForOpacity(element.opacity));
    paintElement(target, element);
  }
};

async function renderPNG(options: ExportOptions) {
  const canvas = await renderSceneCanvas(
    exportScene(options),
    options.exportScale ?? 1,
    options.exportBackground
      ? options.appState.viewBackgroundColor
      : 'transparent',
  );
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/png'),
  );
  if (!blob) throw new Error('PNG 编码失败');
  return blob;
}

async function renderSVG(options: ExportOptions) {
  const { elements, bounds } = exportScene(options);
  const scale = options.exportScale ?? 1;
  const svg = document.createElementNS(svgNS, 'svg');
  const width = Math.max(1, bounds.width * scale);
  const height = Math.max(1, bounds.height * scale);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  if (options.exportBackground) {
    const background = document.createElementNS(svgNS, 'rect');
    background.setAttribute('width', '100%');
    background.setAttribute('height', '100%');
    background.setAttribute(
      'fill',
      resolveCanvasBackground(options.appState.viewBackgroundColor),
    );
    svg.appendChild(background);
  }
  renderSVGElements(svg, (await loadRough()).svg(svg), elements, bounds, scale);
  return new XMLSerializer().serializeToString(svg);
}

function download(blob: Blob, filename?: string, prefix = 'whiteboard-export') {
  const extension = blob.type === 'image/png' ? 'png' : 'svg';
  const link = document.createElement('a');
  link.download =
    filename ||
    `${prefix}-${new Date().toISOString().slice(0, 10)}.${extension}`;
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  }
}

function svgBlob(svg: string) {
  return new Blob([svg], { type: 'image/svg+xml' });
}

export async function exportToPNG(options: ExportOptions) {
  download(await renderPNG(options), options.filename);
}

export async function exportToSVG(options: ExportOptions) {
  download(svgBlob(await renderSVG(options)), options.filename);
}

// 导出为.linkt格式（自定义格式）
export const saveToLinkt = async (options: ExportOptions): Promise<void> => {
  const { elements, appState, exportBackground } = options;

  if (elements.length === 0) {
    console.warn('没有可保存的元素');
    return;
  }

  // 创建要保存的数据结构
  const saveData = {
    version: '1.0.0',
    timestamp: Date.now(),
    appState: {
      viewBackgroundColor: appState.viewBackgroundColor,
      zoom: appState.zoom,
      scrollX: appState.scrollX,
      scrollY: appState.scrollY,
      showGrid: appState.showGrid,
      exportBackground,
    },
    elements: elements,
  };

  // 转换为JSON字符串
  const jsonString = JSON.stringify(saveData, null, 2);
  const linktBlob = new Blob([jsonString], { type: 'application/linkt' });
  const linktUrl = URL.createObjectURL(linktBlob);

  // 创建下载链接
  const filename =
    options.filename ||
    `whiteboard-save-${new Date().toISOString().slice(0, 10)}.linkt`;
  const link = document.createElement('a');
  link.href = linktUrl;
  link.download = filename;
  link.click();

  // 清理
  URL.revokeObjectURL(linktUrl);
};

// 导入.linkt文件
export const importFromLinkt = async (
  file: File,
): Promise<{
  elements: NonDeletedExcalidrawElement[];
  appState: ExportAppState;
} | null> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = (event) => {
      try {
        if (!event.target?.result) {
          throw new Error('读取文件失败');
        }

        const jsonData = JSON.parse(event.target.result as string);

        // 验证数据格式
        if (
          !jsonData.elements ||
          !Array.isArray(jsonData.elements) ||
          !jsonData.appState
        ) {
          throw new Error('无效的.linkt文件格式');
        }

        // 确保所有元素都有必要的属性
        const validElements = jsonData.elements.filter(
          (element: Partial<ExcalidrawElement> | null) => {
            return (
              element?.id &&
              element.type &&
              typeof element.x === 'number' &&
              typeof element.y === 'number'
            );
          },
        );

        // 返回解析后的数据
        resolve({
          elements: validElements as NonDeletedExcalidrawElement[],
          appState: jsonData.appState,
        });
      } catch (error) {
        console.error('解析.linkt文件失败:', error);
        reject(error);
      }
    };

    reader.onerror = () => {
      reject(new Error('读取文件时发生错误'));
    };

    reader.readAsText(file);
  });
};

async function copySelection(options: ExportOptions, format: 'png' | 'svg') {
  try {
    const content =
      format === 'png' ? await renderPNG(options) : await renderSVG(options);
    try {
      if (typeof content === 'string')
        await navigator.clipboard.writeText(content);
      else
        await navigator.clipboard.write([
          new ClipboardItem({ [content.type]: content }),
        ]);
      return true;
    } catch {
      download(
        typeof content === 'string' ? svgBlob(content) : content,
        undefined,
        'selection-export',
      );
      return false;
    }
  } catch (error) {
    console.error('复制选区失败:', error);
    return false;
  }
}

export const copySelectedToPNG = (options: ExportOptions) =>
  copySelection(options, 'png');
export const copySelectedToSVG = (options: ExportOptions) =>
  copySelection(options, 'svg');
