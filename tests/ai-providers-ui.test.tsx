// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type Sidebar from '../src/canvas/components/ai/chat/ChatSidebar';
import type * as ConfigModule from '../src/canvas/components/ai/config';
import type { FramePlaybackController } from '../src/canvas/components/ai/frame';
import type { ModelSettings as ModelSettingsComponent } from '../src/canvas/components/ai/ModelSettings';

/**
 * 多 API 提供商的界面约定：
 * - 设置里管理提供商列表，不选模型；填好 Key 后自动拉取并显示模型数量
 * - AI 侧栏的模型下拉按提供商分组，可搜索，找不到时可手动填写
 */

const flush = async (ms = 20) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status }) as unknown as typeof Response;

/**
 * 每个用例都用全新的模块实例：
 * 被测界面必须直接导入 @testing-library/react 的 act（与渲染同一个 React 实例），
 * 否则 React 会认为它们不在同一次渲染里，异步状态更新不会体现在 DOM 上。
 */
let ChatSidebar: typeof Sidebar;
let ModelSettings: typeof ModelSettingsComponent;
let config: typeof ConfigModule;

const freshModules = async () => {
  vi.resetModules();
  ({ default: ChatSidebar } = await import(
    '../src/canvas/components/ai/chat/ChatSidebar'
  ));
  ({ ModelSettings } = await import(
    '../src/canvas/components/ai/ModelSettings'
  ));
  config = await import('../src/canvas/components/ai/config');
};

let container: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;

const render = async (element: React.ReactElement) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
    await new Promise((r) => setTimeout(r, 10));
  });
  return container;
};

/** 找到按钮里的某一行提供商条目 */
const providerItem = (el: HTMLElement, name: string) =>
  Array.from(el.querySelectorAll<HTMLElement>('.lk-provider-item')).find(
    (item) =>
      item.querySelector('.lk-provider-name')?.textContent?.includes(name),
  ) ?? null;

const clickText = async (scope: ParentNode, text: string) => {
  const button = Array.from(scope.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  );
  if (!button) throw new Error(`找不到按钮：${text}`);
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
  });
};

const typeInto = async (input: HTMLInputElement, value: string) => {
  // React 受控输入：走原生 setter 再派发 input 事件
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
  });
};

beforeAll(() => {
  // jsdom 没有 scrollIntoView，下拉的自动滚动会直接抛错
  Element.prototype.scrollIntoView = () => undefined;
});

beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  await freshModules();
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
});

