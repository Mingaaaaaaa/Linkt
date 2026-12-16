// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUTO_ADJUST_ROUNDS,
  getAutoAdjustRounds,
  normalizeAutoAdjustRounds,
  setAutoAdjustRounds,
} from '../src/canvas/components/ai/config';
import { normalizePlan } from '../src/canvas/components/ai/frame/normalize';
import { AIPlanPlayer } from '../src/canvas/components/ai/frame/player';
import {
  animateScrollTo,
  artworkBounds,
  easeOutCubic,
} from '../src/canvas/components/ai/frame/viewport';
import { computeArrowRoute } from '../src/canvas/core/arrowRouting';
import { BoundsIndex } from '../src/canvas/core/BoundsIndex';
import { cloneElements } from '../src/canvas/core/history';
import { computeResize } from '../src/canvas/hooks/useElementInteraction';
import { loadRough, Renderer, ResizeHandle } from '../src/canvas/Renderer';
import { Scene } from '../src/canvas/Scene';
import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from '../src/canvas/types';
import {
  createDownloadProgressTracker,
  normalizeMirrorHost,
  resolveRemotePathTemplate,
} from '../src/voice/engines/localWhisper';
import {
  DEFAULT_VOICE_CONFIG,
  normalizeVoiceConfig,
} from '../src/voice/storage';

const makeEl = (
  overrides: Partial<ExcalidrawElement> & {
    id: string;
    type: ExcalidrawElement['type'];
  },
): NonDeletedExcalidrawElement =>
  ({
    x: 0,
    y: 0,
    width: 100,
    height: 80,
    angle: 0,
    strokeColor: '#000000',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    roughness: 0,
    opacity: 100,
    isDeleted: false,
    ...overrides,
  }) as NonDeletedExcalidrawElement;

describe('回归测试：多画板首屏持久化无 TDZ', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('首次加载即可初始化并落盘画板，保存与读取元素一致', async () => {
    const { useBoardStore, getActiveBoard } = await import(
      '../src/store/boards'
    );
    const active = getActiveBoard();
    expect(active).toBeDefined();
    expect(useBoardStore.getState().boards.length).toBeGreaterThanOrEqual(1);
    expect(localStorage.getItem('linkt-boards')).toBeTruthy();
    expect(localStorage.getItem('linkt-active-board')).toBe(active?.id);

    const sample = [makeEl({ id: 'rect-1', type: 'rectangle', x: 20, y: 30 })];
    useBoardStore.getState().saveActiveBoard(sample, '#fafafc');
    if (!active) throw new Error('active board missing');
    const loaded = useBoardStore.getState().loadBoard(active.id);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe('rect-1');
  });
});

describe('回归测试：360° 自由角度箭头与句柄命中', () => {
  it('拖动箭头终点越过起点时可 360° 自由翻转并保持起点固定', () => {
    const arrow = makeEl({
      id: 'a1',
      type: 'arrow',
      x: 200,
      y: 200,
      width: 100,
      height: 60,
      points: [
        [0, 0],
        [100, 60],
      ],
    });
    // 把终点从 (300, 260) 拖到起点左上方 (120, 110)
    const resized = computeResize(
      {
        element: arrow,
        originalElement: arrow,
        handle: ResizeHandle.End,
        originalMouseX: 300,
        originalMouseY: 260,
      },
      120,
      110,
    );
    expect(resized.x).toBe(120);
    expect(resized.y).toBe(110);
    expect(resized.width).toBe(80);
    expect(resized.height).toBe(90);
    expect(resized.points).toEqual([
      [80, 90],
      [0, 0],
    ]);
  });

  it('反向 2 点箭头的起点和终点句柄按真实 points 命中', () => {
    const canvas = {
      width: 800,
      height: 600,
      getContext: () => ({}) as CanvasRenderingContext2D,
    } as unknown as HTMLCanvasElement;
    const renderer = new Renderer(canvas);
    // 起点在右下 (200, 180)，终点在左上 (100, 120)
    const reverseArrow = makeEl({
      id: 'a2',
      type: 'arrow',
      x: 100,
      y: 120,
      width: 100,
      height: 60,
      points: [
        [100, 60],
        [0, 0],
      ],
    });
    expect(renderer.getResizeHandleAtPosition(reverseArrow, 200, 180, 1)).toBe(
      ResizeHandle.Start,
    );
    expect(renderer.getResizeHandleAtPosition(reverseArrow, 100, 120, 1)).toBe(
      ResizeHandle.End,
    );
  });
});

