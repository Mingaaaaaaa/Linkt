// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AIProvider,
  areProviderModelsStale,
  buildModelGroups,
  cacheProviderModels,
  createProvider,
  findModelOption,
  getDefaultProvider,
  getProviderStore,
  getRememberedModel,
  getSavedSelection,
  listProviders,
  MODELS_STALE_MS,
  migrateLegacyProviders,
  modelOptionValue,
  normalizeProvider,
  parseProviderStore,
  refreshProviderModels,
  refreshStaleProviders,
  rememberModel,
  removeProvider,
  resolveActiveSelection,
  saveSelection,
  setConnection,
  setDefaultProvider,
  upsertProvider,
} from '../src/canvas/components/ai/config';

/**
 * 多 API 提供商：存储、迁移、模型分组与按提供商记忆。
 * 纯 node 环境，用内存版 localStorage 模拟浏览器。
 */

const makeStorage = () => {
  const store = new Map<string, string>();
  return {
    store,
    api: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      clear: () => store.clear(),
      get length() {
        return store.size;
      },
    } as Storage,
  };
};

let storage: ReturnType<typeof makeStorage>;

beforeEach(() => {
  storage = makeStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage.api,
    configurable: true,
    writable: true,
  });
});

const legacyConnection = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    protocol: 'openai',
    baseURL: 'https://api.deepseek.com/v1',
    apiKey: 'sk-old-deepseek',
    model: 'deepseek-reasoner',
    ...over,
  });

describe('多提供商存储', () => {
  it('没有数据时是空集合', () => {
    const store = getProviderStore();
    expect(store.providers).toEqual([]);
    expect(store.defaultId).toBeNull();
    expect(getDefaultProvider()).toBeNull();
  });

  it('新增、编辑、删除并持久化到 linkt_ai_providers', () => {
    const first = upsertProvider({
      name: 'DeepSeek',
      protocol: 'openai',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-1',
    });
    expect(first.providers).toHaveLength(1);
    // 第一个自动成为默认
    expect(first.defaultId).toBe(first.providers[0].id);

    const id = first.providers[0].id;
    const second = upsertProvider({
      name: 'OpenRouter',
      protocol: 'openai',
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-2',
    });
    expect(second.providers).toHaveLength(2);
    // 再添加不抢默认
    expect(second.defaultId).toBe(id);

    // 编辑不会新增条目
    const edited = upsertProvider({
      ...second.providers[1],
      name: 'OR',
      apiKey: 'sk-or-3',
    });
    expect(edited.providers).toHaveLength(2);
    expect(edited.providers[1].name).toBe('OR');
    expect(edited.providers[1].apiKey).toBe('sk-or-3');

    // 真正写进了 localStorage，读出来一致
    const raw = JSON.parse(storage.store.get('linkt_ai_providers') ?? 'null');
    expect(raw.version).toBe(1);
    expect(raw.providers.map((p: AIProvider) => p.name)).toEqual([
      'DeepSeek',
      'OR',
    ]);
    expect(storage.store.has('linkt_ai_connection')).toBe(false);

    const afterDelete = removeProvider(id);
    expect(afterDelete.providers.map((p) => p.name)).toEqual(['OR']);
    // 删除默认项后，剩下的自动接任默认
    expect(afterDelete.defaultId).toBe(edited.providers[1].id);
  });

  it('设默认；缓存模型列表并记录拉取时间', () => {
    const a = upsertProvider({
      name: 'A',
      baseURL: 'https://a.example/v1',
      apiKey: 'k',
    });
    const b = upsertProvider({
      name: 'B',
      baseURL: 'https://b.example/v1',
      apiKey: 'k',
    });
    expect(getDefaultProvider()?.id).toBe(a.providers[0].id);

    setDefaultProvider(b.providers[1].id);
    expect(getDefaultProvider()?.name).toBe('B');

    const cached = cacheProviderModels(b.providers[1].id, ['m2', 'm1'], 1000);
    const provider = cached.providers.find((p) => p.name === 'B');
    expect(provider?.models).toEqual(['m2', 'm1']);
    expect(provider?.modelsFetchedAt).toBe(1000);
  });

  it('修改地址会清空旧的模型列表缓存', () => {
    const base = upsertProvider({
      name: 'X',
      baseURL: 'https://x.example/v1',
      apiKey: 'k',
    });
    const id = base.providers[0].id;
    cacheProviderModels(id, ['old-model'], 500);
    const changed = upsertProvider({
      ...base.providers[0],
      baseURL: 'https://y.example/v1',
    });
    expect(changed.providers[0].models).toEqual([]);
    expect(changed.providers[0].modelsFetchedAt).toBeNull();
  });

  it('存储数据损坏时回退为空集合而不是崩溃', () => {
    storage.store.set('linkt_ai_providers', '{not json');
    expect(getProviderStore().providers).toEqual([]);
    // 非法字段被规整
    const parsed = parseProviderStore({
      providers: [
        {
          id: 'a',
          name: '  ',
          protocol: 'weird',
          baseURL: '  x ',
          apiKey: 3,
          models: [' m ', 'm', ''],
        },
      ],
      defaultId: 'missing',
    });
    expect(parsed.providers).toHaveLength(1);
    expect(parsed.providers[0]).toMatchObject({
      id: 'a',
      name: '',
      protocol: 'openai',
      apiKey: '',
      models: ['m'],
    });
    // 默认项不存在时回退到第一个
    expect(parsed.defaultId).toBe('a');
  });

  it('未填写名称时按地址自动起名', () => {
    expect(
      createProvider({ baseURL: 'https://api.deepseek.com/v1' }).name,
    ).toBe('DeepSeek');
    expect(
      createProvider({ baseURL: 'https://llm.corp.example/v1' }).name,
    ).toBe('llm.corp.example');
    expect(createProvider({}).name).toBe('API 1');
  });

  it('模型缓存是否过期', () => {
    const now = 10 * MODELS_STALE_MS;
    expect(
      areProviderModelsStale({ models: [], modelsFetchedAt: null }, now),
    ).toBe(true);
    expect(
      areProviderModelsStale(
        { models: ['a'], modelsFetchedAt: now - 1000 },
        now,
      ),
    ).toBe(false);
    expect(
      areProviderModelsStale(
        { models: ['a'], modelsFetchedAt: now - MODELS_STALE_MS - 1 },
        now,
      ),
    ).toBe(true);
  });
});

