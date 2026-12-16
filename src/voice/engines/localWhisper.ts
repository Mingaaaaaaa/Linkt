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
 * - 用户第一次真正选择「本地 Whisper」时才下载
 * - 下载完成后音频不出本机，无需任何 Key，也不受 CORS / 网络限制
 *
 * 取舍：CDN 依赖意味着首次使用需要联网；换来的是主包体积不变、零后端。
 * 若将来要完全自托管，只需把 TRANSFORMERS_URL / 模型 id 指到自己的地址。
 */

export const DEFAULT_LOCAL_MODEL = {
  id: 'Xenova/whisper-small',
  sizeMB: 241,
  url: 'https://modelscope.cn/models/',
} as const;

/** 预设模型下载源：默认选择国内可直连且带完整 CORS 的魔搭社区 */
export const LOCAL_WHISPER_MIRRORS = [
  {
    id: 'modelscope',
    label: 'ModelScope',
    desc: '国内推荐 · 直连快',
    url: 'https://modelscope.cn/models/',
  },
  {
    id: 'hf-mirror',
    label: 'hf-mirror',
    desc: '国内社区镜像',
    url: 'https://hf-mirror.com/',
  },
  {
    id: 'huggingface',
    label: 'HuggingFace',
    desc: '官方原源',
    url: 'https://huggingface.co/',
  },
] as const;

/** Transformers.js 的 ESM / WASM 公共源（并发探活选最快可达源，覆盖国内与海外网络） */
const TRANSFORMERS_CDN_BASES = [
  'https://cdn.jsdmirror.com/npm/@huggingface/transformers@3.7.5/dist/',
  'https://jsd.onmicrosoft.cn/npm/@huggingface/transformers@3.7.5/dist/',
  'https://fastly.jsdelivr.net/npm/@huggingface/transformers@3.7.5/dist/',
  'https://unpkg.com/@huggingface/transformers@3.7.5/dist/',
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5/dist/',
] as const;

export const LOCAL_MODELS = [
  { ...DEFAULT_LOCAL_MODEL, name: 'Small · 推荐' },
  { id: 'Xenova/whisper-tiny', name: 'Tiny · 轻量', sizeMB: 42 },
];
const modelSize = (id: string) => LOCAL_MODELS.find(model => model.id === id)?.sizeMB;
const modelNote = (id: string) => `首次需下载${modelSize(id) ? `约 ${modelSize(id)}MB ` : ''}模型及运行库`;
export const LOCAL_MODEL_NOTE = modelNote(DEFAULT_LOCAL_MODEL.id);

/**
 * Transformers.js 下载模型时会并发拉取多个文件（config、tokenizer、encoder/decoder ONNX 等）。
 * 直接把单个文件的 event.progress 赋给总进度条会导致宽度在各文件间疯狂来回闪跳。
 * 本追踪器按文件名聚合总字节数并保证进度严格单调递增，彻底消除进度条抖动。
 */
export interface DownloadProgressEvent {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
  progress?: number;
}

const ESTIMATED_MODEL_BYTES = DEFAULT_LOCAL_MODEL.sizeMB * 1024 * 1024;

