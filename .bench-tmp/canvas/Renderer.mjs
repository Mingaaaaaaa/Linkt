var ResizeHandle = /* @__PURE__ */ ((ResizeHandle2) => {
  ResizeHandle2["TopLeft"] = "tl";
  ResizeHandle2["TopRight"] = "tr";
  ResizeHandle2["BottomRight"] = "br";
  ResizeHandle2["BottomLeft"] = "bl";
  ResizeHandle2["Start"] = "start";
  ResizeHandle2["End"] = "end";
  return ResizeHandle2;
})(ResizeHandle || {});
const strokeAlphaForOpacity = (opacity) => {
  const pct = opacity === void 0 || !Number.isFinite(opacity) ? 100 : opacity;
  return Math.min(1, Math.max(0, pct / 100));
};
const MAX_CACHED_SHAPES = 4e3;
const isAiHidden = (el) => el.__aiHidden === true;
const shapeKey = (el) => `${el.id}\0${el.type}\0${el.width}\0${el.height}\0${el.strokeColor}\0${el.backgroundColor}\0${el.fillStyle}\0${el.strokeWidth}\0${el.roughness}\0${el.seed ?? 0}`;
let roughModule = null;
let roughLoading = null;
const roughWaiters = /* @__PURE__ */ new Set();
const loadRough = () => {
  if (roughModule) return Promise.resolve(roughModule);
  if (!roughLoading) {
    roughLoading = import("roughjs").then((mod) => {
      roughModule = mod.default ?? mod;
      for (const notify of roughWaiters) notify();
      roughWaiters.clear();
      return roughModule;
    });
  }
  return roughLoading;
};
const getLoadedRough = () => roughModule;
class Renderer {
  canvas;
  roughCanvas = null;
  onRoughReady = null;
  ctx;
  /**
   * Generated rough.js shapes, keyed by every property that affects their geometry.
   * The original code re-ran generator.rectangle/ellipse/line for every element on
   * every frame (~50 µs each); a shape only needs regenerating when the element
   * resizes or changes style (moving/panning/zooming reuse the cached geometry).
   */
  shapeCache = /* @__PURE__ */ new Map();
  frame = 0;
  imageCache = /* @__PURE__ */ new Map();
  loadingImages = /* @__PURE__ */ new Set();
  currentElements = [];
  currentAppState = null;
  /** 设备像素比：画布按物理像素渲染，避免高分屏模糊 */
  dpr = 1;
  /** 画布的 CSS 逻辑尺寸 */
  get logicalWidth() {
    return this.canvas.width / this.dpr;
  }
  get logicalHeight() {
    return this.canvas.height / this.dpr;
  }
  /** 由外部在改变 canvas.width/height 后调用 */
  setPixelRatio(ratio) {
    this.dpr = Math.max(1, ratio);
  }
  constructor(canvas) {
    this.canvas = canvas;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("\u65E0\u6CD5\u83B7\u53D6 2D \u6E32\u67D3\u4E0A\u4E0B\u6587");
    }
    this.ctx = context;
    if (roughModule) this.roughCanvas = roughModule.canvas(canvas);
    void loadRough();
  }
  /** Repaint once roughjs has loaded (the placeholder frame was plain strokes). */
  onRoughLoaded(callback) {
    if (roughModule) {
      this.roughCanvas = this.roughCanvas ?? roughModule.canvas(this.canvas);
      void loadRough().then(() => {
        this.roughCanvas = roughModule.canvas(this.canvas);
        callback();
      });
      return;
    }
    this.onRoughReady = callback;
    roughWaiters.add(this.handleRoughReady);
  }
  handleRoughReady = () => {
    this.roughCanvas = roughModule.canvas(this.canvas);
    const cb = this.onRoughReady;
    this.onRoughReady = null;
    cb?.();
  };
  render(elements, appState) {
    if (!this.ctx) return;
    this.currentElements = elements;
    this.currentAppState = appState;
    this.frame++;
    const { ctx } = this;
    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.save();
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
  renderBackground(appState) {
    const z = appState.zoom.value;
    this.ctx.fillStyle = appState.viewBackgroundColor;
    this.ctx.fillRect(
      -appState.scrollX / z,
      -appState.scrollY / z,
      this.logicalWidth / z,
      this.logicalHeight / z
    );
  }
  renderGrid(appState) {
    const { gridSize, zoom, scrollX, scrollY } = appState;
    const actualGridSize = gridSize || 20;
    const z = zoom.value;
    const gridColor = "rgba(0, 0, 0, 0.1)";
    this.ctx.save();
    this.ctx.strokeStyle = gridColor;
    this.ctx.lineWidth = 1 / (z * this.dpr);
    const half = 0.5 / (z * this.dpr);
    const startX = Math.floor(-scrollX / z / actualGridSize) * actualGridSize;
    const startY = Math.floor(-scrollY / z / actualGridSize) * actualGridSize;
    const endX = startX + this.logicalWidth / z + actualGridSize * 2;
    const endY = startY + this.logicalHeight / z + actualGridSize * 2;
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
  roughOptions(el) {
    return {
      stroke: el.strokeColor,
      fill: el.backgroundColor,
      fillStyle: el.fillStyle,
      strokeWidth: el.strokeWidth,
      roughness: el.roughness,
      seed: el.seed || 0
    };
  }
  /** Returns cached rough shapes for `el`, generating (and caching) them when needed. */
  shapesFor(el) {
    const key = shapeKey(el);
    const hit = this.shapeCache.get(key);
    if (hit) {
      hit.lastUsed = this.frame;
      return hit.shapes;
    }
    const generator = roughModule.generator();
    const options = this.roughOptions(el);
    let shapes;
    switch (el.type) {
      case "rectangle":
        shapes = [generator.rectangle(0, 0, el.width, el.height, options)];
        break;
      case "ellipse":
        shapes = [
          generator.ellipse(
            el.width / 2,
            el.height / 2,
            el.width,
            el.height,
            options
          )
        ];
        break;
      case "line":
      case "arrow":
        shapes = [generator.line(0, 0, el.width, el.height, options)];
        break;
      default:
        shapes = [];
    }
    this.shapeCache.set(key, { shapes, lastUsed: this.frame });
    return shapes;
  }
  /** Drops shapes that were not used recently, so long sessions do not leak memory. */
  pruneShapeCache() {
    if (this.shapeCache.size <= MAX_CACHED_SHAPES) return;
    const cutoff = this.frame - 120;
    for (const [key, entry] of this.shapeCache) {
      if (entry.lastUsed < cutoff) this.shapeCache.delete(key);
    }
    if (this.shapeCache.size > MAX_CACHED_SHAPES) {
      const byAge = [...this.shapeCache.entries()].sort(
        (a, b) => a[1].lastUsed - b[1].lastUsed
      );
      for (let i = 0; i < byAge.length / 2; i++)
        this.shapeCache.delete(byAge[i][0]);
    }
  }
  renderElement(element, appState) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(
      element.x + element.width / 2,
      element.y + element.height / 2
    );
    ctx.rotate(element.angle);
    ctx.translate(-element.width / 2, -element.height / 2);
    ctx.globalAlpha = (element.opacity !== void 0 ? element.opacity : 100) / 100;
    switch (element.type) {
      case "rectangle":
      case "ellipse":
      case "line":
      case "arrow": {
        if (!this.roughCanvas) {
          this.drawPlainShape(element);
          if (element.type === "arrow")
            this.drawArrowhead(
              element.width,
              element.height,
              element.strokeColor
            );
          break;
        }
        for (const shape of this.shapesFor(element))
          this.roughCanvas.draw(shape);
        if (element.type === "arrow")
          this.drawArrowhead(
            element.width,
            element.height,
            element.strokeColor
          );
        break;
      }
      case "text":
        this.renderTextElement(element);
        break;
      case "freeDraw":
        this.renderFreeDrawElement(element);
        break;
      case "image":
        this.renderImageElement(element);
        break;
    }
    if (appState.selectedElementIds[element.id]) {
      ctx.globalAlpha = 1;
      this.renderSelectionBorder(element, appState);
      this.renderResizeHandles(element, appState);
    }
    ctx.restore();
  }
  /** Plain canvas rendering used only until the roughjs chunk arrives. */
  drawPlainShape(element) {
    const { ctx } = this;
    ctx.beginPath();
    if (element.type === "ellipse") {
      ctx.ellipse(
        element.width / 2,
        element.height / 2,
        element.width / 2,
        element.height / 2,
        0,
        0,
        Math.PI * 2
      );
    } else if (element.type === "rectangle") {
      ctx.rect(0, 0, element.width, element.height);
    } else {
      ctx.moveTo(0, 0);
      ctx.lineTo(element.width, element.height);
    }
    if (element.type !== "line" && element.type !== "arrow" && element.backgroundColor !== "transparent") {
      ctx.fillStyle = element.backgroundColor;
      ctx.fill();
    }
    if (element.strokeWidth > 0) {
      ctx.strokeStyle = element.strokeColor;
      ctx.lineWidth = element.strokeWidth;
      ctx.stroke();
    }
  }
  renderTextElement(element) {
    const { ctx } = this;
    const fontSize = element.fontSize || 20;
    ctx.font = `${fontSize}px ${element.fontFamily || "sans-serif"}`;
    ctx.fillStyle = element.strokeColor;
    ctx.textAlign = element.textAlign || "left";
    ctx.textBaseline = "top";
    const lines = (element.text || "\u53CC\u51FB\u7F16\u8F91\u6587\u672C").split("\n");
    const lineHeight = fontSize * 1.2;
    for (let i = 0; i < lines.length; i++)
      ctx.fillText(lines[i], 0, i * lineHeight);
  }
  // 绘制箭头头部
  drawArrowhead(x, y, color) {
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
      -arrowSize * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      -arrowSize * Math.cos(angle + Math.PI / 6),
      -arrowSize * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  renderSelectionBorder(element, appState) {
    const { ctx } = this;
    ctx.strokeStyle = "blue";
    ctx.lineWidth = 1 / (appState?.zoom?.value || 1);
    if (element.type === "line" || element.type === "arrow") return;
    ctx.strokeRect(-4, -4, element.width + 8, element.height + 8);
  }
  /** Positions of the resize handles, in element-local coordinates. */
  handlePositions(element, handleSize) {
    if (element.type === "line" || element.type === "arrow") {
      return [
        { x: -handleSize / 2, y: -handleSize / 2 },
        {
          x: element.width - handleSize / 2,
          y: element.height - handleSize / 2
        }
      ];
    }
    return [
      { x: -4 - handleSize / 2, y: -4 - handleSize / 2 },
      { x: element.width + 4 - handleSize / 2, y: -4 - handleSize / 2 },
      {
        x: element.width + 4 - handleSize / 2,
        y: element.height + 4 - handleSize / 2
      },
      { x: -4 - handleSize / 2, y: element.height + 4 - handleSize / 2 }
    ];
  }
  renderResizeHandles(element, appState) {
    const { ctx } = this;
    const z = appState.zoom.value;
    const handleSize = 8 / z;
    ctx.fillStyle = "white";
    ctx.strokeStyle = "blue";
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
  getResizeHandleAtPosition(element, x, y, zoom) {
    if (!element) return null;
    const handleSize = 8 / zoom;
    const isLine = element.type === "line" || element.type === "arrow";
    let local;
    if (isLine) {
      local = [
        {
          x: element.x - handleSize / 2,
          y: element.y - handleSize / 2,
          handle: "start" /* Start */
        },
        {
          x: element.x + element.width - handleSize / 2,
          y: element.y + element.height - handleSize / 2,
          handle: "end" /* End */
        }
      ];
    } else {
      local = [
        {
          x: element.x - 4 - handleSize / 2,
          y: element.y - 4 - handleSize / 2,
          handle: "tl" /* TopLeft */
        },
        {
          x: element.x + element.width + 4 - handleSize / 2,
          y: element.y - 4 - handleSize / 2,
          handle: "tr" /* TopRight */
        },
        {
          x: element.x + element.width + 4 - handleSize / 2,
          y: element.y + element.height + 4 - handleSize / 2,
          handle: "br" /* BottomRight */
        },
        {
          x: element.x - 4 - handleSize / 2,
          y: element.y + element.height + 4 - handleSize / 2,
          handle: "bl" /* BottomLeft */
        }
      ];
    }
    for (const h of local) {
      if (x >= h.x && x <= h.x + handleSize && y >= h.y && y <= h.y + handleSize)
        return h.handle;
    }
    return null;
  }
  renderFreeDrawElement(element) {
    const { points, strokeColor, strokeWidth } = element;
    if (!points || points.length < 2) return;
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = strokeAlphaForOpacity(element.opacity);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    const last = points.length - 1;
    for (let i = 1; i < points.length; i++) {
      if (last < 2) {
        ctx.lineTo(points[i][0], points[i][1]);
      } else if (i < last) {
        const [cx, cy] = points[i];
        const [nx, ny] = points[i + 1];
        ctx.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
      } else {
        ctx.lineTo(points[i][0], points[i][1]);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
  renderImageElement(element) {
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
      console.error("\u56FE\u7247\u52A0\u8F7D\u5931\u8D25:", dataURL);
      this.loadingImages.delete(dataURL);
    };
    img.src = dataURL;
  }
}
export {
  Renderer,
  ResizeHandle,
  getLoadedRough,
  loadRough,
  strokeAlphaForOpacity
};
