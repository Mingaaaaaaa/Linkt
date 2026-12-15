import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  browserConfigOf,
  checkAllEngines,
  checkEngine,
  cloudConfigOf,
  createVoiceEngine,
  localConfigOf,
} from './engines';
import { createVoiceError, isVoiceError } from './errors';
import { MAX_DURATION_FALLBACK_LIMIT, normalizeMaxDuration } from './storage';
import type {
  EngineAvailability,
  VoiceConfig,
  VoiceEngine,
  VoiceEngineCallbacks,
  VoiceEngineContext,
  VoiceEngineId,
  VoiceError,
  VoiceMode,
  VoiceStopReason,
  VoiceTranscript,
} from './types';

/**
 * useVoiceInput：语音输入的核心交互 hook（只依赖引擎接口，不关心具体实现）。
 *
 * 状态机：
 *
 *   idle ──start()──► requesting ──(引擎 onStart)──► recording
 *                                            │
 *       ┌──stop('user' / 'auto-timeout')─────┘
 *       ▼
 *   processing ──结果──► idle（通过 onTranscript 交给输入框，绝不自动发送）
 *       │
 *       └──错误──► idle + error
 *
 * 关键保证：
 * 1. 识别结果只交给 onTranscript，是否发送由用户决定（产品核心诉求）
 * 2. 所有结束路径（停止 / 超时 / 取消 / 切换引擎 / 卸载）都会 cancel 引擎，
 *    由引擎释放 MediaStream 的所有 track，避免麦克风指示灯常亮
 * 3. getUserMedia 还在等权限时卸载，会在 promise 返回后立即 stop track
 * 4. 每次启动递增 session 序号，过期的异步结果直接丢弃
 */

export type VoiceInputStatus =
  /** 空闲，可以开始录音 */
  | 'idle'
  /** 正在请求麦克风权限 / 等待引擎启动 */
  | 'requesting'
  /** 录音中 */
  | 'recording'
  /** 已停止，正在等待识别结果 */
  | 'processing'
  /** 出错且未被处理（不可重试的错误，如浏览器不支持） */
  | 'blocked';

export interface UseVoiceInputOptions {
  /** 完整配置：引擎、模式、语言、时长上限、各引擎参数 */
  config: VoiceConfig;
  /** 识别成功：调用方把 text 填进输入框（不要自动发送） */
  onTranscript?: (transcript: VoiceTranscript) => void;
  /** 实时中间结果（仅浏览器原生引擎），调用方可选地展示预览 */
  onInterim?: (text: string) => void;
  /** 规范化错误；用户主动取消不会触发 */
  onError?: (error: VoiceError) => void;
  /** 录音真正开始（麦克风权限已拿到） */
  onStart?: () => void;
  /** 录音结束（无论成败，含超时），调用方可以在这里展示「已停止」 */
  onStop?: (reason: VoiceStopReason) => void;
  /** 运行时依赖注入（测试用）；默认使用真实浏览器 API */
  engineContext?: VoiceEngineContext;
  /** 是否启用；false 与卸载等价（立即释放麦克风） */
  enabled?: boolean;
}

export interface VoiceInputState {
  status: VoiceInputStatus;
  isRequesting: boolean;
  isRecording: boolean;
  isProcessing: boolean;
  /** 已录时长（毫秒），录音中每 200ms 刷新；按下按住说话时接近 0 */
  elapsedMs: number;
  /** 本次生效的时长上限（毫秒） */
  maxDurationMs: number;
  /** 本次录音结束的原因；开始后到下次开始前有效 */
  stopReason: VoiceStopReason | null;
  /** 最近一次需要用户处理的错误 */
  error: VoiceError | null;
  /** 实时中间结果 */
  interimText: string;
}