export const createDownloadProgressTracker = (
  estimatedTotalBytes = ESTIMATED_MODEL_BYTES,
) => {
  const files = new Map<
    string,
    { loaded: number; total: number; done: boolean }
  >();
  let maxRatio = 0;

  const formatMB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)}MB`;

  return (
    event: DownloadProgressEvent,
  ): { ratio: number; message: string } | null => {
    const file = event.file;
    if (!file) return null;

    const prev = files.get(file) ?? { loaded: 0, total: 0, done: false };
    let nextTotal = prev.total;
    let nextLoaded = prev.loaded;
    let nextDone = prev.done;

    if (typeof event.total === 'number' && event.total > 0) {
      nextTotal = Math.max(nextTotal, event.total);
    }
    if (typeof event.loaded === 'number' && event.loaded >= 0) {
      nextLoaded = Math.max(nextLoaded, event.loaded);
    } else if (
      typeof event.progress === 'number' &&
      nextTotal > 0 &&
      event.status === 'progress'
    ) {
      nextLoaded = Math.max(nextLoaded, (event.progress / 100) * nextTotal);
    }

    if (event.status === 'done') {
      nextDone = true;
      if (nextTotal > 0) nextLoaded = nextTotal;
    }

    files.set(file, { loaded: nextLoaded, total: nextTotal, done: nextDone });

    let totalBytes = 0;
    let loadedBytes = 0;
    for (const item of files.values()) {
      totalBytes += item.total;
      loadedBytes += item.total
        ? Math.min(item.loaded, item.total)
        : item.loaded;
    }

    // 用预估模型总大小托底分母，避免先下载完的几百 KB 配置文件把进度提前推到 99%
    const denom = Math.max(totalBytes, estimatedTotalBytes);
    let rawRatio = 0;
    if (denom > 0 && loadedBytes > 0) {
      rawRatio = loadedBytes / denom;
    } else if (typeof event.progress === 'number') {
      rawRatio = (event.progress / 100) * 0.05;
    }

    // 仅在全部已追踪文件都完成前钳位在 0.99，避免大文件还没开始时提前跳到 100%
    const clamped = Math.max(0, Math.min(0.99, rawRatio));
    maxRatio = Math.max(maxRatio, clamped);
    const pct = Math.round(maxRatio * 100);

    const sizeNote =
      loadedBytes >= 1024 * 1024
        ? `（${formatMB(loadedBytes)} / ${formatMB(denom)}）`
        : '';
    return {
      ratio: maxRatio,
      message: `正在下载模型… ${pct}%${sizeNote}`,
    };
  };
};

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
let pipelineCacheKey = '';

function pipelineKey(config: LocalWhisperConfig) {
  return `${config.modelId}::${normalizeMirrorHost(config.modelURL)}`;
}

const isLocalReady = (config: LocalWhisperConfig) => {
  const { status } = localWhisperStore.state;
  if (status === 'downloading') return false;
  if (pipelineCacheKey === pipelineKey(config) && status !== 'not-downloaded')
    return status === 'ready';
  return config.modelReady;
};

/** 规范化镜像根地址（必须以 / 结尾供 Transformers.js 拼接路径） */
export const normalizeMirrorHost = (raw?: string): string => {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_LOCAL_MODEL.url;
  return `${trimmed.replace(/\/+$/, '')}/`;
};

/** 按镜像源返回 Transformers.js 的路径模板（魔搭默认分支为 master） */
export const resolveRemotePathTemplate = (remoteHost: string): string =>
  remoteHost.includes('modelscope.cn')
    ? '{model}/resolve/master/'
    : '{model}/resolve/{revision}/';

type TransformersModule = {
  pipeline: (
    task: string,
    model: string,
    options?: unknown,
  ) => Promise<AsrPipeline>;
  env?: {
    allowLocalModels?: boolean;
    remoteHost?: string;
    remotePathTemplate?: string;
    backends?: { onnx?: { wasm?: Record<string, unknown> } };
  };
};

type TransformersLoader = () => Promise<{ mod: TransformersModule; cdnBase: string }>;

let transformersLoader: TransformersLoader | null = null;

/** 当前浏览器是否具备 WebGPU；有则优先用 GPU，失败会回退 WASM */
const hasWebGPU = (): boolean =>
  typeof navigator !== 'undefined' && Boolean((navigator as { gpu?: unknown }).gpu);

/** 测试专用：替换 Transformers.js 模块加载器，不参与真实构建流程。 */
export const setTransformersLoaderForTest = (
  loader: TransformersLoader | null,
): void => {
  transformersLoader = loader;
};

/** 并发探活选出当前网络最快的 CDN，再加载 Transformers.js（避免首源被墙时死等） */
const pickFastestCdnBase = async (timeoutMs = 5000): Promise<string | null> => {
  return new Promise((resolve) => {
    let settled = false;
    let remaining = TRANSFORMERS_CDN_BASES.length;
    const finish = (winner: string | null) => {
      if (settled) return;
      settled = true;
      resolve(winner);
    };
    for (const base of TRANSFORMERS_CDN_BASES) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      void fetch(`${base}transformers.min.js`, {
        method: 'HEAD',
        signal: controller.signal,
      })
        .then((res) => {
          if (res.ok) {
            finish(base);
          } else {
            remaining--;
            if (remaining === 0) finish(null);
          }
        })
        .catch(() => {
          remaining--;
          if (remaining === 0) finish(null);
        })
        .finally(() => {
          clearTimeout(timer);
        });
    }
  });
};

const importTransformers = async (): Promise<{
  mod: TransformersModule;
  cdnBase: string;
}> => {
  if (transformersLoader) return transformersLoader();
  const fastest = await pickFastestCdnBase();
  const candidates = fastest
    ? [fastest, ...TRANSFORMERS_CDN_BASES.filter((b) => b !== fastest)]
    : [...TRANSFORMERS_CDN_BASES];
  let lastError: unknown = null;
  for (const base of candidates) {
    try {
      const mod = (await import(
        /* webpackIgnore: true */ `${base}transformers.min.js`
      )) as TransformersModule;
      return { mod, cdnBase: base };
    } catch (error) {
      lastError = error;
    }
  }
  throw createVoiceError(
    'unknown',
    `无法加载本地识别库（已尝试国内镜像与官方 CDN）：${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
};

/**
 * 从 CDN 动态加载 Transformers.js 并建立 ASR 管线。
 *
 * 首次调用会下载推理库与模型权重，进度通过 onProgress 回传，
 * 供设置界面显示「已下载 xx%」。失败时抛出可读错误并清空缓存，允许重试。
 */
