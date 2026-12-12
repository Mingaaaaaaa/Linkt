import type React from 'react';
import { useEffect, useState } from 'react';
import type {
  CollaborationSession,
  collaborationService,
} from '../../services/CollaborationService';
import { useCanvasStore } from '../../store';
import { SparklesIcon } from '../../ui/icons';
import { Modal } from '../../ui/Modal';
import {
  type AIConnection,
  type ApiProtocol,
  BASE_URL_PRESETS,
  createModelFromConnection,
  getConnection,
  isConnectionComplete,
  missingConnectionFields,
  PROTOCOL_LABELS,
  setConnection as saveConnectionToStorage,
} from './ai';
import { createElementFromAI } from './ai/frame/elementFactory';
import { getGenerateText } from './ai/generate';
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
  onStartFrameByFrame?: (prompt: string) => void;
  /** 最近一次逐帧绘制出错信息 */
  frameError?: string | null;
}

// 动态 AI 服务调用
const aiService = async (
  prompt: string,
): Promise<{ summary: string; elements: AIDrawElement[] }> => {
  try {
    const model = createModelFromConnection(getConnection());
    if (!model) {
      throw new Error('AI 配置不完整，请先填写 API 地址、Key 和模型名');
    }

    const generateText = await getGenerateText();
    const { text } = await generateText({
      model,
      prompt: `${SYSTEM_PROMPT}\n\n用户需输入：${prompt}`,
    });

    const result = JSON.parse(text) as {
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
}) => {
  const [prompt, setPrompt] = useState('');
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

  // 草稿配置：关闭对话框时不保存，点“保存配置”才落盘
  const [connection, setConnection] = useState<AIConnection>(() =>
    getConnection(),
  );
  const [showConnection, setShowConnection] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const addElement = useCanvasStore((state) => state.addElement);
  const setSelectedElementIds = useCanvasStore(
    (state) => state.setSelectedElementIds,
  );
  const elements = useCanvasStore((state) => state.elements);

  const connectionReady = isConnectionComplete(connection);
  // 提交前拦截未完成的配置，给出明确提示
  const canSubmit = !isLoading && prompt.trim().length > 0 && connectionReady;

  // 打开对话框时从存储同步一次
  useEffect(() => {
    if (!open) return;
    const stored = getConnection();
    setConnection(stored);
    // 缺少任一必填项时直接展开配置区
    setShowConnection(!isConnectionComplete(stored));
    setSavedNotice(false);
    setError(null);
  }, [open]);

  const patchConnection = (patch: Partial<AIConnection>) => {
    setConnection((prev) => ({ ...prev, ...patch }));
    setSavedNotice(false);
  };

  const handleSaveConnection = () => {
    const normalized: AIConnection = {
      ...connection,
      baseURL: connection.baseURL.trim(),
    };
    setConnection(normalized);
    saveConnectionToStorage(normalized);
    if (isConnectionComplete(normalized)) {
      setSavedNotice(true);
      setShowConnection(false);
      setError(null);
    } else {
      setSavedNotice(false);
      setError(`还缺少：${missingConnectionFields(normalized).join('、')}`);
    }
  };

  const applyPreset = (preset: (typeof BASE_URL_PRESETS)[number]) => {
    const protocol: ApiProtocol =
      preset.label === 'Anthropic' ? 'anthropic' : 'openai';
    patchConnection({
      baseURL: preset.baseURL,
      model: preset.model,
      protocol,
    });
  };

  const handleSubmit = async () => {
    if (!prompt.trim()) return;

    // 逐帧模式：把请求交给画布上的播放器，关闭对话框让用户看到绘制过程
    if (mode === 'frame' && onStartFrameByFrame) {
      const text = prompt.trim();
      setPrompt('');
      setResponse(null);
      setError(null);
      onClose();
      onStartFrameByFrame(text);
      return;
    }

    setIsLoading(true);
    setError(null);
    setResponse(null);

    try {
      const result = await aiService(prompt);
      setResponse(result);
    } catch (err) {
      console.error('处理 AI 响应时出错:', err);
      setError(
        err instanceof Error ? err.message : 'AI 服务暂时不可用，请稍后再试',
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleClose = () => {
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
              onClick={() => setMode(item.value)}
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
              !connectionReady
                ? '请先完成模型接口配置'
                : !prompt.trim()
                  ? '请输入需求'
                  : undefined
            }
          >
            {isLoading ? (
              <span className="lk-spinner" aria-hidden="true" />
            ) : null}
            {mode === 'frame' ? '开始逐帧绘制' : '生成预览'}
          </button>
        </>
      }
    >
      <div className="lk-ai-dialog">
        <p className="lk-hint">
          {mode === 'frame'
            ? 'AI 会像人一样在画布上一步步作画，过程中可以暂停、单步或调整速度。'
            : '先生成预览，确认效果后再整体插入到画板。'}
        </p>

        <textarea
          className="lk-textarea lk-ai-prompt"
          value={prompt}
          onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
            setPrompt(e.target.value)
          }
          onKeyDown={handleKeyDown}
          placeholder={
            mode === 'frame'
              ? '描述你想画的图，例如：画一个太阳、两朵云和一座山的风景'
              : '请输入你的需求…'
          }
          disabled={isLoading}
          rows={4}
        />
        <div className="lk-ai-prompt-footer">
          <span className="lk-hint">
            Ctrl / ⌘ + Enter 提交 · 提交后开始
            {mode === 'frame' ? '逐帧绘制' : '生成'}
          </span>
        </div>

        <div className="lk-ai-settings">
          {connectionReady && !showConnection ? (
            <div className="lk-conn-summary">
              <div className="lk-conn-main">
                <span className="lk-key-state is-saved">已配置</span>
                <span className="lk-conn-model">{connection.model}</span>
                <span className="lk-chip">
                  {PROTOCOL_LABELS[connection.protocol]}
                </span>
              </div>
              <div className="lk-conn-url">{connection.baseURL}</div>
              <div className="lk-conn-actions">
                <button
                  type="button"
                  className="lk-btn lk-btn-ghost lk-btn-sm"
                  onClick={() => setShowConnection(true)}
                >
                  修改配置
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="lk-conn-head">
                <span className="lk-label" style={{ margin: 0 }}>
                  模型接口配置
                </span>
                <span className="lk-hint">
                  只需 API 地址 + Key + 模型名，任何兼容接口都能用
                </span>
              </div>

              <label className="lk-field lk-field-grow">
                <span className="lk-label">API 地址</span>
                <input
                  className="lk-input"
                  type="url"
                  value={connection.baseURL}
                  onChange={(e) => patchConnection({ baseURL: e.target.value })}
                  placeholder="https://api.example.com/v1"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>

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

              <label className="lk-field lk-field-grow">
                <span className="lk-label">API Key</span>
                <input
                  className="lk-input"
                  type="password"
                  value={connection.apiKey}
                  onChange={(e) => patchConnection({ apiKey: e.target.value })}
                  placeholder="sk-..."
                  autoComplete="off"
                />
              </label>

              <label className="lk-field">
                <span className="lk-label">接口格式</span>
                <select
                  className="lk-select"
                  value={connection.protocol}
                  onChange={(e) =>
                    patchConnection({ protocol: e.target.value as ApiProtocol })
                  }
                >
                  <option value="openai">
                    OpenAI 兼容（/chat/completions）
                  </option>
                  <option value="anthropic">Anthropic（/v1/messages）</option>
                </select>
              </label>

              <label className="lk-field">
                <span className="lk-label">模型名</span>
                <input
                  className="lk-input"
                  type="text"
                  value={connection.model}
                  onChange={(e) => patchConnection({ model: e.target.value })}
                  placeholder="deepseek-chat / gpt-4o-mini / claude-sonnet-4-…"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>

              <div className="lk-conn-footer">
                <span className="lk-hint">
                  仅保存在本机浏览器；地址填服务根路径即可（如 .../v1）
                </span>
                <button
                  type="button"
                  className="lk-btn lk-btn-primary lk-btn-sm"
                  onClick={handleSaveConnection}
                >
                  保存配置
                </button>
              </div>
            </>
          )}

          {savedNotice ? (
            <div className="lk-alert lk-alert-success">
              配置已保存，可以直接开始绘制
            </div>
          ) : null}
        </div>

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
