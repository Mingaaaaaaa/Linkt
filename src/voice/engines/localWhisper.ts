import {
  classifyMicrophoneError,
  createVoiceError,
  isVoiceError,
} from '../errors';
import { settlePromise } from '../session';
import type {
  LocalWhisperConfig,
  VoiceEngine,
  VoiceEngineCallbacks,
  VoiceEngineContext,
  VoiceEnv,
  VoiceError,
  VoiceStopReason,
  VoiceTranscript,
} from '../types';
import { resolveVoiceContext, stopMediaStream } from './env';

/**
 * 引擎 3：本地 Whisper（whisper.cpp WASM）
 *
 * 本期只做「接口 + 状态管理」，不真正加载模型（懒加载场景，模型约 75MB）：
 * - 可用性检测：环境支持（麦克风 + MediaRecorder）但模型未就绪 → 'not-ready'
 * - 设置界面据此提示「首次使用需下载模型（约 75MB）」，用户同意后才开始下载
 * - 录音部分与云端引擎共用同样的 MediaRecorder 采集逻辑
 * - 识别部分留 TODO（见 transcribeLocally）
 *
 * 设计意图：把「采集」与「识别」拆开，将来接入真实 WASM 时只需替换
 * transcribeLocally / prepareLocalModel，hook、组件、存储层都无需改动。
 */

/** 默认模型（whisper.cpp 的 ggml 量化模型，约 75MB） */
export const DEFAULT_LOCAL_MODEL = {
  id: 'ggml-base-q5_1',
  sizeMB: 75,
  url: '',
} as const;

export const LOCAL_MODEL_NOTE = '首次使用需下载模型（约 75MB）';

/** 模型缓存状态：设置界面用它决定按钮文案 */
export type LocalModelStatus =
  | 'not-downloaded'
  | 'downloading'
  | 'ready'
  | 'error';

/** 本地识别器的状态（可被 UI 订阅） */
export interface LocalWhisperState {
  status: LocalModelStatus;
  /** 下载进度 0-1；未知时为 null */
  progress: number | null;
  /** 状态说明 */
  message: string;
}

export type LocalWhisperListener = (state: LocalWhisperState) => void;

const INITIAL_LOCAL_STATE: LocalWhisperState = {
  status: 'not-downloaded',
  progress: null,
  message: '',
};

/** 极简可订阅状态容器（不依赖 zustand，避免与 canvas store 耦合） */
export const localWhisperStore = {
  state: { ...INITIAL_LOCAL_STATE } as LocalWhisperState,
  listeners: new Set<LocalWhisperListener>(),
  set(next: Partial<LocalWhisperState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of [...this.listeners]) listener(this.state);
  },
  subscribe(listener: LocalWhisperListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  },
  /** 测试 / 清除缓存时重置 */
  reset(): void {
    this.set(INITIAL_LOCAL_STATE);
  },
};

/**
 * 下载本地模型并初始化 WASM。
 *
 * @todo 真实实现步骤：
 *   1. const res = await fetch(modelURL)，用 ReadableStream 读取并计算进度，
 *      写入 CacheStorage（或 IndexedDB），下次启动直接命中缓存
 *   2. 在 Web Worker 里加载 whisper.wasm（SIMD；多线程需要 COOP/COEP 响应头）
 *   3. 初始化 context 成功后 localWhisperStore.set({ status: 'ready', progress: 1 })
 *   4. 失败时 set({ status: 'error', message }) 并允许重试
 * 当前只推进状态，让设置页面的交互与持久化先跑通。
 */
export const prepareLocalModel = async (
  config: LocalWhisperConfig,
): Promise<void> => {
  if (localWhisperStore.state.status === 'ready') return;
  localWhisperStore.set({
    status: 'downloading',
    progress: 0,
    message: `准备下载本地模型 ${config.modelId || DEFAULT_LOCAL_MODEL.id}（约 ${DEFAULT_LOCAL_MODEL.sizeMB}MB）…`,
  });
  // TODO: 真实的模型下载 + WASM 初始化
};