export interface UseVoiceInputResult extends VoiceInputState {
  /** 当前引擎出错时的降级建议：哪个引擎可用；null 表示没有建议 */
  fallback: { engineId: VoiceEngineId } | null;
  /** 点击模式：未录音 → 开始；录音中 → 停止。按住模式：= start() + 松开时 stop() */
  toggle: () => Promise<void>;
  /** 开始录音（push-to-talk 按下） */
  start: () => Promise<void>;
  /** 停止并识别（松开 / 超时）；返回识别完成后才 resolve */
  stop: (reason?: VoiceStopReason) => Promise<void>;
  /** 放弃本次录音，不产生文本 */
  cancel: () => void;
  /** 当前引擎的可用性（配置变化时自动重新检测） */
  availability: EngineAvailability;
  /** 当前模式 */
  mode: VoiceMode;
}

/** 计时刷新间隔 */
const TICK_MS = 200;

/**
 * 计算实际生效的录音时长上限。
 *
 * 某些环境（如缺少 AudioWorklet 的 MediaRecorder 实现）在停止录音时拿不到
 * 已录数据。录音引擎已用 `recorder.start(250)` 分段产出，超时停止不会丢失
 * 已收到的分片；这里再按「是否支持权限 API」做一层保守回退，避免长时间
 * 无人值守的录音占满内存。
 */
const resolveEffectiveMaxDuration = (
  configuredMs: number,
  browserEngine: boolean,
): number => {
  const limit = normalizeMaxDuration(configuredMs);
  if (browserEngine) return limit;
  const hasPermissionApi =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === 'function';
  if (hasPermissionApi) return limit;
  return Math.min(limit, MAX_DURATION_FALLBACK_LIMIT);
};

/** 把任意异常规整为 VoiceError */
const toVoiceError = (error: unknown): VoiceError =>
  isVoiceError(error) ? error : createVoiceError('unknown', undefined, error);