describe('旧数据迁移', () => {
  it('单一连接 → 一个提供商（保留 Key 与模型）', () => {
    storage.store.set('linkt_ai_connection', legacyConnection());

    const providers = listProviders();
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({
      name: 'DeepSeek',
      protocol: 'openai',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-old-deepseek',
    });
    // 旧模型名作为缓存保留，迁移后立刻可以画图
    expect(providers[0].models).toEqual(['deepseek-reasoner']);
    expect(providers[0].modelsFetchedAt).toBeNull();
    expect(getDefaultProvider()?.id).toBe(providers[0].id);
    // 旧配置里的模型被记到该提供商下
    expect(getRememberedModel(providers[0])).toBe('deepseek-reasoner');
    expect(resolveActiveSelection()).toEqual({
      providerId: providers[0].id,
      model: 'deepseek-reasoner',
    });
    // 旧键已清理，新结构已落盘
    expect(storage.store.has('linkt_ai_connection')).toBe(false);
    expect(storage.store.has('linkt_ai_providers')).toBe(true);
  });

  it('更早的按供应商 Key → 每个供应商一个提供商，并选中上次用的那个', () => {
    storage.store.set('linkt_ai_api_key_deepseek', 'sk-ds');
    storage.store.set('linkt_ai_api_key_openai', 'sk-oa');
    storage.store.set('linkt_ai_api_key_anthropic', 'sk-an');
    storage.store.set('linkt_ai_api_key_unknown', 'sk-nope');
    storage.store.set('linkt_ai_model_openai', 'gpt-4.1');
    storage.store.set('linkt_current_ai_provider', 'openai');

    const providers = listProviders();
    expect(providers.map((p) => p.name)).toEqual([
      'DeepSeek',
      'OpenAI',
      'Anthropic',
    ]);
    expect(providers.map((p) => p.apiKey)).toEqual(['sk-ds', 'sk-oa', 'sk-an']);
    expect(providers[1].protocol).toBe('openai');
    expect(providers[2].protocol).toBe('anthropic');
    expect(providers[1].models).toEqual(['gpt-4.1']);

    // 上次选的是 OpenAI：它成为默认，模型也带出来
    expect(getDefaultProvider()?.name).toBe('OpenAI');
    expect(resolveActiveSelection()).toEqual({
      providerId: providers[1].id,
      model: 'gpt-4.1',
    });
    // 所有旧 Key 都被清理
    expect(
      [...storage.store.keys()].filter((k) =>
        k.startsWith('linkt_ai_api_key_'),
      ),
    ).toEqual([]);
  });

  it('旧 Key 与单一连接同时存在时合并：同一接口不重复', () => {
    storage.store.set('linkt_ai_api_key_deepseek', 'sk-ds');
    storage.store.set('linkt_ai_connection', legacyConnection());

    const providers = listProviders();
    expect(providers).toHaveLength(1);
    // 单一连接更优先（更新的数据）
    expect(providers[0].apiKey).toBe('sk-old-deepseek');
    expect(resolveActiveSelection()?.model).toBe('deepseek-reasoner');
  });

  it('单一连接里的地址与旧 Key 不同时，两者都保留', () => {
    storage.store.set('linkt_ai_api_key_deepseek', 'sk-ds');
    storage.store.set(
      'linkt_ai_connection',
      legacyConnection({
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or',
      }),
    );

    const providers = listProviders();
    expect(providers.map((p) => p.baseURL)).toEqual([
      'https://openrouter.ai/api/v1',
      'https://api.deepseek.com/v1',
    ]);
    // 默认是单连接（当前在用的那个）
    expect(getDefaultProvider()?.baseURL).toBe('https://openrouter.ai/api/v1');
  });

  it('不完整的旧数据被忽略', () => {
    storage.store.set(
      'linkt_ai_connection',
      legacyConnection({ apiKey: '   ' }),
    );
    expect(listProviders()).toEqual([]);
    // 畸形 JSON 也不会崩
    storage.store.set('linkt_ai_connection', '{oops');
    expect(getProviderStore().providers).toEqual([]);
  });

  it('迁移是幂等的：重复读取不会产生重复条目', () => {
    storage.store.set('linkt_ai_api_key_deepseek', 'sk-ds');
    storage.store.set('linkt_ai_api_key_openai', 'sk-oa');

    const first = listProviders();
    const second = listProviders();
    const third = getProviderStore();
    expect(second).toHaveLength(2);
    expect(third.providers).toHaveLength(2);
    expect(second.map((p) => p.id)).toEqual(first.map((p) => p.id));

    // 即便旧键被手工放回来，也不会再迁移出副本
    storage.store.set('linkt_ai_api_key_deepseek', 'sk-ds');
    storage.store.set('linkt_ai_connection', legacyConnection());
    expect(listProviders()).toHaveLength(2);
  });

  it('纯迁移函数：已有同一接口时不重复添加，并返回新增项', () => {
    const existing = {
      version: 1,
      defaultId: null,
      providers: [
        normalizeProvider({
          id: 'keep',
          name: '我的 DeepSeek',
          baseURL: 'https://api.deepseek.com/v1/',
          apiKey: 'sk-self',
          createdAt: 1,
        }),
      ],
    };
    const result = migrateLegacyProviders(existing, {
      connection: {
        protocol: 'openai',
        baseURL: 'https://API.deepseek.com/v1',
        apiKey: 'sk-old',
        model: 'deepseek-chat',
      },
      legacyKeys: { deepseek: 'sk-ds', openai: 'sk-oa' },
    });
    // 单连接与旧 deepseek Key 都指向已有那条；只新增 OpenAI
    expect(result.added.map((p) => p.name)).toEqual(['OpenAI']);
    expect(result.store.providers).toHaveLength(2);
    // 不覆盖用户改过的名字与 Key
    expect(result.store.providers[0].name).toBe('我的 DeepSeek');
    expect(result.store.providers[0].apiKey).toBe('sk-self');
    // 空集合 + 空旧数据：什么都不变
    const noop = migrateLegacyProviders(result.store, {});
    expect(noop.added).toEqual([]);
    expect(noop.store.providers).toHaveLength(2);
  });
});

