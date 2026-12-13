import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from '../../../ui/Toast';
import {
  CLOUD_WHISPER_PRESETS,
  checkAllEngines,
  isCloudConfigured,
  VOICE_ENGINE_IDS,
  VOICE_ENGINE_LABELS,
} from '../../../voice';
import {
  localWhisperStore,
  prepareLocalModel,
} from '../../../voice/engines/localWhisper';
import {
  DEFAULT_VOICE_CONFIG,
  getVoiceConfig,
  saveVoiceConfig,
  VOICE_LANGUAGES,
} from '../../../voice/storage';
import type {
  EngineAvailability,
  LocalWhisperConfig,
  VoiceConfig,
} from '../../../voice/types';
import './VoiceSettings.css';

interface VoiceSettingsProps {
  /** 每次改动后回调，让对话框读到最新配置 */
  onChange?: (config: VoiceConfig) => void;
}

/** 引擎状态标签 */
const availabilityHint = (
  item: EngineAvailability,
): { text: string; tone: 'ok' | 'warn' | 'muted' } => {
  switch (item.state) {
    case 'available':
      return { text: '可用', tone: 'ok' };
    case 'not-configured':
      return { text: '需要配置', tone: 'warn' };
    case 'not-ready':
      return { text: '首次需下载模型', tone: 'warn' };
    default:
      return { text: item.reason || '当前浏览器不支持', tone: 'muted' };
  }
};

/**
 * 语音输入设置：选引擎、填写云端 Key、下载本地模型。
 *
 * 放在「模型设置」抽屉里，与 API 提供商并列，因为它们都是"配置"。
 */
