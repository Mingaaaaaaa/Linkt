/* 注意：本模块会被 tests/frame.test.ts 通过 tsx 直接加载，导入必须带扩展名 */

import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

/**
 * AI 配置模型：
 * - 用户可同时配置多个「API 提供商」（各自有地址 + Key），统一保存在 linkt_ai_providers
 * - 模型名不在设置里选，而是画图时从所有提供商的模型列表里挑
 * - 每个提供商上一次选过的模型按提供商记忆，下次切回来能带出
 * 接口协议（OpenAI 兼容 / Anthropic）随每个提供商单独保存。
 */

/** 接口协议格式 */
export type ApiProtocol = 'openai' | 'anthropic';

/**
 * 一个 API 提供商（用户配置的一条连接）。
 * 注意：这里不存「选中的模型」，模型是画图时再挑的。
 */
export interface AIProvider {
  /** 本地唯一标识 */
  id: string;
  /** 用户可自定义的显示名，默认取预设名或域名 */
  name: string;
  /** 协议格式 */
  protocol: ApiProtocol;
  /** API 地址（如 https://api.deepseek.com/v1） */
  baseURL: string;
  /** API Key */
  apiKey: string;
  /** 创建时间（毫秒时间戳），用于稳定排序 / 生成 id */
  createdAt: number;
  /** 最近一次成功拉取的模型列表缓存 */
  models: string[];
  /** 模型列表的拉取时间；从未拉取过为 null */
  modelsFetchedAt: number | null;
}

/** 提供商存储结构 */
export interface AIProviderStore {
  /** 版本号，便于将来继续演进 */
  version: number;
  providers: AIProvider[];
  /** 默认提供商 id；删除后可能为 null */
  defaultId: string | null;
}

/** 旧版单连接结构（linkt_ai_connection），保留用于迁移和兼容 */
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

/** 画图时实际使用的模型：某个提供商 + 模型名 */
export interface AIModelSelection {
  /** 提供商 id */
  providerId: string;
  /** 模型名 */
  model: string;
}

const STORAGE_KEY = 'linkt_ai_providers';
/** 旧版本的单连接存储，用于迁移 */
const LEGACY_CONNECTION_KEY = 'linkt_ai_connection';
/** 更早的旧版本按供应商分开存储的键，用于迁移 */
const LEGACY_PREFIX = 'linkt_ai_api_key_';
const LEGACY_PROVIDER_KEY = 'linkt_current_ai_provider';
/** 更早的旧版本按供应商记住的模型名 */
const LEGACY_MODEL_PREFIX = 'linkt_ai_model_';
export const STORE_VERSION = 1;

/** 模型列表超过这个时间视为过期，下拉打开时会后台刷新 */
export const MODELS_STALE_MS = 24 * 60 * 60 * 1000;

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
  protocol: ApiProtocol;
}[] = [
  {
    label: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    protocol: 'openai',
  },
  {
    label: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    protocol: 'openai',
  },
  {
    label: 'Anthropic',
    baseURL: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
    protocol: 'anthropic',
  },
  {
    label: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    protocol: 'openai',
  },
  {
    label: '硅基流动',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
    protocol: 'openai',
  },
  {
    label: '通义千问',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    protocol: 'openai',
  },
];