describe('画图时的模型分组', () => {
  const provider = (over: Partial<AIProvider>): AIProvider =>
    normalizeProvider({
      id: 'p',
      name: 'DeepSeek',
      protocol: 'openai',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'k',
      createdAt: 1,
      models: [],
      ...over,
    });

  it('按提供商分组，选项值唯一可解析', () => {
    const a = provider({
      id: 'a',
      name: 'DeepSeek',
      models: ['deepseek-chat', 'deepseek-reasoner'],
    });
    const b = provider({
      id: 'b',
      name: 'OpenRouter',
      baseURL: 'https://openrouter.ai/api/v1',
      models: ['deepseek/deepseek-chat'],
    });
    const groups = buildModelGroups([a, b]);

    expect(groups.map((g) => g.group)).toEqual(['DeepSeek', 'OpenRouter']);
    expect(groups[0].options.map((o) => o.model)).toEqual([
      'deepseek-chat',
      'deepseek-reasoner',
    ]);
    // 不同提供商下同名模型也不会撞值
    const all = groups.flatMap((g) => g.options);
    expect(new Set(all.map((o) => o.value)).size).toBe(3);
    expect(all[0]).toMatchObject({
      value: modelOptionValue('a', 'deepseek-chat'),
      providerId: 'a',
      providerName: 'DeepSeek',
      group: 'DeepSeek',
    });
    expect(findModelOption(all[2].value, groups)?.model).toBe(
      'deepseek/deepseek-chat',
    );
    expect(findModelOption('nope::x', groups)).toBeNull();
  });

  it('没有列表时用记忆模型 / 预设兜底；没有 Key 的提供商不出现', () => {
    const fresh = provider({ id: 'f', name: 'DeepSeek', models: [] });
    const bare = provider({
      id: 'b',
      name: 'Company',
      baseURL: 'https://llm.example/v1',
    });
    const noKey = provider({ id: 'n', apiKey: '', models: ['x'] });

    const groups = buildModelGroups([fresh, bare, noKey], (p) =>
      p.baseURL.includes('llm.example') ? 'my-model' : null,
    );
    expect(groups.map((g) => g.group)).toEqual(['DeepSeek', 'Company']);
    expect(groups[0].options[0]).toMatchObject({
      model: 'deepseek-chat',
      fallback: true,
    });
    expect(groups[1].options[0].model).toBe('my-model');
  });
});

