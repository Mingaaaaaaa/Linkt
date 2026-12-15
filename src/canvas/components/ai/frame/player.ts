import { defaultStrokeColor } from '../../../../ui/theme';
import { ARROW_CLEARANCE, rerouteBoundArrow } from '../../../core/arrowRouting';
import { createBoundArrow, createText } from '../../../ElementUtils';
import type {
  ArrowBinding,
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from '../../../types';
import {
  createElementFromAI,
  isHidden,
  makeElementId,
  markHidden,
  markVisible,
} from './elementFactory';
import { defaultNarration } from './normalize';
import {
  easeInOutCubic,
  easeOutCubic,
  estimateDrawDuration,
  getElementDrawPaths,
  type Pt,
  pathTip,
} from './pathSampler';
import type {
  AIDrawPlan,
  AIStep,
  BroadcastOp,
  PenState,
  PlaybackHost,
  PlaybackState,
} from './types';

type Listener = (state: PlaybackState, plan: AIDrawPlan | null) => void;

/** 每帧最多 3 个元素并发“落笔”，让画面更接近人绘制 */
const MAX_CONCURRENT_STROKES = 3;

export interface PlayerOptions {
  /** 动画帧驱动，便于测试时替换 */
  raf?: (cb: (time: number) => void) => number;
  caf?: (handle: number) => void;
  now?: () => number;
}

interface DrawTrack {
  element: ExcalidrawElement;
  paths: Pt[][];
}

interface StepContext {
  startedAt: number;
  /** 本帧需要“画出来”的元素 */
  tracks: DrawTrack[];
  payload?: {
    targetId?: string;
    from?: ExcalidrawElement;
    to?: Partial<ExcalidrawElement>;
    createdIds?: string[];
    /** 本步骤创建的元素快照，供 redo 重新创建 */
    createdElements?: ExcalidrawElement[];
  };
}

/** 重做某个已执行步骤所需的数据 */
interface RedoContext {
  step: AIStep;
  /** 本步骤创建的元素快照 */
  createdElements: ExcalidrawElement[];
  target?: {
    id: string;
    action: AIStep['action'];
    from: ExcalidrawElement;
    to?: Partial<ExcalidrawElement>;
  };
}

const ACTION_TEXT: Record<string, string> = {
  create: '正在绘制',
  update: '正在调整',
  move: '正在移动',
  delete: '正在擦除',
  connect: '正在连接',
  wait: '思考中',
};

const ELEMENT_NAME: Record<string, string> = {
  rectangle: '矩形',
  ellipse: '椭圆',
  line: '线条',
  arrow: '箭头',
  text: '文字',
  freeDraw: '笔迹',
  image: '图片',
};

/**
 * AI 逐帧绘图播放器。
 *
 * 设计要点:
 * - 以“步骤”为最小帧单位，逐个应用到画布并播放过渡动画。
 * - 每个步骤都注册一个幂等的撤销函数，回滚时逆序执行，因此
 *   失败/取消/用户放弃都能干净地恢复到本次 AI 绘制之前的状态。
 * - 不需要任何临时元素：元素在“落笔”动画开始时即写入 store，
 *   因此协作伙伴能实时看到同样的创建/修改/删除。
 * - 播放期间画布只做本地渲染，撤销栈由宿主在整次播放结束时合并成一条记录。
 */
export class AIPlanPlayer {
  private plan: AIDrawPlan | null = null;
  private host: PlaybackHost | null = null;
  private state: PlaybackState = {
    status: 'idle',
    currentIndex: 0,
    total: 0,
    activeIndex: -1,
    progress: 0,
    speed: 1,
    narration: '',
    actionText: '',
    pen: null,
  };

  /**
   * 已执行的步骤记录。每步同时保存 undo / redo，
   * 因此进度条可以前后拖动（回退到任意帧再往前播放）。
   */
  private executed: {
    step: AIStep;
    undo: () => void;
    redo: () => void;
  }[] = [];
  /** 本次会话中由 create 步骤创建的所有元素 id */
  private sessionCreated = new Set<string>();
  private selectedIds: readonly string[] = [];
  /** 单步模式：执行完这一步后停下来，而不是继续往下播 */
  private stepOnce = false;

  /** 正在播放但尚未完成的步骤 */
  private pending: {
    step: AIStep;
    ctx: StepContext;
    crashed?: boolean;
  } | null = null;

  private activeFrames = new Set<number>();
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  /** 实例是否已销毁：销毁后所有异步回调都不再触碰画布 */
  private destroyed = false;

  private listeners = new Set<Listener>();
  private raf: (cb: (time: number) => void) => number;
  private caf: (handle: number) => void;
  private now: () => number;

  constructor(options: PlayerOptions = {}) {
    this.raf =
      options.raf ??
      ((cb) =>
        typeof requestAnimationFrame !== 'undefined'
          ? requestAnimationFrame(cb)
          : (setTimeout(() => cb(this.now()), 16) as unknown as number));
    this.caf =
      options.caf ??
      ((handle) => {
        if (typeof cancelAnimationFrame !== 'undefined')
          cancelAnimationFrame(handle);
        else clearTimeout(handle);
      });
    this.now = options.now ?? (() => performance.now());
  }

  // ---------------------------------------------------------------- 订阅
  subscribe(listener: Listener) {
    this.listeners.add(listener);
    listener(this.state, this.plan);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState() {
    return this.state;
  }

  getPlan() {
    return this.plan;
  }

  getArtwork() {
    return [...this.selectedIds, ...this.sessionCreated]
      .map((id) => this.host?.getElement(id))
      .filter(
        (element): element is NonDeletedExcalidrawElement =>
          !!element && !element.isDeleted,
      );
  }

  private emit(patch: Partial<PlaybackState> = {}) {
    if (this.destroyed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state, this.plan);
  }

  // ---------------------------------------------------------------- 控制
  /** 计划是否仍在流式接收中 */
  private streaming = false;

  /**
   * 标记计划仍在接收。设置期间“步骤用完”会暂停等待，
   * 而不是提前判定为绘制完成。
   */
  setStreaming(value: boolean) {
    this.streaming = value;
    if (!value) this.resumeIfWaiting();
  }

  /** 追加新到达的步骤，并在等待中则继续播放 */
  /**
   * 追加步骤到当前计划末尾。
   *
   * 注意是**追加**而不是替换：流式生成与自检修补都会用到它，
   * 替换会把已经播过的步骤丢掉，导致 currentIndex 越界、后续步骤不播放。
   */
  extend(plan: AIDrawPlan, selectedIds?: readonly string[]) {
    if (selectedIds) this.selectedIds = selectedIds;
    const current = this.plan;
    if (!current) {
      this.plan = plan;
      return;
    }
    const existingIds = new Set(current.steps.map((step) => step.id));
    const added = plan.steps.filter((step) => !existingIds.has(step.id));
    this.plan = {
      ...current,
      summary:
        this.state.status === 'completed'
          ? current.summary
          : plan.summary || current.summary,
      steps: [...current.steps, ...added],
    };
    this.emit({ total: this.plan.steps.length });
    this.resumeIfWaiting();
  }

  /** 仅在“等待更多步骤”导致的暂停时恢复 */
  private resumeIfWaiting() {
    if (this.destroyed || !this.plan || this.pending) return;
    if (this.state.status !== 'paused' || !this.state.awaitingMore) return;
    if (this.state.currentIndex >= this.plan.steps.length) {
      if (!this.streaming) this.finish();
      return;
    }
    this.emit({ status: 'playing', awaitingMore: false, error: undefined });
    this.advance();
  }

  /** 载入新的计划，重置进度（不会动画布） */
  load(
    plan: AIDrawPlan,
    host: PlaybackHost,
    selectedIds: readonly string[] = [],
  ) {
    this.abortCurrent();
    this.selectedIds = selectedIds;
    this.plan = plan;
    this.host = host;
    this.executed = [];
    this.undoneStack = [];
    this.sessionCreated = new Set();
    this.emit({
      status: 'idle',
      awaitingMore: false,
      currentIndex: 0,
      total: plan.steps.length,
      activeIndex: -1,
      progress: 0,
      narration: plan.summary || '准备开始绘制…',
      actionText: '',
      error: undefined,
      pen: null,
    });
  }

  play() {
    if (!this.plan || !this.host) return;
    this.stepOnce = false;
    if (this.state.status === 'playing' || this.state.status === 'error')
      return;

    // 播放完成后再点播放：从第一帧重新开始（画布内容已被撤销回初始状态）
    if (this.state.status === 'completed') {
      this.restart();
      return;
    }
    // 首次开始播放前，把视图对准作品位置
    this.ensurePlanVisible();
    this.emit({ status: 'playing', error: undefined });
    this.advance();
  }

  /**
   * 规划范围通知画布：如果作品不在视口内，先移过去。
   * 只在没有 pending、也没有已执行步骤时触发，避免中途打断用户。
   */
  private ensurePlanVisible() {
    if (this.pending || this.executed.length > 0) return;
    const bounds = this.planBounds();
    if (bounds) this.host?.onPlanBounds?.(bounds);
  }

  /**
   * 续播：从当前进度继续，**绝不回退已画内容**。
   *
   * 与 `play()` 的区别：完成后追加新步骤（例如自检修补）时要走这里，
   * `play()` 会把画布撤销到起点重播，那在追加修复的场景里是灾难性的。
   */
  continuePlaying() {
    if (!this.plan || !this.host) return;
    if (this.state.status === 'playing' || this.state.status === 'error')
      return;
    this.stepOnce = false;
    this.emit({ status: 'playing', error: undefined, awaitingMore: false });
    this.advance();
  }

  /** 回到第一帧并重新播放（保留回滚记录，可再次整体撤销） */
  restart() {
    if (!this.plan) return;
    this.stepOnce = false;
    this.abortCurrent();
    // 逆序撤销所有已执行步骤，回到绘制前的画布
    for (let i = this.executed.length - 1; i >= 0; i--) {
      try {
        this.executed[i].undo();
      } catch (error) {
        console.error('重播前回退失败:', error);
      }
    }
    this.executed = [];
    this.undoneStack = [];
    this.emit({
      status: 'playing',
      currentIndex: 0,
      activeIndex: -1,
      progress: 0,
      pen: null,
      error: undefined,
      awaitingMore: false,
    });
    this.advance();
  }

  pause() {
    if (this.state.status !== 'playing') return;
    this.emit({ status: 'paused', pen: this.state.pen });
  }

  toggle() {
    if (this.state.status === 'playing') this.pause();
    else this.play();
  }

  /**
   * 单步：只执行一步，执行完就停下。
   * 之前这里会把状态设成 playing，于是点一次「下一步」就一路播到底，
   * 必须再点暂停才能断住——和「单步」的语义正好相反。
   */
  next() {
    if (!this.plan || !this.host) return;
    if (this.state.status === 'completed' || this.state.status === 'error')
      return;
    if (this.state.currentIndex >= this.plan.steps.length) return;

    // 正在播/暂停在中途：先把当前这一帧收尾，再按单步继续
    if (this.pending) {
      this.stepOnce = true;
      this.completeCurrentStep();
      return;
    }
    this.stepOnce = true;
    this.emit({ status: 'playing' });
    this.advance();
  }

  setSpeed(speed: number) {
    const nextSpeed = Math.min(4, Math.max(0.25, speed));
    const previousSpeed = this.state.speed;
    if (nextSpeed === previousSpeed) return;

    /*
     * 动画进度是按「(now - startedAt) * speed」算的。中途改倍速时，
     * 如果只改 speed，已经走过的那段时间会被重新缩放，画面会突然跳一下。
     * 这里把 startedAt 平移到「等效进度点」上，切换倍速不会跳变。
     */
    if (this.pending && previousSpeed > 0) {
      const now = this.now();
      const consumed = (now - this.pending.ctx.startedAt) * previousSpeed;
      this.pending.ctx.startedAt = now - consumed / nextSpeed;
    }
    this.emit({ speed: nextSpeed });
  }

  /**
   * 停止播放：回退未完成的帧，保留已完成的步骤。
   * 返回保留的步骤数。
   */
  cancel() {
    this.streaming = false;
    if (!this.plan) return 0;
    if (
      this.state.status === 'completed' ||
      this.state.status === 'cancelled'
    ) {
      return this.executed.length;
    }
    this.abortCurrent();
    this.emit({
      status: 'cancelled',
      activeIndex: -1,
      progress: 0,
      pen: null,
      narration: `已停止，保留了前 ${this.executed.length} 个步骤的绘制结果`,
      actionText: '',
    });
    this.host?.setFocus?.(null);
    return this.executed.length;
  }

  /** 撤销本次 AI 绘制的所有已完成步骤（逆序回滚画布） */
  rollback() {
    this.streaming = false;
    if (!this.plan || !this.host) return;
    this.abortCurrent();
    for (let i = this.executed.length - 1; i >= 0; i--) {
      try {
        this.executed[i].undo();
      } catch (err) {
        console.error('回滚 AI 步骤失败:', err);
      }
    }
    this.executed = [];
    // 复核：撤销过程中可能有异步渲染/协同消息又把元素带了回来，
    // 再走一遍“删除本次创建的元素”，保证最终状态干净。
    this.cleanupCreated();
    this.host?.setFocus?.(null);
    this.emit({
      status: 'idle',
      currentIndex: 0,
      activeIndex: -1,
      progress: 0,
      narration: this.plan.summary || '准备开始绘制…',
      actionText: '',
      error: undefined,
      pen: null,
    });
    this.host.setFocus?.(null);
  }

  /** 确认保留结果，释放回滚记录 */
  commit() {
    this.streaming = false;
    this.abortCurrent();
    this.selectedIds = [];
    this.executed = [];
    this.undoneStack = [];
    this.sessionCreated.clear();
    this.host?.setFocus?.(null);
  }

  canRollback() {
    return this.executed.length > 0 || !!this.pending;
  }

  getExecutedCount() {
    return this.executed.length;
  }

  destroy() {
    this.destroyed = true;
    this.abortCurrent();
    this.listeners.clear();
    this.plan = null;
    this.host = null;
  }

  // ---------------------------------------------------------------- 内部
  /** 确保本次会话创建的元素都被删除（幂等） */
  private cleanupCreated() {
    const host = this.host;
    if (!host) return;
    for (const id of this.sessionCreated) {
      const element = host.getElement(id);
      if (element && !element.isDeleted) {
        host.deleteElement(id);
        host.broadcast?.({ type: 'delete', id });
      }
    }
    this.sessionCreated.clear();
  }

  private requireHost(): PlaybackHost {
    if (!this.host) throw new Error('播放器尚未绑定画布');
    return this.host;
  }

  private abortCurrent() {
    for (const handle of this.activeFrames) this.caf(handle);
    this.activeFrames.clear();
    for (const timer of this.pendingTimers) clearTimeout(timer);
    this.pendingTimers.clear();
    if (this.pending) {
      this.undoContext(this.pending.ctx);
      this.pending = null;
    }
  }

  /** 撤销单个步骤的所有副作用（幂等） */
  /** 重新执行一个已撤销的步骤（用于进度条向前拖） */
  private redoContext(ctx: RedoContext) {
    const host = this.host;
    if (!host) return;

    // 重新创建该步骤创建的元素
    for (const element of ctx.createdElements) {
      const existing = host.getElement(element.id);
      if (existing?.isDeleted) {
        host.updateElement(element.id, { isDeleted: false });
        host.broadcast?.({
          type: 'update',
          id: element.id,
          updates: { isDeleted: false },
        });
      } else if (!existing) {
        host.addElement({ ...element });
        host.broadcast?.({ type: 'add', element });
      }
    }

    if (ctx.target) {
      const { id, action } = ctx.target;
      const current = host.getElement(id);
      if (!current) return;
      const patch: Partial<ExcalidrawElement> =
        action === 'delete' ? { isDeleted: true } : (ctx.target.to ?? {});
      if (Object.keys(patch).length === 0) return;
      host.updateElement(id, patch);
      host.broadcast?.({ type: 'update', id, updates: patch });
      // 被连接的端点回到原位/还原后，绑定箭头要重新寻路
      this.rerouteArrows(id);
    }
  }

  /** 端点元素变化后，让连在它上面的绑定箭头重新计算路径（并广播） */
  private rerouteArrows(elementId: string) {
    const host = this.host;
    if (!host) return;
    for (const el of host.getAllElements?.() ?? []) {
      if (el.type !== 'arrow' || el.isDeleted) continue;
      const bound =
        el.startBinding?.elementId === elementId ||
        el.endBinding?.elementId === elementId;
      if (!bound) continue;
      const routed = rerouteBoundArrow(el, host.getAllElements?.() ?? []);
      if (!routed) continue;
      const { element } = routed;
      host.updateElement(el.id, {
        x: element.x,
        y: element.y,
        width: element.width,
        height: element.height,
        points: element.points,
        startBinding: element.startBinding,
        endBinding: element.endBinding,
      });
      host.broadcast?.({
        type: 'update',
        id: el.id,
        updates: {
          x: element.x,
          y: element.y,
          width: element.width,
          height: element.height,
          points: element.points,
          startBinding: element.startBinding,
          endBinding: element.endBinding,
        },
      });
    }
  }

  /** 被 seek 回退掉的步骤，按回退顺序保存以便 redo */
  private undoneStack: {
    step: AIStep;
    undo: () => void;
    redo: () => void;
  }[] = [];

  /**
   * 跳到指定步骤帧。
   * - 向后（回退）：逆序 undo 多出来的步骤
   * - 向前：顺序 redo 已撤销的步骤
   * 拖动进度条时直接调用，不会重播动画。
   */
  seekTo(index: number) {
    if (!this.plan) return;
    const total = this.plan.steps.length;
    const targetIndex = Math.max(0, Math.min(total, Math.round(index)));

    // 中止当前未完成的帧与定时器，避免它们继续改动画布
    // （abortCurrent 会撤销未完成帧并清空 rAF / 定时器集合）
    this.stepOnce = false;
    this.abortCurrent();

    // 拖动前先把「重播 / 单步」的进行中标记复位：
    // 否则停下这一刻状态栏仍会显示“AI 正在绘制”。
    if (this.state.status === 'playing') this.state.status = 'paused';

    const current = this.executed.length;

    if (targetIndex < current) {
      // 回退：逆序撤销，并把被撤销的步骤压入 undone 栈（后进先出）
      for (let i = current - 1; i >= targetIndex; i--) {
        const entry = this.executed[i];
        entry.undo();
        this.undoneStack.push(entry);
      }
      this.executed.length = targetIndex;
    } else if (targetIndex > current) {
      // 前进：从 undone 栈顶依次重做
      for (let i = current; i < targetIndex; i++) {
        const entry = this.undoneStack.pop();
        if (!entry) break;
        entry.redo();
        this.executed.push(entry);
      }
    }

    this.emit({
      currentIndex: this.executed.length,
      // 拖到第 n 帧 = 恰好看完前 n 步：高亮停在刚完成的那一步，
      // 这样步骤列表与进度条指的是同一帧，而不是全部失去高亮
      activeIndex: activeIndexOf(this.executed.length),
      progress: 1,
      pen: null,
      status: 'paused',
      awaitingMore: false,
      narration: narrationAt(this.plan, this.executed.length),
      actionText: '',
    });
  }

  private undoContext(ctx: StepContext) {
    const host = this.host;
    if (!host) return;
    const payload = ctx.payload;
    if (!payload) return;

    // 先处理本步骤创建的元素，再恢复被修改的目标元素。
    // 顺序无关：无论 target 是否就是本步骤创建的元素，两步互不影响。
    for (const id of payload.createdIds ?? []) {
      const existing = host.getElement(id);
      if (existing && !existing.isDeleted) {
        host.deleteElement(id);
        host.broadcast?.({ type: 'delete', id });
      }
    }

    if (payload.targetId && payload.from) {
      const from = payload.from;
      const current = host.getElement(payload.targetId);
      const wasCreatedHere = payload.createdIds?.includes(payload.targetId);
      if (wasCreatedHere) {
        // 目标就是本步骤创建的：已被上面的逻辑删除，不需要恢复
      } else if (!current || current.isDeleted) {
        // 执行期间被别人删掉了：恢复原元素
        host.addElement(from);
        host.broadcast?.({ type: 'add', element: from });
      } else {
        const restore = withoutId(from);
        host.updateElement(payload.targetId, restore);
        host.broadcast?.({
          type: 'update',
          id: payload.targetId,
          updates: restore,
        });
      }
    }
  }

  private advance() {
    if (this.destroyed || !this.plan || !this.host) return;
    if (this.state.status !== 'playing' || this.pending) return;

    const index = this.state.currentIndex;
    if (index >= this.plan.steps.length) {
      if (this.streaming) {
        // 步骤用完了但流还没结束：暂停等待后续步骤
        this.emit({ status: 'paused', awaitingMore: true, pen: null });
        return;
      }
      this.finish();
      return;
    }

    const step = this.plan.steps[index];
    try {
      this.startStep(step, index);
    } catch (err) {
      console.error('执行 AI 步骤失败:', err, step);
      // 回退这个出错帧，保留之前已完成的步骤
      this.abortCurrent();
      this.emit({
        status: 'error',
        activeIndex: -1,
        pen: null,
        error: `第 ${index + 1} 步执行失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private narrationFor(step: AIStep) {
    return step.narration || defaultNarration(step.action, step.elements);
  }

  private actionTextFor(step: AIStep) {
    if (step.actionText) return step.actionText;
    const action = ACTION_TEXT[step.action] || '处理中';
    const names = (step.elements || [])
      .map((t) => (t.type ? ELEMENT_NAME[t.type] || '图形' : '图形'))
      .slice(0, 3)
      .join('、');
    return names ? `${action}${names}` : action;
  }

  /**
   * 估算整份计划会占用的范围（只考虑 create 步骤里的元素）。
   * 在开始播放前用它把视图对准作品位置。
   */
  private planBounds(): {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null {
    if (!this.plan) return null;
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    let found = false;
    for (const step of this.plan.steps) {
      if (step.action !== 'create') continue;
      for (const template of step.elements ?? []) {
        const x = Number(template.x);
        const y = Number(template.y);
        const w = Number(template.width ?? 0);
        const h = Number(template.height ?? 0);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        found = true;
        x1 = Math.min(x1, x, x + w);
        x2 = Math.max(x2, x, x + w);
        y1 = Math.min(y1, y, y + h);
        y2 = Math.max(y2, y, y + h);
      }
    }
    return found ? { x1, y1, x2, y2 } : null;
  }

  private startStep(step: AIStep, index: number) {
    const host = this.requireHost();
    const startedAt = this.now();
    const narration = this.narrationFor(step);
    const actionText = this.actionTextFor(step);

    const ctx: StepContext = { startedAt, tracks: [] };

    if (step.action === 'create') {
      const templates = step.elements || [];
      const createdIds: string[] = [];
      const broadcasts: BroadcastOp[] = [];

      const animatable: DrawTrack[] = [];
      const createdElements: ExcalidrawElement[] = [];
      for (const template of templates) {
        if (template.id) {
          const existing = host.getElement(template.id);
          if (existing && !existing.isDeleted)
            throw new Error('绘图元素 ID 已被占用');
        }
        const element = createElementFromAI(
          template as unknown as Record<string, unknown>,
          makeElementId(),
          template.id,
        );
        host.addElement(element);
        createdIds.push(element.id);
        createdElements.push({ ...element });
        broadcasts.push({ type: 'add', element });
        if (step.animate !== false && element.type !== 'image') {
          const paths = getElementDrawPaths(element);
          if (paths.length > 0) animatable.push({ element, paths });
        }
      }

      ctx.tracks = animatable;
      for (const id of createdIds) this.sessionCreated.add(id);
      ctx.payload = { createdIds, createdElements };
      this.pending = { step, ctx };
      this.emit({
        status: 'playing',
        activeIndex: index,
        progress: 0,
        narration,
        actionText,
      });

      // 本地隐藏：元素进入数据层但不绘制，等笔迹扫到再出现
      for (const track of animatable) markHidden(track.element);
      for (const op of broadcasts) host.broadcast?.(op);
      if (createdIds[0]) host.setFocus?.(createdIds[0]);

      if (ctx.tracks.length === 0) {
        this.stepTimer(step.duration ?? 300, index, startedAt);
        return;
      }
      this.animateCreate(ctx, index);
      return;
    }

    if (step.action === 'connect') {
      this.startConnect(step, index, ctx);
      return;
    }

    if (step.action === 'wait') {
      this.pending = { step, ctx };
      this.emit({
        status: 'playing',
        activeIndex: index,
        progress: 0,
        narration,
        actionText,
      });
      this.stepTimer(
        step.duration ?? step.wait ?? 1200,
        index,
        startedAt,
        true,
      );
      return;
    }

    // update / move / delete
    const targetId = step.target;
    const from = targetId ? host.getElement(targetId) : undefined;
    if (!targetId || !from) {
      // 目标不存在：不报错，作为一个短暂的解说帧跳过
      this.pending = { step, ctx };
      // 让用户知道这一步为什么“看起来什么都没发生”
      this.emit({
        status: 'playing',
        activeIndex: index,
        progress: 0,
        narration: `${narration}（要操作的元素已不存在，这一步已跳过）`,
        actionText,
      });
      this.stepTimer(320, index, startedAt);
      return;
    }

    /**
     * 护栏：**只拦截删除「不是本次绘制创建的」元素**。
     *
     * 用户要的是"AI 往画布上叠加新内容"，而不是让 AI 自作主张把画布上
     * 已有的东西擦掉（"画布上已经有鸟了，我把它删了重画"——这是错的）。
     *
     * update / move 不拦：视觉自检的修复步骤需要调整已有的图，这是合理场景。
     * 删除是最具破坏性的操作，不做它就没有"不可逆损失"的风险。
     */
    const touchesForeignElement =
      step.action === 'delete' && !this.sessionCreated.has(targetId);

    if (touchesForeignElement) {
      // 与「目标不存在」走同一条跳过路径：必须设置 pending，
      // 否则 stepTimer 完成后没有可收尾的步骤，播放会卡住。
      this.pending = { step, ctx };
      this.emit({
        status: 'playing',
        activeIndex: index,
        progress: 0,
        narration: `${narration}（这一步要改动画布上原有的内容，已跳过）`,
        actionText,
      });
      this.stepTimer(320, index, startedAt);
      return;
    }

    if (step.action === 'delete') {
      host.deleteElement(targetId);
      host.broadcast?.({ type: 'delete', id: targetId });
      ctx.payload = { targetId, from };
      this.pending = { step, ctx };
      this.emit({
        status: 'playing',
        activeIndex: index,
        progress: 0,
        narration,
        actionText,
      });
      this.stepTimer(380, index, startedAt);
      return;
    }

    const to: Partial<ExcalidrawElement> = withoutId(step.changes || {});
    if (step.action === 'move') {
      to.x =
        typeof step.changes?.x === 'number'
          ? step.changes.x
          : from.x + (step.dx || 0);
      to.y =
        typeof step.changes?.y === 'number'
          ? step.changes.y
          : from.y + (step.dy || 0);
    }

    ctx.payload = { targetId, from, to };
    this.pending = { step, ctx };
    this.emit({
      status: 'playing',
      activeIndex: index,
      progress: 0,
      narration,
      actionText,
    });
    host.setFocus?.(targetId);

    if (step.animate === false || Object.keys(to).length === 0) {
      this.applyUpdate(targetId, to, true);
      this.stepTimer(step.duration ?? 240, index, startedAt);
      return;
    }
    this.animateUpdate(ctx, step.duration ?? 640);
  }

  /**
   * connect 步骤：把两个已有元素用「绑定箭头」连起来。
   *
   * 模型只给出 from / to（id 或 ref），几何全部由 arrowRouting 计算：
   * 自动选边、两端垂直吸附、A* 绕开其它元素。箭头以正常元素写入画布，
   * 因此协作伙伴看到的是同样的对象；之后用户拖动任一元素，箭头会跟着重算。
   *
   * 两端元素在连接时就已经在画布上下文里（buildCanvasContext 会列出它们），
   * 同时兼容流式播放：如果某端还没画出来，这里先安静跳过，等元素出现。
   */
  private startConnect(step: AIStep, index: number, ctx: StepContext) {
    const host = this.requireHost();
    const from = step.from ? host.getElement(step.from) : undefined;
    const to = step.to ? host.getElement(step.to) : undefined;
    if (!from || from.isDeleted || !to || to.isDeleted) {
      // 端点不存在：作为短暂的解说帧跳过，不让播放中断
      this.pending = { step, ctx };
      const narration = this.narrationFor(step);
      this.emit({
        status: 'playing',
        activeIndex: index,
        progress: 0,
        narration: `${narration}（要连接的元素已不存在，这一步已跳过）`,
        actionText: this.actionTextFor(step),
      });
      this.stepTimer(320, index, ctx.startedAt);
      return;
    }

    const obstacles = host
      .getAllElements?.()
      ?.filter((el) => el.type !== 'arrow' && !el.isDeleted && !isHidden(el));
    const arrow = createBoundArrow(from, to, {
      ...actionArrowStyle(step),
      elements: obstacles,
    });
    const createdIds = [String(arrow.id)];
    const createdElements: ExcalidrawElement[] = [{ ...arrow }];
    const broadcasts: BroadcastOp[] = [{ type: 'add', element: arrow }];

    // 可选标签：箭头旁的文字，放在路径中点的上方
    const labelText = typeof step.label === 'string' ? step.label.trim() : '';
    if (labelText) {
      const label = this.createConnectionLabel(arrow, labelText);
      createdIds.push(label.id);
      createdElements.push({ ...label });
      broadcasts.push({ type: 'add', element: label });
    }

    host.addElement(arrow);
    for (const element of createdElements.slice(1)) host.addElement(element);
    for (const id of createdIds) this.sessionCreated.add(id);

    // 笔迹沿路由折线从起点画到终点（animate: false 时直接出现）
    const paths = step.animate === false ? [] : getElementDrawPaths(arrow);
    ctx.tracks = paths.length > 0 ? [{ element: arrow, paths }] : [];
    ctx.payload = { createdIds, createdElements };

    this.pending = { step, ctx };
    this.emit({
      status: 'playing',
      activeIndex: index,
      progress: 0,
      narration: this.narrationFor(step),
      actionText: this.actionTextFor(step),
    });
    for (const op of broadcasts) host.broadcast?.(op);
    host.setFocus?.(arrow.id);

    if (ctx.tracks.length === 0) {
      this.stepTimer(step.duration ?? 300, index, ctx.startedAt);
      return;
    }
    markHidden(arrow);
    this.animateCreate(ctx, index);
  }

  /** 连接标签：居中于箭头路径中点上方，不压住箭头 */
  private createConnectionLabel(arrow: ExcalidrawElement, text: string) {
    const points = arrow.points ?? [
      [0, 0],
      [arrow.width, arrow.height],
    ];
    const mid = polylineMidpoint(points);
    const label = createText(0, 0, 0, 0, {
      id: this.requireHost().createId?.() ?? makeElementId(),
      text,
      strokeColor: arrow.strokeColor,
      fontSize: 16,
      roughness: 0,
      strokeWidth: 1,
    } as Partial<ExcalidrawElement>);
    const width = Math.max(28, estimateLabelWidth(text));
    const height = 22;
    label.width = width;
    label.height = height;
    if (mid.vertical) {
      label.x = arrow.x + mid.x + 10;
      label.y = arrow.y + mid.y - height / 2;
    } else {
      label.x = arrow.x + mid.x - width / 2;
      label.y = arrow.y + mid.y - height - 8;
    }
    return label;
  }

  private applyUpdate(
    targetId: string,
    to: Partial<ExcalidrawElement>,
    broadcast: boolean,
  ) {
    const host = this.requireHost();
    if (Object.keys(to).length === 0) return;
    host.updateElement(targetId, to);
    if (broadcast)
      host.broadcast?.({ type: 'update', id: targetId, updates: to });
  }

  /** 纯计时步骤（解说 / 无动画操作），在 duration 之后完成 */
  private stepTimer(
    duration: number,
    index: number,
    startedAt: number,
    allowPause = false,
  ) {
    const total = Math.max(1, duration) / this.state.speed;
    const frame = () => {
      if (
        this.destroyed ||
        (this.state.status !== 'playing' &&
          !(allowPause && this.state.status === 'paused'))
      ) {
        return;
      }
      const elapsed = this.now() - startedAt;
      const t = Math.min(1, elapsed / total);
      if (this.state.status === 'playing')
        this.emit({ progress: easeOutCubic(t) });
      if (t >= 1) {
        this.completeCurrentStep();
        return;
      }
      const handle = this.raf(frame);
      this.activeFrames.add(handle);
    };
    const handle = this.raf(frame);
    this.activeFrames.add(handle);
    // 兜底：rAF 被暂停（后台标签页）时保证步骤仍能结束
    this.pendingTimers.add(
      setTimeout(() => {
        if (this.state.status === 'playing' && this.pending)
          this.completeCurrentStep();
      }, total + 120),
    );
    void index;
  }

  /** create 步骤的“落笔”动画 */
  private animateCreate(ctx: StepContext, index: number) {
    const tracks = ctx.tracks;
    const durations = tracks.map((track) => estimateDrawDuration(track.paths));
    const maxDuration = Math.max(...durations, 1);
    const gap = 80;

    const starts = tracks.map((_, i) => {
      const group = i % MAX_CONCURRENT_STROKES;
      const round = Math.floor(i / MAX_CONCURRENT_STROKES);
      return round * (maxDuration + gap) + group * 130;
    });
    const totalSpan = Math.max(
      ...starts.map((s, i) => s + durations[i]),
      maxDuration,
    );

    const frame = () => {
      if (this.destroyed || this.state.status !== 'playing') return;
      // 倍速通过"虚拟时间"生效：2x 时动画经过的时间翻倍，落笔自然快一倍
      const elapsed = (this.now() - ctx.startedAt) * this.state.speed;

      let done = 0;
      let pen: PenState | null = null;
      tracks.forEach((track, i) => {
        const t = Math.min(
          1,
          Math.max(0, (elapsed - starts[i]) / Math.max(1, durations[i])),
        );
        const eased = easeInOutCubic(t);
        if (t >= 1) {
          this.revealTrack(track);
          done++;
          return;
        }
        const tip = tipAt(track, eased);
        pen = {
          x: track.element.x + tip[0],
          y: track.element.y + tip[1],
          color: track.element.strokeColor,
          kind: 'pen',
        };
      });

      const overall = Math.min(1, elapsed / Math.max(1, totalSpan));
      this.emit({ progress: overall, pen });

      if (done === tracks.length) {
        this.completeCurrentStep();
        return;
      }
      const handle = this.raf(frame);
      this.activeFrames.add(handle);
    };

    void index;
    const handle = this.raf(frame);
    this.activeFrames.add(handle);
    // 兜底：后台标签页里 rAF 可能被节流，用定时器保证步骤会结束
    const fallback = setTimeout(
      () => {
        if (!this.destroyed && this.state.status === 'playing' && this.pending)
          this.completeCurrentStep();
      },
      totalSpan / this.state.speed + 250,
    );
    this.pendingTimers.add(fallback);
  }

  /** 笔迹扫到元素末尾：元素从“隐藏”变为正常渲染 */
  private revealTrack(track: DrawTrack) {
    if (isHidden(track.element)) markVisible(track.element);
  }

  private animateUpdate(ctx: StepContext, duration: number) {
    const host = this.requireHost();
    const payload = ctx.payload;
    if (!payload?.from || !payload.to || !payload.targetId) return;
    const from = payload.from;
    const to = payload.to;
    const targetId = payload.targetId;

    const numericKeys = [
      'x',
      'y',
      'width',
      'height',
      'opacity',
      'angle',
    ] as const;
    const interpolatable = numericKeys.filter(
      (key) => typeof to[key] === 'number' && typeof from[key] === 'number',
    );
    const discrete: Partial<ExcalidrawElement> = { ...to };
    for (const key of interpolatable) delete discrete[key];

    let discreteApplied = false;
    const total = Math.max(1, duration);

    const frame = () => {
      if (this.destroyed || this.state.status !== 'playing') return;
      const raw = Math.min(
        1,
        ((this.now() - ctx.startedAt) * this.state.speed) / total,
      );
      const t = easeOutCubic(raw);

      if (interpolatable.length > 0) {
        const patch: Partial<ExcalidrawElement> = {};
        for (const key of interpolatable) {
          (patch as Record<string, number>)[key] =
            (from[key] as number) +
            ((to[key] as number) - (from[key] as number)) * t;
        }
        host.updateElement(targetId, patch);
      }
      if (!discreteApplied && raw >= 0.45) {
        this.applyUpdate(targetId, discrete, false);
        discreteApplied = true;
      }

      // 移动过程中显示“抓手”
      const current = host.getElement(targetId);
      this.emit({
        progress: raw,
        pen: current
          ? {
              x: current.x + current.width / 2,
              y: current.y + current.height / 2,
              color: current.strokeColor,
              kind: 'hand',
            }
          : null,
      });

      if (raw >= 1) {
        if (!discreteApplied) this.applyUpdate(targetId, discrete, false);
        this.applyUpdate(targetId, to, true);
        this.completeCurrentStep();
        return;
      }
      const handle = this.raf(frame);
      this.activeFrames.add(handle);
    };
    const handle = this.raf(frame);
    this.activeFrames.add(handle);
    this.pendingTimers.add(
      setTimeout(
        () => {
          if (this.state.status === 'playing' && this.pending)
            this.completeCurrentStep();
        },
        total / this.state.speed + 250,
      ),
    );
  }

  /** 完成当前步骤：补全动画状态、登记撤销、推进指针 */
  private completeCurrentStep() {
    if (this.destroyed || !this.pending || !this.host) return;
    const { step, ctx } = this.pending;
    this.pending = null;

    for (const handle of this.activeFrames) this.caf(handle);
    this.activeFrames.clear();
    for (const timer of this.pendingTimers) clearTimeout(timer);
    this.pendingTimers.clear();

    // 收尾：确保动画中的元素全部显示
    for (const track of ctx.tracks) this.revealTrack(track);

    // 记录可逆操作：redo 需要用到执行前后的快照
    const redoCtx: RedoContext = {
      step,
      createdElements: ctx.payload?.createdElements ?? [],
      target:
        ctx.payload?.targetId && ctx.payload.from
          ? {
              id: ctx.payload.targetId,
              action: step.action,
              from: ctx.payload.from,
              to: ctx.payload.to,
            }
          : undefined,
    };
    const historyCtx = ctx;
    this.executed.push({
      step,
      undo: () => this.undoContext(historyCtx),
      redo: () => this.redoContext(redoCtx),
    });

    const nextIndex = this.state.currentIndex + 1;
    this.emit({
      currentIndex: nextIndex,
      activeIndex: -1,
      progress: 1,
      pen: null,
    });

    if (!this.plan || nextIndex >= this.plan.steps.length) {
      if (this.streaming) {
        this.emit({ status: 'paused', awaitingMore: true, pen: null });
        return;
      }
      this.finish();
      return;
    }

    // 单步模式：这一步做完了就停，等用户再点一次
    if (this.stepOnce) {
      this.stepOnce = false;
      this.emit({ status: 'paused', pen: null });
      return;
    }

    if (this.state.status === 'playing') {
      const timer = setTimeout(() => {
        this.pendingTimers.delete(timer);
        if (!this.destroyed && this.state.status === 'playing' && !this.pending)
          this.advance();
      }, 160 / this.state.speed);
      this.pendingTimers.add(timer);
    }
  }

  private finish() {
    // 通知画布：本次绘制结束，检查内容是否都在视口内
    if (this.sessionCreated.size > 0) {
      const artwork = this.getArtwork();
      const nodes = artwork.filter(
        (element) =>
          !element.locked &&
          !element.angle &&
          element.width > 0 &&
          element.height > 0 &&
          (element.type === 'rectangle' ||
            element.type === 'ellipse' ||
            element.type === 'diamond'),
      );
      for (const arrow of artwork) {
        if (
          arrow.type !== 'arrow' ||
          !this.sessionCreated.has(arrow.id) ||
          arrow.angle ||
          arrow.startBinding ||
          arrow.endBinding
        )
          continue;
        const points = arrow.points;
        const [startX, startY] = points?.[0] ?? [0, 0];
        const [endX, endY] = points?.[points.length - 1] ?? [
          arrow.width,
          arrow.height,
        ];
        const startBinding = matchEndpoint(
          nodes,
          arrow.x + startX,
          arrow.y + startY,
        );
        const endBinding = matchEndpoint(nodes, arrow.x + endX, arrow.y + endY);
        if (
          !startBinding ||
          !endBinding ||
          startBinding.elementId === endBinding.elementId
        )
          continue;
        const updates = { startBinding, endBinding };
        this.host?.updateElement(arrow.id, updates);
        this.host?.broadcast?.({ type: 'update', id: arrow.id, updates });
      }
      this.host?.onArtworkComplete?.([...this.sessionCreated]);
    }
    this.emit({
      status: 'completed',
      awaitingMore: false,
      activeIndex: -1,
      progress: 1,
      pen: null,
      // 保留最后一步的解说：状态栏已经显示「已完成」，再重复一遍是废话
      narration: narrationAt(this.plan, this.executed.length),
      actionText: '',
    });
    this.host?.setFocus?.(null);
  }
}

/** 复制属性并去掉 id（避免把 id 当作可更新字段写入） */
const withoutId = <T extends Record<string, unknown>>(
  value: T,
): Partial<ExcalidrawElement> => {
  const { id: _id, ...rest } = value;
  return rest as Partial<ExcalidrawElement>;
};

/** 正在进行的步骤索引：0 = 尚未开始；i = 正在画第 i 步（1 基） */
const activeIndexOf = (done: number) => done - 1;

/** 停在某一帧时的解说：取刚刚完成的那一步 */
const narrationAt = (plan: AIDrawPlan | null, done: number): string => {
  if (!plan) return '';
  if (done <= 0) return plan.summary || '准备开始绘制…';
  const step = plan.steps[Math.min(done, plan.steps.length) - 1];
  return step?.narration || plan.summary || '';
};

/** 笔尖在元素坐标系中的位置 */
const tipAt = (track: DrawTrack, eased: number): Pt => {
  const all = track.paths.flat();
  if (all.length === 0) return [0, 0];
  const index = Math.min(
    all.length - 1,
    Math.max(0, Math.floor((all.length - 1) * eased)),
  );
  return pathTip(all.slice(0, index + 1));
};

/**
 * connect 步骤的箭头样式。模型只需表达语义，样式给一套稳妥的默认值；
 * `changes` 里显式给出的颜色等仍可覆盖。
 */
const estimateLabelWidth = (text: string): number => {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 255 ? 16 : 9;
  }
  return width + 8;
};

/** 沿折线总长度取几何中点，并判断中点所在段是否为竖直段 */
const polylineMidpoint = (
  points: Array<[number, number]>,
): { x: number; y: number; vertical: boolean } => {
  if (points.length === 0) return { x: 0, y: 0, vertical: false };
  if (points.length === 1) {
    return { x: points[0][0], y: points[0][1], vertical: false };
  }
  let total = 0;
  const segLens: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const len = Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
    segLens.push(len);
    total += len;
  }
  const half = total / 2;
  let walked = 0;
  for (let i = 0; i < segLens.length; i++) {
    const len = segLens[i];
    if (walked + len >= half || i === segLens.length - 1) {
      const ratio = len > 1e-6 ? (half - walked) / len : 0.5;
      const a = points[i];
      const b = points[i + 1];
      return {
        x: a[0] + (b[0] - a[0]) * ratio,
        y: a[1] + (b[1] - a[1]) * ratio,
        vertical: Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]),
      };
    }
    walked += len;
  }
  return { x: points[0][0], y: points[0][1], vertical: false };
};

const actionArrowStyle = (step: AIStep) => {
  const changes = (step.changes ?? {}) as Partial<ExcalidrawElement>;
  return {
    strokeColor: defaultStrokeColor(),
    strokeWidth: 2,
    roughness: 0,
    seed: Math.floor(Math.random() * 2 ** 31),
    ...changes,
  };
};

function matchEndpoint(
  nodes: readonly ExcalidrawElement[],
  left: number,
  top: number,
) {
  let match: ArrowBinding | undefined;
  let nearest = Infinity;
  for (const node of nodes) {
    const deltaX = left - node.x - node.width / 2;
    const deltaY = top - node.y - node.height / 2;
    const horizontal = Math.abs(deltaX) - node.width / 2;
    const vertical = Math.abs(deltaY) - node.height / 2;
    const distance = Math.abs(Math.max(horizontal, vertical));
    if (distance > ARROW_CLEARANCE || distance > nearest) continue;
    const onSide = horizontal > vertical;
    const focus = onSide
      ? (2 * deltaY) / node.height
      : (2 * deltaX) / node.width;
    if (
      Math.abs(focus) > 1 ||
      (node.type !== 'rectangle' && Math.abs(focus) > 0.25)
    )
      continue;
    match =
      distance === nearest
        ? undefined
        : {
            elementId: node.id,
            side: onSide
              ? deltaX < 0
                ? 'left'
                : 'right'
              : deltaY < 0
                ? 'top'
                : 'bottom',
            focus:
              node.type === 'ellipse'
                ? (Math.asin(focus) * 2) / Math.PI
                : focus,
          };
    nearest = distance;
  }
  return match;
}

export const createPlayer = (options?: PlayerOptions) =>
  new AIPlanPlayer(options);