const normalize = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/** 去掉末尾的斜杠与 /chat/completions 后缀，组合各家 SDK 的期望格式 */
const cleanBaseURL = (input: string): string => {
  let url = normalize(input).replace(/\/+$/, '');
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

/** 把任意输入规整为合法协议，未知值按 OpenAI 兼容处理 */
const parseProtocol = (value: unknown): ApiProtocol =>
  value === 'anthropic' ? 'anthropic' : 'openai';

/** 生成唯一 id：时间戳 + 随机后缀，不依赖 crypto（旧浏览器也能用） */
export const createProviderId = (): string =>
  `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** 安全读写 localStorage：隐私模式或存储满时不抛错 */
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

/** 列出所有 localStorage 键（旧数据扫描用） */
const listStorageKeys = (): string[] => {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) keys.push(key);
    }
  } catch {
    // 忽略
  }
  return keys;
};

const now = (): number => Date.now();

/* ------------------------------------------------------------------ 提供商集合的纯函数 */

export const emptyProviderStore = (): AIProviderStore => ({
  version: STORE_VERSION,
  providers: [],
  defaultId: null,
});

/** 把任意输入字段规整为一个合法提供商 */
export const normalizeProvider = (
  input: Partial<AIProvider> & { id?: unknown; name?: unknown },
  index = 0,
): AIProvider => {
  const models = Array.isArray(input.models)
    ? [
        ...new Set(
          input.models
            .map((m) => (typeof m === 'string' ? m.trim() : ''))
            .filter((m) => m.length > 0),
        ),
      ]
    : [];
  const fetchedAt =
    typeof input.modelsFetchedAt === 'number' &&
    Number.isFinite(input.modelsFetchedAt)
      ? input.modelsFetchedAt
      : null;
  return {
    id: normalize(input.id) || `p-${index}-${normalize(input.name)}`,
    name: normalize(input.name),
    protocol: parseProtocol(input.protocol),
    baseURL: normalize(input.baseURL),
    apiKey: normalize(input.apiKey),
    // 缺少创建时间时按规整顺序递增，保证排序稳定且符合创建先后
    createdAt:
      typeof input.createdAt === 'number' &&
      Number.isFinite(input.createdAt) &&
      input.createdAt > 0
        ? input.createdAt
        : now() + index,
    models,
    // 没有模型时不必保留拉取时间，避免被误认为「已经拉过」
    modelsFetchedAt: models.length > 0 ? fetchedAt : null,
  };
};

/** 解析存储内容为提供商集合；数据损坏时返回空集合 */
export const parseProviderStore = (raw: unknown): AIProviderStore => {
  if (!raw || typeof raw !== 'object') return emptyProviderStore();
  const record = raw as { providers?: unknown; defaultId?: unknown };
  const list = Array.isArray(record.providers) ? record.providers : [];
  const seen = new Set<string>();
  const providers = list
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object'),
    )
    .map((item, index) => normalizeProvider(item, index))
    // id 冲突时重新生成，保证能作为 React key 与选择依据
    .map((provider) => {
      if (seen.has(provider.id)) {
        const unique = { ...provider, id: createProviderId() };
        seen.add(unique.id);
        return unique;
      }
      seen.add(provider.id);
      return provider;
    });
  const defaultId = normalize(record.defaultId);
  return {
    version: STORE_VERSION,
    providers,
    defaultId: providers.some((p) => p.id === defaultId)
      ? defaultId
      : (providers[0]?.id ?? null),
  };
};

/** 为一批提供商挑默认项：优先沿用当前默认，其次第一个 */
const pickDefaultId = (
  providers: AIProvider[],
  preferred: string | null,
): string | null =>
  (preferred && providers.some((p) => p.id === preferred) ? preferred : null) ??
  providers[0]?.id ??
  null;

/** 根据地址与协议生成一段可读的默认名称（未匹配预设时使用） */
export const suggestProviderName = (
  protocol: ApiProtocol,
  baseURL: string,
  index = 0,
): string => {
  const preset = matchPreset(baseURL, protocol);
  if (preset) return preset.label;
  const cleaned = cleanBaseURL(baseURL);
  if (cleaned) {
    try {
      return new URL(cleaned).hostname.replace(/^www\./, '');
    } catch {
      // 非法地址退回到通用名称
    }
  }
  return `API ${index + 1}`;
};

/** 地址 + 协议匹配预设（命中则自动带出名称与协议） */
export const matchPreset = (
  baseURL: string,
  protocol?: ApiProtocol,
): (typeof BASE_URL_PRESETS)[number] | undefined => {
  const target = cleanBaseURL(baseURL).toLowerCase();
  if (!target) return undefined;
  return BASE_URL_PRESETS.find(
    (preset) =>
      cleanBaseURL(preset.baseURL).toLowerCase() === target &&
      (!protocol || preset.protocol === protocol),
  );
};

/** 去除首尾空白后的连接（模型调用与存储共用同一份数据） */
export const normalizeConnection = (
  connection: AIConnection,
): AIConnection => ({
  protocol: parseProtocol(connection.protocol),
  baseURL: normalize(connection.baseURL),
  apiKey: normalize(connection.apiKey),
  model: normalize(connection.model),
});

/** 创建一条新的提供商（未保存） */
export const createProvider = (
  input: Partial<Omit<AIProvider, 'id' | 'createdAt'>> & {
    id?: string;
    createdAt?: number;
  } = {},
  index = 0,
): AIProvider => {
  const baseURL = normalize(input.baseURL);
  const name = normalize(input.name);
  return normalizeProvider(
    {
      ...input,
      // 用户没填名称时按预设名 / 域名自动起名
      name:
        name || suggestProviderName(input.protocol ?? 'openai', baseURL, index),
      id: input.id ?? createProviderId(),
      // 同一毫秒内创建多条时仍保持先后顺序（排序以此为准）
      createdAt: input.createdAt || now() + index,
    },
    index,
  );
};

/**
 * 按边界比对提供商，保证同一个 API 只会迁移出一条。
 * 同一地址 + 协议视为同一个 API（忽略大小写与末尾斜杠）。
 */
const sameEndpoint = (
  a: Pick<AIProvider, 'protocol' | 'baseURL'>,
  b: Pick<AIProvider, 'protocol' | 'baseURL'>,
): boolean => {
  const left = cleanBaseURL(a.baseURL).toLowerCase();
  const right = cleanBaseURL(b.baseURL).toLowerCase();
  // 空地址不能算作「同一个 API」，否则会把无关条目合并掉
  return left !== '' && left === right && a.protocol === b.protocol;
};

/**
 * 旧数据迁移（纯函数）：
 * - `connection`：旧版单连接 linkt_ai_connection
 * - `legacyKeys`：更早版本按供应商存的 Key（linkt_ai_api_key_<provider> → key）
 * - `legacyModels`：更早版本按供应商记住的模型（linkt_ai_model_<provider> → model）
 * - `legacyPreferred`：更早版本上次选中的供应商（linkt_current_ai_provider）
 *
 * 返回「新加入」的提供商以及被选中的那个提供商 id；
 * 已经存在于 `existing` 的 API 不会重复添加（幂等）。
 */
export const migrateLegacyProviders = (
  existing: AIProviderStore,
  legacy: {
    connection?: Partial<AIConnection> | null;
    legacyKeys?: Record<string, string>;
    legacyModels?: Record<string, string>;
    legacyPreferred?: string | null;
  },
): {
  store: AIProviderStore;
  added: AIProvider[];
  defaultId: string | null;
  /** 迁移出来的提供商里，原本处于选中状态的那个 */
  activeId: string | null;
  /** 旧版里当前选中的模型，交给按提供商记忆机制 */
  activeModel: string | null;
} => {
  const added: AIProvider[] = [];
  let activeId: string | null = null;
  let activeModel: string | null = null;

  const providers = existing.providers.map((p) => ({ ...p }));
  const push = (candidate: AIProvider) => {
    // 已经在列表里：不重复添加，但返回已有 id
    const dup = providers.find((p) => sameEndpoint(p, candidate));
    if (dup) return dup;
    providers.push(candidate);
    added.push(candidate);
    return candidate;
  };

  const base = providers.length;

  // ① 旧版单连接：地址 + Key 都有才迁移
  const connection = legacy.connection
    ? normalizeConnection({
        ...EMPTY_CONNECTION,
        ...legacy.connection,
      })
    : null;
  if (connection?.baseURL && connection.apiKey) {
    const provider = push(
      createProvider(
        {
          name: suggestProviderName(
            connection.protocol,
            connection.baseURL,
            base,
          ),
          protocol: connection.protocol,
          baseURL: connection.baseURL,
          apiKey: connection.apiKey,
        },
        base,
      ),
    );
    // 单连接时代只有一个 API，它就是「当前在用的」
    activeId = provider.id;
    activeModel = connection.model || null;
    // 旧配置里的模型名记成「从未拉取」的预设缓存，
    // 这样迁移后即使模型列表还没拉下来，画图也立刻可用
    if (connection.model && provider.models.length === 0) {
      Object.assign(provider, { models: [connection.model] });
    }
  }

  // ② 更早版本：按供应商分别存 Key。按固定顺序迁移，保证结果可预期
  const order = ['deepseek', 'openai', 'anthropic'];
  const legacyKeys = legacy.legacyKeys ?? {};
  const legacyModels = legacy.legacyModels ?? {};
  const available = order.filter((p) => normalize(legacyKeys[p]));
  const migrated = new Map<string, string>();
  for (const providerKey of available) {
    const preset = LEGACY_PRESETS[providerKey];
    if (!preset) continue;
    const provider = push(
      createProvider(
        {
          name: preset.label,
          protocol: preset.protocol,
          baseURL: preset.baseURL,
          apiKey: legacyKeys[providerKey],
          // 旧数据里记住的模型作为「从未拉取」的缓存预设，保证迁移后立刻可用
          models: normalize(legacyModels[providerKey])
            ? [normalize(legacyModels[providerKey])]
            : [],
        },
        providers.length,
      ),
    );
    migrated.set(providerKey, provider.id);
  }

  // 没有单连接数据时，谁算「当前」：优先上次选中的供应商，否则按固定顺序第一个
  if (!activeId) {
    const preferred = normalize(legacy.legacyPreferred);
    const providerKey =
      (preferred && migrated.has(preferred) ? preferred : null) ?? available[0];
    if (providerKey) {
      activeId = migrated.get(providerKey) ?? null;
      activeModel =
        normalize(legacyModels[providerKey]) ||
        LEGACY_PRESETS[providerKey]?.model ||
        null;
    }
  }

  const defaultId = pickDefaultId(providers, activeId ?? existing.defaultId);
  return {
    store: { version: STORE_VERSION, providers, defaultId },
    added,
    defaultId,
    activeId,
    activeModel,
  };
};

/** 旧版本（按供应商存储）迁移用的预设 */
const LEGACY_PRESETS: Record<
  string,
  { label: string; baseURL: string; model: string; protocol: ApiProtocol }
> = {
  deepseek: {
    label: 'DeepSeek',
    protocol: 'openai',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  openai: {
    label: 'OpenAI',
    protocol: 'openai',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  anthropic: {
    label: 'Anthropic',
    protocol: 'anthropic',
    baseURL: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
  },
};

/* ------------------------------------------------------------------ 存储读写 */

/** 读取旧版的单连接数据（不写入任何东西） */
const readLegacyConnection = (): AIConnection | null => {
  const raw = safeGetItem(LEGACY_CONNECTION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AIConnection>;
    return normalizeConnection({ ...EMPTY_CONNECTION, ...parsed });
  } catch {
    // 数据损坏视为没有旧数据
    return null;
  }
};

/** 读取更早版本按供应商存储的 Key / 模型 */
const readLegacyProviderData = () => {
  const legacyKeys: Record<string, string> = {};
  const legacyModels: Record<string, string> = {};
  for (const provider of Object.keys(LEGACY_PRESETS)) {
    const key = safeGetItem(`${LEGACY_PREFIX}${provider}`);
    if (key?.trim()) legacyKeys[provider] = key.trim();
    const model = safeGetItem(`${LEGACY_MODEL_PREFIX}${provider}`);
    if (model?.trim()) legacyModels[provider] = model.trim();
  }
  return {
    legacyKeys,
    legacyModels,
    legacyPreferred: safeGetItem(LEGACY_PROVIDER_KEY),
  };
};

/**
 * 读取提供商集合；必要时自动迁移旧数据。
 * 迁移是幂等的：只有真正产生了新条目才会落盘，
 * 旧数据被清理后也不会再产生新的副本。
 */
export const getProviderStore = (): AIProviderStore => {
  const raw = safeGetItem(STORAGE_KEY);
  if (raw) {
    try {
      return parseProviderStore(JSON.parse(raw));
    } catch {
      // 数据损坏时当作空集合继续走迁移 / 默认值
    }
  }
  const legacy = {
    connection: readLegacyConnection(),
    ...readLegacyProviderData(),
  };
  const result = migrateLegacyProviders(emptyProviderStore(), legacy);
  if (result.added.length > 0) {
    // 先把原本选中的模型记到对应提供商下（复用按提供商记忆机制）
    if (result.activeId && result.activeModel) {
      const provider = result.store.providers.find(
        (p) => p.id === result.activeId,
      );
      if (provider) rememberModel(provider, result.activeModel);
    }
    saveProviderStore(result.store);
    // 旧数据已全部迁移到新结构，清理掉避免以后重复迁移
    clearLegacyData();
  }
  return result.store;
};

export const saveProviderStore = (store: AIProviderStore): void => {
  safeSetItem(
    STORAGE_KEY,
    JSON.stringify({
      version: STORE_VERSION,
      providers: store.providers,
      defaultId: store.defaultId,
    }),
  );
};

/** 键名是否形如 `<前缀><已知供应商>`（用于精确识别旧数据键） */
const isLegacyProviderSuffixed = (key: string, prefix: string): boolean =>
  key.startsWith(prefix) &&
  LEGACY_PRESETS[key.slice(prefix.length)] !== undefined;

/** 清理旧版本存储键（迁移完成后调用；保留模型记忆不动） */
export const clearLegacyData = (): void => {
  const keys = listStorageKeys();
  for (const key of keys) {
    if (
      key === LEGACY_CONNECTION_KEY ||
      key === LEGACY_PROVIDER_KEY ||
      key.startsWith(LEGACY_PREFIX) ||
      // 只认按供应商存的模型键：不能误删 linkt_ai_model_memory（按 API 记忆）
      isLegacyProviderSuffixed(key, LEGACY_MODEL_PREFIX)
    ) {
      safeRemoveItem(key);
    }
  }
};

/** 列出所有提供商（按创建时间排序，保证界面顺序稳定） */
export const listProviders = (): AIProvider[] =>
  // 按创建时间排序，保证界面顺序稳定（不按名称，避免非中文环境下顺序跳动）
  [...getProviderStore().providers].sort((a, b) => a.createdAt - b.createdAt);

export const getProvider = (
  id: string | null | undefined,
): AIProvider | null => {
  if (!id) return null;
  return getProviderStore().providers.find((p) => p.id === id) ?? null;
};

/** 默认提供商：没有显式默认时取第一个 */
export const getDefaultProvider = (): AIProvider | null => {
  const store = getProviderStore();
  return (
    store.providers.find((p) => p.id === store.defaultId) ??
    store.providers[0] ??
    null
  );
};

export const hasProviders = (): boolean =>
  getProviderStore().providers.length > 0;

/**
 * 保存一条提供商（不存在则新增），返回保存后的完整集合。
 * 换地址或协议后旧模型列表不再可信，会被清空。
 */
export const upsertProvider = (
  input: Partial<AIProvider> & { id?: string },
): AIProviderStore => {
  const store = getProviderStore();
  const existingIndex = input.id
    ? store.providers.findIndex((p) => p.id === input.id)
    : -1;
  const existing = existingIndex >= 0 ? store.providers[existingIndex] : null;
  const baseURL = normalize(input.baseURL);
  const endpointChanged =
    !!existing &&
    resolveBaseURL(existing.protocol, existing.baseURL).toLowerCase() !==
      resolveBaseURL(
        parseProtocol(input.protocol ?? existing.protocol),
        baseURL,
      ).toLowerCase();

  const protocol = parseProtocol(input.protocol ?? existing?.protocol);
  const merged = normalizeProvider(
    {
      ...existing,
      ...input,
      protocol,
      baseURL,
      apiKey: normalize(input.apiKey),
      // 用户没改名时按地址推断（见下方）
      name: normalize(input.name) || existing?.name || '',
      ...(endpointChanged
        ? { models: [], modelsFetchedAt: null }
        : {
            models: input.models ?? existing?.models ?? [],
            modelsFetchedAt:
              input.models !== undefined
                ? (input.modelsFetchedAt ?? now())
                : existing?.modelsFetchedAt,
          }),
    },
    store.providers.length,
  );

  // 没有用户命名时按地址推断：DeepSeek → DeepSeek，其他 → 域名
  merged.name =
    normalize(input.name) ||
    (existing?.name
      ? existing.name
      : suggestProviderName(protocol, baseURL, Math.max(existingIndex, 0)));

  const providers =
    existingIndex >= 0
      ? store.providers.map((p, i) => (i === existingIndex ? merged : p))
      : [...store.providers, merged];
  const next: AIProviderStore = {
    version: STORE_VERSION,
    providers,
    // 新加的第一个提供商自动成为默认
    defaultId: pickDefaultId(providers, store.defaultId),
  };
  saveProviderStore(next);
  return next;
};

export const removeProvider = (id: string): AIProviderStore => {
  const store = getProviderStore();
  const providers = store.providers.filter((p) => p.id !== id);
  const next: AIProviderStore = {
    version: STORE_VERSION,
    providers,
    defaultId: pickDefaultId(
      providers,
      store.defaultId === id ? null : store.defaultId,
    ),
  };
  saveProviderStore(next);
  return next;
};

/** 设默认提供商 */
export const setDefaultProvider = (id: string): AIProviderStore => {
  const store = getProviderStore();
  if (!store.providers.some((p) => p.id === id)) return store;
  const next = { ...store, defaultId: id };
  saveProviderStore(next);
  return next;
};

/** 写入模型列表缓存（拉取失败时保留旧缓存，不调用这里即可） */
export const cacheProviderModels = (
  id: string,
  models: string[],
  fetchedAt = now(),
): AIProviderStore => {
  const store = getProviderStore();
  const providers = store.providers.map((p) =>
    p.id === id
      ? normalizeProvider({ ...p, models, modelsFetchedAt: fetchedAt })
      : p,
  );
  const next = { ...store, providers };
  saveProviderStore(next);
  return next;
};

/** 缓存是否过期（没有模型时一律视为过期，需要拉取） */
export const areProviderModelsStale = (
  provider: Pick<AIProvider, 'models' | 'modelsFetchedAt'>,
  at = now(),
): boolean => {
  if (provider.models.length === 0 || provider.modelsFetchedAt === null) {
    return true;
  }
  return at - provider.modelsFetchedAt > MODELS_STALE_MS;
};

/* ------------------------------------------------------------------ 兼容：旧版单连接 API */

/**
 * 兼容旧调用方：把「默认提供商 + 记忆的模型」当作当前连接。
 * 新代码请直接用 getProviderStore / 模型选择函数。
 */
export const connectionFromProvider = (
  provider: AIProvider,
  model = '',
): AIConnection => ({
  protocol: provider.protocol,
  baseURL: provider.baseURL,
  apiKey: provider.apiKey,
  model: normalize(model) || getRememberedModel(provider) || '',
});

/** 读取当前生效的连接（默认提供商） */
export const getConnection = (): AIConnection => {
  const provider = getDefaultProvider();
  if (!provider) return { ...EMPTY_CONNECTION };
  return connectionFromProvider(provider);
};

/**
 * 兼容旧接口：把连接保存为一个提供商（按地址+协议去重），并记为默认。
 * 不再写入 linkt_ai_connection。
 */
export const setConnection = (connection: AIConnection): void => {
  const normalized = normalizeConnection(connection);
  if (!normalized.baseURL) return;
  const store = getProviderStore();
  const existing = store.providers.find((p) => sameEndpoint(p, normalized));
  const next = upsertProvider({
    ...existing,
    name: existing?.name ?? '',
    protocol: normalized.protocol,
    baseURL: normalized.baseURL,
    apiKey: normalized.apiKey || existing?.apiKey || '',
  });
  const saved = next.providers.find((p) => sameEndpoint(p, normalized));
  if (saved) setDefaultProvider(saved.id);
  // 记住这个 API 选过的模型，下次切回来能带出
  if (saved && normalized.model) rememberModel(saved, normalized.model);
};

/* ------------------------------------------------------------------ 按提供商记忆模型 */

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

/**
 * 读取某个 API 上次选过的模型。
 * 传入提供商或旧式连接均可（按地址+协议记忆，改地址后自然失效）。
 */
export const getRememberedModel = (
  connection: Pick<AIConnection, 'protocol' | 'baseURL'> | null | undefined,
): string | null => {
  if (!connection || !normalize(connection.baseURL)) return null;
  return readModelMemory()[memoryKey(connection)] ?? null;
};

/**
 * 记住某个 API 选过的模型。
 * 传入的对象是按值记忆的键（协议 + 地址），不会回写提供商列表。
 */
export const rememberModel = (
  connection: Pick<AIConnection, 'protocol' | 'baseURL'>,
  model: string,
): void => {
  const trimmed = normalize(model);
  if (!normalize(connection.baseURL) || !trimmed) return;
  const memory = readModelMemory();
  memory[memoryKey(connection)] = trimmed;
  safeSetItem(MODEL_MEMORY_KEY, JSON.stringify(memory));
};

/* ------------------------------------------------------------------ 画图时选模型 */

/** 一个可选模型：提供商 + 模型名 */
export interface AIModelOption {
  /** 下拉里唯一的值，形如 `providerId::model` */
  value: string;
  providerId: string;
  providerName: string;
  /** 模型名（如 deepseek-chat） */
  model: string;
  /** 分组标题，例如 `DeepSeek` */
  group: string;
  /**
   * 是否来自兜底（该提供商还没有模型列表，用记忆模型 / 预设推荐顶上）。
   * 用户从列表里点选的模型永远不带这个标记。
   */
  fallback?: boolean;
}

/** 模型下拉的选项值 */
export const modelOptionValue = (providerId: string, model: string): string =>
  `${providerId}::${model}`;

/**
 * 把提供商列表展开成分组的模型选项（纯函数）。
 * - 每个提供商有模型列表时列出全部模型
 * - 没有列表时，用记忆的模型或预设推荐模型兜底，保证迁移后立刻可用
 * - 没有 Key 的提供商不参与（调用必然失败）
 */
export const buildModelGroups = (
  providers: AIProvider[],
  /** 按提供商读取上次选过的模型（默认使用本模块的记忆，测试可注入） */
  getRemembered: (
    provider: Pick<AIConnection, 'protocol' | 'baseURL'>,
  ) => string | null = getRememberedModel,
): { group: string; options: AIModelOption[] }[] => {
  const groups: { group: string; options: AIModelOption[] }[] = [];
  for (const provider of providers) {
    if (!provider.apiKey || !provider.baseURL) continue;
    const remembered = getRemembered(provider);
    const preset = matchPreset(provider.baseURL, provider.protocol);
    // 有列表就用列表；没有（例如还没拉取过）用记忆模型 / 预设推荐兜底
    const hasModels = provider.models.length > 0;
    const models = hasModels
      ? provider.models
      : [remembered ?? '', preset?.model ?? ''].filter((m) => m.length > 0);
    if (models.length === 0) continue;
    groups.push({
      group: provider.name,
      options: models.map((model) => ({
        value: modelOptionValue(provider.id, model),
        providerId: provider.id,
        providerName: provider.name,
        model,
        group: provider.name,
        fallback: !hasModels,
      })),
    });
  }
  return groups;
};

/** 在所有提供商中查找某个模型选项值 */
export const findModelOption = (
  value: string,
  groups: { group: string; options: AIModelOption[] }[],
): AIModelOption | null => {
  for (const group of groups) {
    const hit = group.options.find((option) => option.value === value);
    if (hit) return hit;
  }
  return null;
};

const SELECTION_KEY = 'linkt_ai_current_model';

/** 读取上次画图用的模型选择（提供商 + 模型） */
export const getSavedSelection = (): AIModelSelection | null => {
  const raw = safeGetItem(SELECTION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AIModelSelection>;
    const providerId = normalize(parsed.providerId);
    const model = normalize(parsed.model);
    return providerId && model ? { providerId, model } : null;
  } catch {
    return null;
  }
};

/** 记住画图用的模型选择（按提供商分别记忆） */
export const saveSelection = (selection: AIModelSelection): void => {
  const provider = getProvider(selection.providerId);
  if (!provider || !normalize(selection.model)) return;
  rememberModel(provider, selection.model);
  safeSetItem(
    SELECTION_KEY,
    JSON.stringify({
      providerId: provider.id,
      model: normalize(selection.model),
    }),
  );
};

export const clearSelection = (): void => {
  safeRemoveItem(SELECTION_KEY);
};

/**
 * 解析出当前应使用的模型：先前选择 → 默认提供商 → 第一个提供商，
 * 模型名优先取上次记忆，其次列表第一个，最后预设推荐。没有任何可用提供商时返回 null。
 */
export const resolveActiveSelection = (
  providers: AIProvider[] = listProviders(),
  saved: AIModelSelection | null = getSavedSelection(),
): AIModelSelection | null => {
  const usable = providers.filter((p) => p.apiKey && p.baseURL);
  if (usable.length === 0) return null;
  const groups = buildModelGroups(usable, getRememberedModel);
  const allOptions = groups.flatMap((group) => group.options);
  // 上次的选择：providers 由调用方给出时，先查这些提供商本身，再查全局记忆
  const savedOption =
    saved && usable.some((p) => p.id === saved.providerId)
      ? (findModelOption(
          modelOptionValue(saved.providerId, saved.model),
          groups,
        ) ?? { providerId: saved.providerId, model: saved.model })
      : null;
  const defaultId = getDefaultProvider()?.id ?? null;
  const fallbackOption =
    allOptions.find((option) => option.providerId === defaultId) ??
    allOptions[0] ??
    null;
  const chosen =
    // 同一 API 被删掉重建时，记忆仍按地址+协议命中（体现在 buildModelGroups 里）
    savedOption ?? fallbackOption;
  if (chosen) return { providerId: chosen.providerId, model: chosen.model };
  return null;
};

/* ------------------------------------------------------------------ 模型实例 / 测试 */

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
    return createAnthropic({
      apiKey,
      baseURL,
      headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
    })(model);
  }

  if (isDeepSeekHost(baseURL)) {
    return createDeepSeek({ apiKey, baseURL })(model);
  }

  // 其余一律按 OpenAI 兼容协议处理（OpenRouter、SiliconFlow、本地 Ollama、vLLM 等）
  return createOpenAICompatible({
    name: 'linkt-openai-compatible',
    includeUsage: true,
    baseURL,
    apiKey,
  })(model);
};

/** 按「提供商 + 模型」创建模型实例；配置不完整时返回 null */
export const createModelForSelection = (
  providerId: string,
  model: string,
): LanguageModel | null => {
  const provider = getProvider(providerId);
  if (!provider) return null;
  return createModelFromConnection(connectionFromProvider(provider, model));
};

/** 当前选中的模型实例；未配置时返回 null */
export const getCurrentModel = (): LanguageModel | null => {
  const selection = resolveActiveSelection();
  if (!selection) return null;
  return createModelForSelection(selection.providerId, selection.model);
};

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
  if (status === 404 || /not.?found|model.?(not|does).?exist/.test(lower)) {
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

  // Anthropic 的 SDK 会请求 /v1/messages，baseURL 去掉了 /v1；OpenAI 兼容则保留用户路径（支持 /v4 等非 /v1 端点）
  const root = resolveBaseURL(connection.protocol, connection.baseURL);
  const url =
    connection.protocol === 'anthropic'
      ? `${root.replace(/\/v1$/, '')}/v1/models`
      : `${root.replace(/\/+$/, '')}/models`;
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

/**
 * 拉取并缓存某个提供商的模型列表。
 * 失败时静默降级到已有缓存（不写存储），只在完全没有数据时才需要提示；
 * 这里统一返回结果，界面按需决定是否展示。
 */
export const refreshProviderModels = async (
  providerId: string,
): Promise<{
  ok: boolean;
  models: string[];
  message?: string;
}> => {
  const provider = getProvider(providerId);
  if (!provider) {
    return { ok: false, models: [], message: '提供商不存在' };
  }
  const result = await listModels(provider);
  if (result.ok) {
    cacheProviderModels(provider.id, result.models);
    return { ok: true, models: result.models };
  }
  return {
    ok: false,
    models: provider.models,
    message: result.message,
  };
};

/**
 * 对一批「已配置但缓存过期」的提供商后台刷新模型列表。
 * 不抛错：单个失败只表示该提供商降级到缓存。
 */
export const refreshStaleProviders = async (
  providers: AIProvider[] = listProviders(),
): Promise<AIProvider[]> => {
  const stale = providers.filter(
    (p) => p.apiKey && p.baseURL && areProviderModelsStale(p),
  );
  await Promise.all(stale.map((p) => refreshProviderModels(p.id)));
  return listProviders();
};

const AUTO_ADJUST_ROUNDS_KEY = 'linkt_ai_auto_adjust_rounds';
export const DEFAULT_AUTO_ADJUST_ROUNDS = 0;
export const MAX_AUTO_ADJUST_ROUNDS = 5;
export const AUTO_ADJUST_ROUND_OPTIONS = [0, 1, 2, 3, 5] as const;

export const normalizeAutoAdjustRounds = (value: unknown): number => {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_AUTO_ADJUST_ROUNDS;
  return Math.min(MAX_AUTO_ADJUST_ROUNDS, Math.max(0, Math.round(num)));
};

export const getAutoAdjustRounds = (): number => {
  const raw = safeGetItem(AUTO_ADJUST_ROUNDS_KEY);
  if (raw === null) return DEFAULT_AUTO_ADJUST_ROUNDS;
  return normalizeAutoAdjustRounds(Number(raw));
};

/** 保存 AI 画完后的最大自动微调次数 */
export const setAutoAdjustRounds = (rounds: number): number => {
  const normalized = normalizeAutoAdjustRounds(rounds);
  safeSetItem(AUTO_ADJUST_ROUNDS_KEY, String(normalized));
  return normalized;
};