describe('按提供商记忆模型与当前选择', () => {
  it('每个提供商分别记住自己的模型', () => {
    const a = upsertProvider({
      name: 'A',
      baseURL: 'https://a.example/v1',
      apiKey: 'k',
    });
    const b = upsertProvider({
      name: 'B',
      baseURL: 'https://b.example/v1',
      apiKey: 'k',
    });
    const [pa, pb] = [a.providers[0], b.providers[1]];

    saveSelection({ providerId: pa.id, model: 'model-a' });
    saveSelection({ providerId: pb.id, model: 'model-b' });

    expect(getRememberedModel(pa)).toBe('model-a');
    expect(getRememberedModel(pb)).toBe('model-b');
    // 尾部斜杠视为同一个 API
    expect(getRememberedModel({ ...pa, baseURL: `${pa.baseURL}/` })).toBe(
      'model-a',
    );
    // 不同协议不共享记忆
    expect(getRememberedModel({ ...pa, protocol: 'anthropic' })).toBeNull();
    expect(getSavedSelection()).toEqual({
      providerId: pb.id,
      model: 'model-b',
    });

    // 当前选择还是上次那个提供商
    expect(resolveActiveSelection()).toEqual({
      providerId: pb.id,
      model: 'model-b',
    });

    // 删掉 B 之后回退到 A 的记忆模型
    removeProvider(pb.id);
    expect(resolveActiveSelection()).toEqual({
      providerId: pa.id,
      model: 'model-a',
    });
  });

  it('选择时按地址记忆，提供商被删掉重建也能带出模型', () => {
    rememberModel(
      { protocol: 'openai', baseURL: 'https://x.example/v1' },
      'x-model',
    );
    const store = upsertProvider({
      name: 'X',
      baseURL: 'https://x.example/v1/',
      apiKey: 'k',
    });
    expect(resolveActiveSelection()).toEqual({
      providerId: store.providers[0].id,
      model: 'x-model',
    });
  });

  it('没有任何可用提供商时没有选择', () => {
    expect(resolveActiveSelection()).toBeNull();
    upsertProvider({
      name: 'NoKey',
      baseURL: 'https://n.example/v1',
      apiKey: '',
    });
    expect(resolveActiveSelection()).toBeNull();
  });

  it('旧接口 setConnection 仍然可用：保存为提供商并记住模型', () => {
    setConnection({
      protocol: 'openai',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'k1',
      model: 'deepseek-chat',
    });
    setConnection({
      protocol: 'openai',
      baseURL: 'https://api.openrouter.ai/v1',
      apiKey: 'k2',
      model: 'openai/gpt-4o-mini',
    });
    // 同一接口第二次保存不重复添加
    setConnection({
      protocol: 'openai',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'k1',
      model: 'deepseek-reasoner',
    });

    const providers = listProviders();
    expect(providers).toHaveLength(2);
    expect(getRememberedModel(providers[0])).toBe('deepseek-reasoner');
    expect(getRememberedModel(providers[1])).toBe('openai/gpt-4o-mini');
  });
});

