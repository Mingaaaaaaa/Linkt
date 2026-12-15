import {
  classifyFetchError,
  classifyHttpStatus,
  classifyMicrophoneError,
  createVoiceError,
  isVoiceError,
} from '../errors';
import { settlePromise } from '../session';
import type {
  CloudWhisperConfig,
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
 * 引擎 2：云端 Whisper（OpenAI 兼容 /audio/transcriptions）
 *
 * 流程：getUserMedia → MediaRecorder 录成 webm/mp4 → 松手后
 * POST FormData(file, model, language, response_format) → 取 text。
 *
 * 浏览器直连第三方 API 会受 CORS 限制：
 * - 成功但被拒：浏览器只在控制台报 CORS 错误，JS 拿到的只是 TypeError('Failed to fetch')，
 *   与断网无法区分，因此统一归类为 network，文案里同时说明两种可能
 * - 鉴权失败（401/403）与限流（429）、服务异常（5xx）分开提示
 *
 * 服务端允许跨域时浏览器会先发 OPTIONS 预检，所以请求头只带 Authorization，
 * 且不设 Content-Type（让 fetch 自动生成 multipart boundary）。
 */

/** 常见服务商的地址预设，仅作为填写示例 */
export const CLOUD_WHISPER_PRESETS: {
  label: string;
  baseURL: string;
  model: string;
}[] = [
  {
    label: 'Groq',
    baseURL: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
  },
  {
    label: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-transcribe',
  },
];

/** 默认配置（Groq 最快，免费额度足够日常使用） */
export const DEFAULT_CLOUD_CONFIG: CloudWhisperConfig = {
  baseURL: 'https://api.groq.com/openai/v1',
  apiKey: '',
  model: 'whisper-large-v3-turbo',
  language: 'zh',
};

/** 语音大模型的候选，供设置界面下拉 */
export const CLOUD_WHISPER_MODELS: Record<string, string[]> = {
  'api.groq.com': ['whisper-large-v3-turbo', 'whisper-large-v3'],
  'api.openai.com': ['gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1'],
};

/** 去掉末尾斜杠与 /audio/transcriptions 后缀，得到接口根地址 */
export const cleanCloudBaseURL = (input: string): string =>
  (typeof input === 'string' ? input : '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/audio\/transcriptions$/, '')
    .replace(/\/+$/, '');

/** 拼出转写接口完整地址：Groq/OpenAI 都接受 {base}/audio/transcriptions */
export const resolveTranscriptionURL = (baseURL: string): string => {
  const base = cleanCloudBaseURL(baseURL);
  if (!base) return '';
  return `${base}/audio/transcriptions`;
};

/** 配置是否完整（地址 / Key / 模型都填了） */
export const isCloudConfigured = (
  config: Pick<CloudWhisperConfig, 'baseURL' | 'apiKey' | 'model'>,
): boolean =>
  cleanCloudBaseURL(config.baseURL) !== '' &&
  config.apiKey.trim() !== '' &&
  config.model.trim() !== '';

/** 按 MIME 类型挑一个扩展名（部分服务按扩展名判断编码） */
const extensionFor = (mimeType: string): string => {
  const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base.includes('ogg')) return 'ogg';
  if (base.includes('mp4') || base.includes('m4a') || base.includes('aac')) {
    return 'mp4';
  }
  if (base.includes('wav')) return 'wav';
  if (base.includes('webm')) return 'webm';
  return 'webm';
};

/** 依次尝试的录音格式：Chrome/Firefox 用 webm/opus，Safari 只支持 mp4 */
const RECORDER_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

/** 从后端 JSON 里取 text（部分兼容实现放在 segments[] 里） */
export const extractTranscript = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as {
    text?: unknown;
    segments?: Array<{ text?: unknown }>;
  };
  if (typeof record.text === 'string') return record.text.trim();
  if (Array.isArray(record.segments)) {
    return record.segments
      .map((segment) =>
        typeof segment?.text === 'string' ? segment.text.trim() : '',
      )
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  return '';
};

/** 构造转写接口的请求（单独导出便于测试检查字段） */
export const buildTranscriptionRequest = (
  blob: Blob,
  config: CloudWhisperConfig,
  stopReason: VoiceStopReason = 'user',
): { url: string; init: RequestInit } => {
  // 超时截断的录音在末尾加提示词：whisper 负责不把它念出来，但能提示「这段是被截断的」
  const prompt =
    stopReason === 'auto-timeout' ? '（录音已达到时长上限被截断）' : '';
  const fileName = `voice.${extensionFor(blob.type || 'audio/webm')}`;
  const form = new FormData();
  form.append('file', blob, fileName);
  form.append('model', config.model.trim());
  // language 为空表示让模型自动检测
  if (config.language.trim()) form.append('language', config.language.trim());
  form.append('response_format', 'json');
  if (prompt) form.append('prompt', prompt);
  return {
    url: resolveTranscriptionURL(config.baseURL),
    init: {
      method: 'POST',
      // 注意：不要手动设置 Content-Type，浏览器会自动补 multipart boundary
      headers: { Authorization: `Bearer ${config.apiKey.trim()}` },
      body: form,
    },
  };
};

type RecorderCtor = typeof MediaRecorder;

/** 方便测试 / 调用方复用：创建云端 Whisper 引擎 */
export const createCloudWhisperEngine = (
  context: VoiceEngineContext = {},
  options: { recorderFactory?: () => RecorderCtor | null } = {},
): VoiceEngine<'cloud'> => new CloudWhisperEngine(context, options);

/** 一次录音的完整状态；onstop / 响应回调只操作这一个对象 */
interface CloudRequest {
  stream: MediaStream | null;
  recorder: MediaRecorder | null;
  chunks: Blob[];
  cancelled: boolean;
  /** 已经走进收尾分支（onstop 之后）。迟到 / 重复的回调据此直接忽略 */
  finishing: boolean;
  /** Promise 已 settle（resolve 或 reject） */
  settled: boolean;
  stopReason: VoiceStopReason;
  startedAt: number;
  callbacks: VoiceEngineCallbacks;
  promise: Promise<VoiceTranscript>;
  resolve: (value: VoiceTranscript) => void;
  reject: (error: VoiceError) => void;
}

const createCloudRequest = (callbacks: VoiceEngineCallbacks): CloudRequest => {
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
    settled: false,
    stopReason: 'user',
    startedAt: 0,
    callbacks,
    promise,
    resolve: (value) => resolve(value),
    reject: (error) => reject(error),
  };
};

