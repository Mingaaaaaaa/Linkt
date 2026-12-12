import type React from 'react';
import { useState } from 'react';
import { SparklesIcon } from '../../../ui/icons';
import { Modal } from '../../../ui/Modal';
import { Select } from '../../../ui/Select';
import {
  type AIConnection,
  type ApiProtocol,
  applyRememberedModel,
  BASE_URL_PRESETS,
  getConnection,
  getRememberedModel,
  isConnectionComplete,
  listModels,
  missingConnectionFields,
  PROTOCOL_LABELS,
  rememberModel,
  setConnection as saveConnectionToStorage,
  testConnection,
} from './config';
import './ModelSettings.css';

/** 去除首尾空白，保证判断与保存使用同一份数据 */
const normalizeConnection = (connection: AIConnection): AIConnection => ({
  ...connection,
  baseURL: connection.baseURL.trim(),
  apiKey: connection.apiKey.trim(),
  model: connection.model.trim(),
});

interface ModelSettingsProps {
  open: boolean;
  onClose: () => void;
  /** 保存成功回调（用于提交后继续原操作） */
  onSaved?: (connection: AIConnection) => void;
}

/**
 * 模型接口设置：全局唯一的一份模型配置。
 * 只在「设置」或「未配置时点绘制」时出现，不占据日常对话界面。
 */