/**
 * 把录好的音频交给本地模型识别。
 *
 * @todo 真实实现：AudioContext.decodeAudioData → 重采样到 16kHz 单声道
 *   Float32Array → 交给 whisper.wasm Worker → 返回 text。
 */
export const transcribeLocally = async (
  _audio: Blob,
  _config: LocalWhisperConfig,
): Promise<string> => {
  throw createVoiceError(
    'unknown',
    '本地 Whisper 尚未接入（模型加载待实现），请先使用浏览器原生识别或云端 Whisper',
  );
};

/** 方便测试 / 调用方复用：创建本地 whisper.cpp 引擎 */
export const createLocalWhisperEngine = (
  context: VoiceEngineContext = {},
): VoiceEngine<'local'> => new LocalWhisperEngine(context);

/**
 * 本地引擎：录音逻辑与云端一致（MediaRecorder），识别阶段交给 transcribeLocally。
 *
 * 简化设计：一次录音 = 一个 LocalSession 对象，字段在 start 时一次性创建，
 * recorder 的回调只操作这个对象；stop 时同步取走引用并释放，之后浏览器迟到的
 * onstop 找不到对应 session，直接忽略。
 */
interface LocalSession {
  stream: MediaStream | null;
  recorder: MediaRecorder | null;
  chunks: Blob[];
  cancelled: boolean;
  /** 是否已进入收尾（onstop 之后）；迟到回调据此忽略 */
  finishing: boolean;
  startedAt: number;
  callbacks: VoiceEngineCallbacks;
  promise: Promise<VoiceTranscript>;
  resolve: (value: VoiceTranscript) => void;
  reject: (error: VoiceError) => void;
}

const createLocalSession = (callbacks: VoiceEngineCallbacks): LocalSession => {
  let resolve: (value: VoiceTranscript) => void = () => undefined;
  let reject: (error: VoiceError) => void = () => undefined;
  const promise = settlePromise<VoiceTranscript>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    stream: null,
    recorder: null,
    chunks: [],
    cancelled: false,
    finishing: false,
    startedAt: 0,
    callbacks,
    promise,
    resolve: (value) => resolve(value),
    reject: (error) => reject(error),
  };
};

class LocalWhisperEngine implements VoiceEngine<'local'> {
  readonly id = 'local' as const;

  private readonly context: VoiceEngineContext;
  /** 当前正在录音的 session；null 表示空闲 */
  private current: LocalSession | null = null;

  constructor(context: VoiceEngineContext) {
    this.context = context;
  }

  checkAvailability(config: LocalWhisperConfig, env: VoiceEnv) {
    if (!env.hasGetUserMedia) {
      return {
        engineId: this.id,
        ok: false,
        state: 'unavailable' as const,
        interim: false,
        reason:
          '当前页面无法访问麦克风：需要 HTTPS 或 localhost，并允许麦克风权限',
      };
    }
    if (!env.hasMediaRecorder) {
      return {
        engineId: this.id,
        ok: false,
        state: 'unavailable' as const,
        interim: false,
        reason: '当前浏览器不支持 MediaRecorder，无法录制音频',
      };
    }
    const ready =
      config.modelReady || localWhisperStore.state.status === 'ready';
    if (!ready) {
      return {
        engineId: this.id,
        ok: true,
        state: 'not-ready' as const,
        interim: false,
        reason: `本地识别完全离线、音频不离开设备。${LOCAL_MODEL_NOTE}`,
        note: LOCAL_MODEL_NOTE,
      };
    }
    return {
      engineId: this.id,
      ok: true,
      state: 'available' as const,
      interim: false,
      reason: '使用本地模型识别（音频不离开设备）',
    };
  }

