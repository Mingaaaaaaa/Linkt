import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCanvasStore } from '../../../../store';
import type { ExcalidrawElement } from '../../../types';
import { getAutoAdjustRounds } from '../config';
import type { GeneratePlanOptions } from './aiService';
import {
  createDrawingSession,
  type DrawingSession,
  generateDrawPlan,
} from './aiService';
import { markVisible } from './elementFactory';
import { normalizePlan } from './normalize';
import { AIPlanPlayer } from './player';
import { ADJUST_DRAWING_PROMPT } from './prompt';
import { snapshotCanvas } from './snapshot';
import type {
  AIDrawPlan,
  BroadcastOp,
  PenState,
  PlaybackHost,
  PlaybackState,
} from './types';
import { animateScrollTo, artworkBounds, maybeCenter } from './viewport';

export interface CollaborationBridge {
  isConnected: () => boolean;
  addElement: (element: ExcalidrawElement) => void;
  updateElement: (id: string, updates: Partial<ExcalidrawElement>) => void;
  deleteElement: (id: string) => void;
}

export interface UseFramePlaybackOptions {
  /** 协同服务桥接：存在时 AI 的每一步都会同步给协作伙伴 */
  collaboration?: CollaborationBridge | null;
}

const INITIAL_STATE: PlaybackState = {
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

/** 仅开发环境：在 window 手柄上注入的假生成函数 */
const debugGenerateRef: { current: GeneratePlanOptions['generate'] | null } = {
  current: null,
};

/**
 * 把 AIPlanPlayer 接到 zustand store / 历史记录 / 协同服务上。
 */
export const useFramePlayback = ({
  collaboration,
}: UseFramePlaybackOptions = {}) => {
  const playerRef = useRef<AIPlanPlayer | null>(null);
  const [state, setState] = useState<PlaybackState>(INITIAL_STATE);
  const [plan, setPlan] = useState<AIDrawPlan | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pen, setPen] = useState<PenState | null>(null);
  /** 本次会话的原始需求，供「重画」复用 */
  const [lastPrompt, setLastPrompt] = useState<string | null>(null);
  /** 本次 AI 绘制开始前的画布快照，重画时先恢复到它 */
  const baseSnapshotRef = useRef<ExcalidrawElement[] | null>(null);
  /** 最新的 start，供开发手柄调用（避免闭包拿到旧的） */
  const startRef = useRef<(prompt: string) => Promise<void>>(
    async () => undefined,
  );
  /**
   * 仅开发环境：注入的假生成函数。
   * 放在组件外，避免 effect 重建时把注入值丢掉。
   */

  const collaborationRef = useRef(collaboration);
  collaborationRef.current = collaboration;
  const planAbortRef = useRef<AbortController | null>(null);
  const planRunIdRef = useRef(0);
  const criticAbortRef = useRef<AbortController | null>(null);
  const panCancelRef = useRef<(() => void) | null>(null);

  if (!playerRef.current) {
    playerRef.current = new AIPlanPlayer();
  }

  // 播放器实例在整个组件生命周期内保持不变
  const getPlayer = useCallback(() => {
    if (!playerRef.current) playerRef.current = new AIPlanPlayer();
    return playerRef.current;
  }, []);

  // 订阅播放器状态。pen 单独存放，避免每帧都重渲染整个面板树。
  useEffect(() => {
    const player = getPlayer();
    let lastPen: PenState | null = null;
    const unsubscribe = player.subscribe((next, currentPlan) => {
      const { pen: nextPen, ...rest } = next;
      // 笔尖仅在移动超过 1px 时更新，降低 React 更新频率
      if (
        (nextPen && !lastPen) ||
        (!nextPen && lastPen) ||
        (nextPen &&
          lastPen &&
          (Math.abs(nextPen.x - lastPen.x) > 1 ||
            Math.abs(nextPen.y - lastPen.y) > 1 ||
            nextPen.kind !== lastPen.kind))
      ) {
        lastPen = nextPen;
        setPen(nextPen);
      }
      setState((prev) => {
        // 浅比较，避免重复渲染
        const keys = Object.keys(rest) as (keyof typeof rest)[];
        if (keys.every((key) => prev[key] === rest[key])) return prev;
        return { ...prev, ...rest };
      });
      setPlan(currentPlan);
    });
    return unsubscribe;
  }, [getPlayer]);

  useEffect(() => {
    const player = getPlayer();
    return () => {
      planRunIdRef.current += 1;
      planAbortRef.current?.abort();
      planAbortRef.current = null;
      panCancelRef.current?.();
      panCancelRef.current = null;
      player.destroy();
      playerRef.current = null;
    };
  }, [getPlayer]);

  /** 本次播放是否已经打开过历史批次 */
  const batchOpenRef = useRef(false);

  /** 平滑把视口平移到目标位置；若用户中途手动拖拽/缩放，立即让出控制权 */
  const smoothPanTo = useCallback(
    (targetX: number, targetY: number, targetZoom: number) => {
      panCancelRef.current?.();
      const initial = useCanvasStore.getState();
      let expectedX = initial.scrollX;
      let expectedY = initial.scrollY;
      let expectedZoom = initial.zoom.value;
      panCancelRef.current = animateScrollTo({
        fromX: initial.scrollX,
        fromY: initial.scrollY,
        toX: targetX,
        toY: targetY,
        fromZoom: initial.zoom.value,
        toZoom: targetZoom,
        durationMs: 420,
        onStep: (left, top, scale) => {
          const cur = useCanvasStore.getState();
          if (
            cur.zoom.value !== expectedZoom ||
            Math.abs(cur.scrollX - expectedX) > 2 ||
            Math.abs(cur.scrollY - expectedY) > 2
          ) {
            return false;
          }
          expectedX = left;
          expectedY = top;
          expectedZoom = scale;
          useCanvasStore.setState({
            scrollX: left,
            scrollY: top,
            zoom: scale === cur.zoom.value ? cur.zoom : { value: scale },
          });
          return true;
        },
        onDone: () => {
          panCancelRef.current = null;
        },
      });
    },
    [],
  );

  const host = useMemo<PlaybackHost>(() => {
    const store = () => useCanvasStore.getState();
    return {
      addElement: (element) => store().addElementQuiet(element),
      updateElement: (id, updates) => store().updateElementQuiet(id, updates),
      deleteElement: (id) => store().deleteElementQuiet(id),
      getElement: (id) => store().scene.getElementById(id),
      // connect 步骤需要全量元素来避障
      getAllElements: () => store().scene.getElements(),
      broadcast: (op: BroadcastOp) => {
        const service = collaborationRef.current;
        if (!service?.isConnected()) return;
        if (op.type === 'add') service.addElement(op.element);
        else if (op.type === 'update') service.updateElement(op.id, op.updates);
        else service.deleteElement(op.id);
      },
      setFocus: (id) => {
        // 高亮 AI 正在绘制的对象，帮助用户建立“是谁在画”的感知
        store().setSelectedElementIds(id ? { [id]: true } : {});
      },
      onPlanBounds: (bounds) => {
        // AI 落笔前先把视图对准作品，避免用户对着空画布等半天
        const state = store();
        const viewport = { width: state.width, height: state.height };
        if (!viewport.width || !viewport.height) return;
        const next = maybeCenter(
          bounds,
          {
            scrollX: state.scrollX,
            scrollY: state.scrollY,
            zoom: state.zoom.value,
          },
          viewport,
        );
        if (next) smoothPanTo(next.scrollX, next.scrollY, next.zoom);
      },
      onArtworkComplete: (ids) => {
        // 画完检查可见性：模型给的坐标可能落在视口外，
        // 用户会看到"什么都没发生"。这里把作品居中到视口内。
        const state = store();
        const viewport = { width: state.width, height: state.height };
        if (!viewport.width || !viewport.height) return;
        const drawn = ids
          .map((id) => state.scene.getElementById(id))
          .filter((el): el is ExcalidrawElement => !!el);
        const bounds = artworkBounds(drawn);
        const toolbar = document.querySelector('.lk-toolbar-center');
        const padding = Math.max(
          80,
          (toolbar?.getBoundingClientRect().bottom ?? 0) + 16,
        );
        const next = maybeCenter(
          bounds,
          {
            scrollX: state.scrollX,
            scrollY: state.scrollY,
            zoom: state.zoom.value,
          },
          viewport,
          padding,
        );
        if (next) {
          smoothPanTo(next.scrollX, next.scrollY, next.zoom);
        }
      },
    };
  }, [smoothPanTo]);

  const openBatch = useCallback(() => {
    if (batchOpenRef.current) return;
    useCanvasStore.getState().beginHistoryBatch();
    batchOpenRef.current = true;
  }, []);

  const closeBatch = useCallback(() => {
    if (!batchOpenRef.current) return;
    // 结束前确保没有被隐藏的元素残留在数据里
    const store = useCanvasStore.getState();
    for (const element of store.elements) {
      if (
        (element as ExcalidrawElement & { __aiHidden?: boolean }).__aiHidden
      ) {
        markVisible(element);
      }
    }
    store.endHistoryBatch();
    batchOpenRef.current = false;
  }, []);

  /** 生成绘制计划并开始播放 */
  const start = useCallback(
    async (prompt: string, editIds?: readonly string[]) => {
      const player = getPlayer();
      // 作废上一次可能在途的构思请求与视觉自检，避免写入新一轮绘制
      const planRunId = ++planRunIdRef.current;
      planAbortRef.current?.abort();
      const planController = new AbortController();
      planAbortRef.current = planController;
      const stillPlanning = () =>
        planRunIdRef.current === planRunId && !planController.signal.aborted;

      criticRunIdRef.current += 1;
      criticAbortRef.current?.abort();
      criticAbortRef.current = null;
      critiquingRef.current = false;
      setIsCritiquing(false);
      setError(null);
      setFeedback(null);
      setIsLoading(true);
      autoCritiquedRef.current = false;
      // 上一次任务若还在播放，先停止并保留其已完成部分
      if (
        player.getState().status === 'playing' ||
        player.getState().status === 'paused'
      ) {
        player.cancel();
        closeBatch();
      }
      setLastPrompt(prompt);
      selectedRef.current = editIds;
      try {
        const session = createDrawingSession(
          debugGenerateRef.current ?? undefined,
        );
        sessionRef.current = session;
        const elements = useCanvasStore.getState().elements;
        /**
         * AI 开始画之前的画布。重画时回到这里，避免上一版残留的元素
         * 既挡在新图下面、又被当成「已有元素」喂给模型。
         */
        baseSnapshotRef.current = elements.map((el) => ({ ...el }));

        /**
         * 增量播放：计划还在流式返回，前几步已经画出来了。
         * 每当一个“完整前缀”能被规范化成更长的计划，就交给播放器，
         * 这样用户在第一个步骤到达时就能看到笔触，而不用等整包响应。
         */
        let latest: AIDrawPlan | null = null;
        let lastDelivered = 0;
        let started = false;
        let planSummary: string | null = null;
        // 每次绘制独立生成 ref 作用域，避免同一画布多轮 AI 绘制产生重复元素 ID
        const idScope = Math.random().toString(36).slice(2, 7);

        if (editIds) {
          const scene = useCanvasStore.getState().scene;
          const selected = scene
            .getNonDeletedElements()
            .filter(
              (element) => editIds.includes(element.id) && !element.locked,
            );
          if (!selected.length || selected.length !== editIds.length) {
            throw new Error('选区已变化，请重新选择要编辑的图形');
          }
          const shot = await snapshotCanvas(selected);
          if (!stillPlanning()) return;
          if (!shot) throw new Error('未能生成选区截图');
          const editPlan = await generateDrawPlan({
            session,
            prompt,
            imageDataURL: shot.dataURL,
            elements: selected,
            idScope,
            protectedIds: editIds,
            abortSignal: planController.signal,
          });
          if (!stillPlanning()) return;
          if (
            selected.some(
              (element) =>
                useCanvasStore.getState().scene.getElementById(element.id) !==
                element,
            )
          ) {
            throw new Error('选区已变化，未应用这次修改');
          }
          if (!editPlan.steps.length) {
            autoCritiquedRef.current = true;
            setFeedback('本次没有修改，可继续补充要求。');
          }
          openBatch();
          player.load(editPlan, host, editIds);
          player.play();
          return;
        }

        const absorb = (rawSteps: unknown[]) => {
          if (!stillPlanning()) return;
          let candidate: AIDrawPlan;
          try {
            candidate = normalizePlan(
              {
                summary: planSummary ?? 'AI 绘制方案',
                steps: rawSteps,
              },
              { idScope },
            );
          } catch {
            return; // 还不是可用的前缀
          }
          if (candidate.steps.length <= lastDelivered) return;
          latest = candidate;
          lastDelivered = candidate.steps.length;
          setPlan(candidate);
          if (started && player.getState().status !== 'idle') {
            player.extend(candidate);
            return;
          }
          if (!started) {
            openBatch();
            player.load(candidate, host);
            player.play();
            started = true;
          }
        };

        const rawSteps: unknown[] = [];
        player.setStreaming(true);
        let finalPlan: AIDrawPlan;
        try {
          finalPlan = await generateDrawPlan({
            prompt,
            elements,
            viewport: (() => {
              const s = useCanvasStore.getState();
              return { width: s.width, height: s.height };
            })(),
            idScope,
            session,
            abortSignal: planController.signal,
            onSummary: (summary) => {
              planSummary = summary;
            },
            onStep: (step) => {
              if (!stillPlanning()) return;
              rawSteps.push(step);
              absorb(rawSteps);
            },
          });
        } finally {
          player.setStreaming(false);
        }
        if (!stillPlanning()) return;

        // 兜底：流式没能驱动播放（例如解析器一个都没送出）时按完整计划播放
        if (!started) {
          setPlan(finalPlan);
          openBatch();
          player.load(finalPlan, host);
          player.play();
        } else {
          setPlan(finalPlan);
          player.extend(finalPlan);
        }
        void latest;
      } catch (err) {
        if (!stillPlanning()) return;
        console.error('生成 AI 绘制计划失败:', err);
        const message =
          err instanceof Error ? err.message : 'AI 服务暂时不可用，请稍后再试';
        setError(message);
        // 清理可能已经打开的空历史批次
        if (batchOpenRef.current) {
          useCanvasStore.getState().endHistoryBatch();
          batchOpenRef.current = false;
        }
        player.load({ summary: message, steps: [] }, host);
      } finally {
        if (planAbortRef.current === planController) {
          planAbortRef.current = null;
        }
        if (planRunIdRef.current === planRunId) {
          setIsLoading(false);
        }
      }
    },
    [host, openBatch, closeBatch, getPlayer],
  );

  /**
   * 重画：同一句需求，让 AI 重新生成一版。
   *
   * 先把画布恢复到「本次 AI 开始画之前」的状态，再重新规划——
   * 否则上一版会残留在画布上，而且会被当作已有元素喂给模型，
   * 越重画越乱。
   */
  const regenerate = useCallback(async () => {
    const prompt = lastPrompt;
    if (!prompt) return;
    const store = useCanvasStore.getState();
    if (batchOpenRef.current) {
      store.endHistoryBatch();
      batchOpenRef.current = false;
    }
    // 先打断当前播放并释放播放器的回滚记录
    getPlayer().commit();
    const base = baseSnapshotRef.current;
    if (base) {
      store.replaceAllElements(base.map((el) => ({ ...el })));
    }
    await start(prompt);
  }, [getPlayer, start, lastPrompt]);

  /** 撤销这一次重画，回到重画前的画面（重画效果更差时的退路） */
  const undoRegenerate = useCallback(() => {
    const player = getPlayer();
    player.commit();
    closeBatch();
    useCanvasStore.getState().undo();
  }, [getPlayer, closeBatch]);

  startRef.current = start;

  const play = useCallback(() => {
    const player = getPlayer();
    const status = player.getState().status;
    if (status === 'playing') return;
    if (status === 'error') return;
    /**
     * 播放完成 / 已停止后再点「重播」：要真正回到第一帧重新画。
     * 这里必须绕开「完成后 play() 直接返回」的保护，
     * 否则点击重播没有任何反应（历史 bug）。
     */
    if (status === 'completed' || status === 'cancelled') {
      if (player.getPlan() && player.getExecutedCount() > 0) {
        openBatch();
        player.restart();
      }
      return;
    }
    openBatch();
    player.play();
  }, [openBatch, getPlayer]);

  const pause = useCallback(() => getPlayer().pause(), [getPlayer]);

  const next = useCallback(() => {
    const player = getPlayer();
    if (player.getState().status === 'completed') return;
    openBatch();
    player.next();
  }, [openBatch, getPlayer]);

  const sessionRef = useRef<DrawingSession | null>(null);
  const selectedRef = useRef<readonly string[] | undefined>(undefined);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isCritiquing, setIsCritiquing] = useState(false);
  /** 同步锁：useState 在同一个事件循环里读不到最新值，连点会穿透 */
  const critiquingRef = useRef(false);
  /** 每次运行一个 id，卸载/取消时用它作废在途请求 */
  const criticRunIdRef = useRef(0);

  /** 拖动开始前的画布快照，松手时用来记一条撤销 */
  const seekSnapshotRef = useRef<ExcalidrawElement[] | null>(null);

  /**
   * 拖动进度条 = 真正撤销/重做画布内容。
   * 拖动过程中的变化不单独记账，松手时把「拖动前 ↦ 拖动后」记为一条撤销，
   * 这样拖完按 ⌘Z 可以整体回到拖动前。
   */
  const seek = useCallback(
    (index: number) => {
      if (!seekSnapshotRef.current) {
        // 第一次拖动：记录起点
        seekSnapshotRef.current = useCanvasStore
          .getState()
          .elements.map((el) => ({ ...el }));
      }
      // 拖动 = 把播放位置整体挪到该帧；下面的步骤列表随之同步高亮
      getPlayer().seekTo(index);
    },
    [getPlayer],
  );

  /** 松手：把这段拖动记录成一条撤销 */
  const seekCommit = useCallback(() => {
    const before = seekSnapshotRef.current;
    seekSnapshotRef.current = null;
    if (!before) return;

    const store = useCanvasStore.getState();
    const after = store.elements;
    // 没有实际变化就不记
    const same =
      before.length === after.length &&
      before.every(
        (el, i) => el.id === after[i].id && el.isDeleted === after[i].isDeleted,
      );
    if (same) return;

    // 把「拖动前」的画布压入撤销栈：撤销即恢复拖动前的内容
    store.pushHistorySnapshot(before);
  }, []);

  const setSpeed = useCallback(
    (speed: number) => getPlayer().setSpeed(speed),
    [getPlayer],
  );

  /** 停止播放：保留已完成步骤，并关闭历史上的批次 */
  const cancel = useCallback(() => {
    planRunIdRef.current += 1;
    planAbortRef.current?.abort();
    planAbortRef.current = null;
    setIsLoading(false);
    getPlayer().cancel();
    closeBatch();
  }, [closeBatch, getPlayer]);

  /** 撤销本次 AI 绘制的全部结果 */
  const rollback = useCallback(() => {
    sessionRef.current = null;
    planRunIdRef.current += 1;
    planAbortRef.current?.abort();
    planAbortRef.current = null;
    criticRunIdRef.current += 1;
    criticAbortRef.current?.abort();
    criticAbortRef.current = null;
    critiquingRef.current = false;
    setIsCritiquing(false);
    setIsLoading(false);
    panCancelRef.current?.();
    panCancelRef.current = null;
    const player = getPlayer();
    // 先关闭批次，否则回滚操作不会进入历史
    const batchOpen = batchOpenRef.current;
    if (batchOpen) {
      useCanvasStore.getState().endHistoryBatch();
      batchOpenRef.current = false;
    }
    player.rollback();
    setPlan(null);
  }, [getPlayer]);

  /** 保留结果 */
  const commit = useCallback(() => {
    sessionRef.current = null;
    criticAbortRef.current?.abort();
    critiquingRef.current = false;
    setIsCritiquing(false);
    getPlayer().commit();
    closeBatch();
    setPlan(null);
  }, [closeBatch, getPlayer]);

  /** 关闭面板：若仍在构思/播放/微调，则立刻中止并保留已完成结果 */
  const close = useCallback(() => {
    sessionRef.current = null;
    planRunIdRef.current += 1;
    planAbortRef.current?.abort();
    planAbortRef.current = null;
    criticRunIdRef.current += 1;
    criticAbortRef.current?.abort();
    criticAbortRef.current = null;
    critiquingRef.current = false;
    setIsCritiquing(false);
    setIsLoading(false);
    setError(null);
    panCancelRef.current?.();
    panCancelRef.current = null;
    const player = getPlayer();
    const status = player.getState().status;
    if (status === 'playing' || status === 'paused') {
      player.cancel();
    }
    player.commit();
    closeBatch();
    setPlan(null);
  }, [closeBatch, getPlayer]);

  const canRollback = useCallback(() => getPlayer().canRollback(), [getPlayer]);

  // ⌘Z / Ctrl+Z 的版本号：播放中撤销视为“撤销这次 AI 绘制”
  const aiEpoch = useMemo(
    () => `${state.status}:${state.currentIndex}`,
    [state.status, state.currentIndex],
  );

  /**
   * 开发环境把播放器挂到 window 上，方便在没有 API Key 的情况下
   * 用一段固定计划验证播放 / 重播 / 拖动进度条。
   */
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const debug = window as unknown as {
      __lkFramePlayback?: {
        player: AIPlanPlayer;
        load: (p: AIDrawPlan) => void;
        setGenerate: (fn: GeneratePlanOptions['generate']) => void;
        start: (prompt: string) => void;
      };
    };
    const player = getPlayer();
    debug.__lkFramePlayback = {
      player,
      load: (nextPlan) => {
        openBatch();
        player.load(nextPlan, host);
        setPlan(nextPlan);
      },
      /** 注入假的生成函数，便于在没有 API Key 的情况下验证重画流程 */
      setGenerate: (fn: GeneratePlanOptions['generate']) => {
        debugGenerateRef.current = fn;
      },
      /** 直接走 start（跳过对话框的连通性校验） */
      start: (prompt: string) => {
        void startRef.current(prompt);
      },
    };
    return () => {
      debug.__lkFramePlayback = undefined;
    };
  }, [getPlayer, host, openBatch]);

  const applyFixes = useCallback(
    async (session: DrawingSession, signal: AbortSignal, request?: string) => {
      const player = getPlayer();
      const elements = player.getArtwork();
      if (!elements.length || elements.some(element => element.locked)) return false;
      const editable = new Set(elements.map(element => element.id));
      const references = new Set(session.referenceIds.filter(id => !editable.has(id)));
      const visible = references.size
        ? useCanvasStore.getState().getNonDeletedElements().filter(element =>
            !element.locked && (references.has(element.id) || editable.has(element.id)),
          )
        : elements;
      if (visible.length !== references.size + elements.length) return false;
      const unchanged = () => {
        const current = player.getArtwork();
        const scene = useCanvasStore.getState().scene;
        return (
          !signal.aborted &&
          player.getState().status === 'completed' &&
          visible.every(element => scene.getElementById(element.id) === element) &&
          current.length === elements.length &&
          current.every((element, index) => element === elements[index])
        );
      };
      const shot = await snapshotCanvas(visible);
      if (!shot || !unchanged()) return false;

      const fixPrefix = `fix-${Date.now().toString(36)}-`;
      const turn = { ...session, history: [...session.history] };
      const plan = await generateDrawPlan({
        session: turn,
        prompt: [request ?? ADJUST_DRAWING_PROMPT, references.size ? '截图中未列入定位信息的图形仅供参考，不要重画或修改。' : ''].join('\n'),
        protectedIds: selectedRef.current,
        imageDataURL: shot.dataURL,
        elements,
        idScope: fixPrefix,
        stepIdPrefix: fixPrefix,
        abortSignal: signal,
      });
      // 生成期间用户可能已经取消/关闭：不要再动播放器
      if (!unchanged() || plan.steps.length === 0) return false;

      // 接在现有计划后面「续播」，绝不调 play()：
      // play() 在完成后会 restart()，把画布撤销回起点重播，等于清空用户的作品。
      player.extend(plan);
      player.continuePlaying();

      // 等待这段修复播完。所有出口都清理定时器：
      // 完成 / 出错 / 被用户暂停接管 / 取消 / 超时
      await new Promise<void>((resolve) => {
        const timeoutMs = 180_000;
        const startedAt = Date.now();
        const timer = setInterval(() => {
          const done =
            signal.aborted ||
            player.getState().status !== 'playing' ||
            Date.now() - startedAt > timeoutMs;
          if (done) {
            clearInterval(timer);
            resolve();
          }
        }, 200);
      });
      if (signal.aborted || player.getState().status !== 'completed')
        return false;
      session.history = turn.history;
      return true;
    },
    [getPlayer],
  );

  // 卸载时作废所有在途自检：避免在已切换的画板上继续写 store
  useEffect(
    () => () => {
      criticRunIdRef.current += 1;
      criticAbortRef.current?.abort();
      criticAbortRef.current = null;
      critiquingRef.current = false;
    },
    [],
  );

  const runCritic = useCallback(
    async (session: DrawingSession, maxRounds: number, request?: string) => {
      // 同步锁：拦住在同一次渲染里连续点击
      if (critiquingRef.current) return;
      critiquingRef.current = true;
      const runId = ++criticRunIdRef.current;
      criticAbortRef.current?.abort();
      const controller = new AbortController();
      criticAbortRef.current = controller;
      const stillCurrent = () =>
        criticRunIdRef.current === runId && !controller.signal.aborted;

      setIsCritiquing(true);
      setFeedback(null);
      try {
        for (let round = 0; round < maxRounds; round++) {
          if (!stillCurrent()) return;
          if (!(await applyFixes(session, controller.signal, request))) {
            if (request && stillCurrent())
              setFeedback('本次没有修改，可继续补充要求。');
            break;
          }
        }
      } catch (error) {
        if (stillCurrent() && request)
          setFeedback(
            error instanceof Error ? error.message : '修改失败，请重试',
          );
        else if (stillCurrent() && import.meta.env.DEV)
          console.warn('看图微调未完成', error);
      } finally {
        // 只有仍是当前运行才复位，避免旧运行把新的锁打开
        if (stillCurrent()) {
          critiquingRef.current = false;
          setIsCritiquing(false);
        }
        if (criticAbortRef.current === controller) {
          criticAbortRef.current = null;
        }
      }
    },
    [applyFixes],
  );

  /**
   * 绘制完成 → 自动自检。
   *
   * 用户要的是"AI 自己画完之后看一眼"，而不是手动点按钮。
   * 只在真正画完（不是被停止/取消）时触发，且每次计划只自动跑一次。
   */
  const autoCritiquedRef = useRef(false);
  useEffect(() => {
    if (state.status !== 'completed') return;
    if (autoCritiquedRef.current) return;
    const player = getPlayer();
    // 必须有内容才检查
    if (player.getExecutedCount() === 0) return;
    autoCritiquedRef.current = true;
    const session = sessionRef.current;
    const maxRounds = getAutoAdjustRounds();
    if (session && maxRounds > 0) void runCritic(session, maxRounds);
  }, [state.status, getPlayer, runCritic]);

  const followUp = useCallback(
    async (message: string) => {
      const session = sessionRef.current;
      if (
        !session ||
        !message.trim() ||
        getPlayer().getState().status !== 'completed'
      )
        return;
      await runCritic(session, 1, message.trim());
    },
    [getPlayer, runCritic],
  );

  /** 用户随时可以打断修正：立刻中止后台请求并直接保留当前画面 */
  const cancelCritic = useCallback(() => {
    criticRunIdRef.current += 1;
    criticAbortRef.current?.abort();
    criticAbortRef.current = null;
    critiquingRef.current = false;
    setIsCritiquing(false);
    const player = getPlayer();
    if (player.getState().status === 'playing') player.cancel();
    commit();
  }, [commit, getPlayer]);

  const playTurn = useCallback(
    (
      next: AIDrawPlan,
      ids: string[],
      session: DrawingSession,
      controller?: AbortController,
    ) => {
      const player = getPlayer();
      closeBatch();
      player.commit();
      planAbortRef.current = controller ?? null;
      player.setStreaming(!!controller);
      autoCritiquedRef.current = false;
      selectedRef.current = ids;
      sessionRef.current = session;
      setLastPrompt(null);
      openBatch();
      player.load(next, host, ids);
      player.play();
    },
    [getPlayer, host, closeBatch, openBatch],
  );

  return {
    player: getPlayer(),
    playTurn,
    finishStream: (controller: AbortController, ids: string[]) => {
      if (planAbortRef.current !== controller) return;
      planAbortRef.current = null;
      selectedRef.current = ids;
      getPlayer().setStreaming(false);
    },
    followUp,
    feedback,
    cancelCritic,
    isCritiquing,
    /** 可重画：已经有需求，且当前没有在生成中 */
    canRegenerate:
      !!lastPrompt && !isLoading && !selectedRef.current && !isCritiquing,
    lastPrompt,
    regenerate,
    undoRegenerate,
    plan,
    state,
    pen,
    isLoading,
    error,
    start,
    play,
    pause,
    next,
    seek,
    seekCommit,
    setSpeed,
    cancel,
    rollback,
    commit,
    close,
    canRollback,
    aiEpoch,
    /** 是否有正在进行的 AI 绘制会话 */
    hasSession: !!plan || isLoading,
    batchOpen: () => batchOpenRef.current,
    closeBatch,
    debugLoad: (nextPlan: AIDrawPlan) => {
      const player = getPlayer();
      openBatch();
      player.load(nextPlan, host);
      setPlan(nextPlan);
    },
  };
};

export type FramePlaybackController = ReturnType<typeof useFramePlayback>;