export const ModelSettings: React.FC<ModelSettingsProps> = ({
  open,
  onClose,
  onSaved,
}) => {
  const [draft, setDraft] = useState<AIConnection>(() => getConnection());
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<
    { ok: true } | { ok: false; message: string } | null
  >(null);
  // 可用的模型列表（从服务端 GET /models 拉取）
  const [models, setModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  /** 拉取模型列表；传入 connection 时使用该配置，否则使用当前草稿 */
  const fetchModelsFor = async (connection: AIConnection) => {
    setFetchingModels(true);
    setModelError(null);
    const result = await listModels(normalizeConnection(connection));
    setFetchingModels(false);
    if (result.ok) {
      setModels(result.models);
      return result.models;
    }
    setModelError(result.message);
    return null;
  };

  // 每次打开都以存储为准
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      const stored = getConnection();
      setDraft(stored.model ? stored : applyRememberedModel(stored));
      setError(null);
      setSaved(false);
      setTestResult(null);
      setModelError(null);
      // 只要地址与 Key 齐全就尝试拉取模型列表（模型名正是靠列表来选）
      if (stored.baseURL.trim() && stored.apiKey.trim()) {
        void fetchModelsFor(stored);
      }
    }
  }

  const patch = (next: Partial<AIConnection>) => {
    setDraft((prev) => {
      let updated = { ...prev, ...next };

      // 换了地址或协议：带出该 API 上次用过的模型，避免每次都要重选
      if (next.baseURL !== undefined || next.protocol !== undefined) {
        const remembered = getRememberedModel(updated);
        if (remembered) updated = { ...updated, model: remembered };
      }

      // 选了模型就立刻记住（按 API 地址）
      if (next.model !== undefined && next.model.trim()) {
        rememberModel(updated, next.model);
      }
      return updated;
    });
    setSaved(false);
    setTestResult(null);
    // 换地址或 Key 之后旧模型列表不再可信
    if (
      next.baseURL !== undefined ||
      next.apiKey !== undefined ||
      next.protocol !== undefined
    ) {
      setModels([]);
      setModelError(null);
    }
  };

  const handleFetchModels = async () => {
    const list = await fetchModelsFor(draft);
    // 当前填写的模型不在列表里时，自动选中第一个
    if (list && list.length > 0 && !list.includes(draft.model.trim())) {
      setDraft((prev) => ({ ...prev, model: list[0] }));
      rememberModel(draft, list[0]);
      setSaved(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    const result = await testConnection(normalizeConnection(draft));
    setTestResult(result);
    if (result.ok) {
      // 测试通过即落盘，避免用户忘记保存
      saveConnectionToStorage(normalizeConnection(draft));
      setSaved(true);
    }
    setTesting(false);
  };

  const handleSave = () => {
    const normalized = normalizeConnection(draft);
    const missing = missingConnectionFields(normalized);
    if (missing.length > 0) {
      setError(`还缺少：${missing.join('、')}`);
      setSaved(false);
      return;
    }
    saveConnectionToStorage(normalized);
    setDraft(normalized);
    setSaved(true);
    setError(null);
    onSaved?.(normalized);
  };

  const applyPreset = (preset: (typeof BASE_URL_PRESETS)[number]) => {
    const protocol = preset.label === 'Anthropic' ? 'anthropic' : 'openai';
    // 该地址用过的话，优先带出上次选过的模型
    const remembered = getRememberedModel({
      protocol,
      baseURL: preset.baseURL,
    });
    patch({
      baseURL: preset.baseURL,
      protocol,
      model: remembered || preset.model,
    });
  };

  const complete = isConnectionComplete(draft);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="模型设置"
      width={620}
      icon={
        <span className="lk-modal-icon">
          <SparklesIcon size={18} />
        </span>
      }
      footer={
        <>
          <button
            type="button"
            className="lk-btn"
            onClick={handleTest}
            disabled={!complete || testing}
            title="用当前填写的内容调用一次模型，确认可用"
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button type="button" className="lk-btn" onClick={onClose}>
            {saved ? '完成' : '取消'}
          </button>
          <button
            type="button"
            className="lk-btn lk-btn-primary"
            onClick={handleSave}
            disabled={!complete}
          >
            保存
          </button>
        </>
      }
    >
      <div className="lk-model-settings">
        <p className="lk-hint">
          填写一次即可，配置保存在本机浏览器，所有 AI 功能共用。
        </p>

        {/* 常用服务 Quick fill */}
        <div className="lk-presets">
          {BASE_URL_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="lk-preset"
              onClick={() => applyPreset(preset)}
              title={`${preset.baseURL} · ${preset.model}`}
            >
              {preset.label}
            </button>
          ))}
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

        <div className="lk-model-row">
          <div className="lk-field">
            <span className="lk-label">接口格式</span>
            <Select
              value={draft.protocol}
              onChange={(value) => patch({ protocol: value as ApiProtocol })}
              options={[
                {
                  value: 'openai',
                  label: 'OpenAI 兼容',
                  hint: '/chat/completions',
                },
                {
                  value: 'anthropic',
                  label: 'Anthropic',
                  hint: '/v1/messages',
                },
              ]}
              aria-label="接口格式"
            />
          </div>

          <div className="lk-field">
            <div className="lk-label-row">
              <span className="lk-label">模型</span>
              <button
                type="button"
                className="lk-link-btn"
                onClick={handleFetchModels}
                disabled={
                  fetchingModels ||
                  !draft.baseURL.trim() ||
                  !draft.apiKey.trim()
                }
                title="从服务端获取可用模型列表"
              >
                {fetchingModels ? '获取中…' : '刷新列表'}
              </button>
            </div>
            {models.length > 0 ? (
              <Select
                value={draft.model}
                onChange={(value) => patch({ model: value })}
                options={models.map((model) => ({
                  value: model,
                  label: model,
                }))}
                searchable
                placeholder="选择模型"
                aria-label="模型"
              />
            ) : (
              <input
                className="lk-input"
                type="text"
                value={draft.model}
                onChange={(e) => patch({ model: e.target.value })}
                placeholder="deepseek-chat"
                spellCheck={false}
                autoComplete="off"
                aria-label="模型名"
              />
            )}
            {modelError ? (
              <span className="lk-hint lk-hint-danger">
                {modelError}
                <button
                  type="button"
                  className="lk-link-btn"
                  onClick={handleFetchModels}
                  disabled={fetchingModels}
                >
                  重试
                </button>
              </span>
            ) : models.length > 0 ? (
              <span className="lk-hint">共 {models.length} 个可用模型</span>
            ) : (
              <span className="lk-hint">
                填写地址与 Key 后可自动获取列表，也可直接手动输入
              </span>
            )}
          </div>
        </div>

        {error ? <div className="lk-alert lk-alert-danger">{error}</div> : null}
        {testResult ? (
          testResult.ok ? (
            <div className="lk-alert lk-alert-success">
              连接成功，配置已保存 · {PROTOCOL_LABELS[draft.protocol]} ·{' '}
              {draft.model}
            </div>
          ) : (
            <div className="lk-alert lk-alert-danger">{testResult.message}</div>
          )
        ) : saved ? (
          <div className="lk-alert lk-alert-success">
            已保存 · {PROTOCOL_LABELS[draft.protocol]} · {draft.model}
          </div>
        ) : null}
      </div>
    </Modal>
  );
};
