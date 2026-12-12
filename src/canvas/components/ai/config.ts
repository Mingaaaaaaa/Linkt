import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

/**
 * AI 连接配置模型：
 * 用户只需要提供「API 地址 + API Key + 模型名」，再选一下接口协议（OpenAI 兼容 / Anthropic）。
 * 不再要求用户从固定供应商里挑一个。
 */

/** 接口协议格式 */
export type ApiProtocol = 'openai' | 'anthropic';

export interface AIConnection {
  /** 协议格式 */
  protocol: ApiProtocol;
  /** API 地址（如 https://api.deepseek.com/v1） */
  baseURL: string;
  /** API Key */
  apiKey: string;
  /** 模型名（如 deepseek-chat） */
  model: string;
}

const STORAGE_KEY = 'linkt_ai_connection';
/** 旧版本按供应商分开存储的键，用于迁移 */
const LEGACY_PREFIX = 'linkt_ai_api_key_';
const LEGACY_PROVIDER_KEY = 'linkt_current_ai_provider';

export const PROTOCOL_LABELS: Record<ApiProtocol, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
};

export const EMPTY_CONNECTION: AIConnection = {
  protocol: 'openai',
  baseURL: '',
  apiKey: '',
  model: '',
};

/** 常见服务商的地址提示，仅作为填写示例，不限制用户输入 */
export const BASE_URL_PRESETS: {
  label: string;
  baseURL: string;
  model: string;
}[] = [
  {
    label: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    label: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    label: 'Anthropic',
    baseURL: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
  },
  {
    label: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
  },
  {
    label: '硅基流动',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
  },
];

const normalize = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/** 去掉末尾的斜杠与 /chat/completions 后缀，组合各家 SDK 的期望格式 */
const cleanBaseURL = (input: string): string => {
  let url = input.trim().replace(/\/+$/, '');
  // 用户可能直接粘贴了完整的接口地址，这里退回到服务根路径
  url = url.replace(/\/chat\/completions$/, '');
  return url;
};

/**
 * 把用户填写的地址转换为某个 SDK 需要的 baseURL。
 * - OpenAI 兼容：SDK 会请求 `${baseURL}/chat/completions`，原样使用
 * - Anthropic：SDK 会请求 `${baseURL}/v1/messages`，因此去掉末尾的 /v1
 */
export const resolveBaseURL = (
  protocol: ApiProtocol,
  input: string,
): string => {
  const base = cleanBaseURL(input);
  if (protocol === 'anthropic') {
    return base.replace(/\/v1$/, '');
  }
  return base;
};

/** DeepSeek 官方地址直接用专用 SDK（模型推理字段处理更完整） */
const isDeepSeekHost = (url: string) => /(^|\.)deepseek\.com\//.test(`${url}/`);

export const getConnection = (): AIConnection => {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<AIConnection>;
      return {
        protocol: parsed.protocol === 'anthropic' ? 'anthropic' : 'openai',
        baseURL: normalize(parsed.baseURL),
        apiKey: normalize(parsed.apiKey),
        model: normalize(parsed.model),
      };
    } catch {
      // 数据损坏时回退到空配置
    }
  }
  return migrateLegacyConnection();
};

/** 旧版本（按供应商存储）迁移 */
const migrateLegacyConnection = (): AIConnection => {
  const legacyProvider = localStorage.getItem(LEGACY_PROVIDER_KEY);
  const legacyKey = legacyProvider
    ? localStorage.getItem(`${LEGACY_PREFIX}${legacyProvider}`)
    : null;
  if (!legacyKey) return { ...EMPTY_CONNECTION };

  const presets: Record<
    string,
    { baseURL: string; model: string; protocol: ApiProtocol }
  > = {
    deepseek: {
      protocol: 'openai',
      baseURL: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    },
    openai: {
      protocol: 'openai',
      baseURL: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    },
    anthropic: {
      protocol: 'anthropic',
      baseURL: 'https://api.anthropic.com/v1',
      model:
        localStorage.getItem('linkt_ai_model_anthropic') ||
        'claude-sonnet-4-20250514',
    },
  };
  const preset = presets[legacyProvider ?? ''];
  if (!preset) return { ...EMPTY_CONNECTION };

  const migrated: AIConnection = {
    ...preset,
    model:
      localStorage.getItem(`linkt_ai_model_${legacyProvider}`) || preset.model,
    apiKey: legacyKey.trim(),
  };
  setConnection(migrated);
  return migrated;
};

export const setConnection = (connection: AIConnection): void => {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      protocol: connection.protocol,
      baseURL: normalize(connection.baseURL),
      apiKey: normalize(connection.apiKey),
      model: normalize(connection.model),
    }),
  );
};

/** 配置是否完整（地址 / Key / 模型名都填写了，且不只是空白字符） */
export const isConnectionComplete = (connection: AIConnection): boolean =>
  missingConnectionFields(connection).length === 0;

/** 列出缺失项，用于页面提示 */
export const missingConnectionFields = (connection: AIConnection): string[] => {
  const missing: string[] = [];
  if (!connection.baseURL?.trim()) missing.push('API 地址');
  if (!connection.apiKey?.trim()) missing.push('API Key');
  if (!connection.model?.trim()) missing.push('模型名');
  return missing;
};

/**
 * 根据连接配置创建模型实例（可直接传给 generateText）。
 * 配置不完整时返回 null。
 */
export const createModelFromConnection = (
  connection: AIConnection,
): LanguageModel | null => {
  if (!isConnectionComplete(connection)) return null;

  const { protocol, apiKey, model } = connection;
  const baseURL = resolveBaseURL(protocol, connection.baseURL);

  if (protocol === 'anthropic') {
    return createAnthropic({ apiKey, baseURL })(model);
  }

  if (isDeepSeekHost(baseURL)) {
    return createDeepSeek({ apiKey, baseURL })(model);
  }

  // 其余一律按 OpenAI 兼容协议处理（OpenRouter、SiliconFlow、本地 Ollama、vLLM 等）
  return createOpenAICompatible({
    name: 'linkt-openai-compatible',
    baseURL,
    apiKey,
  })(model);
};

/** 当前已保存配置对应的模型；未配置时返回 null */
export const getCurrentModel = (): LanguageModel | null =>
  createModelFromConnection(getConnection());
