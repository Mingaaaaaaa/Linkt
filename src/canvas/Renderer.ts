import { isDarkColor, resolveCanvasBackground } from '../ui/theme';
import { type BoundArrowGeometry, isBoundArrow } from './core/arrowRouting';
import { unrotatePoint } from './core/geometry';
import type {
  AppState,
  ExcalidrawFreeDrawElement,
  ExcalidrawImageElement,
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

/** 折线几何中的一个点（与 ArrowPoint 结构一致） */
interface ArrowPoint {
  x: number;
  y: number;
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

export function filledPolygon(element: NonDeletedExcalidrawElement) {
  const points = element.points;
  if (
    element.type !== 'line' ||
    !element.backgroundColor ||
    element.backgroundColor === 'transparent' ||
    !points ||
    points.length < 4
  )
    return null;
  const last = points[points.length - 1];
  return points[0][0] === last[0] && points[0][1] === last[1] ? points : null;
}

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
export const isDrawable = (
  element: NonDeletedExcalidrawElement & { __aiHidden?: boolean },
): boolean => !element.isDeleted && element.__aiHidden !== true;

/** Everything that can change a rough-generated shape's geometry or appearance. */
const shapeKey = (el: NonDeletedExcalidrawElement): string => {
  const base =
    `${el.id}\u0000${el.type}\u0000${el.width}\u0000${el.height}\u0000${el.strokeColor}\u0000` +
    `${el.backgroundColor}\u0000${el.fillStyle}\u0000${el.strokeWidth}\u0000${el.roughness}\u0000${el.seed ?? 0}`;
  if (
    (el.type !== 'arrow' && el.type !== 'line') ||
    !el.points ||
    el.points.length < 2
  )
    return base;
  return `${base}\u0000${el.points.map(([x, y]) => `${x},${y}`).join(';')}`;
};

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
  /** 箭头拖拽接近可吸附元素时的高亮目标 */
  bindingHighlightId?: string | null;
  arrowPreview?: (BoundArrowGeometry & { id: string }) | null;
};

export function textLayout(element: NonDeletedExcalidrawElement) {
  const embedded = element.type !== 'text';
  const align = embedded ? 'center' : element.textAlign || 'left';
  const lines = (element.text || '双击编辑文本').split(/\r?\n/);
  let size = element.fontSize || 20;
  if (embedded) {
    const columns = lines.reduce(
      (width, line) => Math.max(width, line.length),
      1,
    );
    const horizontal = columns / Math.max(1, element.width - 8);
    const vertical = (lines.length * 1.2) / Math.max(1, element.height - 8);
    const ratio =
      element.type === 'diamond'
        ? horizontal + vertical
        : element.type === 'ellipse'
          ? Math.hypot(horizontal, vertical)
          : Math.max(horizontal, vertical);
    size = Math.min(size, 1 / ratio);
  }
  const lineHeight = size * 1.2;
  return {
    align,
    size,
    family: element.fontFamily || 'sans-serif',
    left:
      align === 'center'
        ? element.width / 2
        : align === 'right'
          ? element.width
          : 0,
    top: embedded ? (element.height - lines.length * lineHeight) / 2 : 0,
    lineHeight,
    lines,
  };
}

export interface PaintTarget {
  drawShape(element: NonDeletedExcalidrawElement): void;
  drawPlainPolyline(element: NonDeletedExcalidrawElement): void;
  drawArrowhead(
    element: NonDeletedExcalidrawElement,
    head: ArrowPoint & { angle: number },
  ): void;
  renderTextElement(element: NonDeletedExcalidrawElement): void;
  renderFreeDrawElement(element: ExcalidrawFreeDrawElement): void;
  renderImageElement(element: ExcalidrawImageElement): void;
}

export function paintElement(
  target: PaintTarget,
  element: NonDeletedExcalidrawElement,
) {
  switch (element.type) {
    case 'image':
      return target.renderImageElement(element as ExcalidrawImageElement);
    case 'text':
      return target.renderTextElement(element);
    case 'freeDraw':
      if (element.points && element.points.length >= 2)
        target.renderFreeDrawElement(element as ExcalidrawFreeDrawElement);
      return;
    case 'arrow': {
      if (isBoundArrow(element)) target.drawPlainPolyline(element);
      else target.drawShape(element);
      const head = Renderer.arrowheadAt(element);
      if (head) target.drawArrowhead(element, head);
      return;
    }
    case 'ellipse':
    case 'rectangle':
    case 'diamond':
      target.drawShape(element);
      if (typeof element.text === 'string' && element.text.trim())
        target.renderTextElement(element);
      return;
    case 'line':
      return target.drawShape(element);
    default: {
      const unsupported: never = element.type;
      return unsupported;
    }
  }
}

export const arrowLength = 10;
export const arrowHalfAngle = Math.PI / 6;

export function traceStroke(
  points: Array<[number, number]>,
  ctx: Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'quadraticCurveTo'>,
) {
  ctx.moveTo(points[0][0], points[0][1]);
  const last = points.length - 1;
  const triangle =
    last === 3 &&
    points[0][0] === points[last][0] &&
    points[0][1] === points[last][1];
  for (let i = 1; i < points.length; i++) {
    if (triangle || last < 2) {
      ctx.lineTo(points[i][0], points[i][1]);
    } else if (i < last) {
      const [cx, cy] = points[i];
      const [nx, ny] = points[i + 1];
      ctx.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
    } else {
      ctx.lineTo(points[i][0], points[i][1]);
    }
  }
}

export class Renderer implements PaintTarget {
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
  /** 不可变元素引用快速通道：同一元素对象未变时跳过 shapeKey 字符串拼接 */
  private shapeByElement = new WeakMap<
    NonDeletedExcalidrawElement,
    RoughShape[]
  >();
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

    // 视口裁剪：仅渲染与当前可见区域相交的元素（带安全边距，避免旋转/粗线/箭头被切边）
    const zoomValue = appState.zoom.value;
    const canCull =
      this.logicalWidth > 0 &&
      this.logicalHeight > 0 &&
      Number.isFinite(zoomValue) &&
      zoomValue > 0;
    const viewLeft = canCull ? -appState.scrollX / zoomValue : -Infinity;
    const viewTop = canCull ? -appState.scrollY / zoomValue : -Infinity;
    const viewRight = canCull
      ? (this.logicalWidth - appState.scrollX) / zoomValue
      : Infinity;
    const viewBottom = canCull
      ? (this.logicalHeight - appState.scrollY) / zoomValue
      : Infinity;
    const basePad = canCull ? Math.max(24, 24 / zoomValue) : 0;

    for (let i = 0; i < elements.length; i++) {
      const original = elements[i];
      const element = appState.arrowPreview?.id === original.id
        ? { ...original, ...appState.arrowPreview }
        : original;
      if (!isDrawable(element)) continue;
      if (
        canCull &&
        !appState.selectedElementIds[element.id] &&
        !isElementInViewport(
          element,
          viewLeft,
          viewTop,
          viewRight,
          viewBottom,
          basePad,
        )
      ) {
        continue;
      }
      this.renderElement(element, appState);
    }

    if (appState.bindingHighlightId) {
      const target = elements.find(
        (el) => el.id === appState.bindingHighlightId && isDrawable(el),
      );
      if (target) this.renderBindingHighlight(target, appState);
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

    const bg = resolveCanvasBackground(appState.viewBackgroundColor);
    const gridColor = isDarkColor(bg)
      ? 'rgba(255, 255, 255, 0.08)'
      : 'rgba(0, 0, 0, 0.1)';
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

  private static roughOptions(el: NonDeletedExcalidrawElement) {
    return {
      stroke: el.strokeColor,
      fill: el.backgroundColor,
      fillStyle: el.fillStyle,
      strokeWidth: el.strokeWidth,
      roughness: el.roughness,
      seed: el.seed || 0,
    };
  }

  /**
   * 箭头/线条的「折线几何」：场景坐标。
   *
   * - 绑定的箭头（带 startBinding / endBinding 或路由写出的多点路径）用 `points`
   *   （相对元素外接盒），这样 A* 的每一个拐点都会被画出来；
   * - 未绑定箭头 / 普通线条没有 points，仍然只有起点 (0,0) → 终点 (w,h)，
   *   与原来的绘制方式完全一致。
   */
  static polylineOf(el: NonDeletedExcalidrawElement): ArrowPoint[] {
    const points = el.points;
    if (points && points.length >= 2) return points.map(([x, y]) => ({ x, y }));
    return [
      { x: 0, y: 0 },
      { x: el.width, y: el.height },
    ];
  }

  /** Returns cached rough shapes for `el`, generating (and caching) them when needed. */
  private shapesFor(el: NonDeletedExcalidrawElement): RoughShape[] {
    const fastHit = this.shapeByElement.get(el);
    if (fastHit) return fastHit;
    const key = shapeKey(el);
    const hit = this.shapeCache.get(key);
    if (hit) {
      hit.lastUsed = this.frame;
      this.shapeByElement.set(el, hit.shapes);
      return hit.shapes;
    }
    const shapes = Renderer.createShapes(el);
    this.shapeCache.set(key, { shapes, lastUsed: this.frame });
    this.shapeByElement.set(el, shapes);
    return shapes;
  }

  static createShapes(el: NonDeletedExcalidrawElement) {
    const generator = (roughModule as RoughModule).generator();
    const options = Renderer.roughOptions(el);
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
      case 'diamond':
        shapes = [
          generator.polygon(
            [
              [el.width / 2, 0],
              [el.width, el.height / 2],
              [el.width / 2, el.height],
              [0, el.height / 2],
            ],
            options,
          ),
        ];
        break;
      case 'line':
      case 'arrow': {
        const polygon = filledPolygon(el);
        shapes = polygon
          ? [generator.polygon(polygon.slice(0, -1), options)]
          : Renderer.roughLineShapes(el, options);
        break;
      }
      default:
        shapes = [];
    }
    return shapes;
  }

  private static roughLineShapes(
    el: NonDeletedExcalidrawElement,
    options: NonNullable<
      Parameters<ReturnType<RoughModule['generator']>['line']>[4]
    >,
  ): RoughShape[] {
    const generator = (roughModule as RoughModule).generator();
    const points = Renderer.polylineOf(el);
    if (points.length === 2) {
      return [
        generator.line(
          points[0].x,
          points[0].y,
          points[1].x,
          points[1].y,
          options,
        ),
      ];
    }
    const shapes: RoughShape[] = [];
    for (let i = 1; i < points.length; i++)
      shapes.push(
        generator.line(
          points[i - 1].x,
          points[i - 1].y,
          points[i].x,
          points[i].y,
          { ...options, seed: (options.seed ?? 0) + i * 7919 },
        ),
      );
    return shapes;
  }

  /**
   * 绑定箭头用普通 canvas 折线绘制：拐点多、会跟着元素实时重算，
   * 不生成 rough 形状，拖动元素时每帧都没有生成开销。
   * 未绑定箭头仍走原来的 rough 路径（与旧渲染器逐条指令一致）。
   */
  drawPlainPolyline(el: NonDeletedExcalidrawElement) {
    const { ctx } = this;
    const points = Renderer.polylineOf(el);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++)
      ctx.lineTo(points[i].x, points[i].y);
    if (el.strokeWidth > 0) {
      ctx.strokeStyle = el.strokeColor;
      ctx.lineWidth = el.strokeWidth;
      ctx.stroke();
    }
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
    ctx.globalAlpha = strokeAlphaForOpacity(element.opacity);
    paintElement(this, element);

    if (appState.selectedElementIds[element.id]) {
      // 重置透明度，确保选择框和控制点不受透明度影响
      ctx.globalAlpha = 1;
      this.renderSelectionBorder(element, appState);
      if (!element.locked) this.renderResizeHandles(element, appState);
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
    } else if (element.type === 'diamond') {
      const w = element.width;
      const h = element.height;
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w / 2, h);
      ctx.lineTo(0, h / 2);
      ctx.closePath();
    } else {
      const points = Renderer.polylineOf(element);
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
    }
    if (
      (element.type !== 'line' || filledPolygon(element)) &&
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

  drawShape(element: NonDeletedExcalidrawElement) {
    if (!this.roughCanvas) return this.drawPlainShape(element);
    for (const shape of this.shapesFor(element)) this.roughCanvas.draw(shape);
  }

  renderTextElement(element: NonDeletedExcalidrawElement) {
    const { ctx } = this;
    const layout = textLayout(element);
    ctx.font = `${layout.size}px ${layout.family}`;
    ctx.fillStyle = element.strokeColor;
    ctx.textAlign = layout.align;
    ctx.textBaseline = 'top';
    for (let index = 0; index < layout.lines.length; index++)
      ctx.fillText(
        layout.lines[index],
        layout.left,
        layout.top + index * layout.lineHeight,
      );
  }

  /**
   * 绑定箭头的箭头头部位置（元素局部坐标）与朝向。
   * 朝向取最后一段的方向，保证折线的终点箭头指向正是入射方向。
   */
  static arrowheadAt(
    el: NonDeletedExcalidrawElement,
  ): { x: number; y: number; angle: number } | null {
    const points = el.points;
    if (!points || points.length < 2)
      return {
        x: el.width,
        y: el.height,
        angle: Math.atan2(el.height, el.width),
      };
    const end = points[points.length - 1];
    const previous = points[points.length - 2];
    return {
      x: end[0],
      y: end[1],
      angle: Math.atan2(end[1] - previous[1], end[0] - previous[0]),
    };
  }

  drawArrowhead(
    element: NonDeletedExcalidrawElement,
    head: ArrowPoint & { angle: number },
  ) {
    const { ctx } = this;
    ctx.fillStyle = element.strokeColor;
    ctx.save();
    ctx.translate(head.x, head.y);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(
      -arrowLength * Math.cos(head.angle - arrowHalfAngle),
      -arrowLength * Math.sin(head.angle - arrowHalfAngle),
    );
    ctx.lineTo(
      -arrowLength * Math.cos(head.angle + arrowHalfAngle),
      -arrowLength * Math.sin(head.angle + arrowHalfAngle),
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

  private renderBindingHighlight(
    element: NonDeletedExcalidrawElement,
    appState: Pick<AppState, 'zoom'>,
  ) {
    const { ctx } = this;
    const z = appState.zoom.value || 1;
    ctx.save();
    ctx.strokeStyle = '#6366f1';
    ctx.fillStyle = 'rgba(99, 102, 241, 0.08)';
    ctx.lineWidth = 2 / z;
    ctx.setLineDash([6 / z, 4 / z]);
    const halfWidth = element.width / 2;
    const halfHeight = element.height / 2;
    ctx.translate(element.x + halfWidth, element.y + halfHeight);
    ctx.rotate(element.angle);
    ctx.beginPath();
    if (element.type === 'ellipse') {
      ctx.ellipse(0, 0, halfWidth, halfHeight, 0, 0, Math.PI * 2);
    } else if (element.type === 'diamond') {
      ctx.moveTo(0, -halfHeight);
      ctx.lineTo(halfWidth, 0);
      ctx.lineTo(0, halfHeight);
      ctx.lineTo(-halfWidth, 0);
      ctx.closePath();
    } else {
      ctx.rect(-halfWidth, -halfHeight, element.width, element.height);
    }
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /** Positions of the resize handles, in element-local coordinates. */
  private handlePositions(
    element: NonDeletedExcalidrawElement,
    handleSize: number,
  ): { x: number; y: number }[] {
    if (element.type === 'line' || element.type === 'arrow') {
      const points = Renderer.polylineOf(element);
      const start = points[0];
      const end = points[points.length - 1];
      return [
        { x: start.x - handleSize / 2, y: start.y - handleSize / 2 },
        {
          x: end.x - handleSize / 2,
          y: end.y - handleSize / 2,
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
    if (!element || element.locked) return null;
    if (element.angle) {
      const localPoint = unrotatePoint(element, x, y);
      x = localPoint.x;
      y = localPoint.y;
    }
    const handleSize = 8 / zoom;
    const isLine = element.type === 'line' || element.type === 'arrow';
    let local: { x: number; y: number; handle: ResizeHandle }[];
    if (isLine) {
      const points = Renderer.polylineOf(element);
      const start = points[0];
      const end = points[points.length - 1];
      local = [
        {
          x: element.x + start.x - handleSize / 2,
          y: element.y + start.y - handleSize / 2,
          handle: ResizeHandle.Start,
        },
        {
          x: element.x + end.x - handleSize / 2,
          y: element.y + end.y - handleSize / 2,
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

  renderFreeDrawElement(element: ExcalidrawFreeDrawElement) {
    const { points, strokeColor, strokeWidth } = element;
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = strokeAlphaForOpacity(element.opacity);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    traceStroke(points, ctx);
    if (element.backgroundColor && element.backgroundColor !== 'transparent') {
      ctx.fillStyle = element.backgroundColor;
      ctx.fill();
    }
    ctx.stroke();
    ctx.restore();
    // Selection chrome is drawn by renderElement (the original drew it twice).
  }

  static async renderSnapshot(
    canvas: HTMLCanvasElement,
    elements: readonly NonDeletedExcalidrawElement[],
    state: RenderAppState,
  ) {
    const sources = new Set<string>();
    for (const element of elements) {
      if (element.type !== 'image' || !isDrawable(element)) continue;
      if (!element.dataURL) throw new Error('图片缺少数据，无法生成快照');
      sources.add(element.dataURL);
    }
    await loadRough();
    const renderer = new Renderer(canvas);
    await Promise.all(
      Array.from(sources, async (source) => {
        const image = new Image();
        image.src = source;
        await image.decode();
        renderer.imageCache.set(source, image);
      }),
    );
    renderer.render(elements, state);
  }

  renderImageElement(element: ExcalidrawImageElement) {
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

/**
 * 零分配视口相交判定：覆盖折线/画笔点集、旋转外接余量与粗线/箭头边距，
 * 保证任何可见元素都不会被误裁，同时跳过完全在视口外的元素。
 */
const isElementInViewport = (
  el: NonDeletedExcalidrawElement,
  viewLeft: number,
  viewTop: number,
  viewRight: number,
  viewBottom: number,
  basePad: number,
): boolean => {
  let minX: number;
  let maxX: number;
  let minY: number;
  let maxY: number;

  if (el.points && el.points.length > 0) {
    minX = Infinity;
    maxX = -Infinity;
    minY = Infinity;
    maxY = -Infinity;
    for (let i = 0; i < el.points.length; i++) {
      const absX = el.x + el.points[i][0];
      const absY = el.y + el.points[i][1];
      if (absX < minX) minX = absX;
      if (absX > maxX) maxX = absX;
      if (absY < minY) minY = absY;
      if (absY > maxY) maxY = absY;
    }
  } else {
    const x2 = el.x + el.width;
    const y2 = el.y + el.height;
    minX = Math.min(el.x, x2);
    maxX = Math.max(el.x, x2);
    minY = Math.min(el.y, y2);
    maxY = Math.max(el.y, y2);
  }

  let pad = basePad + (el.strokeWidth || 2) * 3;
  if (el.angle && el.angle !== 0) {
    const width = maxX - minX;
    const height = maxY - minY;
    pad += (Math.hypot(width, height) - Math.min(width, height)) * 0.5;
  }

  return (
    maxX + pad >= viewLeft &&
    minX - pad <= viewRight &&
    maxY + pad >= viewTop &&
    minY - pad <= viewBottom
  );
};