export const useVoiceInput = (
  options: UseVoiceInputOptions,
): UseVoiceInputResult => {
  const { config, enabled = true, engineContext } = options;

  // 回调放进 ref：调用方每次渲染都可能传新函数，不希望它们触发 effect
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const contextRef = useRef(engineContext);
  contextRef.current = engineContext;

  // 引擎配置段按内容缓存：调用方每帧都传新的 config 对象也不会重建
  const browserConfig = useMemo(() => browserConfigOf(config), [config]);
  const cloudConfig = useMemo(() => cloudConfigOf(config), [config]);
  const localConfig = useMemo(() => localConfigOf(config), [config]);
  const configsRef = useRef({
    browser: browserConfig,
    cloud: cloudConfig,
    local: localConfig,
  });
  configsRef.current = {
    browser: browserConfig,
    cloud: cloudConfig,
    local: localConfig,
  };

  const [status, setStatus] = useState<VoiceInputStatus>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [stopReason, setStopReason] = useState<VoiceStopReason | null>(null);
  const [error, setError] = useState<VoiceError | null>(null);
  const [interimText, setInterimText] = useState('');
  const [maxDurationMs, setMaxDurationMs] = useState(() =>
    resolveEffectiveMaxDuration(
      config.maxDurationMs,
      config.engineId === 'browser',
    ),
  );

  const engineRef = useRef<VoiceEngine | null>(null);
  const sessionRef = useRef(0);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef(0);

  const clearTimers = useCallback(() => {
    if (timeoutRef.current !== null) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (tickRef.current !== null) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }, []);

  /** 销毁当前引擎：取消进行中的识别并释放麦克风 */
  const teardownEngine = useCallback(() => {
    clearTimers();
    const engine = engineRef.current;
    engineRef.current = null;
    if (!engine) return;
    try {
      engine.cancel();
    } catch {
      // cancel 约定不抛错；这里吞掉保证卸载流程不中断
    }
  }, [clearTimers]);

  /**
   * 上报错误（用户主动取消不显示）。
   *
   * 如果当前引擎不可用（例如浏览器原生识别在国内网络下失败），
   * 这里会顺便给出「可切换到哪个引擎」的建议，而不是让用户自己去猜。
   */
  const reportError = useCallback((next: VoiceError) => {
    if (next.code === 'aborted') return;
    setError(next);
    setStatus(next.recoverable ? 'idle' : 'blocked');
    optionsRef.current.onError?.(next);
  }, []);

  /**
   * 计算降级建议：当前引擎不可用时，哪个引擎是可用的。
   * 只做建议，不自动切换——切换引擎涉及用户偏好，应该由用户确认。
   */
  const fallback = useMemo(() => {
    const config = optionsRef.current.config;
    if (!config) return null;
    const all = checkAllEngines(config);
    const current = all.find((item) => item.engineId === config.engineId);
    // 当前引擎可用且没报错时无需建议
    if (!error || (current && current.state === 'available')) return null;
    const alternative = all.find(
      (item) => item.engineId !== config.engineId && item.state === 'available',
    );
    return alternative ? { engineId: alternative.engineId } : null;
  }, [error]);

  // 超时上限用 ref 读取最新值，避免 setTimeout 闭包拿到旧配置
  const maxDurationRef = useRef(maxDurationMs);
  maxDurationRef.current = maxDurationMs;

  /** 统一的「停止并识别」：超时与用户松开共用这一条路径 */
  const runStop = useCallback(
    async (reason: VoiceStopReason) => {
      const engine = engineRef.current;
      const session = sessionRef.current;
      if (!engine) return;
      clearTimers();
      setStopReason(reason);
      setStatus('processing');
      setElapsedMs(
        startedAtRef.current ? Date.now() - startedAtRef.current : 0,
      );
      optionsRef.current.onStop?.(reason);
      try {
        // 停止后浏览器还会再吐一段最终中间结果：先展示出来，避免界面「卡住」感
        const transcript = await engine.stop(reason, (text) => {
          if (session !== sessionRef.current) return;
          setInterimText(text);
          optionsRef.current.onInterim?.(text);
        });
        if (session !== sessionRef.current) return;
        engineRef.current = null;
        setInterimText('');
        setStatus('idle');
        // 只交给输入框，不自动发送
        optionsRef.current.onTranscript?.(transcript);
      } catch (err) {
        if (session !== sessionRef.current) return;
        engineRef.current = null;
        setInterimText('');
        setStatus('idle');
        reportError(toVoiceError(err));
      }
    },
    [clearTimers, reportError],
  );

  /** 开始录音（点击 / 按住都走这里） */
  const start = useCallback(async () => {
    if (!enabled) return;
    const session = ++sessionRef.current;
    // 先清掉上一次（识别中重复点击 = 放弃上一次）
    teardownEngine();
    setError(null);
    setInterimText('');
    setElapsedMs(0);
    setStopReason(null);
    setStatus('requesting');

    const current = optionsRef.current.config;
    const engineId = current.engineId;
    const limit = resolveEffectiveMaxDuration(
      current.maxDurationMs,
      engineId === 'browser',
    );
    setMaxDurationMs(limit);

    const engine = createVoiceEngine(engineId, contextRef.current ?? {});
    engineRef.current = engine;
    const sessionConfig = configsRef.current[engineId];

    const callbacks: VoiceEngineCallbacks = {
      onInterim: (text) => {
        if (session !== sessionRef.current) return;
        setInterimText(text);
        optionsRef.current.onInterim?.(text);
      },
      onError: (err) => {
        if (session !== sessionRef.current) return;
        clearTimers();
        setInterimText('');
        // 引擎已自行结束，这里不再持有它
        if (engineRef.current === engine) engineRef.current = null;
        setStatus('idle');
        reportError(err);
      },
      onStart: () => {
        if (session !== sessionRef.current) return;
        startedAtRef.current = Date.now();
        setStatus('recording');
        setElapsedMs(0);
        optionsRef.current.onStart?.();
        timeoutRef.current = setTimeout(() => {
          void runStop('auto-timeout');
        }, maxDurationRef.current);
        tickRef.current = setInterval(() => {
          if (session !== sessionRef.current) return;
          setElapsedMs(Date.now() - startedAtRef.current);
        }, TICK_MS);
      },
      onEnd: () => {
        if (session === sessionRef.current && engineRef.current === engine)
          void runStop('user');
      },
    };

    try {
      await (
        engine.start as (c: unknown, cb: VoiceEngineCallbacks) => Promise<void>
      )(sessionConfig, callbacks);
      if (session !== sessionRef.current) {
        // 等权限期间已卸载 / 切换引擎：立即释放刚拿到的麦克风
        engine.cancel();
      }
    } catch (err) {
      if (engineRef.current === engine) engineRef.current = null;
      engine.cancel();
      if (session !== sessionRef.current) return;
      clearTimers();
      setStatus('idle');
      reportError(toVoiceError(err));
    }
  }, [clearTimers, enabled, reportError, runStop, teardownEngine]);

  /** 停止并识别 */
  const stop = useCallback(
    async (reason: VoiceStopReason = 'user') => {
      if (reason === 'cancel') {
        sessionRef.current += 1;
        teardownEngine();
        setInterimText('');
        setElapsedMs(0);
        setStopReason('cancel');
        setStatus('idle');
        return;
      }
      if (!engineRef.current) return;
      await runStop(reason);
    },
    [runStop, teardownEngine],
  );

  /** 放弃本次录音，不产生文本 */
  const cancel = useCallback(() => {
    void stop('cancel');
    setError(null);
  }, [stop]);

  useEffect(() => {
    if (!enabled || (status !== 'requesting' && status !== 'processing'))
      return;
    const session = sessionRef.current;
    const requesting = status === 'requesting';
    const waitMs = requesting || config.engineId === 'browser' ? 30000 : 120000;
    const timer = setTimeout(() => {
      if (session !== sessionRef.current || !engineRef.current) return;
      cancel();
      reportError(
        createVoiceError(
          'recognition',
          requesting
            ? '麦克风启动超时，请检查权限后重试。'
            : '语音识别超时，请重试或切换引擎。',
        ),
      );
    }, waitMs);
    return () => clearTimeout(timer);
  }, [enabled, status, config.engineId, cancel, reportError]);

  /** 点击模式：开始 → 停止 */
  const toggle = useCallback(async () => {
    if (status === 'recording' || status === 'requesting') {
      await stop('user');
      return;
    }
    await start();
  }, [start, status, stop]);

  // 引擎切换 / 关键配置变化：销毁旧引擎（取消进行中的识别、释放麦克风）。
  // 只在依赖真正变化时清理（teardownEngine 的引用永远稳定）
  const engineKey = [
    config.engineId,
    config.language,
    config.cloud.baseURL,
    config.cloud.model,
    config.cloud.language,
    config.cloud.apiKey,
    config.local.modelReady,
    config.local.modelURL,
    config.local.modelId,
  ].join('|');
  const previousEngineKeyRef = useRef(engineKey);
  useEffect(() => {
    if (previousEngineKeyRef.current === engineKey) return;
    previousEngineKeyRef.current = engineKey;
    setError(null);
    sessionRef.current += 1;
    setInterimText('');
    setStopReason(null);
    setStatus((current) =>
      current === 'requesting' ||
      current === 'recording' ||
      current === 'processing'
        ? 'idle'
        : current,
    );
    teardownEngine();
  }, [engineKey, teardownEngine]);

  // 卸载 / 禁用：释放麦克风与计时器
  useEffect(() => {
    if (enabled) return;
    sessionRef.current += 1;
    teardownEngine();
  }, [enabled, teardownEngine]);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      teardownEngine();
    };
  }, [teardownEngine]);

  // 可用性检测（纯同步、不请求权限）
  const availability = useMemo(
    () =>
      checkEngine(config.engineId, {
        ...optionsRef.current.config,
        cloud: cloudConfig,
        local: localConfig,
      }),
    [config, cloudConfig, localConfig],
  );

  return {
    status,
    isRequesting: status === 'requesting',
    isRecording: status === 'recording',
    isProcessing: status === 'processing',
    elapsedMs,
    maxDurationMs,
    stopReason,
    error,
    interimText,
    /** 当前引擎出错时的降级建议（可用引擎），null 表示没有建议 */
    fallback,
    toggle,
    start,
    stop,
    cancel,
    availability,
    mode: config.mode,
  };
};