describe('回归测试：AI connect 路由避障与标签定位', () => {
  it('横向排列节点带文字标注时，连线直连右→左，不绕顶边', () => {
    const user = makeEl({
      id: 'u',
      type: 'ellipse',
      x: 350,
      y: 350,
      width: 120,
      height: 100,
    });
    const gw = makeEl({
      id: 'g',
      type: 'rectangle',
      x: 670,
      y: 350,
      width: 160,
      height: 100,
    });
    const labelNearGw = makeEl({
      id: 't1',
      type: 'text',
      x: 650,
      y: 372,
      width: 64,
      height: 22,
      text: '发起请求',
    });

    const route = computeArrowRoute(
      { element: user },
      { element: gw },
      { obstacles: [user, gw, labelNearGw] },
    );
    expect(route).not.toBeNull();
    expect(route?.start.side).toBe('right');
    expect(route?.end.side).toBe('left');
    expect(route?.points).toEqual([
      [470, 400],
      [670, 400],
    ]);
  });

  it('2 点水平 connect 箭头的文字标签位于连线中点上方，不压在目标边框上', async () => {
    const scene = new Scene();
    const a = makeEl({
      id: 'a',
      type: 'rectangle',
      x: 100,
      y: 200,
      width: 100,
      height: 80,
    });
    const b = makeEl({
      id: 'b',
      type: 'rectangle',
      x: 360,
      y: 200,
      width: 100,
      height: 80,
    });
    scene.addElement(a);
    scene.addElement(b);

    const player = new AIPlanPlayer();
    const plan = normalizePlan({
      summary: '测试连接',
      steps: [
        {
          id: 's1',
          action: 'connect',
          from: 'a',
          to: 'b',
          label: '发起请求',
          animate: false,
          duration: 10,
        },
      ],
    });
    player.load(plan, {
      addElement: (el) => scene.addElement(el),
      updateElement: (id, u) => scene.updateElement(id, u),
      deleteElement: (id) => scene.deleteElement(id),
      getElement: (id) => scene.getElementById(id),
      getAllElements: () => scene.getNonDeletedElements(),
    });
    player.play();
    await new Promise((r) => setTimeout(r, 80));

    const label = scene
      .getNonDeletedElements()
      .find((el) => el.type === 'text');
    expect(label).toBeDefined();
    // 连线从 x=200 到 x=360，中点 x=280；标签中心应落在 280 附近，而非压在目标左边框 360 上
    const labelCenterX = (label?.x ?? 0) + (label?.width ?? 0) / 2;
    expect(Math.abs(labelCenterX - 280)).toBeLessThan(2);
    expect((label?.y ?? 0) + (label?.height ?? 0)).toBeLessThan(240);
  });
});

describe('回归测试：normalizePlan 流式稳定 ID、作用域与 diamond', () => {
  it('缺省 step.id 具备确定性，支持 diamond、idScope 与 stepIdPrefix', () => {
    const raw = {
      summary: 's',
      steps: [
        {
          action: 'create',
          elements: [
            { ref: 'd1', type: 'diamond', x: 10, y: 20, width: 80, height: 60 },
          ],
        },
      ],
    };
    const p1 = normalizePlan(raw, { idScope: 'runA' });
    const p2 = normalizePlan(raw, { idScope: 'runA' });
    const p3 = normalizePlan(raw, { idScope: 'runB', stepIdPrefix: 'fix-' });

    expect(p1.steps[0].id).toBe(p2.steps[0].id);
    expect(p1.steps[0].elements?.[0].type).toBe('diamond');
    expect(p1.steps[0].elements?.[0].id).toBe('ref-runA-d1');
    expect(p3.steps[0].elements?.[0].id).toBe('ref-runB-d1');
    expect(p3.steps[0].id).toMatch(/^fix-/);
  });
});

