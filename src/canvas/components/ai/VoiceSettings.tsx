import type React from 'react';
import { useEffect, useState } from 'react';
import { Select } from '../../../ui/Select';
import { toast } from '../../../ui/Toast';
import {
  CLOUD_WHISPER_PRESETS,
  CLOUD_WHISPER_MODELS,
  checkAllEngines,
  VOICE_ENGINE_IDS,
  VOICE_ENGINE_LABELS,
} from '../../../voice';
import {
  LOCAL_WHISPER_MIRRORS,
  LOCAL_MODELS,
  localWhisperStore,
  prepareLocalModel,
} from '../../../voice/engines/localWhisper';
import {
  DEFAULT_VOICE_CONFIG,
  getVoiceConfig,
  resetVoiceConfig,
  saveVoiceConfig,
  VOICE_LANGUAGES,
} from '../../../voice/storage';
import type {
  EngineAvailability,
  LocalWhisperConfig,
  VoiceConfig,
} from '../../../voice/types';
import { useVoiceInput } from '../../../voice/useVoiceInput';
import './VoiceSettings.css';

interface VoiceSettingsProps {
  /** 每次改动后回调，让对话框读到最新配置 */
  onChange?: (config: VoiceConfig) => void;
}

/** 引擎状态标签 */
const availabilityHint = (
  item: EngineAvailability,
  localStatus: typeof localWhisperStore.state.status,
): { text: string; tone: 'ok' | 'warn' | 'muted' } => {
  if (item.engineId === 'local' && localStatus === 'downloading') {
    return { text: '下载中', tone: 'muted' };
  }
  switch (item.state) {
    case 'available':
      if (item.engineId === 'browser') {
        return { text: '依赖外网', tone: 'muted' };
      }
      if (item.engineId === 'cloud') {
        return { text: '已配置', tone: 'ok' };
      }
      return { text: '已就绪', tone: 'ok' };
    case 'not-configured':
      return { text: '需要配置', tone: 'warn' };
    case 'not-ready':
      return { text: '首次需下载模型', tone: 'warn' };
    default:
      return { text: item.reason || '当前浏览器不支持', tone: 'muted' };
  }
};

const matchMirrorPreset = (rawUrl: string) => {
  const clean = rawUrl.trim().replace(/\/+$/, '');
  if (!clean) return LOCAL_WHISPER_MIRRORS[0] ?? null;
  return (
    LOCAL_WHISPER_MIRRORS.find((m) => m.url.replace(/\/+$/, '') === clean) ??
    null
  );
};

/**
 * 语音输入设置：选引擎、填写云端 Key、下载本地模型。
 *
 * 放在「模型设置」抽屉里，与 API 提供商并列，因为它们都是"配置"。
 */