export const VoiceSettings: React.FC<VoiceSettingsProps> = ({ onChange }) => {
  const [config, setConfig] = useState<VoiceConfig>(getVoiceConfig);
  const [localStatus, setLocalStatus] = useState(localWhisperStore.state);
  const [preparing, setPreparing] = useState(false);

  // 本地模型下载进度
  useEffect(() => {
    const unsubscribe = localWhisperStore.subscribe(setLocalStatus);
    return unsubscribe;
  }, []);

  // 只在影响可用性的字段变化时重新检测，避免每次输入都重建引擎对象
  const availability = useMemo(() => checkAllEngines(config), [config]);

  const update = (next: Partial<VoiceConfig>) => {
    const merged = { ...config, ...next };
    setConfig(merged);
    saveVoiceConfig(merged);
    onChange?.(merged);
  };

  const updateCloud = (patch: Partial<VoiceConfig['cloud']>) =>
    update({ cloud: { ...config.cloud, ...patch } });

  const updateLocal = (patch: Partial<LocalWhisperConfig>) =>
    update({ local: { ...config.local, ...patch } });

  const handlePrepare = async () => {
    setPreparing(true);
    updateLocal({ downloadAccepted: true });
    try {
      await prepareLocalModel({ ...config.local, downloadAccepted: true });
      toast.success('本地模型已就绪，之后可以离线使用');
      updateLocal({ modelReady: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '模型下载失败');
    } finally {
      setPreparing(false);
    }
  };

  const activeHint = availability.find(
    (item) => item.engineId === config.engineId,
  );

  return (
    <div className="lk-voice-settings">
      <p className="lk-hint">
        语音识别只用来把你说的话转成文字，不会自动发送。识别结果会填进输入框，你确认后再点发送。
      </p>

      {/* 引擎选择 */}
      <div className="lk-voice-field">
        <span className="lk-voice-label">识别引擎</span>
        <div
          className="lk-voice-engines"
          role="radiogroup"
          aria-label="识别引擎"
        >
          {VOICE_ENGINE_IDS.map((id) => {
            const item = availability.find((a) => a.engineId === id);
            const hint = item ? availabilityHint(item) : null;
            const meta = VOICE_ENGINE_LABELS[id];
            const selected = config.engineId === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={selected}
                className={`lk-voice-engine ${selected ? 'is-selected' : ''}`}
                onClick={() => update({ engineId: id })}
              >
                <span className="lk-voice-engine-head">
                  <span className="lk-voice-engine-name">{meta.label}</span>
                  {hint ? (
                    <span className={`lk-voice-engine-tag is-${hint.tone}`}>
                      {hint.text}
                    </span>
                  ) : null}
                </span>
                <span className="lk-voice-engine-desc">{meta.description}</span>
              </button>
            );
          })}
        </div>

        {activeHint && activeHint.state === 'unavailable' ? (
          <div className="lk-alert lk-alert-danger">
            当前引擎不可用：{activeHint.reason}
            <br />
            可以改用「云端 Whisper」或下载「本地 Whisper」。
          </div>
        ) : null}
      </div>

      {/* 云端配置 */}
      {config.engineId === 'cloud' ? (
        <div className="lk-voice-panel">
          <div className="lk-voice-presets">
            {CLOUD_WHISPER_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`lk-chip-btn ${
                  config.cloud.baseURL === preset.baseURL ? 'is-active' : ''
                }`}
                onClick={() =>
                  updateCloud({
                    baseURL: preset.baseURL,
                    model: preset.model ?? config.cloud.model,
                  })
                }
              >
                {preset.label}
              </button>
            ))}
          </div>

          <label className="lk-voice-field">
            <span className="lk-voice-label">API 地址</span>
            <input
              className="lk-input"
              value={config.cloud.baseURL}
              onChange={(e) => updateCloud({ baseURL: e.target.value })}
              placeholder="https://api.groq.com/openai/v1"
              spellCheck={false}
            />
          </label>

          <label className="lk-voice-field">
            <span className="lk-voice-label">API Key</span>
            <input
              className="lk-input"
              type="password"
              value={config.cloud.apiKey}
              onChange={(e) => updateCloud({ apiKey: e.target.value })}
              placeholder="gsk_..."
              spellCheck={false}
            />
          </label>

          <label className="lk-voice-field">
            <span className="lk-voice-label">模型</span>
            <input
              className="lk-input"
              value={config.cloud.model}
              onChange={(e) => updateCloud({ model: e.target.value })}
              placeholder="whisper-large-v3-turbo"
              spellCheck={false}
            />
          </label>

          {!isCloudConfigured(config.cloud) ? (
            <p className="lk-hint">
              填好地址和 Key 之后才能使用云端识别。Key 只保存在本机浏览器。
            </p>
          ) : null}

          <p className="lk-hint">
            注意：浏览器直接请求第三方接口可能被 CORS
            拦截。若一直失败，可以改用本地 Whisper。
          </p>
        </div>
      ) : null}

      {/* 本地模型 */}
      {config.engineId === 'local' ? (
        <div className="lk-voice-panel">
          <p className="lk-hint">
            模型在本机运行，音频不会离开浏览器，也不需要 Key。首次使用需要下载约
            75MB。
          </p>

          {localStatus.status === 'ready' ? (
            <div className="lk-alert lk-alert-success">
              本地模型已就绪，可以离线识别。
            </div>
          ) : (
            <>
              {localStatus.status === 'downloading' ? (
                <div className="lk-voice-progress">
                  <div
                    className="lk-voice-progress-fill"
                    style={{
                      width: `${Math.round((localStatus.progress ?? 0) * 100)}%`,
                    }}
                  />
                </div>
              ) : null}
              <div className="lk-voice-actions">
                <button
                  type="button"
                  className="lk-btn lk-btn-primary lk-btn-sm"
                  onClick={handlePrepare}
                  disabled={preparing || localStatus.status === 'downloading'}
                >
                  {preparing || localStatus.status === 'downloading'
                    ? '下载中…'
                    : '下载模型'}
                </button>
                {localStatus.message ? (
                  <span className="lk-hint">{localStatus.message}</span>
                ) : null}
              </div>
              {localStatus.status === 'error' ? (
                <div className="lk-alert lk-alert-danger">
                  {localStatus.message}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* 通用设置 */}
      <div className="lk-voice-grid">
        <label className="lk-voice-field">
          <span className="lk-voice-label">说话方式</span>
          <select
            className="lk-input"
            value={config.mode}
            onChange={(e) =>
              update({ mode: e.target.value as VoiceConfig['mode'] })
            }
          >
            <option value="toggle">点一下开始，再点一下结束</option>
            <option value="hold">按住说话，松手结束</option>
          </select>
        </label>

        <label className="lk-voice-field">
          <span className="lk-voice-label">识别语言</span>
          <select
            className="lk-input"
            value={config.language}
            onChange={(e) => update({ language: e.target.value })}
          >
            {VOICE_LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <button
        type="button"
        className="lk-btn lk-btn-ghost lk-btn-sm"
        onClick={() => {
          setConfig(DEFAULT_VOICE_CONFIG);
          saveVoiceConfig(DEFAULT_VOICE_CONFIG);
          onChange?.(DEFAULT_VOICE_CONFIG);
          toast.success('已恢复默认设置');
        }}
      >
        恢复默认
      </button>
    </div>
  );
};
