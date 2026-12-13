import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCanvasStore } from '../../../../store';
import type { ExcalidrawElement } from '../../../types';
import type { GeneratePlanOptions } from './aiService';
import { generateDrawPlan } from './aiService';
import { type CriticResult, runVisualCritic } from './critic';
import { markVisible } from './elementFactory';
import { normalizePlan } from './normalize';
import { AIPlanPlayer } from './player';
import { snapshotCanvas } from './snapshot';
import type {
  AIDrawPlan,
  BroadcastOp,
  PenState,
  PlaybackHost,
  PlaybackState,
} from './types';
import { artworkBounds, maybeCenter } from './viewport';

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
      player.destroy();
      playerRef.current = null;
    };
  }, [getPlayer]);

  /** 本次播放是否已经打开过历史批次 */
  const batchOpenRef = useRef(false);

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
        if (next) state.setScrollPosition(next.scrollX, next.scrollY);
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
        const next = maybeCenter(
          bounds,
          {
            scrollX: state.scrollX,
            scrollY: state.scrollY,
            zoom: state.zoom.value,
          },
          viewport,
        );
        if (next) {
          state.setScrollPosition(next.scrollX, next.scrollY);
        }
      },
    };
  }, []);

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
    async (prompt: string) => {
      const player = getPlayer();
      intentRef.current = prompt;
      // 新一轮绘制：清掉上一轮的自检结论，并允许本轮完成后自动再检
      autoCritiquedRef.current = false;
      setCritic(null);
      setCriticError(null);
      setError(null);
      setIsLoading(true);
      // 上一次任务若还在播放，先停止并保留其已完成部分
      if (
        player.getState().status === 'playing' ||
        player.getState().status === 'paused'
      ) {
        player.cancel();
        closeBatch();
      }
      setLastPrompt(prompt);
      try {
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

        const absorb = (rawSteps: unknown[]) => {
          let candidate: AIDrawPlan;
          try {
            candidate = normalizePlan({
              summary: planSummary ?? 'AI 绘制方案',
              steps: rawSteps,
            });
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
            generate: debugGenerateRef.current ?? undefined,
            onSummary: (summary) => {
              planSummary = summary;
            },
            onStep: (step) => {
              rawSteps.push(step);
              absorb(rawSteps);
            },
          });
        } finally {
          player.setStreaming(false);
        }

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
        setIsLoading(false);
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

  /** 拖动进度条：跳到指定帧（可直接前后调整） */
  // ---- 视觉自检 ----
  /** 用户最近一次绘制的需求，供自检判断"画出来的是不是这个" */
  const intentRef = useRef<string | null>(null);
  const [critic, setCritic] = useState<CriticResult | null>(null);
  const [isCritiquing, setIsCritiquing] = useState(false);
  /** 同步锁：useState 在同一个事件循环里读不到最新值，连点会穿透 */
  const critiquingRef = useRef(false);
  /** 每次运行一个 id，卸载/取消时用它作废在途请求 */
  const criticRunIdRef = useRef(0);
  const [criticError, setCriticError] = useState<string | null>(null);
  /** 已完成的自检轮次，避免每次重播都重复检查 */
  const criticDoneRef = useRef(0);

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
    getPlayer().cancel();
    closeBatch();
  }, [closeBatch, getPlayer]);

  /** 撤销本次 AI 绘制的全部结果 */
  const rollback = useCallback(() => {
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
    getPlayer().commit();
    closeBatch();
    setPlan(null);
  }, [closeBatch, getPlayer]);

  /** 关闭面板：若仍在播放则停止并保留结果 */
  const close = useCallback(() => {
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

  /**
   * 让模型检查刚画完的图。
   * 只报告问题，不自动修改：用户看到问题描述后决定是否让 AI 修。
   * 失败时静默记录，不打断绘制流程。
   */
  /**
   * 把自检发现的问题转成一段新的绘图计划并播放。
   *
   * 不直接改画布：走播放器意味着这些"修复"也会逐帧画出来、能撤销、能回看——
   * 用户能看见 AI 在自我修正，这正是逐帧架构的价值。
   */
  const applyFixes = useCallback(
    async (result: CriticResult, signal?: AbortSignal) => {
      const player = getPlayer();
      const issues = result.issues.filter((issue) => issue.fix);
      if (issues.length === 0) return;

      const instruction = [
        '请修正下面这些问题，只在必要时改动画布上的元素：',
        ...issues.map(
          (issue, i) => `${i + 1}. ${issue.problem} → ${issue.fix}`,
        ),
      ].join('\n');

      const plan = await generateDrawPlan({
        prompt: instruction,
        elements: useCanvasStore.getState().getNonDeletedElements(),
      });
      // 生成期间用户可能已经取消/关闭：不要再动播放器
      if (signal?.aborted) return;
      if (plan.steps.length === 0) return;

      // 接在现有计划后面「续播」，绝不调 play()：
      // play() 在完成后会 restart()，把画布撤销回起点重播，等于清空用户的作品。
      player.extend(plan);
      player.continuePlaying();

      // 等待这段修复播完。所有出口都清理定时器：
      // 完成 / 出错 / 被用户暂停接管 / 取消 / 超时
      await new Promise<void>((resolve) => {
        const timeoutMs = 180_000;
        const startedAt = Date.now();
        let wasPlaying = false;
        const timer = setInterval(() => {
          if (signal?.aborted) {
            clearInterval(timer);
            resolve();
            return;
          }
          const status = player.getState().status;
          if (status === 'playing') wasPlaying = true;
          // paused 有两种：用户主动暂停（当接管处理）与流式等待（继续等）
          const userPaused = status === 'paused' && wasPlaying;
          const done =
            status === 'completed' ||
            status === 'error' ||
            status === 'idle' ||
            userPaused ||
            Date.now() - startedAt > timeoutMs;
          if (done) {
            clearInterval(timer);
            resolve();
          }
        }, 200);
      });
    },
    [getPlayer],
  );

  // 卸载时作废所有在途自检：避免在已切换的画板上继续写 store
  useEffect(
    () => () => {
      criticRunIdRef.current += 1;
      critiquingRef.current = false;
    },
    [],
  );

  /**
   * 自动修正的轮数。
   *
   * 每轮都要「重新调用模型生成修复计划 + 逐帧播放」，很慢。
   * 实践上第一轮就能解决大部分问题，所以默认只跑 1 轮；
   * 想看更多轮可以手动再点「检查并修正」。
   */
  const maxRounds = 1;

  /**
   * 让模型检查画面，并可选地自动修复。
   *
   * 单轮：只报告问题。
   * 多轮（autoFix）：每轮把问题转成新的绘图步骤追加播放，然后重新截图检查，
   * 直到模型认为没问题或用完轮次。所有修复都走播放器，因此可撤销、可回看。
   */
  const runCritic = useCallback(
    async (options: { autoFix?: boolean; silent?: boolean } = {}) => {
      // 同步锁：拦住在同一次渲染里连续点击
      if (critiquingRef.current) return;
      critiquingRef.current = true;
      const runId = ++criticRunIdRef.current;
      const stillCurrent = () => criticRunIdRef.current === runId;

      setIsCritiquing(true);
      setCriticError(null);
      setCritic(null);
      try {
        const rounds = options.autoFix ? maxRounds : 1;
        for (let round = 1; round <= rounds; round++) {
          if (!stillCurrent()) return;
          const elements = useCanvasStore.getState().getNonDeletedElements();
          const shot = await snapshotCanvas(elements);
          if (!stillCurrent()) return;
          if (!shot) {
            setCriticError('画布还是空的，没有可检查的内容');
            return;
          }

          const result = await runVisualCritic({
            imageDataURL: shot.dataURL,
            elements,
            intent: intentRef.current ?? undefined,
          });
          if (!stillCurrent()) return;
          setCritic(result);

          if (result.acceptable || !options.autoFix || round === rounds) break;
          if (result.issues.length === 0) break;

          // 把问题转成修复步骤续播出来；中途取消会立刻返回
          await applyFixes(result, {
            get aborted() {
              return !stillCurrent();
            },
          } as AbortSignal);
        }
        if (stillCurrent()) criticDoneRef.current += 1;
      } catch (error) {
        // 自动自检失败时保持安静：常见原因是当前模型不支持图片输入，
        // 这种情况下不应该在画完后弹一个用户看不懂的错误。
        if (stillCurrent() && !options.silent) {
          setCriticError(
            error instanceof Error ? error.message : '自检失败，请稍后再试',
          );
        }
      } finally {
        // 只有仍是当前运行才复位，避免旧运行把新的锁打开
        if (stillCurrent()) {
          critiquingRef.current = false;
          setIsCritiquing(false);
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
    void runCritic({ autoFix: true, silent: true });
  }, [state.status, getPlayer, runCritic]);

  /** 用户随时可以打断修正：停止播放并结束自检 */
  const cancelCritic = useCallback(() => {
    criticRunIdRef.current += 1;
    critiquingRef.current = false;
    setIsCritiquing(false);
    const player = getPlayer();
    if (player.getState().status === 'playing') player.pause();
  }, [getPlayer]);

  return {
    player: getPlayer(),
    critic,
    cancelCritic,
    isCritiquing,
    criticError,
    runCritic,
    /** 可重画：已经有需求，且当前没有在生成中 */
    canRegenerate: !!lastPrompt && !isLoading,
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