class CloudWhisperEngine implements VoiceEngine<'cloud'> {
  readonly id = 'cloud' as const;

  private readonly context: VoiceEngineContext;
  private readonly recorderFactory: () => RecorderCtor | null;
  /** 当前录音；每次 start() 新建，所有回调都引用「那一次」的对象 */
  private request: CloudRequest | null = null;
  /** 最近一次录音请求（即使已 detach，上传中也还在这里，便于 cancel / 定时器找到） */
  private pendingRequest: CloudRequest | null = null;

  constructor(
    context: VoiceEngineContext,
    options: { recorderFactory?: () => RecorderCtor | null },
  ) {
    this.context = context;
    this.recorderFactory =
      options.recorderFactory ??
      (() => resolveVoiceContext(this.context).getMediaRecorder());
  }

  checkAvailability(config: CloudWhisperConfig, env: VoiceEnv) {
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
        reason:
          '当前浏览器不支持 MediaRecorder，无法录制音频；请改用浏览器原生识别',
      };
    }
    if (!isCloudConfigured(config)) {
      return {
        engineId: this.id,
        ok: false,
        state: 'not-configured' as const,
        interim: false,
        reason:
          '请先在语音设置里填写 Whisper 接口地址（如 Groq / OpenAI）和 API Key',
      };
    }
    return {
      engineId: this.id,
      ok: true,
      state: 'available' as const,
      interim: false,
      reason: `录音后发送到 ${config.model.trim()} 识别`,
    };
  }

  async start(config: CloudWhisperConfig, callbacks: VoiceEngineCallbacks) {
    // 有上一次录音：先停掉录音器，再摘掉引用
    this.releaseSession();
    const env = resolveVoiceContext(this.context);
    const Recorder = this.recorderFactory();
    if (!Recorder) throw createVoiceError('unsupported');
    if (!env.canUseMicrophone()) throw createVoiceError('insecure-context');
    if (!isCloudConfigured(config)) {
      throw createVoiceError('engine-not-configured');
    }

    const request = createCloudRequest(callbacks);
    this.request = request;
    this.pendingRequest = request;

    let stream: MediaStream;
    try {
      // 默认约束即可：回声消除 / 降噪 / 自动增益对语音识别整体更友好
      stream = await env.getUserMedia({ audio: true });
    } catch (error) {
      const normalized = classifyMicrophoneError(error);
      this.rejectSession(request, normalized);
      throw normalized;
    }
    // 等权限期间组件可能已卸载 / 用户已取消：立即释放，避免麦克风灯常亮
    if (request.cancelled || this.request !== request) {
      stopMediaStream(stream);
      throw createVoiceError('aborted');
    }
    request.stream = stream;

    const mimeType = RECORDER_MIME_CANDIDATES.find((candidate) => {
      try {
        return (
          typeof Recorder.isTypeSupported === 'function' &&
          Recorder.isTypeSupported(candidate)
        );
      } catch {
        return false;
      }
    });

    let recorder: MediaRecorder;
    try {
      recorder = mimeType
        ? new Recorder(stream, { mimeType })
        : new Recorder(stream);
    } catch (error) {
      this.detachSession();
      const normalized = createVoiceError(
        'unsupported',
        '无法启动录音（MediaRecorder 初始化失败）',
        error,
      );
      this.rejectSession(request, normalized);
      throw normalized;
    }
    // 立刻把录音器登记到 request 上（onstop 收尾时要靠它判断录音器状态）
    request.recorder = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) request.chunks.push(event.data);
    };
    recorder.onerror = (event: Event) => {
      const raw = (event as Event & { error?: unknown }).error;
      const normalized = isVoiceError(raw)
        ? raw
        : createVoiceError('recognition', '录音过程中出错，请重试', raw);
      this.detachSession();
      this.rejectSession(request, normalized);
    };
    recorder.onstop = () => {
      // onstop 触发时音频已全部写入 chunks，可以开始上传
      if (this.request === request) {
        this.finishAndTranscribe(request, config);
      }
    };

    try {
      // timeslice 让长时间录音分段产出，避免放在内存里攒一个大 Blob
      recorder.start(250);
    } catch (error) {
      this.detachSession();
      const normalized = createVoiceError(
        'unsupported',
        '无法启动录音，请检查麦克风是否被其他程序占用',
        error,
      );
      this.rejectSession(request, normalized);
      throw normalized;
    }
    request.startedAt = Date.now();
    callbacks.onStart?.();
  }

  async stop(
    reason: VoiceStopReason = 'user',
    _onInterim?: (text: string) => void,
  ): Promise<VoiceTranscript> {
    // whisper 类引擎没有中间结果，忽略 onInterim
    const request = this.request;
    if (!request) {
      return { engineId: this.id, text: '', durationMs: 0 };
    }
    request.stopReason = reason;
    if (reason === 'cancel') {
      this.cancel();
      return request.promise;
    }
    const recorder = request.recorder;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch (error) {
        this.detachSession();
        this.rejectSession(
          request,
          createVoiceError('recognition', '结束录音失败，请重试', error),
        );
      }
    } else if (!recorder) {
      this.detachSession();
      this.rejectSession(request, createVoiceError('aborted'));
    }
    return request.promise;
  }

  cancel(): void {
    const request = this.request;
    // 上传中途的录音（已 detach、尚未 settle）也要能在 cancel 时找到并丢弃结果
    const active = request ?? this.pendingRequest;
    if (active) {
      active.cancelled = true;
      active.chunks = [];
    }
    if (!request) {
      if (active) this.rejectSession(active, createVoiceError('aborted'));
      return;
    }
    request.cancelled = true;
    // 丢弃数据并立即释放麦克风，不等待 onstop
    request.chunks = [];
    this.detachSession();
    this.rejectSession(request, createVoiceError('aborted'));
  }

  isActive(): boolean {
    return this.request !== null || this.pendingRequest !== null;
  }

  /* -------------------------------------------------------------- 内部 */

  /**
   * onstop 之后：组装 Blob 并上传识别。
   * 注意：同步部分（组 Blob、释放麦克风、构造请求、发起 fetch）全部在 onstop 回调里执行，
   * 只有拿到 response 之后才 after await；这样即使宿主环境的微任务调度异常也能正常结束。
   */
  private finishAndTranscribe(
    request: CloudRequest,
    config: CloudWhisperConfig,
  ): void {
    if (request.finishing || request.settled) return;
    request.finishing = true;
    const durationMs = request.startedAt ? Date.now() - request.startedAt : 0;
    const mimeType =
      request.recorder?.mimeType || request.chunks[0]?.type || 'audio/webm';
    const chunks = [...request.chunks];
    const blob = new Blob(chunks, { type: mimeType });
    // 让浏览器的麦克风指示灯尽早熄灭。此刻在 onstop 回调里：
    // - detach 会解除录音器回调、但不会触发 stop（recorder 已经 inactive）
    // - 麦克风 track 在这里立刻 stop 掉，不等识别完成
    this.detachSession();
    stopMediaStream(request.stream);
    request.stream = null;
    if (request.cancelled) {
      this.rejectSession(request, createVoiceError('aborted'));
      return;
    }
    // 太短的录音多半是误触（没有可识别内容）
    if (blob.size === 0) {
      this.rejectSession(
        request,
        createVoiceError('empty-result', '录音时间太短，没有录到声音'),
      );
      return;
    }

    const env = resolveVoiceContext(this.context);
    const { url, init } = buildTranscriptionRequest(
      blob,
      config,
      request.stopReason,
    );
    let pending: Promise<Response>;
    try {
      pending = env.fetch(url, init);
    } catch (error) {
      this.rejectSession(request, classifyFetchError(error));
      return;
    }
    pending.then(
      (response) => this.handleResponse(request, response, durationMs),
      (error: unknown) => {
        this.rejectSession(
          request,
          request.cancelled
            ? createVoiceError('aborted')
            : classifyFetchError(error),
        );
      },
    );
  }

  /** 处理转写接口的响应：区分 CORS/网络、鉴权、限流、服务异常、空结果 */
  private handleResponse(
    request: CloudRequest,
    response: Response,
    durationMs: number,
  ): void {
    if (request.settled) return;
    if (request.cancelled) {
      this.rejectSession(request, createVoiceError('aborted'));
      return;
    }
    if (!response.ok) {
      this.rejectSession(request, classifyHttpStatus(response.status));
      return;
    }
    response.text().then(
      (body) => {
        if (request.settled) return;
        if (request.cancelled) {
          this.rejectSession(request, createVoiceError('aborted'));
          return;
        }
        let payload: unknown;
        try {
          // 用 text() + JSON.parse：某些环境里 Response.json() 会被打补丁，
          // 而且解析失败时能拿到原始响应便于排查
          payload = JSON.parse(body);
        } catch (error) {
          this.rejectSession(
            request,
            createVoiceError('server', '语音服务返回了无法解析的内容', error),
          );
          return;
        }
        const text = extractTranscript(payload);
        if (!text) {
          this.rejectSession(request, createVoiceError('empty-result'));
          return;
        }
        this.resolveSession(request, { engineId: this.id, text, durationMs });
      },
      (error: unknown) => {
        this.rejectSession(
          request,
          createVoiceError('server', '读取语音服务响应失败', error),
        );
      },
    );
  }

  private resolveSession(request: CloudRequest, result: VoiceTranscript): void {
    if (request.settled) return;
    if (this.request === request) this.request = null;
    if (this.pendingRequest === request) this.pendingRequest = null;
    request.settled = true;
    stopMediaStream(request.stream);
    request.stream = null;
    request.resolve(result);
  }

  private rejectSession(request: CloudRequest, error: VoiceError): void {
    if (request.settled) return;
    if (this.request === request) this.request = null;
    if (this.pendingRequest === request) this.pendingRequest = null;
    request.settled = true;
    // 兜底释放麦克风（正常路径已释放过；重复 stop track 是安全的）
    stopMediaStream(request.stream);
    request.stream = null;
    // aborted 是用户主动行为，不算「错误」回调
    if (error.code !== 'aborted') request.callbacks.onError?.(error);
    request.reject(error);
  }

  /**
   * 接管当前 request：置空引擎引用、解绑回调，必要时停止录音器，但不碰麦克风 track。
   * 在 onstop 回调里调用是安全的（此时 recorder 已是 inactive，stop() 不再触发事件）。
   */
  private detachSession(stopRecorder = false): void {
    const request = this.request;
    if (!request) return;
    this.request = null;
    const recorder = request.recorder;
    request.recorder = null;
    if (!recorder) return;
    recorder.ondataavailable = null;
    recorder.onerror = null;
    recorder.onstop = null;
    if (stopRecorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // 忽略
      }
    }
  }

  /** 停止录音器并释放麦克风的所有 track */
  private releaseSession(): void {
    const request = this.request;
    if (!request) return;
    this.detachSession(true);
    stopMediaStream(request.stream);
    request.stream = null;
  }
}
