import { DEFAULT_LOCAL_MODEL } from './engines/localWhisper';
import type {
  CloudWhisperConfig,
  LocalWhisperConfig,
  VoiceConfig,
  VoiceEngineId,
  VoiceMode,
} from './types';

/**
 * 语音配置的持久化。
 * 结构与 src/canvas/components/ai/config.ts 保持一致：
 * - 单个 localStorage 键，存一个带 version 的对象
 * - 读取时用 normalize 做防御性清洗（旧版本 / 被手动改坏的数据都能用）
 * - 读写都 try/catch（隐私模式下 localStorage 会抛错）
 *
 * 这个文件刻意不复用 config.ts：那个文件正在被另一个 agent 修改，
 * 而且它依赖 @ai-sdk/*，这里只需要最小的 safeGetItem / safeSetItem / normalize。
 */

export const VOICE_STORAGE_KEY = 'linkt_voice_config';
export const VOICE_CONFIG_VERSION = 1;

/** 录音时长上限的允许范围（1000ms ~ 10 分钟） */
export const MIN_MAX_DURATION = 1_000;
export const MAX_MAX_DURATION = 10 * 60 * 1000;
/** 默认上限 60 秒：足够说一两句话，又避免误触后长时间占用麦克风与额度 */
export const DEFAULT_MAX_DURATION = 60_000;
/** MediaRecorder 缺少 AudioWorklet 时的临时兜底：录音时长限制在这个区间才回退到权限 API */
export const MAX_DURATION_FALLBACK_LIMIT = 5 * 60 * 1000;

/** 可选的识别语言 */
export const VOICE_LANGUAGES: { value: string; label: string }[] = [
  { value: 'zh-CN', label: '中文（简体）' },
  { value: 'zh-TW', label: '中文（繁体）' },
  { value: 'en-US', label: 'English' },
  { value: 'ja-JP', label: '日本語' },
  { value: 'ko-KR', label: '한국어' },
  { value: 'fr-FR', label: 'Français' },
  { value: 'de-DE', label: 'Deutsch' },
  { value: 'es-ES', label: 'Español' },
  { value: 'pt-BR', label: 'Português' },
  { value: 'it-IT', label: 'Italiano' },
  { value: 'ru-RU', label: 'Русский' },
  { value: 'auto', label: '自动检测' },
];

export const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  version: VOICE_CONFIG_VERSION,
  engineId: 'local',
  mode: 'toggle',
  language: 'zh-CN',
  maxDurationMs: DEFAULT_MAX_DURATION,
  cloud: {
    baseURL: 'https://api.groq.com/openai/v1',
    apiKey: '',
    model: 'whisper-large-v3-turbo',
    language: 'zh',
  },
  local: {
    modelId: DEFAULT_LOCAL_MODEL.id,
    modelURL: DEFAULT_LOCAL_MODEL.url,
    modelReady: false,
    downloadAccepted: false,
  },
};

const normalize = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const normalizeEngineId = (value: unknown): VoiceEngineId =>
  value === 'cloud' || value === 'local' || value === 'browser'
    ? value
    : DEFAULT_VOICE_CONFIG.engineId;

const normalizeMode = (value: unknown): VoiceMode =>
  value === 'hold' || value === 'toggle' ? value : DEFAULT_VOICE_CONFIG.mode;

/** 时长限制：非法值回落到默认，越界值夹到允许范围 */
export const normalizeMaxDuration = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_MAX_DURATION;
  }
  return Math.min(
    MAX_MAX_DURATION,
    Math.max(MIN_MAX_DURATION, Math.round(value)),
  );
};

const normalizeCloud = (value: unknown): CloudWhisperConfig => {
  const record =
    value && typeof value === 'object'
      ? (value as Partial<Record<keyof CloudWhisperConfig, unknown>>)
      : {};
  const fallback = DEFAULT_VOICE_CONFIG.cloud;
  return {
    // 地址可能被粘贴成完整的转写接口，去掉后缀保证拼接一致
    baseURL:
      normalize(record.baseURL)
        .replace(/\/+$/, '')
        .replace(/\/audio\/transcriptions$/, '')
        .replace(/\/+$/, '') || '',
    apiKey: normalize(record.apiKey),
    model: normalize(record.model) || fallback.model,
    // 云端语言用两字母代码（zh / en）
    language: normalize(record.language).slice(0, 5),
  };
};

