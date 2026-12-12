import { resolveCanvasBackground } from '../ui/theme';
import type {
  AppState,
  ExcalidrawFreeDrawElement,
  ExcalidrawImageElement,
  ExcalidrawTextElement,
  NonDeletedExcalidrawElement,
} from './types';

// 定义拉伸点的位置
export enum ResizeHandle {
  TopLeft = 'tl',
  TopRight = 'tr',
  BottomRight = 'br',
  BottomLeft = 'bl',
  Start = 'start',
  End = 'end',
}

/** rough.js 生成的形状（Drawable），可被 RoughCanvas.draw 直接绘制 */
type RoughShape = ReturnType<ReturnType<RoughModule['generator']>['rectangle']>;

/**
 * Canvas alpha for a free-draw stroke.
 *
 * Elements store opacity as a percentage (0..100). The free-draw path used to pass that
 * percentage straight to `ctx.globalAlpha` while an already-scaled alpha was still
 * active, so a 50% stroke was painted at 25% and later elements inherited the raw value.
 */
export const strokeAlphaForOpacity = (opacity: number | undefined): number => {
  const pct =
    opacity === undefined || !Number.isFinite(opacity) ? 100 : opacity;
  return Math.min(1, Math.max(0, pct / 100));
};

interface ShapeCacheEntry {
  shapes: RoughShape[];
  lastUsed: number;
}

const MAX_CACHED_SHAPES = 4000;

/**
 * Elements created by the AI frame-by-frame player are inserted hidden and revealed
 * once the pen stroke reaches them (`markHidden` / `markVisible` in ai/frame). A hidden
 * element must not be drawn, otherwise it pops in fully at the start of the step and the
 * stroke animation is pointless.
 */
const isAiHidden = (el: NonDeletedExcalidrawElement): boolean =>
  (el as NonDeletedExcalidrawElement & { __aiHidden?: boolean }).__aiHidden ===
  true;

/** Everything that can change a rough-generated shape's geometry or appearance. */
const shapeKey = (el: NonDeletedExcalidrawElement): string =>
  `${el.id}\u0000${el.type}\u0000${el.width}\u0000${el.height}\u0000${el.strokeColor}\u0000` +
  `${el.backgroundColor}\u0000${el.fillStyle}\u0000${el.strokeWidth}\u0000${el.roughness}\u0000${el.seed ?? 0}`;

/**
 * roughjs (~68 kB minified) is only needed to give shapes their hand-drawn look. It is
 * loaded on first use so it never blocks first paint: until it arrives, shapes are drawn
 * with plain canvas strokes/fills, then repainted in the sketch style once loaded.
 */
type RoughModule = typeof import('roughjs').default;

let roughModule: RoughModule | null = null;
let roughLoading: Promise<RoughModule> | null = null;
const roughWaiters = new Set<() => void>();

/** Starts (or joins) the dynamic import; resolves with the roughjs module. */
export const loadRough = (): Promise<RoughModule> => {
  if (roughModule) return Promise.resolve(roughModule);
  if (!roughLoading) {
    roughLoading = import('roughjs').then((mod) => {
      roughModule = (mod.default ?? mod) as RoughModule;
      // wake every renderer that painted a placeholder frame in the meantime
      for (const notify of roughWaiters) notify();
      roughWaiters.clear();
      return roughModule;
    });
  }
  return roughLoading;
};

/** Synchronous access for tests and for the repaint path. */
export const getLoadedRough = (): RoughModule | null => roughModule;

/** 渲染只需要这些状态字段，导出时无需构造完整 AppState */
export type RenderAppState = Pick<
  AppState,
  | 'viewBackgroundColor'
  | 'zoom'
  | 'scrollX'
  | 'scrollY'
  | 'selectedElementIds'
  | 'showGrid'
> & {
  /** 网格间距，缺省时使用 20 */
  gridSize?: number;
};