  async start(config: LocalWhisperConfig, callbacks: VoiceEngineCallbacks) {
    // 上一次还没结束就先放弃
    this.abortCurrent();
    const env = resolveVoiceContext(this.context);
    const Recorder = env.getMediaRecorder();
    if (!Recorder) throw createVoiceError('unsupported');
    if (!env.canUseMicrophone()) throw createVoiceError('insecure-context');

    const session = createLocalSession(callbacks);
    this.current = session;

    let stream: MediaStream;
    try {
      stream = await env.getUserMedia({ audio: true });
    } catch (error) {
      this.current = null;
      session.reject(classifyMicrophoneError(error));
      throw classifyMicrophoneError(error);
    }
    // 等权限期间被取消 / 卸载：立即释放刚拿到的麦克风
    if (session.cancelled || this.current !== session) {
      stopMediaStream(stream);
      throw createVoiceError('aborted');
    }
    session.stream = stream;

    let recorder: MediaRecorder;
    try {
      recorder = new Recorder(stream);
    } catch (error) {
      this.current = null;
      stopMediaStream(stream);
      const normalized = createVoiceError('unsupported', undefined, error);
      session.reject(normalized);
      throw normalized;
    }
    session.recorder = recorder;
    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) session.chunks.push(event.data);
    };
    recorder.onstop = () => this.handleRecorderStop(session, config);
    try {
      recorder.start(250);
    } catch (error) {
      this.current = null;
      stopMediaStream(stream);
      const normalized = createVoiceError('unsupported', undefined, error);
      session.reject(normalized);
      throw normalized;
    }
    session.startedAt = Date.now();
    callbacks.onStart?.();
  }

  async stop(
    reason: VoiceStopReason = 'user',
    _onInterim?: (text: string) => void,
  ): Promise<VoiceTranscript> {
    // whisper 类引擎没有中间结果，忽略 onInterim
    const session = this.current;
    if (!session) return { engineId: this.id, text: '', durationMs: 0 };
    if (reason === 'cancel') {
      this.cancel();
      return session.promise;
    }
    const recorder = session.recorder;
    if (!recorder || recorder.state === 'inactive') {
      // 录音器已经停了：直接走收尾
      this.handleRecorderStop(session, null);
      return session.promise;
    }
    try {
      recorder.stop();
    } catch (error) {
      this.current = null;
      stopMediaStream(session.stream);
      const normalized = createVoiceError('recognition', undefined, error);
      session.reject(normalized);
    }
    return session.promise;
  }

  cancel(): void {
    const session = this.current;
    if (!session) return;
    session.cancelled = true;
    this.current = null;
    session.chunks = [];
    const recorder = session.recorder;
    session.recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // 忽略
        }
      }
    }
    stopMediaStream(session.stream);
    session.stream = null;
    session.reject(createVoiceError('aborted'));
  }

  isActive(): boolean {
    return this.current !== null;
  }

  /* -------------------------------------------------------------- 内部 */

  /** 放弃当前录音（start 重新开始时用），不抛错 */
  private abortCurrent(): void {
    if (this.current) this.cancel();
  }

  /** recorder.onstop：取出音频、立即释放麦克风，然后交给本地模型 */
  private handleRecorderStop(
    session: LocalSession,
    config: LocalWhisperConfig | null,
  ): void {
    if (session.finishing || session.cancelled) return;
    session.finishing = true;
    if (this.current === session) this.current = null;
    const durationMs = session.startedAt ? Date.now() - session.startedAt : 0;
    const mimeType =
      session.recorder?.mimeType || session.chunks[0]?.type || 'audio/webm';
    const audio = new Blob(session.chunks, { type: mimeType });
    session.recorder = null;
    // 识别前就释放麦克风
    stopMediaStream(session.stream);
    session.stream = null;
    if (session.cancelled) {
      session.reject(createVoiceError('aborted'));
      return;
    }
    if (!config) {
      session.reject(createVoiceError('aborted'));
      return;
    }
    if (audio.size === 0) {
      const error = createVoiceError(
        'empty-result',
        '录音时间太短，没有录到声音',
      );
      session.callbacks.onError?.(error);
      session.reject(error);
      return;
    }
    transcribeLocally(audio, config).then(
      (text) => {
        const trimmed = text.trim();
        if (!trimmed) {
          const error = createVoiceError('empty-result');
          session.callbacks.onError?.(error);
          session.reject(error);
          return;
        }
        session.resolve({ engineId: 'local', text: trimmed, durationMs });
      },
      (error: unknown) => {
        const normalized = isVoiceError(error)
          ? error
          : createVoiceError('unknown', undefined, error);
        session.callbacks.onError?.(normalized);
        session.reject(normalized);
      },
    );
  }
}