const normalizeLocal = (value: unknown): LocalWhisperConfig => {
  const record =
    value && typeof value === 'object'
      ? (value as Partial<Record<keyof LocalWhisperConfig, unknown>>)
      : {};
  const fallback = DEFAULT_VOICE_CONFIG.local;
  const rawModelId = normalize(record.modelId);
  // 旧版本默认写了 whisper.cpp 的 ggml 文件名，Transformers.js 去 HF 请求会直接 401；自动迁移
  const modelId =
    !rawModelId || rawModelId.startsWith('ggml-')
      ? fallback.modelId
      : rawModelId;
  const modelURL =
    typeof record.modelURL === 'string'
      ? normalize(record.modelURL)
      : fallback.modelURL;
  return {
    modelId,
    modelURL,
    // 只有在同一份存储里 modelReady 为 true 才算就绪（每次读取时重新确认，
    // 避免缓存被清理后仍显示「已就绪」）
    modelReady: rawModelId === modelId && record.modelReady === true,
    downloadAccepted: rawModelId === modelId && record.downloadAccepted === true,
  };
};

/** 把任意输入规整为合法配置（纯函数，可单独测试） */
export const normalizeVoiceConfig = (input: unknown): VoiceConfig => {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_VOICE_CONFIG };
  }
  const record = input as Partial<Record<keyof VoiceConfig, unknown>>;
  const language = normalize(record.language);
  return {
    version: VOICE_CONFIG_VERSION,
    // 注入的运行时上下文不持久化，只透传给当前内存中的配置
    ...(input && typeof input === 'object' && 'engineContext' in input
      ? {
          engineContext: (input as VoiceConfig).engineContext,
        }
      : {}),
    engineId: normalizeEngineId(record.engineId),
    mode: normalizeMode(record.mode),
    language: !(language === 'auto' && normalizeEngineId(record.engineId) === 'browser') && VOICE_LANGUAGES.some((item) => item.value === language)
      ? language
      : DEFAULT_VOICE_CONFIG.language,
    maxDurationMs: normalizeMaxDuration(record.maxDurationMs),
    cloud: normalizeCloud(record.cloud),
    local: normalizeLocal(record.local),
  };
};

/* ---------------------------------------------------------------- 安全读写 */

const safeGetItem = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeSetItem = (key: string, value: string): boolean => {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

const safeRemoveItem = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch {
    // 忽略
  }
};

/** 读取语音配置；没有 / 损坏时返回默认配置（不写盘） */
export const getVoiceConfig = (): VoiceConfig => {
  const raw = safeGetItem(VOICE_STORAGE_KEY);
  if (!raw) return { ...DEFAULT_VOICE_CONFIG };
  try {
    return normalizeVoiceConfig(JSON.parse(raw));
  } catch {
    // 数据损坏：当作默认配置，下一次保存时会覆盖掉坏数据
    return { ...DEFAULT_VOICE_CONFIG };
  }
};

/** 保存语音配置（会先规整），返回实际写入的配置 */
export const saveVoiceConfig = (config: VoiceConfig): VoiceConfig => {
  const normalized = normalizeVoiceConfig(config);
  safeSetItem(VOICE_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
};

/** 部分更新：常用场景（改引擎 / 改模式）不需要自己展开整个对象 */
export const updateVoiceConfig = (patch: Partial<VoiceConfig>): VoiceConfig =>
  saveVoiceConfig({ ...getVoiceConfig(), ...patch });

/** 恢复默认配置 */
export const resetVoiceConfig = (): VoiceConfig => {
  safeRemoveItem(VOICE_STORAGE_KEY);
  return { ...DEFAULT_VOICE_CONFIG };
};

/** 引擎配置是否已满足使用条件（设置界面用来打勾 / 标红） */
export const isEngineConfigured = (
  config: VoiceConfig,
  engineId: VoiceEngineId,
): boolean => {
  if (engineId === 'browser') return true;
  if (engineId === 'cloud') {
    return (
      config.cloud.baseURL !== '' &&
      config.cloud.apiKey !== '' &&
      config.cloud.model !== ''
    );
  }
  return config.local.modelReady;
};