describe('设置：API 提供商列表', () => {
  it('空列表时给出引导，添加后显示数量并自动拉取模型', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const el = await render(<ModelSettings open onClose={() => undefined} />);
    expect(el.textContent).toContain('还没有配置 API 提供商');

    // 选择 DeepSeek 预设后填写 Key
    const presetTrigger = el.querySelector<HTMLButtonElement>(
      '[aria-label="选择服务商"]',
    );
    expect(presetTrigger).not.toBeNull();
    await act(async () => {
      presetTrigger?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const deepseekOption = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.lk-select2-option'),
    ).find((b) => b.textContent?.includes('DeepSeek'));
    expect(deepseekOption).not.toBeUndefined();
    await act(async () => {
      deepseekOption?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(el.textContent).not.toContain('画完后自动微调');
    const inputs = Array.from(el.querySelectorAll<HTMLInputElement>('input'));
    const urlInput = inputs.find((i) => i.type === 'url') as HTMLInputElement;
    const keyInput = inputs.find(
      (i) => i.type === 'password',
    ) as HTMLInputElement;
    expect(urlInput.value).toBe('https://api.deepseek.com/v1');
    await typeInto(keyInput, 'sk-test');

    // 不点任何刷新按钮：填好就自动拉取，并展示数量
    await flush(800);
    expect(fetchMock).toHaveBeenCalled();
    expect(el.textContent).toContain('共 2 个模型可用');

    const test = vi
      .spyOn(config, 'testConnection')
      .mockResolvedValue({ ok: true });
    await clickText(el, '测试连接');
    expect(test).toHaveBeenCalledOnce();
    expect(el.querySelector('.lk-provider-form')?.textContent).toContain(
      '连接成功',
    );
    test.mockRestore();

    await clickText(el, '添加提供商');
    const item = providerItem(el, 'DeepSeek');
    expect(item).not.toBeNull();
    expect(item?.textContent).toContain('2 个模型');
    expect(item?.textContent).toContain('默认');
    // Key 只显示掩码（短 Key 完全隐藏，原文不得出现）
    expect(item?.querySelector('.lk-provider-key')?.textContent).toContain(
      '••••',
    );
    expect(item?.textContent).not.toContain('sk-test');
    expect(localStorage.getItem('linkt_ai_providers')).toContain(
      'deepseek-chat',
    );
  });

  it('打开设置时对已配置的提供商自动拉取（失败的保留缓存并提示）', async () => {
    const store = config.upsertProvider({
      name: 'DeepSeek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-a',
    });
    config.cacheProviderModels(store.providers[0].id, ['cached-1'], Date.now());
    const other = config.upsertProvider({
      name: 'OpenRouter',
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-b',
    });
    expect(other.providers).toHaveLength(2);

    const fetchMock = vi.fn(async () =>
      jsonResponse({ data: [{ id: 'fresh-1' }, { id: 'fresh-2' }] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const el = await render(<ModelSettings open onClose={() => undefined} />);
    await flush(60);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(providerItem(el, 'DeepSeek')?.textContent).toContain('2 个模型');
    expect(providerItem(el, 'OpenRouter')?.textContent).toContain('2 个模型');

    // 默认标记只在当前默认项上（名称里不含「默认」，避免误判）
    const isDefault = (name: string) =>
      Boolean(providerItem(el, name)?.querySelector('.lk-provider-badge'));
    expect(isDefault('DeepSeek')).toBe(true);
    expect(isDefault('OpenRouter')).toBe(false);

    await clickText(providerItem(el, 'OpenRouter') as HTMLElement, '设为默认');
    expect(isDefault('DeepSeek')).toBe(false);
    expect(isDefault('OpenRouter')).toBe(true);
    expect(config.getDefaultProvider()?.name).toBe('OpenRouter');
  });

  it('请求失败时静默降级到缓存', async () => {
    const store = config.upsertProvider({
      name: 'DeepSeek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-a',
    });
    config.cacheProviderModels(
      store.providers[0].id,
      ['cached-1', 'cached-2'],
      1,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'boom' }, 500)),
    );

    const el = await render(<ModelSettings open onClose={() => undefined} />);
    await flush(60);
    const text = providerItem(el, 'DeepSeek')?.textContent ?? '';
    // 仍显示缓存的数量，并注明刷新失败
    expect(text).toContain('2 个模型');
    expect(text).toContain('刷新失败');
    // 缓存没被覆盖
    expect(config.listProviders()[0].models).toEqual(['cached-1', 'cached-2']);
  });
});

describe('AI 侧栏：按提供商分组的模型下拉', () => {
  const sidebar = (onSettings = vi.fn(), onVoiceSettings = vi.fn()) =>
    render(
      <ChatSidebar
        boardId="test"
        open
        configuring={false}
        playback={{ state: { status: 'idle' } } as FramePlaybackController}
        onSettings={onSettings}
        onVoiceSettings={onVoiceSettings}
        onClose={vi.fn()}
        onResize={vi.fn()}
      />,
    );

  it('未配置时引导去设置', async () => {
    const onOpen = vi.fn();
    const el = await sidebar(onOpen);
    await clickText(el, '配置模型');
    expect(onOpen).toHaveBeenCalled();
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[aria-label="对话设置"]')?.click(),
    );
    const settings = el.querySelector('.lk-chat-options');
    expect(settings?.textContent).toContain('自动微调上限');
    expect(settings?.querySelectorAll('button')).toHaveLength(1);
  });

  it('本地语音未下载模型时，点击麦克风直接打开语音设置', async () => {
    const voice = await import('../src/voice');
    voice.updateVoiceConfig({
      engineId: 'local',
      local: { ...voice.DEFAULT_VOICE_CONFIG.local, modelReady: false },
    });
    const onVoiceSettings = vi.fn();
    const el = await sidebar(vi.fn(), onVoiceSettings);

    const mic = el.querySelector<HTMLButtonElement>(
      '[aria-label="语音输入"], [aria-label^="语音输入（"]',
    );
    if (!mic) throw new Error('找不到语音输入按钮');
    await act(async () => {
      mic.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush(30);

    expect(onVoiceSettings).toHaveBeenCalledTimes(1);
    expect(el.textContent).not.toContain('请先在语音输入设置中下载本地模型');
  });

  it('麦克风位于输入框左侧，而不是附件工具栏中', async () => {
    const el = await sidebar();
    const inputRow = el.querySelector('.lk-chat-input-row');
    const input = inputRow?.querySelector('textarea.lk-chat-input');
    const mic = inputRow?.querySelector('.lk-mic');
    expect(input).not.toBeNull();
    expect(mic).not.toBeNull();
    expect(mic?.nextElementSibling).toBe(input);
    expect(el.querySelector('.lk-chat-tools .lk-mic')).toBeNull();
  });

  it('下拉按提供商分组列出模型；搜索筛选；找不到可自定义并记住', async () => {
    const onOpen = vi.fn();
    const a = config.upsertProvider({
      name: 'DeepSeek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-a',
    });
    const b = config.upsertProvider({
      name: 'OpenRouter',
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-b',
    });
    config.cacheProviderModels(
      a.providers[0].id,
      ['deepseek-chat', 'deepseek-reasoner'],
      Date.now(),
    );
    config.cacheProviderModels(
      b.providers[1].id,
      ['openai/gpt-4o-mini'],
      Date.now(),
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const el = await sidebar(onOpen);

    const trigger = el.querySelector<HTMLButtonElement>(
      '.lk-chat-model .lk-select2-trigger',
    );
    expect(trigger).not.toBeNull();
    // 默认选中默认提供商的记忆 / 首个模型
    expect(trigger?.textContent).toContain('deepseek-chat');

    await act(async () => {
      trigger?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    // 分组标题 + 组内模型
    expect(
      Array.from(document.querySelectorAll('.lk-select2-group')).map(
        (n) => n.textContent,
      ),
    ).toEqual(['DeepSeek', 'OpenRouter']);
    expect(
      Array.from(document.querySelectorAll('.lk-select2-option-label')).map(
        (n) => n.textContent,
      ),
    ).toEqual(['deepseek-chat', 'deepseek-reasoner', 'openai/gpt-4o-mini']);
    // 缓存新鲜：打开下拉不触发额外请求
    expect(fetchMock).not.toHaveBeenCalled();

    // 输入即筛选（不区分大小写）
    const search = document.querySelector<HTMLInputElement>(
      '.lk-select2-search-input',
    ) as HTMLInputElement;
    await typeInto(search, 'REASON');
    expect(
      Array.from(document.querySelectorAll('.lk-select2-option-label')).map(
        (n) => n.textContent,
      ),
    ).toEqual(['deepseek-reasoner']);
    // 只剩 DeepSeek 分组
    expect(
      Array.from(document.querySelectorAll('.lk-select2-group')).map(
        (n) => n.textContent,
      ),
    ).toEqual(['DeepSeek']);
    const popup = document.querySelector('.lk-chat-model-popup');
    if (!popup) throw new Error('模型列表未打开');
    await clickText(popup, '模型设置');
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.lk-chat-model-popup')).toBeNull();
    expect(config.getSavedSelection()).toBeNull();
  });

  it('搜不到时允许手动填写自定义模型名，并记为当前选择', async () => {
    const store = config.upsertProvider({
      name: 'My Gateway',
      baseURL: 'https://llm.example/v1',
      apiKey: 'sk-x',
    });
    config.cacheProviderModels(
      store.providers[0].id,
      ['known-model'],
      Date.now(),
    );
    const el = await sidebar();

    const trigger = el.querySelector<HTMLButtonElement>(
      '.lk-chat-model .lk-select2-trigger',
    ) as HTMLButtonElement;
    await act(async () => {
      trigger.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const search = document.querySelector<HTMLInputElement>(
      '.lk-select2-search-input',
    ) as HTMLInputElement;
    await typeInto(search, 'my-private-model');

    const custom = document.querySelector('.lk-select2-option.is-custom');
    expect(custom?.textContent).toContain('使用自定义模型「my-private-model」');

    await act(async () => {
      custom?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(config.getSavedSelection()?.model).toBe('my-private-model');
    expect(trigger.textContent).toContain('my-private-model');
  });

  it('打开下拉时模型列表过期则后台刷新', async () => {
    const store = config.upsertProvider({
      name: 'DeepSeek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-a',
    });
    config.cacheProviderModels(store.providers[0].id, ['old-model'], 1);
    const fetchMock = vi.fn(async () =>
      jsonResponse({ data: [{ id: 'new-model' }] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const el = await sidebar();
    const trigger = el.querySelector<HTMLButtonElement>(
      '.lk-chat-model .lk-select2-trigger',
    ) as HTMLButtonElement;
    await act(async () => {
      trigger.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    await flush(30);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(config.listProviders()[0].models).toEqual(['new-model']);
    // 刷新后下拉里是新的列表
    await act(async () => {
      trigger.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      trigger.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(
      Array.from(document.querySelectorAll('.lk-select2-option-label')).map(
        (n) => n.textContent,
      ),
    ).toContain('new-model');
    // 选择会被记住
    const option = Array.from(
      document.querySelectorAll<HTMLElement>('.lk-select2-option'),
    ).find((n) => n.textContent?.includes('new-model'));
    await act(async () => {
      option?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(config.getRememberedModel(config.listProviders()[0])).toBe(
      'new-model',
    );
  });
});
