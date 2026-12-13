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
 * 引擎 3：本地 Whisper（Transformers.js + ONNX/WASM，完全离线）
 *
 * 模型与推理库都**按需从 CDN 动态加载**，不打进主包：
 * - 用户第一次真正选择「本地 Whisper」时才下载（约 75MB，浏览器会缓存）
 * - 下载完成后音频不出本机，无需任何 Key，也不受 CORS / 网络限制
 *
 * 取舍：CDN 依赖意味着首次使用需要联网；换来的是主包体积不变、零后端。
 * 若将来要完全自托管，只需把 TRANSFORMERS_URL / 模型 id 指到自己的地址。
 */

/** 默认模型：Whisper tiny 的多语言量化版，浏览器内可用的最小选择 */
export const DEFAULT_LOCAL_MODEL = {
  id: 'Xenova/whisper-tiny',
  sizeMB: 75,
  url: '',
} as const;

/** Transformers.js 的 ESM 入口（懒加载，不进主包） */
const TRANSFORMERS_URL =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5/dist/transformers.min.js';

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

/** 加载后的 ASR 管线（Transformers.js pipeline 的返回结果） */
type AsrPipeline = (
  audio: Float32Array,
  options?: Record<string, unknown>,
) => Promise<{ text?: string } | Array<{ text?: string }>>;

/** 缓存的管线实例，避免重复初始化 */
let pipelinePromise: Promise<AsrPipeline> | null = null;

/**
 * 从 CDN 动态加载 Transformers.js 并建立 ASR 管线。
 *
 * 首次调用会下载推理库与模型权重，进度通过 onProgress 回传，
 * 供设置界面显示「已下载 xx%」。失败时抛出可读错误并清空缓存，允许重试。
 */
const loadPipeline = async (
  config: LocalWhisperConfig,
  onProgress?: (ratio: number, message: string) => void,
): Promise<AsrPipeline> => {
  if (pipelinePromise) return pipelinePromise;

  pipelinePromise = (async () => {
    let mod: {
      pipeline: (
        task: string,
        model: string,
        options?: unknown,
      ) => Promise<AsrPipeline>;
      env?: { backends?: { onnx?: { wasm?: Record<string, unknown> } } };
    };
    try {
      mod = (await import(
        /* webpackIgnore: true */ TRANSFORMERS_URL
      )) as typeof mod;
    } catch (error) {
      throw createVoiceError(
        'unknown',
        `无法加载本地识别库（首次使用需要联网，且需能访问 cdn.jsdelivr.net 与 huggingface.co）：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // 单线程 WASM：兼容性最好，不需要 COOP/COEP 跨源隔离头
    const wasmBackend = mod.env?.backends?.onnx?.wasm;
    if (wasmBackend) wasmBackend.numThreads = 1;

    const modelId = config.modelId || DEFAULT_LOCAL_MODEL.id;
    onProgress?.(
      0,
      `正在下载模型 ${modelId}（约 ${DEFAULT_LOCAL_MODEL.sizeMB}MB）…`,
    );

    let pipe: AsrPipeline;
    try {
      pipe = await mod.pipeline('automatic-speech-recognition', modelId, {
        dtype: 'q8',
        progress_callback: (event: {
          status?: string;
          progress?: number;
          file?: string;
        }) => {
          if (
            event.status === 'progress' &&
            typeof event.progress === 'number'
          ) {
            onProgress?.(
              Math.max(0, Math.min(1, event.progress / 100)),
              `正在下载 ${event.file ?? '模型'}… ${Math.round(event.progress)}%`,
            );
          }
        },
      });
    } catch (error) {
      // 模型权重托管在 huggingface.co，国内网络常见 401/403（下载域名被拦）。
      // 直接把原始信息带出来，否则用户只看到"没有授权"无法判断该怎么办。
      const detail = error instanceof Error ? error.message : String(error);
      throw createVoiceError(
        'unknown',
        `模型下载失败：${detail}。若提示 401/403，通常是网络无法访问 huggingface.co —— 可以改用「云端 Whisper」，或把模型换成国内可访问的镜像地址。`,
      );
    }

    onProgress?.(1, '本地模型已就绪');
    return pipe;
  })();

  try {
    return await pipelinePromise;
  } catch (error) {
    pipelinePromise = null; // 失败后允许重试
    throw error;
  }
};

/** 把任意采样率的音频解码并重采样为 16kHz 单声道 Float32（Whisper 的输入格式） */
const decodeTo16kMono = async (audio: Blob): Promise<Float32Array> => {
  const arrayBuffer = await audio.arrayBuffer();
  const AudioCtor =
    (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext })
      .OfflineAudioContext ||
    (globalThis as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;

  if (!AudioCtor) {
    throw createVoiceError(
      'unknown',
      '当前浏览器不支持音频解码（OfflineAudioContext）',
    );
  }

  // 以 16kHz 建上下文，浏览器解码时完成重采样
  const decoded = await new AudioCtor(1, 1, 16000).decodeAudioData(arrayBuffer);
  const channel = decoded.getChannelData(0);
  const ratio = decoded.sampleRate / 16000;
  if (Math.abs(ratio - 1) < 0.01) return channel;

  // 部分实现会保留原采样率，这里按比例再重采样一次兜底
  const length = Math.floor(channel.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = channel[Math.min(channel.length - 1, Math.floor(i * ratio))];
  }
  return out;
};

/**
 * 下载并初始化本地模型（供设置界面在用户同意后调用）。
 * 进度写入 localWhisperStore，组件可直接订阅。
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
  try {
    await loadPipeline(config, (ratio, message) =>
      localWhisperStore.set({
        status: 'downloading',
        progress: ratio,
        message,
      }),
    );
    localWhisperStore.set({
      status: 'ready',
      progress: 1,
      message: '本地模型已就绪',
    });
  } catch (error) {
    localWhisperStore.set({
      status: 'error',
      progress: 0,
      message: isVoiceError(error) ? error.message : '本地模型加载失败',
    });
    throw error;
  }
};

/**
 * 把录好的音频交给本地模型识别（完全离线，音频不会离开浏览器）。
 */
export const transcribeLocally = async (
  audio: Blob,
  config: LocalWhisperConfig,
): Promise<string> => {
  if (audio.size === 0) {
    throw createVoiceError('unknown', '没有录到音频，请重试');
  }

  let samples: Float32Array;
  try {
    samples = await decodeTo16kMono(audio);
  } catch (error) {
    throw isVoiceError(error)
      ? error
      : createVoiceError('unknown', '音频解码失败，请重试');
  }

  const pipe = await loadPipeline(config);
  const result = await pipe(samples, {
    // 中文优先；模型是多语言版，指定语言能显著减少错认
    language: config.language || 'chinese',
    task: 'transcribe',
  });

  const text = Array.isArray(result)
    ? result.map((item) => item.text ?? '').join('')
    : (result?.text ?? '');
  return text.trim();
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