export const VoiceSettings: React.FC<VoiceSettingsProps> = ({ onChange }) => {
  const [config, setConfig] = useState<VoiceConfig>(getVoiceConfig);
  const [localStatus, setLocalStatus] = useState(localWhisperStore.state);
  const preparing = localStatus.status === 'downloading';
  const [testText, setTestText] = useState('');
  const [customMirror, setCustomMirror] = useState(
    () => !matchMirrorPreset(getVoiceConfig().local.modelURL),
  );
  const [addingLocalModel, setAddingLocalModel] = useState(false);

  const voiceTest = useVoiceInput({
    config,
    onTranscript: (transcript) => {
      const trimmed = transcript.text.trim();
      if (!trimmed) return;
      setTestText((prev) => (prev ? `${prev} ${trimmed}` : trimmed));
    },
  });

  // 本地模型下载进度
  useEffect(() => {
    const unsubscribe = localWhisperStore.subscribe(setLocalStatus);
    return unsubscribe;
  }, []);

  const availability = checkAllEngines(config);

  const update = (next: Partial<VoiceConfig>) => {
    const merged = { ...getVoiceConfig(), ...next };
    setConfig(merged);
    saveVoiceConfig(merged);
    onChange?.(merged);
  };

  const preset = CLOUD_WHISPER_PRESETS.find(item => item.baseURL === config.cloud.baseURL);
  const models = preset ? CLOUD_WHISPER_MODELS[new URL(preset.baseURL).hostname] : [];
  const updateCloud = (patch: Partial<VoiceConfig['cloud']>) => {
    const changed = patch.baseURL !== undefined && patch.baseURL !== config.cloud.baseURL;
    update({ cloud: { ...config.cloud, ...patch, ...(changed && { apiKey: '' }) } });
  };

  const updateLocal = (patch: Partial<LocalWhisperConfig>) => {
    const next = { ...config.local, ...patch };
    if (
      (patch.modelURL !== undefined && patch.modelURL !== config.local.modelURL) ||
      (patch.modelId !== undefined && patch.modelId !== config.local.modelId)
    ) {
      localWhisperStore.reset();
      update({
        local: {
          ...next,
          downloadAccepted: false,
          modelReady: false,
        },
      });
      return;
    }
    update({ local: next });
  };

  /** 替换当前本地模型后要重新下载，所以回到“待添加模型”状态 */
  const replaceLocalModel = (patch: Partial<LocalWhisperConfig>) => {
    setAddingLocalModel(true);
    updateLocal(patch);
  };

  const handlePrepare = async () => {
    voiceTest.cancel();
    const target = {
      ...getVoiceConfig().local,
      downloadAccepted: true,
    };
    updateLocal({ downloadAccepted: true });
    try {
      await prepareLocalModel(target);
      const { local } = getVoiceConfig();
      if (
        local.modelId === target.modelId &&
        local.modelURL === target.modelURL.trim()
      ) {
        update({ local: { ...local, modelReady: true } });
        setAddingLocalModel(false);
      }
    } catch {
      return;
    }
  };

  const activeHint = availability.find(
    (item) => item.engineId === config.engineId,
  );
  const localReady = activeHint?.state === 'available';
  const showLocalModelSetup = !localReady || addingLocalModel || preparing;
  const loadingLocal = config.engineId === 'local' && preparing;
  const testDisabled =
    voiceTest.isProcessing ||
    (!voiceTest.isRecording && activeHint?.state !== 'available');

  return (
    <div className="lk-voice-settings">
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
            const hint = item
              ? availabilityHint(item, localStatus.status)
              : null;
            const meta = VOICE_ENGINE_LABELS[id];
            const selected = config.engineId === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={selected}
                className={`lk-voice-engine ${selected ? 'is-selected' : ''}`}
                onClick={() => update({ engineId: id, ...(id === 'browser' && config.language === 'auto' && { language: DEFAULT_VOICE_CONFIG.language }) })}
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
          <div className="lk-voice-field">
            <span className="lk-voice-label">常用服务商</span>
            <div
              className="lk-segmented lk-voice-segmented"
              role="radiogroup"
              aria-label="常用云端语音服务商"
            >
              {CLOUD_WHISPER_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="lk-segmented-item"
                  aria-pressed={config.cloud.baseURL === preset.baseURL}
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

          <div className="lk-voice-field">
            <span className="lk-voice-label">模型</span>
            {models.length > 0 && <Select
              aria-label="云端语音模型"
              value={models.includes(config.cloud.model) ? config.cloud.model : ''}
              options={[...models.map(value => ({ value, label: value })), { value: '', label: '自定义模型' }]}
              onChange={model => updateCloud({ model })}
              searchable={false}
            />}
            {!models.includes(config.cloud.model) && <input
              aria-label="自定义语音模型"
              className="lk-input"
              value={config.cloud.model}
              onChange={(e) => updateCloud({ model: e.target.value })}
              placeholder="whisper-large-v3-turbo"
              spellCheck={false}
            />}
          </div>

          <p className="lk-hint">
            Key 仅保存在本机浏览器；若第三方接口受 CORS 限制，可改用本地离线
            Whisper。
          </p>
        </div>
      ) : null}

      {/* 本地模型 */}
      {config.engineId === 'local' ? (
        <div className="lk-voice-panel">
          <div className="lk-voice-field">
            <span className="lk-voice-label">下载源</span>
            <Select
              aria-label="模型下载源"
              disabled={preparing || (localReady && !addingLocalModel)}
              searchable={false}
              value={customMirror ? '__custom__' : (matchMirrorPreset(config.local.modelURL)?.id ?? '')}
              options={[
                ...LOCAL_WHISPER_MIRRORS.map((mirror) => ({
                  value: mirror.id,
                  label: `${mirror.label} · ${mirror.desc}`,
                })),
                { value: '__custom__', label: '自定义地址' },
              ]}
              onChange={(value) => {
                if (value === '__custom__') {
                  setCustomMirror(true);
                  return;
                }
                const mirror = LOCAL_WHISPER_MIRRORS.find((item) => item.id === value);
                if (!mirror) return;
                setCustomMirror(false);
                replaceLocalModel({ modelURL: mirror.url });
              }}
            />
          </div>

          {customMirror ? (
            <label className="lk-voice-field">
              <span className="lk-voice-label">自定义镜像地址</span>
              <input
                className="lk-input"
                value={config.local.modelURL}
                disabled={preparing}
                onChange={(e) => replaceLocalModel({ modelURL: e.target.value })}
                placeholder="https://your-mirror.example.com/models/"
                spellCheck={false}
              />
            </label>
          ) : null}

          {localReady && !showLocalModelSetup ? (
            <>
              <div className="lk-alert lk-alert-success">
                {localStatus.status === 'ready'
                  ? '本地模型已就绪，可以离线识别。'
                  : '已下载，首次识别时会加载模型。'}
              </div>
              <div className="lk-voice-actions">
                <button
                  type="button"
                  className="lk-btn lk-btn-ghost lk-btn-sm"
                  onClick={() => setAddingLocalModel(true)}
                >
                  新增模型
                </button>
              </div>
            </>
          ) : (
            <>
              {addingLocalModel || !localReady ? (
                <div className="lk-voice-field">
                  <span className="lk-voice-label">离线模型</span>
                  <Select
                    aria-label="离线模型"
                    disabled={preparing}
                    searchable={false}
                    value={config.local.modelId}
                    options={LOCAL_MODELS.map((model) => ({
                      value: model.id,
                      label: `${model.name} · 约 ${model.sizeMB}MB`,
                    }))}
                    onChange={(modelId) => updateLocal({ modelId })}
                  />
                </div>
              ) : null}

              {preparing ? (
                <>
                  <div className="lk-voice-progress">
                    <div
                      className="lk-voice-progress-fill"
                      style={{
                        width: `${Math.round((localStatus.progress ?? 0) * 100)}%`,
                      }}
                    />
                  </div>
                  <span className="lk-hint">{localStatus.message}</span>
                </>
              ) : (
                <div className="lk-voice-actions">
                  <button
                    type="button"
                    className="lk-btn lk-btn-primary lk-btn-sm"
                    onClick={handlePrepare}
                    disabled={customMirror && !config.local.modelURL.trim()}
                  >
                    下载模型
                  </button>
                  {addingLocalModel && localReady ? (
                    <button
                      type="button"
                      className="lk-btn lk-btn-ghost lk-btn-sm"
                      onClick={() => setAddingLocalModel(false)}
                    >
                      取消
                    </button>
                  ) : null}
                </div>
              )}
              {localStatus.status === 'error' &&
              voiceTest.error?.message !== localStatus.message ? (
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
        <div className="lk-voice-field">
          <span className="lk-voice-label">说话方式</span>
          <Select
            value={config.mode}
            options={[
              { value: 'toggle', label: '点一下开始，再点一下结束' },
              { value: 'hold', label: '按住说话，松手结束' },
            ]}
            searchable={false}
            aria-label="说话方式"
            onChange={(next) => update({ mode: next as VoiceConfig['mode'] })}
          />
        </div>

        <div className="lk-voice-field">
          <span className="lk-voice-label">识别语言</span>
          <Select
            value={config.language}
            options={VOICE_LANGUAGES.filter(lang => config.engineId !== 'browser' || lang.value !== 'auto')}
            searchable={false}
            aria-label="识别语言"
            onChange={(next) => update({ language: next })}
          />
        </div>
      </div>

      {/* 实时语音测试区 */}
      <section className="lk-voice-test" aria-label="语音输入测试">
        <div className="lk-voice-test-head">
          <div className="lk-voice-test-title">
            <span className="lk-voice-label">试说一句</span>
            <span
              className={`lk-voice-engine-tag ${
                voiceTest.isRecording
                  ? 'is-warn'
                  : voiceTest.isProcessing
                    ? 'is-muted'
                    : activeHint?.state === 'not-configured' ||
                        activeHint?.state === 'not-ready'
                      ? 'is-warn'
                      : activeHint?.state === 'available' &&
                          config.engineId !== 'browser'
                        ? 'is-ok'
                        : 'is-muted'
              }`}
            >
              {voiceTest.isRequesting
                ? '请求麦克风…'
                : voiceTest.isRecording
                  ? `录音中 ${(voiceTest.elapsedMs / 1000).toFixed(1)}s`
                  : voiceTest.isProcessing
                    ? '正在识别…'
                    : loadingLocal
                      ? '下载中'
                      : activeHint?.state === 'not-configured'
                        ? '待配置'
                        : activeHint?.state === 'not-ready'
                          ? '需先下载模型'
                          : activeHint?.state === 'unavailable'
                            ? '不可用'
                            : config.engineId === 'browser'
                              ? '待测试'
                              : '已就绪'}
            </span>
          </div>
          <div className="lk-voice-test-actions">
            {testText ? (
              <button
                type="button"
                className="lk-btn lk-btn-ghost lk-btn-sm"
                onClick={() => setTestText('')}
              >
                清空
              </button>
            ) : null}
            {voiceTest.isRecording ||
            voiceTest.isRequesting ||
            voiceTest.isProcessing ? (
              <button
                type="button"
                className="lk-btn lk-btn-ghost lk-btn-sm"
                onClick={() => voiceTest.cancel()}
              >
                取消
              </button>
            ) : null}
            {config.mode === 'hold' ? (
              <button
                type="button"
                className={`lk-btn lk-btn-sm ${
                  voiceTest.isRecording ? 'lk-btn-danger' : 'lk-btn-primary'
                }`}
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  void voiceTest.start();
                }}
                onPointerUp={() =>
                  voiceTest.isRequesting
                    ? voiceTest.cancel()
                    : void voiceTest.stop('user')
                }
                onPointerCancel={() => voiceTest.cancel()}
                disabled={testDisabled}
              >
                {voiceTest.isRecording ? '松开结束' : '按住试说'}
              </button>
            ) : (
              <button
                type="button"
                className={`lk-btn lk-btn-sm ${
                  voiceTest.isRecording ? 'lk-btn-danger' : 'lk-btn-primary'
                }`}
                onClick={() => void voiceTest.toggle()}
                disabled={testDisabled || voiceTest.isRequesting}
              >
                {voiceTest.isRecording ? '停止并识别' : '开始试说'}
              </button>
            )}
          </div>
        </div>
        <div className="lk-voice-test-output" aria-live="polite">
          {testText || voiceTest.interimText ? (
            <>
              <span>{testText}</span>
              {voiceTest.interimText ? (
                <span className="lk-voice-interim">
                  {testText ? ' ' : ''}
                  {voiceTest.interimText}
                </span>
              ) : null}
            </>
          ) : (
            <span className="lk-hint">
              识别结果会显示在这里（转文字后不会自动发送）。
            </span>
          )}
        </div>
        {voiceTest.error ? (
          <div className="lk-alert lk-alert-danger">
            {voiceTest.error.message}
          </div>
        ) : null}
      </section>

      <button
        type="button"
        className="lk-btn lk-btn-ghost lk-btn-sm"
        disabled={preparing}
        onClick={() => {
          if (preparing) return;
          const currentLocal = getVoiceConfig().local;
          const restored = resetVoiceConfig();
          localWhisperStore.reset();
          const next = {
            ...restored,
            local: currentLocal,
          };
          const restoredUi = saveVoiceConfig(next);
          setConfig(restoredUi);
          setCustomMirror(!matchMirrorPreset(restoredUi.local.modelURL));
          setAddingLocalModel(false);
          onChange?.(restoredUi);
          toast.success('已恢复默认设置');
        }}
      >
        恢复默认
      </button>
    </div>
  );
};
