import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import type {
  CollaborationSession,
  collaborationService,
} from '../../services/CollaborationService';
import { useCanvasStore } from '../../store';
import { SparklesIcon } from '../../ui/icons';
import { Modal } from '../../ui/Modal';
import { Select } from '../../ui/Select';
import { toast } from '../../ui/Toast';
import {
  getVoiceConfig,
  MicButton,
  mergeTranscript,
  saveVoiceConfig,
  useVoiceInput,
  VOICE_ENGINE_LABELS,
} from '../../voice';
import {
  AUTO_ADJUST_ROUND_OPTIONS,
  buildModelGroups,
  createModelForSelection,
  describeAIError,
  findModelOption,
  getAutoAdjustRounds,
  getRememberedModel,
  listProviders,
  modelOptionValue,
  refreshStaleProviders,
  resolveActiveSelection,
  saveSelection,
  setAutoAdjustRounds,
} from './ai';
import { extractJson } from './ai/frame/aiService';
import { createElementFromAI } from './ai/frame/elementFactory';
import { getStreamText } from './ai/generate';
import type { AIDrawElement } from './ai/types';
import { PreviewCanvas } from './PreviewCanvas';
import { SYSTEM_PROMPT } from './prompt';
import './AIDialog.css';

interface AIDialogProps {
  open: boolean;
  onClose: () => void;
  /** 当前协同会话：未加入房间时为 null */
  collaborationSession: CollaborationSession | null | undefined;
  collaborationService: Pick<typeof collaborationService, 'addElement'>;
  /** 以“逐帧绘制”模式生成：AI 在画布上一步步画出结果 */
  onStartFrameByFrame?: (prompt: string, editIds?: string[]) => void;
  /** 最近一次逐帧绘制出错信息 */
  frameError?: string | null;
  /** 打开全局「模型设置」 */
  onOpenModelSettings?: () => void;
}

// 动态 AI 服务调用
const aiService = async (
  prompt: string,
  providerId: string,
  modelName: string,
): Promise<{ summary: string; elements: AIDrawElement[] }> => {
  try {
    const model = createModelForSelection(providerId, modelName);
    if (!model) {
      throw new Error('AI 配置不完整，请先在设置里添加 API 提供商');
    }

    // 一次性插入模式同样走流式，避免长时间无反馈
    const streamText = await getStreamText();
    const stream = streamText({
      model,
      prompt: `${SYSTEM_PROMPT}\n\n用户需输入：${prompt}`,
    });
    const text = await stream.text;

    const result = extractJson(text) as {
      summary?: unknown;
      elements?: unknown;
    };

    if (typeof result.summary !== 'string' || !Array.isArray(result.elements)) {
      console.log('AI 返回的数据结构不正确:', result);
      throw new Error('AI 返回的数据结构不正确');
    }

    return {
      summary: result.summary,
      elements: result.elements as AIDrawElement[],
    };
  } catch (err) {
    console.error('AI 服务错误:', err);
    throw new Error(
      `AI 服务错误: ${err instanceof Error ? err.message : '未知错误'}`,
    );
  }
};

