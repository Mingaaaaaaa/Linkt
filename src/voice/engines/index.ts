import type {
  BrowserRecognitionConfig,
  CloudWhisperConfig,
  EngineAvailability,
  LocalWhisperConfig,
  VoiceConfig,
  VoiceEngine,
  VoiceEngineContext,
  VoiceEngineId,
  VoiceEnv,
} from '../types';
import { createBrowserRecognitionEngine } from './browserRecognition';
import { createCloudWhisperEngine } from './cloudWhisper';
import { detectVoiceEnv } from './env';
import { createLocalWhisperEngine } from './localWhisper';

/**
 * 引擎注册表：所有引擎都在这里按 id 注册，交互层只依赖 VoiceEngine 接口。
 * 新增引擎（如阿里云 / 讯飞）只需实现 VoiceEngine、注册一行、加一个配置字段。
 */

export const VOICE_ENGINE_IDS: VoiceEngineId[] = ['browser', 'cloud', 'local'];

/** 设置界面的引擎展示信息 */
export const VOICE_ENGINE_LABELS: Record<
  VoiceEngineId,
  { label: string; description: string }
> = {
  browser: {
    label: '浏览器原生',
    description:
      '免费、启动快，带实时中间结果；Chrome 会把音频发送到 Google 服务器，国内网络可能不可用',
  },
  cloud: {
    label: '云端 Whisper',
    description:
      '识别更准、支持多语言；需要自备 OpenAI 兼容地址（如 Groq）与 API Key',
  },
  local: {
    label: '本地 Whisper（whisper.cpp）',
    description: '完全离线、隐私最好；首次使用需下载模型（约 75MB）',
  },
};

export const createVoiceEngine = (
  id: VoiceEngineId,
  context: VoiceEngineContext = {},
): VoiceEngine => {
  switch (id) {
    case 'browser':
      return createBrowserRecognitionEngine(context);
    case 'cloud':
      return createCloudWhisperEngine(context);
    case 'local':
      return createLocalWhisperEngine(context);
  }
};

/** Whisper 只认语言代码（zh），把 zh-CN 截成 zh */
export const toWhisperLanguage = (language: string): string =>
  language.trim().split(/[-_]/)[0] ?? '';

/** 浏览器原生识别的配置段 */
export const browserConfigOf = (
  config: VoiceConfig,
): BrowserRecognitionConfig => ({ language: config.language });

/** 云端 Whisper 的配置段（语言统一成两字母代码） */
export const cloudConfigOf = (config: VoiceConfig): CloudWhisperConfig => ({
  ...config.cloud,
  language: config.cloud.language || toWhisperLanguage(config.language),
});

/** 本地 whisper.cpp 的配置段 */
export const localConfigOf = (config: VoiceConfig): LocalWhisperConfig => ({
  ...config.local,
});

/**
 * 引擎在「可用」时的附加提示文案（设置界面直接展示）。
 * 例如浏览器原生会走 Google 服务器、云端直连有 CORS 风险。
 */
export const ENGINE_NOTES: Partial<Record<VoiceEngineId, string>> = {
  browser: '免费，但 Chrome 会把音频发送到 Google 服务器，网络受限时可能不可用',
  cloud: '浏览器直连第三方接口需要服务端允许跨域（CORS），失败会提示具体原因',
};

/** 取引擎的补充说明：优先引擎自己给出的 note，其次内置提示 */
export const engineNote = (availability: EngineAvailability): string | null =>
  availability.note ?? ENGINE_NOTES[availability.engineId] ?? null;

/** 检测某个引擎是否可用（纯同步：不请求权限、不发网络） */
export const checkEngine = (
  id: VoiceEngineId,
  config: VoiceConfig,
  /** 不传时按真实浏览器环境探测；测试里可注入 */
  env?: VoiceEnv,
): EngineAvailability => {
  const resolvedEnv = env ?? detectVoiceEnv(config.engineContext);
  const engine = createVoiceEngine(id);
  switch (id) {
    case 'browser':
      return engine.checkAvailability(browserConfigOf(config), resolvedEnv);
    case 'cloud':
      return engine.checkAvailability(cloudConfigOf(config), resolvedEnv);
    case 'local':
      return engine.checkAvailability(localConfigOf(config), resolvedEnv);
  }
};

/** 一次性检测全部引擎，设置界面用来渲染「可用 / 不可用 + 原因」 */
export const checkAllEngines = (
  config: VoiceConfig,
  env: VoiceEnv = detectVoiceEnv(),
): EngineAvailability[] =>
  VOICE_ENGINE_IDS.map((id) => checkEngine(id, config, env));

export { createBrowserRecognitionEngine } from './browserRecognition';
export {
  buildTranscriptionRequest,
  CLOUD_WHISPER_MODELS,
  CLOUD_WHISPER_PRESETS,
  cleanCloudBaseURL,
  createCloudWhisperEngine,
  DEFAULT_CLOUD_CONFIG,
  extractTranscript,
  isCloudConfigured,
  resolveTranscriptionURL,
} from './cloudWhisper';
export { detectVoiceEnv, stopMediaStream } from './env';
export type { LocalModelStatus, LocalWhisperState } from './localWhisper';
export {
  createLocalWhisperEngine,
  DEFAULT_LOCAL_MODEL,
  LOCAL_MODEL_NOTE,
  localWhisperStore,
  prepareLocalModel,
} from './localWhisper';