describe('回归测试：本地 Whisper 默认模型迁移与镜像规范化', () => {
  it('默认离线 Small，旧 ggml 需重新准备，保留显式选择的 Tiny', () => {
    expect(DEFAULT_VOICE_CONFIG.engineId).toBe('local');
    expect(DEFAULT_VOICE_CONFIG.local.modelId).toBe('Xenova/whisper-small');
    expect(DEFAULT_VOICE_CONFIG.local.modelURL).toBe(
      'https://modelscope.cn/models/',
    );
    const migrated = normalizeVoiceConfig({
      local: { modelId: 'ggml-base-q5_1', modelURL: 'https://hf-mirror.com', modelReady: true },
    });
    expect(migrated.local.modelId).toBe('Xenova/whisper-small');
    expect(migrated.local.modelReady).toBe(false);
    expect(normalizeVoiceConfig({engineId:'browser',local:{modelId:'Xenova/whisper-tiny'}})).toMatchObject({engineId:'browser',local:{modelId:'Xenova/whisper-tiny'}});
    expect(normalizeMirrorHost(migrated.local.modelURL)).toBe(
      'https://hf-mirror.com/',
    );
    expect(normalizeMirrorHost('')).toBe('https://modelscope.cn/models/');
    expect(resolveRemotePathTemplate('https://modelscope.cn/models/')).toBe(
      '{model}/resolve/master/',
    );
    expect(resolveRemotePathTemplate('https://huggingface.co/')).toBe(
      '{model}/resolve/{revision}/',
    );
  });

  it('多文件并发下载时总进度按字节聚合且严格单调递增不回跳', () => {
    const track = createDownloadProgressTracker();
    const ratios: number[] = [];
    const events = [
      {
        status: 'done',
        file: 'config.json',
        loaded: 2_000,
        total: 2_000,
      },
      {
        status: 'progress',
        file: 'onnx/encoder.onnx',
        loaded: 10_000_000,
        total: 20_000_000,
        progress: 50,
      },
      {
        status: 'progress',
        file: 'onnx/decoder.onnx',
        loaded: 2_000_000,
        total: 50_000_000,
        progress: 4,
      },
      {
        status: 'progress',
        file: 'onnx/encoder.onnx',
        loaded: 18_000_000,
        total: 20_000_000,
        progress: 90,
      },
      {
        status: 'progress',
        file: 'onnx/decoder.onnx',
        loaded: 12_000_000,
        total: 50_000_000,
        progress: 24,
      },
      {
        status: 'done',
        file: 'onnx/encoder.onnx',
        loaded: 20_000_000,
        total: 20_000_000,
      },
    ];
    for (const ev of events) {
      const res = track(ev);
      if (res) ratios.push(res.ratio);
    }
    expect(ratios.length).toBe(events.length);
    // 几 KB 的配置文件先完成时绝不能提前跳到 99%
    expect(ratios[0]).toBeLessThan(0.05);
    for (let i = 1; i < ratios.length; i++) {
      expect(ratios[i]).toBeGreaterThanOrEqual(ratios[i - 1]);
    }
    expect(ratios[ratios.length - 1]).toBeLessThanOrEqual(0.99);
  });
});

