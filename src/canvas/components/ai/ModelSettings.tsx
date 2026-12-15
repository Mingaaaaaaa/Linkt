import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  CheckIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from '../../../ui/icons';
import { Modal } from '../../../ui/Modal';
import { Select, type SelectOption } from '../../../ui/Select';
import {
  type AIProvider,
  type ApiProtocol,
  BASE_URL_PRESETS,
  createProvider,
  getDefaultProvider,
  getProvider,
  getRememberedModel,
  listModels,
  listProviders,
  PROTOCOL_LABELS,
  refreshProviderModels,
  removeProvider,
  resolveBaseURL,
  setDefaultProvider,
  testConnection,
  upsertProvider,
} from './config';
import './ModelSettings.css';

/** 编辑区草稿：新条目没有 id */
interface ProviderDraft {
  id: string | null;
  name: string;
  protocol: ApiProtocol;
  baseURL: string;
  apiKey: string;
}

const emptyDraft = (): ProviderDraft => ({
  id: null,
  name: '',
  protocol: 'openai',
  baseURL: '',
  apiKey: '',
});

const draftFromProvider = (provider: AIProvider): ProviderDraft => ({
  id: provider.id,
  name: provider.name,
  protocol: provider.protocol,
  baseURL: provider.baseURL,
  apiKey: provider.apiKey,
});

/** 两个地址是否指向同一个接口（忽略大小写、末尾斜杠与协议差异） */
const sameEndpoint = (a: ProviderDraft, b: AIProvider): boolean => {
  const left = a.baseURL.trim();
  if (!left) return false;
  return (
    a.protocol === b.protocol &&
    resolveBaseURL(a.protocol, left).toLowerCase() ===
      resolveBaseURL(b.protocol, b.baseURL).toLowerCase()
  );
};

/** 列表里每条提供商的拉取状态 */
type FetchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; count: number }
  | { status: 'error'; message: string };

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前 */
const relativeTime = (at: number | null): string => {
  if (!at) return '尚未拉取';
  const diff = Date.now() - at;
  if (diff < 60_000) return '刚刚更新';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前更新`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前更新`;
  return `${Math.floor(diff / 86_400_000)} 天前更新`;
};

/** 掩码显示 Key，避免在列表里泄露 */
const maskKey = (key: string): string => {
  if (!key) return '未填写 Key';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
};

interface ModelSettingsProps {
  open: boolean;
  onClose: () => void;
  /** 保存或删除后回调（用于让画图界面刷新模型列表） */
  onSaved?: () => void;
}

/**
 * 模型接口设置：管理多个「API 提供商」。
 * 这里只配置地址与 Key，**不选模型**；模型在画图时从所有提供商的列表里挑。
 * 填好 Key 后自动拉取并缓存模型列表，列表里展示数量。
 */
