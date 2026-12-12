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
const LEGACY_PRESETS: Record<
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
    model: 'claude-sonnet-4-20250514',
  },
};

/**
 * 旧版本（按供应商分别存 Key）迁移。
 * 不再依赖 `linkt_current_ai_provider` 一定存在：直接扫描所有旧 Key，
 * 优先使用上次选择的供应商，否则取第一个有 Key 的供应商。
 */
const migrateLegacyConnection = (): AIConnection => {
  // 收集所有存在旧 Key 的供应商
  const available: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(LEGACY_PREFIX)) continue;
    const provider = key.slice(LEGACY_PREFIX.length);
    if (LEGACY_PRESETS[provider] && localStorage.getItem(key)?.trim()) {
      available.push(provider);
    }
  }
  if (available.length === 0) return { ...EMPTY_CONNECTION };

  // 优先上次选中的供应商，其次按 deepseek / openai / anthropic 的固定顺序
  const preferred = localStorage.getItem(LEGACY_PROVIDER_KEY);
  const order = ['deepseek', 'openai', 'anthropic'];
  const provider =
    (preferred && available.includes(preferred) ? preferred : null) ??
    order.find((p) => available.includes(p)) ??
    available[0];

  const preset = LEGACY_PRESETS[provider];
  const apiKey = (
    localStorage.getItem(`${LEGACY_PREFIX}${provider}`) ?? ''
  ).trim();
  if (!preset || !apiKey) return { ...EMPTY_CONNECTION };

  const migrated: AIConnection = {
    ...preset,
    model: localStorage.getItem(`linkt_ai_model_${provider}`) || preset.model,
    apiKey,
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
  // 记住这个 API 选过的模型，下次切回来能带出
  rememberModel(connection, normalize(connection.model));
};

/* ------------------------------------------------------------------ 按 API 记忆模型 */

const MODEL_MEMORY_KEY = 'linkt_ai_model_memory';

/** 记忆键：同一地址 + 协议视为同一个 API */
const memoryKey = (connection: Pick<AIConnection, 'protocol' | 'baseURL'>) =>
  `${connection.protocol}|${cleanBaseURL(connection.baseURL).toLowerCase()}`;