describe('回归测试：Scene.updateElement O(1) 同步 live', () => {
  it('原地更新后 live 与 list 共享同一新对象引用', () => {
    const scene = new Scene();
    scene.addElement(makeEl({ id: 'n1', type: 'rectangle', x: 10, y: 20 }));
    scene.updateElement('n1', { x: 99 });
    expect(scene.getNonDeletedElements()[0]).toBe(scene.getElementById('n1'));
    expect(scene.getNonDeletedElements()[0].x).toBe(99);
  });

  it('解绑已绑定箭头时保留本次提交的新几何坐标', () => {
    const scene = new Scene();
    const box = makeEl({ id: 'b1', type: 'rectangle', x: 0, y: 0 });
    const arrow = makeEl({
      id: 'arr1',
      type: 'arrow',
      x: 100,
      y: 40,
      width: 80,
      height: 0,
      points: [
        [0, 0],
        [80, 0],
      ],
      startBinding: { elementId: 'b1', focus: 0, gap: 0 },
    });
    scene.addElement(box);
    scene.addElement(arrow);

    scene.updateElement('arr1', {
      startBinding: null,
      endBinding: null,
      x: 240,
      y: 120,
      width: 50,
      height: 30,
      points: [
        [0, 0],
        [50, 30],
      ],
    });
    const updated = scene.getElementById('arr1');
    expect(updated?.startBinding).toBeNull();
    expect(updated?.x).toBe(240);
    expect(updated?.y).toBe(120);
    expect(updated?.points).toEqual([
      [0, 0],
      [50, 30],
    ]);
  });
});

describe('回归测试：自动微调轮数配置', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('默认关闭，保留用户已选择的轮数', () => {
    expect(DEFAULT_AUTO_ADJUST_ROUNDS).toBe(0);
    expect(getAutoAdjustRounds()).toBe(0);
    expect(normalizeAutoAdjustRounds(-2)).toBe(0);
    expect(normalizeAutoAdjustRounds(99)).toBe(5);
    expect(normalizeAutoAdjustRounds('bad')).toBe(0);
    expect(setAutoAdjustRounds(3)).toBe(3);
    expect(getAutoAdjustRounds()).toBe(3);

    expect(setAutoAdjustRounds(0)).toBe(0);
    expect(getAutoAdjustRounds()).toBe(0);
    expect(setAutoAdjustRounds(4.6)).toBe(5);
    expect(getAutoAdjustRounds()).toBe(5);
  });
});

describe('回归测试：平滑居中动画与折线包围盒', () => {
  it('artworkBounds 覆盖箭头/折线 points 超出 width/height 的情形', () => {
    const arrow = makeEl({
      id: 'p1',
      type: 'arrow',
      x: 100,
      y: 100,
      width: 10,
      height: 10,
      points: [
        [0, 0],
        [-50, 120],
        [180, -30],
      ],
    });
    const box = artworkBounds([arrow]);
    expect(box).toEqual({ x1: 50, y1: 70, x2: 280, y2: 220 });
  });

  it('animateScrollTo 按 easeOutCubic 插值并支持外部取消', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.8);

    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => {
        frames.push(cb);
        return frames.length;
      });
    const cancelSpy = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation(() => undefined);

    const steps: Array<{ x: number; y: number }> = [];
    const stop = animateScrollTo({
      fromX: 0,
      fromY: 0,
      toX: 100,
      toY: 200,
      durationMs: 400,
      onStep: (x, y) => {
        steps.push({ x, y });
        return true;
      },
    });

    frames[0]?.(1000);
    frames[1]?.(1200);
    expect(steps.length).toBe(2);
    expect(steps[0]).toEqual({ x: 0, y: 0 });
    expect(steps[1].x).toBeGreaterThan(80);
    expect(steps[1].x).toBeLessThan(100);

    stop();
    expect(cancelSpy).toHaveBeenCalled();
    rafSpy.mockRestore();
    cancelSpy.mockRestore();
  });
});