export class Renderer {
  private canvas: HTMLCanvasElement;
  private roughCanvas: ReturnType<RoughModule['canvas']> | null = null;
  private onRoughReady: (() => void) | null = null;
  private ctx: CanvasRenderingContext2D;
  /**
   * Generated rough.js shapes, keyed by every property that affects their geometry.
   * The original code re-ran generator.rectangle/ellipse/line for every element on
   * every frame (~50 µs each); a shape only needs regenerating when the element
   * resizes or changes style (moving/panning/zooming reuse the cached geometry).
   */
  private shapeCache: Map<string, ShapeCacheEntry> = new Map();
  private frame = 0;
  private imageCache: Map<string, HTMLImageElement> = new Map();
  private loadingImages: Set<string> = new Set();
  private currentElements: readonly NonDeletedExcalidrawElement[] = [];
  private currentAppState: RenderAppState | null = null;
  /** 设备像素比：画布按物理像素渲染，避免高分屏模糊 */
  private dpr = 1;

  /** 画布的 CSS 逻辑尺寸 */
  private get logicalWidth() {
    return this.canvas.width / this.dpr;
  }

  private get logicalHeight() {
    return this.canvas.height / this.dpr;
  }

  /** 由外部在改变 canvas.width/height 后调用 */
  setPixelRatio(ratio: number) {
    this.dpr = Math.max(1, ratio);
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('无法获取 2D 渲染上下文');
    }
    this.ctx = context;
    if (roughModule) this.roughCanvas = roughModule.canvas(canvas);
    void loadRough();
  }

  /** Repaint once roughjs has loaded (the placeholder frame was plain strokes). */
  onRoughLoaded(callback: () => void) {
    if (roughModule) {
      this.roughCanvas =
        this.roughCanvas ?? (roughModule as RoughModule).canvas(this.canvas);
      void loadRough().then(() => {
        this.roughCanvas = (roughModule as RoughModule).canvas(this.canvas);
        callback();
      });
      return;
    }
    this.onRoughReady = callback;
    roughWaiters.add(this.handleRoughReady);
  }

  private handleRoughReady = () => {
    this.roughCanvas = (roughModule as RoughModule).canvas(this.canvas);
    const cb = this.onRoughReady;
    this.onRoughReady = null;
    cb?.();
  };

  render(
    elements: readonly NonDeletedExcalidrawElement[],
    appState: RenderAppState,
  ) {
    if (!this.ctx) return;
    this.currentElements = elements;
    this.currentAppState = appState;
    this.frame++;

    const { ctx } = this;
    const dpr = this.dpr;
    // canvas.width/height 是设备像素，逻辑尺寸要除以 dpr
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.save();
    // 先在设备像素上放大，再应用滚动与缩放，避免 Retina 下被拉伸模糊
    ctx.scale(dpr, dpr);
    ctx.translate(appState.scrollX, appState.scrollY);
    ctx.scale(appState.zoom.value, appState.zoom.value);

    this.renderBackground(appState);
    if (appState.showGrid === true) this.renderGrid(appState);

    for (let i = 0; i < elements.length; i++) {
      if (isAiHidden(elements[i])) continue;
      this.renderElement(elements[i], appState);
    }

    ctx.restore();
    this.pruneShapeCache();
  }

  private renderBackground(appState: RenderAppState) {
    const z = appState.zoom.value;
    // 空值、纯空白和旧版默认灰都表示“跟随主题”。
    // 直接赋空字符串会被浏览器忽略，留下未填充的透明画布（看起来是全黑）。
    this.ctx.fillStyle = resolveCanvasBackground(appState.viewBackgroundColor);
    this.ctx.fillRect(
      -appState.scrollX / z,
      -appState.scrollY / z,
      this.logicalWidth / z,
      this.logicalHeight / z,
    );
  }

  private renderGrid(appState: RenderAppState) {
    const { gridSize, zoom, scrollX, scrollY } = appState;
    const actualGridSize = gridSize || 20;
    const z = zoom.value;

    const gridColor = 'rgba(0, 0, 0, 0.1)';
    this.ctx.save();
    this.ctx.strokeStyle = gridColor;
    // 线宽固定为 1 个屏幕像素（1 设备像素），避免缩放后发虚
    this.ctx.lineWidth = 1 / (z * this.dpr);
    // 半像素偏移：整数坐标 + 0.5 的线在 1px 宽度下才落在像素中心
    const half = 0.5 / (z * this.dpr);

    const startX = Math.floor(-scrollX / z / actualGridSize) * actualGridSize;
    const startY = Math.floor(-scrollY / z / actualGridSize) * actualGridSize;
    const endX = startX + this.logicalWidth / z + actualGridSize * 2;
    const endY = startY + this.logicalHeight / z + actualGridSize * 2;

    // One path for all lines: a single stroke() call instead of two per line.
    this.ctx.beginPath();
    for (let x = startX; x < endX; x += actualGridSize) {
      const px = Math.round(x * z * this.dpr) / (z * this.dpr) + half;
      this.ctx.moveTo(px, startY);
      this.ctx.lineTo(px, endY);
    }
    for (let y = startY; y < endY; y += actualGridSize) {
      const py = Math.round(y * z * this.dpr) / (z * this.dpr) + half;
      this.ctx.moveTo(startX, py);
      this.ctx.lineTo(endX, py);
    }
    this.ctx.stroke();
    this.ctx.restore();
  }

  private roughOptions(el: NonDeletedExcalidrawElement) {
    return {
      stroke: el.strokeColor,
      fill: el.backgroundColor,
      fillStyle: el.fillStyle,
      strokeWidth: el.strokeWidth,
      roughness: el.roughness,
      seed: el.seed || 0,
    };
  }

  /** Returns cached rough shapes for `el`, generating (and caching) them when needed. */
  private shapesFor(el: NonDeletedExcalidrawElement): RoughShape[] {
    const key = shapeKey(el);
    const hit = this.shapeCache.get(key);
    if (hit) {
      hit.lastUsed = this.frame;
      return hit.shapes;
    }
    const generator = (roughModule as RoughModule).generator();
    const options = this.roughOptions(el);
    let shapes: RoughShape[];
    switch (el.type) {
      case 'rectangle':
        shapes = [generator.rectangle(0, 0, el.width, el.height, options)];
        break;
      case 'ellipse':
        shapes = [
          generator.ellipse(
            el.width / 2,
            el.height / 2,
            el.width,
            el.height,
            options,
          ),
        ];
        break;
      case 'line':
      case 'arrow':
        shapes = [generator.line(0, 0, el.width, el.height, options)];
        break;
      default:
        shapes = [];
    }
    this.shapeCache.set(key, { shapes, lastUsed: this.frame });
    return shapes;
  }

  /** Drops shapes that were not used recently, so long sessions do not leak memory. */
  private pruneShapeCache() {
    if (this.shapeCache.size <= MAX_CACHED_SHAPES) return;
    const cutoff = this.frame - 120;
    for (const [key, entry] of this.shapeCache) {
      if (entry.lastUsed < cutoff) this.shapeCache.delete(key);
    }
    // Still too large (e.g. a single huge scene changed wholesale): drop the oldest half.
    if (this.shapeCache.size > MAX_CACHED_SHAPES) {
      const byAge = [...this.shapeCache.entries()].sort(
        (a, b) => a[1].lastUsed - b[1].lastUsed,
      );
      for (let i = 0; i < byAge.length / 2; i++)
        this.shapeCache.delete(byAge[i][0]);
    }
  }

  private renderElement(
    element: NonDeletedExcalidrawElement,
    appState: RenderAppState,
  ) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(
      element.x + element.width / 2,
      element.y + element.height / 2,
    );
    ctx.rotate(element.angle);
    ctx.translate(-element.width / 2, -element.height / 2);
    ctx.globalAlpha =
      (element.opacity !== undefined ? element.opacity : 100) / 100;

    switch (element.type) {
      case 'rectangle':
      case 'ellipse':
      case 'line':
      case 'arrow': {
        if (!this.roughCanvas) {
          // First paint before roughjs finished loading: draw the plain shape so
          // the canvas is never blank, then repaint in sketch style on arrival.
          this.drawPlainShape(element);
          if (element.type === 'arrow')
            this.drawArrowhead(
              element.width,
              element.height,
              element.strokeColor,
            );
          break;
        }
        for (const shape of this.shapesFor(element))
          this.roughCanvas.draw(shape);
        if (element.type === 'arrow')
          this.drawArrowhead(
            element.width,
            element.height,
            element.strokeColor,
          );
        break;
      }
      case 'text':
        this.renderTextElement(element as ExcalidrawTextElement);
        break;
      case 'freeDraw':
        this.renderFreeDrawElement(element as ExcalidrawFreeDrawElement);
        break;
      case 'image':
        this.renderImageElement(element as ExcalidrawImageElement);
        break;
    }

    if (appState.selectedElementIds[element.id]) {
      // 重置透明度，确保选择框和控制点不受透明度影响
      ctx.globalAlpha = 1;
      this.renderSelectionBorder(element, appState);
      this.renderResizeHandles(element, appState);
    }
    ctx.restore();
  }

  /** Plain canvas rendering used only until the roughjs chunk arrives. */
  private drawPlainShape(element: NonDeletedExcalidrawElement) {
    const { ctx } = this;
    ctx.beginPath();
    if (element.type === 'ellipse') {
      ctx.ellipse(
        element.width / 2,
        element.height / 2,
        element.width / 2,
        element.height / 2,
        0,
        0,
        Math.PI * 2,
      );
    } else if (element.type === 'rectangle') {
      ctx.rect(0, 0, element.width, element.height);
    } else {
      ctx.moveTo(0, 0);
      ctx.lineTo(element.width, element.height);
    }
    if (
      element.type !== 'line' &&
      element.type !== 'arrow' &&
      element.backgroundColor !== 'transparent'
    ) {
      ctx.fillStyle = element.backgroundColor;
      ctx.fill();
    }
    if (element.strokeWidth > 0) {
      ctx.strokeStyle = element.strokeColor;
      ctx.lineWidth = element.strokeWidth;
      ctx.stroke();
    }
  }

  private renderTextElement(element: ExcalidrawTextElement) {
    const { ctx } = this;
    const fontSize = element.fontSize || 20;
    ctx.font = `${fontSize}px ${element.fontFamily || 'sans-serif'}`;
    ctx.fillStyle = element.strokeColor;
    ctx.textAlign = element.textAlign || 'left';
    ctx.textBaseline = 'top';
    const lines = (element.text || '双击编辑文本').split('\n');
    const lineHeight = fontSize * 1.2;
    for (let i = 0; i < lines.length; i++)
      ctx.fillText(lines[i], 0, i * lineHeight);
  }

  // 绘制箭头头部
  private drawArrowhead(x: number, y: number, color: string) {
    const { ctx } = this;
    const arrowSize = 10;
    ctx.fillStyle = color;
    const angle = Math.atan2(y, x);
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(2, 0);
    ctx.lineTo(
      -arrowSize * Math.cos(angle - Math.PI / 6),
      -arrowSize * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      -arrowSize * Math.cos(angle + Math.PI / 6),
      -arrowSize * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private renderSelectionBorder(
    element: NonDeletedExcalidrawElement,
    appState: Pick<AppState, 'zoom'>,
  ) {
    const { ctx } = this;
    // `1 / z || 1` keeps the original behaviour when zoom is 0 (falls back to 1).
    ctx.strokeStyle = 'blue';
    ctx.lineWidth = 1 / (appState?.zoom?.value || 1);
    if (element.type === 'line' || element.type === 'arrow') return;
    ctx.strokeRect(-4, -4, element.width + 8, element.height + 8);
  }

  /** Positions of the resize handles, in element-local coordinates. */
  private handlePositions(
    element: NonDeletedExcalidrawElement,
    handleSize: number,
  ): { x: number; y: number }[] {
    if (element.type === 'line' || element.type === 'arrow') {
      return [
        { x: -handleSize / 2, y: -handleSize / 2 },
        {
          x: element.width - handleSize / 2,
          y: element.height - handleSize / 2,
        },
      ];
    }
    return [
      { x: -4 - handleSize / 2, y: -4 - handleSize / 2 },
      { x: element.width + 4 - handleSize / 2, y: -4 - handleSize / 2 },
      {
        x: element.width + 4 - handleSize / 2,
        y: element.height + 4 - handleSize / 2,
      },
      { x: -4 - handleSize / 2, y: element.height + 4 - handleSize / 2 },
    ];
  }

  private renderResizeHandles(
    element: NonDeletedExcalidrawElement,
    appState: Pick<AppState, 'zoom'>,
  ) {
    const { ctx } = this;
    const z = appState.zoom.value;
    const handleSize = 8 / z;
    ctx.fillStyle = 'white';
    ctx.strokeStyle = 'blue';
    ctx.lineWidth = 1 / z;
    for (const { x, y } of this.handlePositions(element, handleSize)) {
      ctx.fillRect(x, y, handleSize, handleSize);
      ctx.strokeRect(x, y, handleSize, handleSize);
    }
  }

  /**
   * Resize handle under a scene-space point.
   *
   * The renderer draws handles in element-local space (the context is translated to the
   * element origin), while the hit-test must run in scene space, so the element offset
   * is added. Endpoints therefore stay grabbable for lines and arrows.
   */
  public getResizeHandleAtPosition(
    element: NonDeletedExcalidrawElement,
    x: number,
    y: number,
    zoom: number,
  ): ResizeHandle | null {
    if (!element) return null;
    const handleSize = 8 / zoom;
    const isLine = element.type === 'line' || element.type === 'arrow';
    let local: { x: number; y: number; handle: ResizeHandle }[];
    if (isLine) {
      local = [
        {
          x: element.x - handleSize / 2,
          y: element.y - handleSize / 2,
          handle: ResizeHandle.Start,
        },
        {
          x: element.x + element.width - handleSize / 2,
          y: element.y + element.height - handleSize / 2,
          handle: ResizeHandle.End,
        },
      ];
    } else {
      local = [
        {
          x: element.x - 4 - handleSize / 2,
          y: element.y - 4 - handleSize / 2,
          handle: ResizeHandle.TopLeft,
        },
        {
          x: element.x + element.width + 4 - handleSize / 2,
          y: element.y - 4 - handleSize / 2,
          handle: ResizeHandle.TopRight,
        },
        {
          x: element.x + element.width + 4 - handleSize / 2,
          y: element.y + element.height + 4 - handleSize / 2,
          handle: ResizeHandle.BottomRight,
        },
        {
          x: element.x - 4 - handleSize / 2,
          y: element.y + element.height + 4 - handleSize / 2,
          handle: ResizeHandle.BottomLeft,
        },
      ];
    }
    for (const h of local) {
      if (
        x >= h.x &&
        x <= h.x + handleSize &&
        y >= h.y &&
        y <= h.y + handleSize
      )
        return h.handle;
    }
    return null;
  }

  private renderFreeDrawElement(element: ExcalidrawFreeDrawElement) {
    const { points, strokeColor, strokeWidth } = element;
    if (!points || points.length < 2) return;

    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = strokeAlphaForOpacity(element.opacity);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    const last = points.length - 1;
    for (let i = 1; i < points.length; i++) {
      if (last < 2) {
        ctx.lineTo(points[i][0], points[i][1]);
      } else if (i < last) {
        // 使用当前点作为控制点，相邻两点中点为终点，形成平滑曲线
        const [cx, cy] = points[i];
        const [nx, ny] = points[i + 1];
        ctx.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
      } else {
        ctx.lineTo(points[i][0], points[i][1]);
      }
    }
    ctx.stroke();
    ctx.restore();
    // Selection chrome is drawn by renderElement (the original drew it twice).
  }

  private renderImageElement(element: ExcalidrawImageElement) {
    const { dataURL, width, height } = element;
    const cached = this.imageCache.get(dataURL);
    if (cached) {
      this.ctx.drawImage(cached, 0, 0, width, height);
      return;
    }
    if (this.loadingImages.has(dataURL)) return;
    this.loadingImages.add(dataURL);
    const img = new Image();
    img.onload = () => {
      this.imageCache.set(dataURL, img);
      this.loadingImages.delete(dataURL);
      if (this.currentAppState)
        this.render(this.currentElements, this.currentAppState);
    };
    img.onerror = () => {
      console.error('图片加载失败:', dataURL);
      this.loadingImages.delete(dataURL);
    };
    img.src = dataURL;
  }
}