describe('自动拉取与静默降级', () => {
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
    }) as unknown as typeof Response;

  it('成功时缓存模型列表与时间', async () => {
    const store = upsertProvider({
      name: 'A',
      baseURL: 'https://a.example/v1',
      apiKey: 'k',
    });
    const id = store.providers[0].id;
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: [{ id: 'b-model' }, { id: 'a-model' }, { id: 'a-model' }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels(id);
    expect(result.ok).toBe(true);
    expect(result.models).toEqual(['a-model', 'b-model']);
    const cached = listProviders()[0];
    expect(cached.models).toEqual(['a-model', 'b-model']);
    expect(cached.modelsFetchedAt).toBeTypeOf('number');
    vi.unstubAllGlobals();
  });

  it('失败时保留旧缓存，不覆盖', async () => {
    const store = upsertProvider({
      name: 'A',
      baseURL: 'https://a.example/v1',
      apiKey: 'k',
    });
    const id = store.providers[0].id;
    cacheProviderModels(id, ['cached-model'], 1);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'nope' }, 500)),
    );

    const result = await refreshProviderModels(id);
    expect(result.ok).toBe(false);
    expect(result.models).toEqual(['cached-model']);
    const provider = listProviders()[0];
    expect(provider.models).toEqual(['cached-model']);
    // 失败不刷新时间戳，下次仍会重试
    expect(provider.modelsFetchedAt).toBe(1);
    vi.unstubAllGlobals();
  });

  it('只刷新过期的提供商；全部失败也不抛错', async () => {
    const a = upsertProvider({
      name: 'A',
      baseURL: 'https://a.example/v1',
      apiKey: 'k',
    });
    upsertProvider({ name: 'B', baseURL: 'https://b.example/v1', apiKey: 'k' });
    // A 有新鲜缓存，B 没有
    cacheProviderModels(a.providers[0].id, ['fresh'], Date.now());
    const fetchMock = vi.fn(async () => {
      throw new Error('network down');
    });
    vi.stubGlobal('fetch', fetchMock);

    const refreshed = await refreshStaleProviders();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshed.find((p) => p.name === 'A')?.models).toEqual(['fresh']);
    expect(refreshed.find((p) => p.name === 'B')?.models).toEqual([]);
    vi.unstubAllGlobals();
  });
});