describe('回归测试：BoundsIndex 精确索引与超大坐标不碰撞', () => {
  it('格子对齐与同桶密集元素保持 exact，且超大坐标安全落入 overflow 可命中', () => {
    const aligned = Array.from({ length: 80 }, (_, index) =>
      makeEl({
        id: `g-${index}`,
        type: 'rectangle',
        x: 256 * (index % 4),
        y: 256 * Math.floor(index / 4),
        width: 80,
        height: 60,
      }),
    );
    const hugeCoord = makeEl({
      id: 'huge',
      type: 'rectangle',
      x: 1e11,
      y: 1e11,
      width: 50,
      height: 50,
    });

    const idx = new BoundsIndex();
    idx.build([...aligned, hugeCoord]);
    expect(idx.isExact).toBe(true);
    expect(idx.hitTest(256 + 10, 10)?.id).toBe('g-1');
    expect(idx.hitTest(1e11 + 10, 1e11 + 10)?.id).toBe('huge');
    expect(
      idx.query({ x1: 1e11, y1: 1e11, x2: 1e11 + 60, y2: 1e11 + 60 }),
    ).toContainEqual(hugeCoord);
  });
});

describe('回归测试：history.cloneElements 深拷贝隔离', () => {
  it('修改克隆结果的 points 与绑定不会污染原元素', () => {
    const original = makeEl({
      id: 'a',
      type: 'arrow',
      points: [
        [0, 0],
        [40, 20],
      ],
      startBinding: { elementId: 'box1', focus: 0, gap: 2 },
    });
    const [cloned] = cloneElements([original]);
    cloned.points?.[1].splice(0, 2, 999, 888);
    if (cloned.startBinding) cloned.startBinding.gap = 99;

    expect(original.points).toEqual([
      [0, 0],
      [40, 20],
    ]);
    expect(original.startBinding?.gap).toBe(2);
  });
});

describe('回归测试：Renderer 菱形绘制与视口裁剪', () => {
  it('roughjs 就绪后菱形仍能绘制，且视口外元素被零绘制跳过', async () => {
    const calls: string[] = [];
    const ctx = {
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      setTransform: () => undefined,
      scale: () => undefined,
      translate: () => undefined,
      rotate: () => undefined,
      fillRect: () => calls.push('fillRect'),
      clearRect: () => undefined,
      beginPath: () => calls.push('beginPath'),
      moveTo: () => calls.push('moveTo'),
      lineTo: () => calls.push('lineTo'),
      bezierCurveTo: () => calls.push('bezierCurveTo'),
      quadraticCurveTo: () => calls.push('quadraticCurveTo'),
      closePath: () => calls.push('closePath'),
      stroke: () => calls.push('stroke'),
      fill: () => calls.push('fill'),
      rect: () => undefined,
      ellipse: () => undefined,
      setLineDash: () => undefined,
      measureText: () => ({ width: 20 }),
      fillText: () => undefined,
      strokeRect: () => undefined,
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 800,
      height: 600,
      style: {},
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;

    await loadRough();
    const renderer = new Renderer(canvas);
    const diamond = makeEl({
      id: 'd1',
      type: 'diamond',
      x: 100,
      y: 100,
      width: 120,
      height: 80,
      roughness: 1,
    });
    const offscreen = makeEl({
      id: 'off',
      type: 'rectangle',
      x: 9000,
      y: 9000,
      width: 100,
      height: 80,
      roughness: 1,
    });

    calls.length = 0;
    renderer.render([offscreen], {
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
      selectedElementIds: {},
      viewBackgroundColor: '#ffffff',
      draggingElement: null,
      resizingElement: null,
      selectionElement: null,
      editingElement: null,
    });
    const offscreenDrawOps = calls.filter(
      (op) => op === 'stroke' || op === 'fill',
    );
    expect(offscreenDrawOps).toHaveLength(0);

    calls.length = 0;
    renderer.render([diamond], {
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
      selectedElementIds: {},
      viewBackgroundColor: '#ffffff',
      draggingElement: null,
      resizingElement: null,
      selectionElement: null,
      editingElement: null,
    });
    const diamondDrawOps = calls.filter(
      (op) => op === 'stroke' || op === 'fill' || op === 'moveTo',
    );
    expect(diamondDrawOps.length).toBeGreaterThan(0);
  });
});