export const ModelSettings: React.FC<ModelSettingsProps> = ({
  open,
  onClose,
  onSaved,
}) => {
  const [providers, setProviders] = useState<AIProvider[]>(() =>
    listProviders(),
  );
  const [defaultId, setDefaultId] = useState<string | null>(
    () => getDefaultProvider()?.id ?? null,
  );
  const [draft, setDraft] = useState<ProviderDraft>(emptyDraft);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<
    { ok: true } | { ok: false; message: string } | null
  >(null);
  const [fetchStates, setFetchStates] = useState<Record<string, FetchState>>(
    {},
  );
  /** 新条目填好地址和 Key 后自动拉取的预览 */
  const [draftModels, setDraftModels] = useState<string[]>([]);
  const [draftFetching, setDraftFetching] = useState(false);
  /** 每次失效请求自增，防止旧请求覆盖新结果 */
  const draftSeq = useRef(0);
  /** 二段确认删除：先点删除，再点确认，避免误删 Key */
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  /** 是否展开添加/编辑表单：有已配置提供商时默认先展示列表 */
  const [formOpen, setFormOpen] = useState(() => listProviders().length === 0);
  /** 展开查看全部模型列表的提供商 id 集合 */
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>(
    {},
  );

  const reload = () => {
    const list = listProviders();
    setProviders(list);
    setDefaultId(getDefaultProvider()?.id ?? null);
    return list;
  };

  /** 静默拉取单个提供商的模型列表并缓存 */
  const fetchModels = async (providerId: string) => {
    setFetchStates((prev) => ({
      ...prev,
      [providerId]: { status: 'loading' },
    }));
    const result = await refreshProviderModels(providerId);
    reload();
    setFetchStates((prev) => ({
      ...prev,
      [providerId]: result.ok
        ? { status: 'ok', count: result.models.length }
        : { status: 'error', message: result.message ?? '拉取失败' },
    }));
  };

  const handleOpen = () => {
    const list = reload();
    setDraft(emptyDraft());
    setFormOpen(list.length === 0);
    setError(null);
    setNotice(null);
    setTestResult(null);
    setDraftModels([]);
    setConfirmDeleteId(null);
    setFetchStates({});
    setExpandedModels({});
    // 打开设置即对已配置的提供商自动拉取（失败静默降级到缓存）
    for (const provider of list) {
      if (provider.apiKey && provider.baseURL) void fetchModels(provider.id);
    }
  };

  // 每次打开（含首次挂载时就已打开）都以存储为准
  const [lastOpen, setLastOpen] = useState<boolean | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在 open 切换时处理，handleOpen 每次都重新读取存储
  useEffect(() => {
    if (open === lastOpen) return;
    setLastOpen(open);
    if (open) handleOpen();
  }, [open]);

  /** 草稿填写完整时自动拉取模型（防抖，换地址/Key 后旧列表作废） */
  useEffect(() => {
    const baseURL = draft.baseURL.trim();
    const apiKey = draft.apiKey.trim();
    setTesting(false);
    setTestResult(null);
    setDraftModels([]);
    if (!baseURL || !apiKey) {
      draftSeq.current += 1;
      setDraftFetching(false);
      return;
    }
    const seq = ++draftSeq.current;
    setDraftFetching(true);
    const timer = setTimeout(async () => {
      const result = await listModels({
        protocol: draft.protocol,
        baseURL,
        apiKey,
      });
      if (seq !== draftSeq.current) return;
      setDraftFetching(false);
      setDraftModels(result.ok ? result.models : []);
    }, 600);
    return () => clearTimeout(timer);
  }, [draft.baseURL, draft.apiKey, draft.protocol]);

  const resetForms = () => {
    setTestResult(null);
    setError(null);
    setNotice(null);
  };

  /** 修改草稿。换地址时，如果名称还是上一个预设名，就跟着新预设走 */
  const patch = (next: Partial<ProviderDraft>) => {
    setDraft((prev) => {
      const merged = { ...prev, ...next };
      if (next.baseURL !== undefined || next.protocol !== undefined) {
        const wasPresetName = BASE_URL_PRESETS.some(
          (item) => item.label === prev.name,
        );
        const preset = BASE_URL_PRESETS.find(
          (item) =>
            item.baseURL.toLowerCase() ===
            merged.baseURL.trim().replace(/\/+$/, '').toLowerCase(),
        );
        if (preset && wasPresetName && merged.name !== preset.label) {
          merged.name = preset.label;
        }
      }
      merged.protocol =
        merged.protocol === 'anthropic' ? 'anthropic' : 'openai';
      return merged;
    });
    resetForms();
  };

  const applyPreset = (preset: (typeof BASE_URL_PRESETS)[number]) => {
    setDraft((prev) => ({
      ...prev,
      protocol: preset.protocol,
      baseURL: preset.baseURL,
      name: preset.label,
    }));
    resetForms();
  };

  const CUSTOM_PROVIDER_VALUE = '__custom__';
  const providerPresetOptions: SelectOption[] = [
    ...BASE_URL_PRESETS.map((preset) => ({
      value: preset.label,
      label: preset.label,
      hint: preset.baseURL,
    })),
    {
      value: CUSTOM_PROVIDER_VALUE,
      label: '自定义服务商',
      hint: '手动填写名称与接口地址',
    },
  ];
  const matchedPreset = BASE_URL_PRESETS.find(
    (preset) =>
      preset.label === draft.name &&
      preset.baseURL.replace(/\/+$/, '') === draft.baseURL.replace(/\/+$/, ''),
  );
  const selectedPresetValue = matchedPreset
    ? matchedPreset.label
    : draft.name || draft.baseURL
      ? CUSTOM_PROVIDER_VALUE
      : '';

  const handlePresetChange = (value: string) => {
    if (value === CUSTOM_PROVIDER_VALUE) {
      const wasPreset = Boolean(matchedPreset);
      setDraft((prev) => ({
        ...prev,
        name: wasPreset ? '' : prev.name,
        baseURL: wasPreset ? '' : prev.baseURL,
      }));
      resetForms();
      return;
    }
    const preset = BASE_URL_PRESETS.find((item) => item.label === value);
    if (preset) applyPreset(preset);
  };

  const draftComplete = Boolean(draft.baseURL.trim() && draft.apiKey.trim());

  const handleTest = async () => {
    if (!draftComplete) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    // 测试需要一个具体模型：优先用记忆 / 列表里的第一个
    const model =
      getRememberedModel(draft) ??
      draftModels[0] ??
      BASE_URL_PRESETS.find(
        (p) =>
          p.baseURL.toLowerCase() ===
          draft.baseURL.trim().replace(/\/+$/, '').toLowerCase(),
      )?.model;
    if (!model) {
      setTesting(false);
      setTestResult({
        ok: false,
        message: '暂时没有可测试的模型，请确认地址与 Key 是否正确',
      });
      return;
    }
    const seq = draftSeq.current;
    const result = await testConnection({
      protocol: draft.protocol,
      baseURL: draft.baseURL,
      apiKey: draft.apiKey,
      model,
    });
    if (seq !== draftSeq.current) return;
    setTestResult(result);
    setTesting(false);
  };

  const handleSave = () => {
    if (!draft.baseURL.trim()) {
      setError('请填写 API 地址');
      return;
    }
    if (!draft.apiKey.trim()) {
      setError('请填写 API Key');
      return;
    }
    // 同一个接口不重复添加（正在编辑的那条除外）
    const editingEndpoint = draft.id
      ? (providers.find((p) => p.id === draft.id) ?? null)
      : null;
    const duplicate = providers.find(
      (p) => p.id !== editingEndpoint?.id && sameEndpoint(draft, p),
    );
    if (duplicate) {
      setError(`这个接口已经添加过了（${duplicate.name}），可直接编辑它`);
      return;
    }
    const existing = draft.id ? getProvider(draft.id) : null;
    const saved = createProvider({
      ...existing,
      id: existing?.id,
      createdAt: existing?.createdAt,
      name: draft.name.trim() || existing?.name,
      protocol: draft.protocol,
      baseURL: draft.baseURL,
      apiKey: draft.apiKey,
      // 草稿阶段已拉取到模型时直接写入缓存，卡片立刻可见
      models: draftModels.length > 0 ? draftModels : existing?.models,
      modelsFetchedAt:
        draftModels.length > 0 ? Date.now() : existing?.modelsFetchedAt,
    });
    const store = upsertProvider(saved);
    const savedProvider = store.providers.find((p) => p.id === saved.id);
    reload();
    setDraft(emptyDraft());
    setDraftModels([]);
    setFormOpen(false);
    setError(null);
    setTestResult(null);
    setNotice(
      `已保存「${savedProvider?.name ?? saved.name}」，可继续添加其他提供商或点击「完成」关闭`,
    );
    onSaved?.();
    // 保存后立即刷新模型列表，确保卡片展示最新模型
    if (savedProvider) void fetchModels(savedProvider.id);
  };

  const handleDelete = (id: string) => {
    removeProvider(id);
    const list = reload();
    if (draft.id === id) {
      setDraft(emptyDraft());
      setDraftModels([]);
      resetForms();
    }
    if (list.length === 0) setFormOpen(true);
    setConfirmDeleteId(null);
    setNotice(
      list.length > 0
        ? '已删除该提供商'
        : '已删除。添加一个 API 提供商后即可开始画图',
    );
    onSaved?.();
  };

  const handleMakeDefault = (id: string) => {
    setDefaultProvider(id);
    reload();
    onSaved?.();
  };

  const startEdit = (provider: AIProvider) => {
    setDraft(draftFromProvider(provider));
    setDraftModels(provider.models);
    setFormOpen(true);
    resetForms();
    setConfirmDeleteId(null);
  };

  const startCreate = () => {
    setDraft(emptyDraft());
    setDraftModels([]);
    setFormOpen(true);
    resetForms();
    setConfirmDeleteId(null);
  };

  const cancelForm = () => {
    setDraft(emptyDraft());
    setDraftModels([]);
    setFormOpen(false);
    resetForms();
  };

  const editingId = draft.id;
  const existingModels = editingId
    ? (providers.find((p) => p.id === editingId)?.models ?? [])
    : draftModels;
  const modelCount = existingModels.length;
  const PREVIEW_MODEL_LIMIT = 6;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="API 提供商"
      width={680}
      icon={
        <span className="lk-modal-icon">
          <SparklesIcon size={18} />
        </span>
      }
      footer={
        <>
          {!formOpen ? (
            <button type="button" className="lk-btn" onClick={startCreate}>
              <PlusIcon size={14} /> 添加提供商
            </button>
          ) : null}
          <button
            type="button"
            className="lk-btn lk-btn-primary"
            onClick={onClose}
          >
            完成
          </button>
        </>
      }
    >
      <div className="lk-model-settings">
        <p className="lk-hint">
          可以同时配置多个服务商，每个都有自己的 Key。这里不需要选模型——
          画图时会从所有已配置的模型里挑。配置只保存在本机浏览器。
        </p>

        {/* 已配置的提供商列表 */}
        {providers.length === 0 ? (
          <div className="lk-provider-empty">
            还没有配置 API 提供商，从下方选择一个服务商或填写自己的地址。
          </div>
        ) : (
          <ul className="lk-provider-list">
            {providers.map((provider) => {
              const isDefault = provider.id === defaultId;
              const state = fetchStates[provider.id] ?? { status: 'idle' };
              const count =
                state.status === 'ok' ? state.count : provider.models.length;
              return (
                <li
                  key={provider.id}
                  className={`lk-provider-item ${provider.id === editingId ? 'is-editing' : ''}`}
                >
                  <div className="lk-provider-main">
                    <div className="lk-provider-title">
                      <span className="lk-provider-name">{provider.name}</span>
                      {isDefault ? (
                        <span className="lk-provider-badge">默认</span>
                      ) : null}
                      <span className="lk-provider-protocol">
                        {PROTOCOL_LABELS[provider.protocol]}
                      </span>
                    </div>
                    <div className="lk-provider-meta">
                      <span className="lk-provider-url">
                        {provider.baseURL}
                      </span>
                      <span className="lk-provider-key">
                        {maskKey(provider.apiKey)}
                      </span>
                    </div>
                    <div className="lk-provider-status">
                      {state.status === 'loading' ? (
                        <span className="lk-provider-fetching">
                          <span className="lk-spinner" aria-hidden="true" />
                          正在拉取模型…
                        </span>
                      ) : state.status === 'error' && count === 0 ? (
                        <span className="lk-hint-danger">{state.message}</span>
                      ) : (
                        <>
                          <span
                            className={`lk-provider-count ${count === 0 ? 'is-empty' : ''}`}
                          >
                            {count} 个模型
                          </span>
                          {count > 0 ? (
                            <span className="lk-hint">
                              {relativeTime(provider.modelsFetchedAt)}
                            </span>
                          ) : null}
                          {state.status === 'error' ? (
                            <span className="lk-hint">
                              · 刷新失败，显示缓存
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="lk-link-btn lk-provider-refresh"
                            onClick={() => void fetchModels(provider.id)}
                          >
                            刷新模型
                          </button>
                        </>
                      )}
                    </div>
                    {provider.models.length > 0 ? (
                      <section
                        className="lk-provider-models"
                        aria-label={`${provider.name} 可用模型`}
                      >
                        {(expandedModels[provider.id]
                          ? provider.models
                          : provider.models.slice(0, PREVIEW_MODEL_LIMIT)
                        ).map((modelName) => (
                          <span
                            key={modelName}
                            className="lk-model-pill"
                            title={modelName}
                          >
                            {modelName}
                          </span>
                        ))}
                        {provider.models.length > PREVIEW_MODEL_LIMIT ? (
                          <button
                            type="button"
                            className="lk-link-btn lk-model-toggle"
                            onClick={() =>
                              setExpandedModels((prev) => ({
                                ...prev,
                                [provider.id]: !prev[provider.id],
                              }))
                            }
                          >
                            {expandedModels[provider.id]
                              ? '收起'
                              : `展开全部 ${provider.models.length} 个`}
                          </button>
                        ) : null}
                      </section>
                    ) : null}
                  </div>
                  <div className="lk-provider-actions">
                    <button
                      type="button"
                      className="lk-btn lk-btn-sm"
                      onClick={() => startEdit(provider)}
                      disabled={provider.id === editingId}
                    >
                      编辑
                    </button>
                    {isDefault ? null : (
                      <button
                        type="button"
                        className="lk-btn lk-btn-ghost lk-btn-sm"
                        onClick={() => handleMakeDefault(provider.id)}
                        title="新会话默认使用这个提供商"
                      >
                        设为默认
                      </button>
                    )}
                    {confirmDeleteId === provider.id ? (
                      <span className="lk-provider-confirm">
                        <button
                          type="button"
                          className="lk-btn lk-btn-sm lk-btn-danger"
                          onClick={() => handleDelete(provider.id)}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="lk-btn lk-btn-ghost lk-btn-sm"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="lk-icon-btn lk-icon-btn-sm lk-provider-delete"
                        onClick={() => setConfirmDeleteId(provider.id)}
                        title="删除"
                        aria-label={`删除 ${provider.name}`}
                      >
                        <TrashIcon size={14} />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* 添加 / 编辑表单 */}
        {formOpen ? (
          <div className="lk-provider-form">
            <div className="lk-provider-form-head">
              <span className="lk-label">
                {editingId ? `编辑「${draft.name || '未命名'}」` : '添加提供商'}
              </span>
              {providers.length > 0 ? (
                <button
                  type="button"
                  className="lk-link-btn"
                  onClick={cancelForm}
                >
                  取消
                </button>
              ) : null}
            </div>

            {/* 常用服务商选择器 */}
            <div className="lk-field">
              <span className="lk-label">服务商</span>
              <Select
                value={selectedPresetValue}
                options={providerPresetOptions}
                onChange={handlePresetChange}
                searchable
                placeholder="选择常用服务商，或选自定义手动填写"
                aria-label="选择服务商"
              />
            </div>

            <div className="lk-model-row">
              <label className="lk-field">
                <span className="lk-label">名称</span>
                <input
                  className="lk-input"
                  type="text"
                  value={draft.name}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, name: e.target.value }))
                  }
                  placeholder="如 DeepSeek、公司网关"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <div className="lk-field">
                <span className="lk-label">接口格式</span>
                {/* 与 AI 对话框一致的胶囊切换（用 aria-pressed 表达选中） */}
                <div className="lk-segmented lk-provider-protocol-switch">
                  {(['openai', 'anthropic'] as ApiProtocol[]).map(
                    (protocol) => (
                      <button
                        key={protocol}
                        type="button"
                        className="lk-segmented-item"
                        aria-pressed={draft.protocol === protocol}
                        onClick={() => patch({ protocol })}
                      >
                        {PROTOCOL_LABELS[protocol]}
                      </button>
                    ),
                  )}
                </div>
              </div>
            </div>

            <label className="lk-field">
              <span className="lk-label">API 地址</span>
              <input
                className="lk-input"
                type="url"
                value={draft.baseURL}
                onChange={(e) => patch({ baseURL: e.target.value })}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
                autoComplete="off"
              />
            </label>

            <label className="lk-field">
              <span className="lk-label">API Key</span>
              <input
                className="lk-input"
                type="password"
                value={draft.apiKey}
                onChange={(e) => patch({ apiKey: e.target.value })}
                placeholder="sk-..."
                autoComplete="off"
              />
            </label>

            <div className="lk-provider-form-foot">
              <span className="lk-hint" role="status">
                {testResult ? (
                  <span
                    className={`lk-provider-test ${testResult.ok ? 'is-ok' : 'is-bad'}`}
                  >
                    {testResult.ok ? '连接成功' : testResult.message}
                  </span>
                ) : !draftComplete ? (
                  '填写地址与 Key 后会自动获取可用模型'
                ) : draftFetching ? (
                  '正在获取模型列表…'
                ) : modelCount > 0 ? (
                  `共 ${modelCount} 个模型可用`
                ) : (
                  '暂时获取不到模型列表，可直接保存，画图时也能手动填写模型名'
                )}
              </span>
              <div className="lk-provider-form-actions">
                <button
                  type="button"
                  className="lk-btn lk-btn-sm"
                  onClick={handleTest}
                  disabled={!draftComplete || testing}
                  title="用该提供商调用一次模型，确认可用"
                >
                  {testing ? (
                    <span className="lk-spinner" aria-hidden="true" />
                  ) : (
                    <CheckIcon size={13} />
                  )}
                  测试连接
                </button>
                <button
                  type="button"
                  className="lk-btn lk-btn-primary lk-btn-sm"
                  onClick={handleSave}
                  disabled={!draftComplete}
                >
                  {editingId ? '保存修改' : '添加提供商'}
                </button>
              </div>
            </div>
            {draftModels.length > 0 ? (
              <div className="lk-provider-models">
                {draftModels.slice(0, PREVIEW_MODEL_LIMIT).map((modelName) => (
                  <span
                    key={modelName}
                    className="lk-model-pill"
                    title={modelName}
                  >
                    {modelName}
                  </span>
                ))}
                {draftModels.length > PREVIEW_MODEL_LIMIT ? (
                  <span className="lk-hint">
                    等共 {draftModels.length} 个模型
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? <div className="lk-alert lk-alert-danger">{error}</div> : null}
        {notice ? (
          <div className="lk-alert lk-alert-success">{notice}</div>
        ) : null}
      </div>
    </Modal>
  );
};