const readModelMemory = (): Record<string, string> => {
  try {
    const raw = localStorage.getItem(MODEL_MEMORY_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/** 读取某个 API 上次选过的模型 */
export const getRememberedModel = (
  connection: Pick<AIConnection, 'protocol' | 'baseURL'>,
): string | null => {
  if (!connection.baseURL.trim()) return null;
  return readModelMemory()[memoryKey(connection)] ?? null;
};

/**
 * 记住某个 API 选过的模型。
 * 同时写回当前连接（若地址匹配），这样下次打开直接带出模型名。
 */
export const rememberModel = (
  connection: Pick<AIConnection, 'protocol' | 'baseURL'>,
  model: string,
): void => {
  const trimmed = model.trim();
  if (!connection.baseURL.trim() || !trimmed) return;
  const memory = readModelMemory();
  memory[memoryKey(connection)] = trimmed;
  try {
    localStorage.setItem(MODEL_MEMORY_KEY, JSON.stringify(memory));
  } catch {
    // 存储满时忽略，不影响主流程
  }
};

/**
 * 切换地址/协议后，带出该 API 上次用过的模型；
 * 没有记录则保持当前输入不变。
 */
export const applyRememberedModel = (
  connection: AIConnection,
): AIConnection => {
  const remembered = getRememberedModel(connection);
  if (!remembered || remembered === connection.model) return connection;
  return { ...connection, model: remembered };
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

/** 用于测试连接时使用的最小提示词 */
export const PING_PROMPT = '回复一个字：好';

/**
 * 把底层 SDK / 网络错误翻译成用户能看懂的一句话。
 * 常见情况：
 * - 401/403：Key 无效或没有权限
 * - 404：地址写错，或该地址下没有这个模型
 * - 429：额度/限流
 * - 5xx：上游服务异常
 * - 网络错误：CORS 被拦截或地址不可达
 */
export const describeAIError = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();

  const statusMatch = raw.match(/\b(4\d\d|5\d\d)\b/);
  const status = statusMatch ? Number(statusMatch[1]) : undefined;

  if (
    status === 401 ||
    status === 403 ||
    /unauthorized|invalid.?api.?key|authentication/.test(lower)
  ) {
    return 'API Key 无效或没有权限，请检查 Key 是否正确、是否属于该服务';
  }
  if (status === 404 || /not.?found|model.?(not|does not).?exist/.test(lower)) {
    return '接口地址或模型名不正确：请确认地址以 /v1 结尾，且模型名与服务提供的一致';
  }
  if (status === 429 || /rate.?limit|quota|insufficient/.test(lower)) {
    return '请求过于频繁或额度不足，请稍后再试或检查账户余额';
  }
  if (status && status >= 500) {
    return '上游服务暂时异常，请稍后重试';
  }
  if (
    /failed to fetch|networkerror|network error|cors|load failed/.test(lower)
  ) {
    return '无法连接该地址：可能是地址不可达，或服务端未允许浏览器跨域访问（CORS）';
  }
  if (/abort|cancel/.test(lower)) {
    return '请求已取消';
  }

  // 兜底：保留原始信息但限制长度，便于排查
  const trimmed = raw.trim();
  return trimmed
    ? `调用失败：${trimmed.slice(0, 200)}`
    : '调用失败，请检查模型配置';
};

/** 测试一组（可能尚未保存的）配置是否能正常调用模型 */
export const testConnection = async (
  connection: AIConnection,
): Promise<{ ok: true } | { ok: false; message: string }> => {
  const model = createModelFromConnection(connection);
  if (!model) {
    return { ok: false, message: '请先填写完整的 API 地址、Key 和模型名' };
  }
  try {
    const { generateText } = await import('ai');
    await generateText({ model, prompt: PING_PROMPT, maxOutputTokens: 16 });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: describeAIError(error) };
  }
};

/** 列出可用模型的结果 */
export type ListModelsResult =
  | { ok: true; models: string[] }
  | { ok: false; message: string; unsupported?: boolean };

/**
 * 从服务端拉取可用模型列表。
 * OpenAI 兼容接口与 Anthropic 都提供 GET /models，返回结构分别是
 * { data: [{ id }] } 与 { data: [{ id }] }，这里统一处理。
 */
export const listModels = async (
  connection: Pick<AIConnection, 'protocol' | 'baseURL' | 'apiKey'>,
): Promise<ListModelsResult> => {
  if (!connection.baseURL.trim() || !connection.apiKey.trim()) {
    return { ok: false, message: '请先填写 API 地址和 API Key' };
  }

  // Anthropic 的 SDK 会请求 /v1/messages，所以 baseURL 去掉了 /v1；列模型时需要补回来
  const root = resolveBaseURL(connection.protocol, connection.baseURL);
  const url = `${root.replace(/\/v1$/, '')}/v1/models`;
  const headers: Record<string, string> =
    connection.protocol === 'anthropic'
      ? {
          'x-api-key': connection.apiKey.trim(),
          'anthropic-version': '2023-06-01',
          // 浏览器直接调用 Anthropic 需要允许跨域
          'anthropic-dangerous-direct-browser-access': 'true',
        }
      : { Authorization: `Bearer ${connection.apiKey.trim()}` };

  try {
    const response = await fetch(url, { headers, method: 'GET' });
    if (!response.ok) {
      return {
        ok: false,
        message: describeAIError(
          new Error(`${response.status} ${response.statusText}`),
        ),
      };
    }
    const payload = (await response.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const entries = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];
    const models = [
      ...new Set(
        entries.map((item) => item.id).filter((id): id is string => !!id),
      ),
    ].sort();
    if (models.length === 0) {
      return {
        ok: false,
        message: '该服务没有返回可用的模型列表，请手动填写模型名',
      };
    }
    return { ok: true, models };
  } catch (error) {
    return {
      ok: false,
      message: describeAIError(error),
      unsupported: true,
    };
  }
};
