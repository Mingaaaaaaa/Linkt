/**
 * 语音输入模块：公共类型定义
 *
 * 分三层：
 * 1. 配置层（VoiceConfig）：用户选哪个引擎、引擎各自的参数，持久化在 localStorage
 * 2. 引擎层（VoiceEngine）：把「浏览器原生 / 云端 Whisper / 本地 whisper.cpp」
 *    统一成同一套 start / stop / 回调接口，交互层不关心具体实现
 * 3. 交互层（useVoiceInput / MicButton）：两种录音模式、超时、清理
 *
 * 注意：本目录不依赖 src/canvas/ 下的任何文件，可以单独接入任意输入框。
 */

/** 三种可插拔的语音引擎 */
export type VoiceEngineId = 'browser' | 'cloud' | 'local';

/** 两种交互模式 */
export type VoiceMode = 'toggle' | 'hold';

/** 一次录音最终是怎么结束的（与「是否成功识别」无关） */
export type VoiceStopReason = 'user' | 'auto-timeout' | 'cancel' | 'switch';

/** 引擎配置：与现有 AI 配置一样，持久化为一个带版本号的对象 */
export interface VoiceConfig {
  /** 版本号，便于将来演进 */
  version: number;
  /** 当前选中的引擎 */
  engineId: VoiceEngineId;
  /** 默认交互模式：点按切换 / 按住说话 */
  mode: VoiceMode;
  /** 识别语言（BCP-47，如 zh-CN）；云端引擎会截成前两位（zh） */
  language: string;
  /** 单次录音时长上限（毫秒），超时自动停止 */
  maxDurationMs: number;
  /** 云端 Whisper（OpenAI 兼容 /audio/transcriptions）参数 */
  cloud: CloudWhisperConfig;
  /** 本地 whisper.cpp 参数（目前只做状态管理） */
  local: LocalWhisperConfig;
  /**
   * 运行时依赖注入（仅测试 / 宿主环境使用，不持久化）。
   * 例如把 getUserMedia / SpeechRecognition 换成 mock，可用性检测也会据此判断。
   */
  engineContext?: VoiceEngineContext;
}

/** 云端 Whisper 参数；结构与 AI 提供商配置一致（baseURL + apiKey） */
export interface CloudWhisperConfig {
  /** 接口根地址，如 https://api.groq.com/openai/v1 */
  baseURL: string;
  /** API Key */
  apiKey: string;
  /** 模型名，如 whisper-large-v3-turbo */
  model: string;
  /** 识别语言，空字符串表示自动检测 */
  language: string;
}

/** 本地 whisper.cpp 参数（架构预留） */
export interface LocalWhisperConfig {
  /** 模型标识，例如 Xenova/whisper-tiny（多语言蒸馏版） */
  modelId: string;
  /** 留空表示使用模型标识对应的官方仓库 */
  modelURL: string;
  /** 模型缓存状态（仅用于展示「首次使用需下载」） */
  modelReady: boolean;
  /** 用户是否已同意下载模型 */
  downloadAccepted: boolean;
  /** 识别语言；留空默认按中文识别 */
  language?: string;
}

/* ---------------------------------------------------------------- 引擎可用性 */

/**
 * 可用性状态：
 * - available：配置完整、浏览器支持，可以直接用
 * - unavailable：浏览器环境不支持（如 Firefox 没有 SpeechRecognition）
 * - not-configured：环境支持，但用户还没填地址 / Key
 * - not-ready：需要预先加载模型，尚未就绪（本地 whisper.cpp）
 */
export type EngineAvailabilityState =
  | 'available'
  | 'unavailable'
  | 'not-configured'
  | 'not-ready';

/** 可用性检测结果，直接展示给用户 */
export interface EngineAvailability {
  engineId: VoiceEngineId;
  ok: boolean;
  state: EngineAvailabilityState;
  /** 一句话说明（不可用时给出明确原因，而不是静默失败） */
  reason: string;
  /** 是否需要实时中间结果（界面据此显示临时文本） */
  interim: boolean;
  /** 额外信息，如「Chrome 会把音频发送到 Google 服务器进行识别」 */
  note?: string;
}

/** 检测时用到的环境能力，便于测试注入 */
export interface VoiceEnv {
  /** 浏览器是否支持 MediaRecorder */
  hasMediaRecorder: boolean;
  /** 浏览器是否支持 getUserMedia */
  hasGetUserMedia: boolean;
  /** 可用的 SpeechRecognition 构造函数（已做过 webkit 前缀兼容） */
  SpeechRecognition: SpeechRecognitionCtor | null;
}

/* ---------------------------------------------------------------- 浏览器原生 API */

/** SpeechRecognition 结果项（lib.dom 里没有这些类型，这里最小化声明） */
export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike;
}

/** 浏览器原生识别的回调事件结构 */
export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

/** 浏览器原生识别的错误事件结构 */
export interface SpeechRecognitionErrorEventLike {
  error?: string;
  message?: string;
}

/**
 * SpeechRecognition 实例的最小接口。
 * 自己声明而不是依赖 lib.dom，是因为各浏览器（含 webkit 前缀）行为一致但类型缺失。
 */
export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** SpeechRecognition 构造函数 */
export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/* ---------------------------------------------------------------- 错误 */