const loadPipeline = async (
  config: LocalWhisperConfig,
  onProgress: (ratio: number, message: string) => void,
  signal: AbortSignal,
): Promise<AsrPipeline> => {
  const rawModelId = (config.modelId ?? '').trim();
  const modelId =
    !rawModelId || rawModelId.startsWith('ggml-')
      ? DEFAULT_LOCAL_MODEL.id
      : rawModelId;
  const remoteHost = normalizeMirrorHost(config.modelURL);
  onProgress(0, '正在加载本地推理引擎…');
  const { mod, cdnBase } = await importTransformers();
  signal.throwIfAborted();

  if (mod.env) {
    mod.env.allowLocalModels = false;
    mod.env.remoteHost = remoteHost;
    mod.env.remotePathTemplate = resolveRemotePathTemplate(remoteHost);
  }

  const size = modelSize(modelId);
  onProgress(0, `正在下载模型 ${modelId}${size ? `（约 ${size}MB）` : ''}…`);

  let pipe: AsrPipeline;
  try {
    const trackProgress = createDownloadProgressTracker(size && size * 1024 * 1024);
    let lastEmitAt = 0;
    let lastPct = -1;
    const configureWasm = () => {
      const wasmBackend = mod.env?.backends?.onnx?.wasm;
      if (!wasmBackend) return;
      const isolated = Boolean(globalThis.crossOriginIsolated);
      const recommended =
        typeof navigator !== 'undefined'
          ? Math.min(
              4,
              Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)),
            )
          : 1;
      wasmBackend.numThreads = isolated ? recommended : 1;
      wasmBackend.wasmPaths = cdnBase;
    };
    const progress = (event: DownloadProgressEvent) => {
      const next = trackProgress(event);
      if (!next) return;
      const pct = Math.round(next.ratio * 100);
      const now = Date.now();
      if (pct === lastPct && event.status !== 'done' && now - lastEmitAt < 180)
        return;
      lastPct = pct;
      lastEmitAt = now;
      onProgress(next.ratio, next.message);
    };
    try {
      configureWasm();
      const useWebGPU = hasWebGPU();
      pipe = await mod.pipeline('automatic-speech-recognition', modelId, {
        // Whisper 在 WebGPU 下使用 fp32 encoder + q4 decoder，避免 q8 decoder 的数值异常。
        // WASM 下使用 q8，兼容旧浏览器与没有 WebGPU 的环境。
        ...(useWebGPU
          ? {
              device: 'webgpu' as const,
              dtype: {
                encoder_model: 'fp32',
                decoder_model_merged: 'q4',
              },
            }
          : { dtype: 'q8' }),
        progress_callback: progress,
      });
    } catch (error) {
      if (!hasWebGPU()) throw error;
      console.warn('WebGPU Whisper 初始化失败，回退到 WASM', error);
      pipe = await mod.pipeline('automatic-speech-recognition', modelId, {
        dtype: 'q8',
        progress_callback: progress,
      });
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw createVoiceError(
      'unknown',
      `模型下载失败：${detail}。请重试或切换下载源。`,
    );
  }

  return pipe;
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
const getPipeline = (config: LocalWhisperConfig): Promise<AsrPipeline> => {
  const key = pipelineKey(config);
  if (
    pipelinePromise &&
    pipelineCacheKey === key &&
    localWhisperStore.state.status !== 'not-downloaded'
  )
    return pipelinePromise;
  if (localWhisperStore.state.status === 'downloading')
    return Promise.reject(
      createVoiceError('unknown', '另一份模型正在下载，请稍后重试。'),
    );
  pipelineCacheKey = key;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const task = new Promise<AsrPipeline>((resolve, reject) => {
    const report = (progress: number, message: string) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        controller.abort();
        reject(
          createVoiceError(
            'network',
            '加载本地模型连续 60 秒没有进度，请重试或切换下载源。',
          ),
        );
      }, 60000);
      localWhisperStore.set({ status: 'downloading', progress, message });
    };
    loadPipeline(config, report, controller.signal).then(resolve, reject);
  });
  pipelinePromise = task
    .then(
      (pipe) => {
        localWhisperStore.set({
          status: 'ready',
          progress: 1,
          message: '本地模型已就绪',
        });
        return pipe;
      },
      (error: unknown) => {
        pipelinePromise = null;
        localWhisperStore.set({
          status: 'error',
          progress: 0,
          message: isVoiceError(error) ? error.message : '本地模型加载失败',
        });
        throw error;
      },
    )
    .finally(() => {
      controller.abort();
      clearTimeout(timer);
    });
  return pipelinePromise;
};

export const prepareLocalModel = async (
  config: LocalWhisperConfig,
): Promise<void> => {
  await getPipeline(config);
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

  const pipe = await getPipeline(config);
  const result = await pipe(samples, {
    ...(config.language && { language: config.language }),
    task: 'transcribe',
    // Whisper 的 encoder 固定处理 30 秒窗口；长录音按 30 秒分块并保留 5 秒重叠，
    // 避免把所有音频拼成一个超长序列后一次性推理。
    chunk_length_s: 30,
    stride_length_s: 5,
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
    if (!isLocalReady(config)) {
      return {
        engineId: this.id,
        ok: true,
        state: 'not-ready' as const,
        interim: false,
        reason: `本地识别完全离线、音频不离开设备。${modelNote(config.modelId)}`,
        note: modelNote(config.modelId),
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
    if (!isLocalReady(config)) {
      throw createVoiceError(
        'engine-not-configured',
        '请先在语音输入设置中下载本地模型。',
      );
    }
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