export const AIDialog: React.FC<AIDialogProps> = ({
  open,
  onClose,
  collaborationService,
  collaborationSession,
  onStartFrameByFrame,
  frameError,
  onOpenModelSettings,
}) => {
  const [prompt, setPrompt] = useState('');

  // ---- 语音输入：识别结果只填入输入框，是否发送由用户决定 ----
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [interimText, setInterimText] = useState('');
  const voiceConfig = getVoiceConfig();
  const voice = useVoiceInput({
    config: voiceConfig,
    onTranscript: ({ text }) => {
      setInterimText('');
      const el = promptRef.current;
      const { text: next, caret } = mergeTranscript(
        prompt,
        text,
        el?.selectionStart,
        el?.selectionEnd,
      );
      setPrompt(next);
      // 光标落到识别文本之后，方便继续补充
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(caret, caret);
      });
    },
    onInterim: (text) => setInterimText(text),
    onError: (error) => {
      setInterimText('');
      toast.error(error.message);
    },
  });
  // 生成模式：一次性插入 / 逐帧绘制
  const [mode, setMode] = useState<'insert' | 'frame'>(() =>
    localStorage.getItem('linkt_ai_use_frame_mode') === 'false'
      ? 'insert'
      : 'frame',
  );

  useEffect(() => {
    localStorage.setItem(
      'linkt_ai_use_frame_mode',
      mode === 'frame' ? 'true' : 'false',
    );
  }, [mode]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<{
    summary: string;
    elements: AIDrawElement[];
  } | null>(null);

  const addElement = useCanvasStore((state) => state.addElement);
  const setSelectedElementIds = useCanvasStore(
    (state) => state.setSelectedElementIds,
  );
  const elements = useCanvasStore((state) => state.elements);
  const selectionIds = useCanvasStore((state) => state.selectedElementIds);
  const [editSelection, setEditSelection] = useState(false);
  const editableIds =
    open && mode === 'frame'
      ? elements
          .filter(
            (element) =>
              selectionIds[element.id] && !element.isDeleted && !element.locked,
          )
          .map((element) => element.id)
      : [];

  // 模型配置是全局设置项，这里只读取状态，配置入口放在标题栏
  const [providers, setProviders] = useState(() => listProviders());
  const [autoAdjustRounds, setAutoAdjustRoundsState] = useState<number>(() =>
    getAutoAdjustRounds(),
  );
  useEffect(() => {
    if (open) {
      setProviders(listProviders());
      setAutoAdjustRoundsState(getAutoAdjustRounds());
    }
  }, [open]);
  // 可选模型：按提供商分组；模型列表来自设置里自动拉取的缓存
  const groups = buildModelGroups(providers, getRememberedModel);
  const options = groups.flatMap((group) => group.options);
  const [selection, setSelection] = useState(() => resolveActiveSelection());
  // 上次选的模型可能已不在列表里（换了 Key / 改了地址），回退到默认选择
  const hasProviders = providers.length > 0;
  const activeOption = selection
    ? findModelOption(
        modelOptionValue(selection.providerId, selection.model),
        groups,
      )
    : null;
  const configured = Boolean(activeOption);
  // 有提供商但模型列表全是空的（从未拉取成功）
  const awaitingModels = hasProviders && options.length === 0;

  // 每次打开对话框时，按存储刷新当前模型选择（首次挂载即打开时同样生效）
  const [lastOpen, setLastOpen] = useState<boolean | null>(null);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) setSelection(resolveActiveSelection(listProviders()));
  }

  /**
   * 下拉打开时才刷新：缓存为空或超过 1 天就在后台拉取，
   * 失败静默降级到缓存，不打断用户。
   */
  const handleOpenModelMenu = () => {
    void (async () => {
      const current = listProviders();
      if (!current.some((p) => p.apiKey && p.baseURL)) return;
      const refreshed = await refreshStaleProviders(current);
      setProviders(refreshed);
      // 刷新后列表里多了模型：把「列表首项」作为当前选择，避免空着
      setSelection((prev) => {
        if (prev) return prev;
        return resolveActiveSelection(refreshed);
      });
    })();
  };

  const handleSelectModel = (value: string) => {
    // 列表里的模型：直接采用
    const picked = findModelOption(value, groups);
    if (picked) {
      // 选中即记住（按提供商记忆，并记为当前选择）
      saveSelection({ providerId: picked.providerId, model: picked.model });
      setSelection({ providerId: picked.providerId, model: picked.model });
      return;
    }
    // 手动输入的自定义模型名：挂到当前选择的提供商下（没有则第一个可用的）
    const providerId =
      selection?.providerId ??
      providers.find((p) => p.apiKey && p.baseURL)?.id ??
      null;
    const model = value.trim();
    if (!providerId || !model) return;
    saveSelection({ providerId, model });
    setSelection({ providerId, model });
  };

  /**
   * 自定义模型名：搜索不到时把输入内容作为模型名（挂到当前选择的提供商下）。
   * 选择框会把输入原样回传，交给 handleSelectModel 记忆。
   */
  const customModelLabel = (query: string): string | null => {
    const name = query.trim();
    if (!name) return null;
    const provider =
      providers.find((p) => p.id === selection?.providerId) ??
      providers.find((p) => p.apiKey && p.baseURL);
    if (!provider) return null;
    const providerName = provider.name;
    return `使用自定义模型「${name}」· ${providerName}`;
  };

  const selectedDisplay = activeOption
    ? activeOption.model
    : (selection?.model ?? '');

  const canSubmit = !isLoading && prompt.trim().length > 0;

  const handleSubmit = async () => {
    if (!prompt.trim()) return;

    // 没有可用的模型配置：不关对话框，直接引导去设置
    // （模型栏已经写明缺哪几项，这里不再额外弹一句重复的提示）
    if (!configured || !selection || !onOpenModelSettings) {
      onOpenModelSettings?.();
      return;
    }

    const text = prompt.trim();

    if (mode === 'frame' && onStartFrameByFrame) {
      const provider = providers.find((p) => p.id === selection.providerId);
      if (!provider?.baseURL.trim() || !provider.apiKey.trim()) {
        setError('请先在设置里完善 API 地址与 API Key');
        return;
      }
      setError(null);
      setPrompt('');
      setResponse(null);
      onClose();
      onStartFrameByFrame(text, editSelection ? editableIds : undefined);
      setEditSelection(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    setResponse(null);

    try {
      const result = await aiService(
        text,
        selection.providerId,
        selection.model,
      );
      setResponse(result);
    } catch (err) {
      console.error('处理 AI 响应时出错:', err);
      setError(describeAIError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleClose = () => {
    setEditSelection(false);
    setPrompt('');
    setResponse(null);
    setError(null);
    onClose();
  };

  const handleInsert = () => {
    if (!response?.elements) return;

    const selectedElementIds: Record<string, boolean> = {};

    // 计算所有新元素的边界框
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    // 查找AI生成元素的边界
    response.elements.forEach((element) => {
      const x = element.x ?? 0;
      const y = element.y ?? 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + (element.width || 0) > maxX) maxX = x + (element.width || 0);
      if (y + (element.height || 0) > maxY) maxY = y + (element.height || 0);
    });

    // 计算整体宽度和高度
    const groupWidth = maxX - minX;
    const groupHeight = maxY - minY;

    // 检查画布上现有元素的位置，找到一个合适的插入位置
    const findSuitablePosition = () => {
      // 默认位置（可以是画布的中心或自定义起始位置）
      const posX = 100;
      const posY = 100;

      // 检查位置是否合适（不与现有元素重叠）
      const isPositionSuitable = (x: number, y: number) => {
        // 检查新插入组的边界框
        const newGroupBounds = {
          left: x,
          top: y,
          right: x + groupWidth,
          bottom: y + groupHeight,
        };

        // 检查是否与现有元素重叠
        for (const element of elements) {
          const elementBounds = {
            left: element.x,
            top: element.y,
            right: element.x + (element.width || 0),
            bottom: element.y + (element.height || 0),
          };

          // 简单的矩形重叠检测
          if (
            !(
              newGroupBounds.right < elementBounds.left ||
              newGroupBounds.left > elementBounds.right ||
              newGroupBounds.bottom < elementBounds.top ||
              newGroupBounds.top > elementBounds.bottom
            )
          ) {
            return false; // 有重叠
          }
        }

        return true; // 没有重叠
      };

      // 网格搜索可用位置
      const gridSize = 100; // 搜索步长
      const maxAttempts = 20; // 最大尝试次数

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        // 在画布上不同位置尝试
        for (
          let offsetY = 0;
          offsetY <= attempt * gridSize;
          offsetY += gridSize
        ) {
          for (
            let offsetX = 0;
            offsetX <= attempt * gridSize;
            offsetX += gridSize
          ) {
            // 尝试右下方向
            if (isPositionSuitable(posX + offsetX, posY + offsetY)) {
              return { x: posX + offsetX, y: posY + offsetY };
            }

            // 尝试左下方向
            if (
              offsetX > 0 &&
              isPositionSuitable(posX - offsetX, posY + offsetY)
            ) {
              return { x: posX - offsetX, y: posY + offsetY };
            }

            // 尝试右上方向
            if (
              offsetY > 0 &&
              isPositionSuitable(posX + offsetX, posY - offsetY)
            ) {
              return { x: posX + offsetX, y: posY - offsetY };
            }

            // 尝试左上方向
            if (
              offsetX > 0 &&
              offsetY > 0 &&
              isPositionSuitable(posX - offsetX, posY - offsetY)
            ) {
              return { x: posX - offsetX, y: posY - offsetY };
            }
          }
        }
      }

      // 如果实在找不到合适位置，返回默认位置或随机位置
      return { x: posX + Math.random() * 200, y: posY + Math.random() * 200 };
    };

    // 获取合适的位置
    const suitablePosition = findSuitablePosition();

    // 计算偏移量
    const offsetX = suitablePosition.x - minX;
    const offsetY = suitablePosition.y - minY;

    response.elements.forEach((element) => {
      // 生成随机ID，确保不会与现有元素冲突
      const randomId = `element-${Date.now()}-${Math.random()
        .toString(36)
        .substring(2, 9)}`;

      // 补全缺省字段后替换 ID 并调整位置（与逐帧绘制共用同一套规范化逻辑）
      const elementWithNewId = createElementFromAI(
        element as unknown as Record<string, unknown>,
        randomId,
      );
      elementWithNewId.x += offsetX;
      elementWithNewId.y += offsetY;

      addElement(elementWithNewId);
      if (collaborationSession?.isConnected) {
        collaborationService.addElement(elementWithNewId);
      }
      selectedElementIds[randomId] = true;
    });

    setSelectedElementIds(selectedElementIds);
    onClose();
  };

  // Ctrl/Cmd + Enter 提交（普通 Enter 保留为换行，方便写多行描述）
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (!isLoading && prompt.trim()) {
        handleSubmit();
      }
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      width={780}
      title="AI 画板助手"
      icon={
        <span className="lk-modal-icon">
          <SparklesIcon size={18} />
        </span>
      }
      headerExtra={
        <div
          className="lk-segmented lk-segmented-lg"
          role="radiogroup"
          aria-label="生成方式"
        >
          {(
            [
              { value: 'frame', label: '逐帧绘制' },
              { value: 'insert', label: '一次性插入' },
            ] as const
          ).map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={mode === item.value}
              className="lk-segmented-item"
              onClick={() => {
                setMode(item.value);
                setEditSelection(false);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      }
      footer={
        <>
          <button type="button" className="lk-btn" onClick={handleClose}>
            取消
          </button>
          {mode === 'insert' ? (
            <button
              type="button"
              className="lk-btn"
              onClick={handleInsert}
              disabled={isLoading || !response}
            >
              插入到画板
            </button>
          ) : null}
          <button
            type="button"
            className="lk-btn lk-btn-primary"
            onClick={handleSubmit}
            disabled={!canSubmit}
            title={
              !configured
                ? '请先完成模型设置'
                : !prompt.trim()
                  ? '请输入需求'
                  : undefined
            }
          >
            {isLoading ? (
              <span className="lk-spinner" aria-hidden="true" />
            ) : null}
            {mode === 'frame'
              ? editSelection
                ? '修改选中图形'
                : '开始逐帧绘制'
              : '生成预览'}
          </button>
        </>
      }
    >
      <div className="lk-ai-dialog">
        {editableIds.length > 0 && (
          <fieldset className="lk-segmented lk-ai-scope" aria-label="绘制范围">
            <button
              type="button"
              className="lk-segmented-item"
              aria-pressed={!editSelection}
              onClick={() => setEditSelection(false)}
            >
              新绘制
            </button>
            <button
              type="button"
              className="lk-segmented-item"
              aria-pressed={editSelection}
              onClick={() => setEditSelection(true)}
            >
              编辑选中（{editableIds.length}）
            </button>
          </fieldset>
        )}
        <div className="lk-ai-prompt-wrap">
          <textarea
            ref={promptRef}
            className="lk-textarea lk-ai-prompt"
            value={prompt}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
              setPrompt(e.target.value)
            }
            onKeyDown={handleKeyDown}
            placeholder={
              editSelection
                ? '描述要改的地方，例如：把头部填成和身体一样的绿色'
                : mode === 'frame'
                  ? '描述你想画的图，例如：画一个太阳、两朵云和一座山的风景'
                  : '请输入你的需求…'
            }
            disabled={isLoading}
            rows={4}
          />
          {/* 麦克风放在输入框内右上角：和输入行为在同一处，不用往下面找 */}
          <div className="lk-ai-prompt-tools">
            <MicButton voice={voice} size="sm" disabled={isLoading} />
          </div>
        </div>

        {/* 实时转写预览：说话时把中间结果灰显在输入框下方 */}
        {voice.isRecording || interimText ? (
          <div className="lk-ai-interim" aria-live="polite">
            <span className="lk-ai-interim-dot" aria-hidden="true" />
            {interimText || '正在听…'}
          </div>
        ) : null}

        {/* 当前语音引擎不可用时，给出一键切换建议，而不是让用户干瞪眼 */}
        {voice.fallback ? (
          <div className="lk-ai-voice-fallback">
            <span>
              当前语音引擎不可用，可切换到 「
              {VOICE_ENGINE_LABELS[voice.fallback.engineId].label}」
            </span>
            <button
              type="button"
              className="lk-btn lk-btn-primary lk-btn-sm"
              onClick={() => {
                const suggested = voice.fallback?.engineId;
                if (!suggested) return;
                saveVoiceConfig({ ...getVoiceConfig(), engineId: suggested });
                toast.success('已切换语音引擎，请再试一次');
                window.location.reload();
              }}
            >
              切换
            </button>
          </div>
        ) : null}

        {/* 模型选择：所有已配置提供商的模型按提供商分组，可搜索、可自定义 */}
        <div className={`lk-ai-model-bar ${configured ? '' : 'is-missing'}`}>
          {hasProviders ? (
            <>
              <div className="lk-ai-model-picker">
                <Select
                  value={
                    selection
                      ? modelOptionValue(selection.providerId, selection.model)
                      : ''
                  }
                  displayValue={selectedDisplay || undefined}
                  groups={groups.map((group) => ({
                    group: group.group,
                    options: group.options.map((option) => ({
                      value: option.value,
                      label: option.model,
                    })),
                  }))}
                  onChange={handleSelectModel}
                  onOpen={handleOpenModelMenu}
                  searchable
                  customOption={customModelLabel}
                  placeholder={
                    awaitingModels ? '正在获取模型列表…' : '选择模型'
                  }
                  emptyText={
                    awaitingModels
                      ? '还没有拿到模型列表：可在上方输入框直接填写模型名'
                      : '没有匹配的模型'
                  }
                  aria-label="选择模型"
                />
              </div>
              <button
                type="button"
                className="lk-btn lk-btn-ghost lk-btn-sm lk-ai-model-settings"
                onClick={onOpenModelSettings}
              >
                管理
              </button>
            </>
          ) : (
            <>
              <span className="lk-ai-model-missing">尚未配置 API 提供商</span>
              <button
                type="button"
                className="lk-btn lk-btn-primary lk-btn-sm"
                onClick={onOpenModelSettings}
              >
                去配置
              </button>
            </>
          )}
        </div>

        {mode === 'frame' ? (
          <div className="lk-ai-pref-row">
            <div className="lk-ai-pref-info">
              <span className="lk-ai-pref-title">画完后自动微调</span>
              <span className="lk-hint">
                静默优化排版，过程中随时可点「满意了，直接保留」打断
              </span>
            </div>
            <div
              className="lk-segmented lk-ai-pref-control"
              role="radiogroup"
              aria-label="自动微调次数"
            >
              {AUTO_ADJUST_ROUND_OPTIONS.map((rounds) => (
                <button
                  key={rounds}
                  type="button"
                  className="lk-segmented-item"
                  aria-pressed={autoAdjustRounds === rounds}
                  onClick={() =>
                    setAutoAdjustRoundsState(setAutoAdjustRounds(rounds))
                  }
                >
                  {rounds === 0 ? '关闭' : `${rounds} 次`}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {isLoading && (
          <div className="lk-ai-loading">
            <span className="lk-spinner" aria-hidden="true" />
            正在生成…
          </div>
        )}

        {error && <div className="lk-alert lk-alert-danger">{error}</div>}
        {!error && frameError && (
          <div className="lk-alert lk-alert-danger">
            上次逐帧绘制失败：{frameError}
          </div>
        )}

        {response && (
          <div className="lk-ai-result">
            <div className="lk-ai-summary">{response.summary}</div>
            <PreviewCanvas
              elements={response.elements}
              width={700}
              height={340}
            />
            <details className="lk-ai-raw">
              <summary>查看原始数据</summary>
              <pre>{JSON.stringify(response.elements, null, 2)}</pre>
            </details>
          </div>
        )}
      </div>
    </Modal>
  );
};