/** 语音输入的规范化错误码；界面按 code 决定提示文案与恢复动作 */
export type VoiceErrorCode =
  | 'permission-denied' // 麦克风权限被拒绝
  | 'no-microphone' // 找不到麦克风 / 音频采集设备
  | 'insecure-context' // 非 HTTPS / localhost，浏览器禁止录音
  | 'unsupported' // 浏览器不支持所需 API（MediaRecorder / getUserMedia / SpeechRecognition）
  | 'engine-not-configured' // 引擎参数没填全
  | 'network' // CORS / 断网 / 请求发不出去
  | 'auth' // 401/403，Key 无效
  | 'rate-limited' // 429
  | 'server' // 5xx
  | 'empty-result' // 识别结果为空
  | 'recognition' // 识别引擎自身报错（no-speech 等）
  | 'aborted' // 用户取消
  | 'unknown';

/** 规范化后的错误对象 */
export interface VoiceError {
  code: VoiceErrorCode;
  /** 给用户看的中文说明 */
  message: string;
  /** 是否值得用户原样重试 */
  recoverable: boolean;
  /** 原始错误，便于调试 */
  cause?: unknown;
}

/** 一次识别成功的结果 */
export interface VoiceTranscript {
  /** 最终文本 */
  text: string;
  /** 产生结果的引擎 */
  engineId: VoiceEngineId;
  /** 录音时长（毫秒） */
  durationMs: number;
}

/* ---------------------------------------------------------------- 引擎接口 */

/** 引擎运行时的回调集合 */
export interface VoiceEngineCallbacks {
  /** 实时中间结果（只有 interim 为 true 的引擎会调用） */
  onInterim?: (text: string) => void;
  /** 识别错误（权限、网络、鉴权……）；调用后引擎视为已结束 */
  onError?: (error: VoiceError) => void;
  /** 录音真正开始（原生引擎需要等 onstart，录音器需要等拿到 MediaStream） */
  onStart?: () => void;
  /**
   * 引擎在用户 stop() 之外自行结束（如浏览器识别自己触发 onend、系统打断）。
   * 此时不会有识别结果；交互层据此把界面从「录音中」切回空闲。
   * 注意：不要在这里调用其他状态更新，只在 hook 的 onEnd 分支里做。
   */
  onEnd?: () => void;
}

/** 引擎工厂上下文：由交互层注入，便于测试替换 */
export interface VoiceEngineContext {
  /** 替换 fetch（测试用） */
  fetch?: typeof fetch;
  /** 替换 getUserMedia（测试用） */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  /** 查找可用的 SpeechRecognition 构造函数（测试用） */
  getSpeechRecognition?: () => SpeechRecognitionCtor | null;
  /** 检查 MediaRecorder 是否可用（测试用） */
  getMediaRecorder?: () => typeof MediaRecorder | null;
  /** 是否允许使用麦克风（权限策略环境；测试时注入） */
  canUseMicrophone?: () => boolean;
}

/** 浏览器原生识别的参数 */
export interface BrowserRecognitionConfig {
  /** BCP-47 语言，如 zh-CN；空字符串表示使用浏览器默认语言 */
  language: string;
}

/** 各引擎共用的配置表 */
export interface VoiceEngineConfigs {
  browser: BrowserRecognitionConfig;
  cloud: CloudWhisperConfig;
  local: LocalWhisperConfig;
}

/** 泛型化的引擎配置：按引擎 id 取到对应配置 */
export type VoiceEngineConfig<K extends VoiceEngineId = VoiceEngineId> =
  VoiceEngineConfigs[K];

/**
 * 语音引擎接口。
 *
 * 生命周期约定（交互层严格按照此顺序调用）：
 *   检测可用性 → start() → [onInterim...] → stop() 或 onEnd() → Promise<VoiceTranscript>
 * - start() 之前会先做可用性检测（见 VoiceEngines）
 * - stop(reason)：用户点停止 / 松手 / 超时自动停止 都走这里；reason='cancel' 表示放弃
 * - 任一路径结束后，引擎必须释放麦克风（MediaStream 所有 track stop）
 * - start() reject 时表示启动失败（权限、配置错误），不会产生 onError
 * - 运行中的错误同时通过 onError 与最终 Promise 的 reject 报告；Promise 总是会 settle
 */
export interface VoiceEngine<K extends VoiceEngineId = VoiceEngineId> {
  readonly id: K;
  /** 纯函数：不请求权限、不发起网络，只根据环境和配置判断能不能用 */
  checkAvailability(
    config: VoiceEngineConfig<K>,
    env: VoiceEnv,
  ): EngineAvailability;
  /** 开始录音 / 识别 */
  start(
    config: VoiceEngineConfig<K>,
    callbacks: VoiceEngineCallbacks,
  ): Promise<void>;
  /**
   * 停止并等待识别结果。
   * @param onInterim 停止时的最终中间结果（浏览器原生识别在 stop 后还会再吐一段），
   *   引擎可在结果 Promise resolve 前再回调一次，便于交互层平滑展示
   */
  stop(
    reason?: VoiceStopReason,
    onInterim?: (text: string) => void,
  ): Promise<VoiceTranscript>;
  /** 放弃本次识别并立即释放资源（不会再产生结果） */
  cancel(): void;
  /** 是否正在录音 / 识别中 */
  isActive(): boolean;
}
