import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useCanvasStore } from '../../../../store';
import { useBoardStore } from '../../../../store/boards';
import {
  CloseIcon,
  createIcon,
  PlusIcon,
  SparklesIcon,
  StopIcon,
} from '../../../../ui/icons';
import { Select } from '../../../../ui/Select';
import { toast } from '../../../../ui/Toast';
import {
  getVoiceConfig,
  MicButton,
  mergeTranscript,
  useVoiceInput,
} from '../../../../voice';
import {
  AUTO_ADJUST_ROUND_OPTIONS,
  buildModelGroups,
  findModelOption,
  getAutoAdjustRounds,
  listProviders,
  modelOptionValue,
  refreshStaleProviders,
  resolveActiveSelection,
  saveSelection,
  setAutoAdjustRounds,
} from '../config';
import type { FramePlaybackController } from '../frame';
import { Attachments, acceptedFiles, validateFiles } from './Attachments';
import { useHistory } from './history';
import { requestTurn } from './request';
import { placeNewDrawing, resolveScope, type Scope } from './scope';
import type { Turn } from './thread';
import './chat.css';

interface Props {
  boardId: string;
  configuring: boolean;
  open: boolean;
  playback: FramePlaybackController;
  onClose: () => void;
  onSettings: () => void;
  onVoiceSettings: () => void;
  onResize: (width: number) => void;
}

const HistoryIcon = createIcon(
  <path d="M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2" />,
);
function readSettings() {
  const providers = listProviders();
  const selection = resolveActiveSelection(providers);
  const provider =
    providers.find((item) => item.id === selection?.providerId) ??
    providers.find((item) => item.apiKey && item.baseURL);
  const groups = buildModelGroups(providers);
  const options = groups.map((group) => ({
    ...group,
    options: group.options.map((option) => ({
      value: option.value,
      label: option.model,
    })),
  }));
  return {
    groups,
    options,
    provider: provider && { id: provider.id, name: provider.name },
    model: selection?.model,
    selected: selection
      ? modelOptionValue(selection.providerId, selection.model)
      : '',
    voiceConfig: getVoiceConfig(),
  };
}
const AttachIcon = createIcon(
  <path d="M20 11 11 20a6 6 0 0 1-8-8l10-10a4 4 0 1 1 6 6L9 18a2 2 0 0 1-3-3l9-9" />,
);
const SettingsIcon = createIcon(
  <>
    <path d="M3 7h4m5 0h9M3 17h9m5 0h4" />
    <circle cx="9.5" cy="7" r="2.5" />
    <circle cx="14.5" cy="17" r="2.5" />
  </>,
);
const SendIcon = createIcon(<path d="M12 20V4m-7 7 7-7 7 7" />);
function Usage({ stats }: { stats: NonNullable<Turn['stats']> }) {
  const { durationMs, inputTokens, outputTokens, totalTokens } = stats;
  const seconds = durationMs / 1000;
  const total = totalTokens ?? (inputTokens != null && outputTokens != null ? inputTokens + outputTokens : undefined);
  return (
    <div className="lk-chat-usage">
      {seconds < 0.1 ? '<0.1' : seconds.toFixed(1)} 秒
      {total != null && ` · ${total.toLocaleString()} tokens`}
      {outputTokens != null && seconds > 0 && ` · ${(outputTokens / seconds).toFixed(1)} TPS`}
    </div>
  );
}

const Message = memo(({ turn }: { turn: Turn }) => (
  <article className="lk-turn">
    <Attachments files={turn.files} />
    <div className="lk-chat-user">{turn.prompt}</div>
    <div className="lk-chat-answer">{turn.answer}</div>
    {turn.steps ? (
      <small>
        {turn.status === 'undone' ? '已撤销' : `${turn.steps} 个绘制步骤`}
      </small>
    ) : null}
    {turn.stats && <Usage stats={turn.stats} />}
  </article>
));

export default function ChatSidebar({
  boardId,
  open,
  configuring,
  playback,
  onClose,
  onSettings,
  onVoiceSettings,
  onResize,
}: Props) {
  const { thread, setThread, switchThread, titles, ready, failed } =
    useHistory(boardId);
  const [history, setHistory] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const attach = (added: FileList) => {
    const combined = [...files, ...Array.from(added)];
    const error = validateFiles(combined);
    if (error) return toast.error(error);
    setFiles(combined);
    input.current?.focus();
  };
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<Turn | null>(null);
  const [received, setReceived] = useState(0);
  const [active, setActive] = useState('');
  const [settings, setSettings] = useState(false);
  const [rounds, setRounds] = useState(getAutoAdjustRounds);
  const [limit, setLimit] = useState(30);
  const abort = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [
    { groups, options, selected, provider, model, voiceConfig },
    refreshModel,
  ] = useState(readSettings);
  useEffect(() => {
    if (!configuring) refreshModel(readSettings());
  }, [configuring]);
  const voice = useVoiceInput({
    config: voiceConfig,
    onError: (error) => {
      if (error.code === 'engine-not-configured') {
        onVoiceSettings();
        return;
      }
      toast.error(error.message);
    },
    onTranscript: ({ text }) => {
      const field = input.current;
      const result = mergeTranscript(
        draft,
        text,
        field?.selectionStart,
        field?.selectionEnd,
      );
      setDraft(result.text);
      requestAnimationFrame(() => {
        field?.focus();
        field?.setSelectionRange(result.caret, result.caret);
      });
    },
  });
  useEffect(() => {
    if (!open) voice.cancel();
  }, [open, voice.cancel]);
  const { state } = playback;
  const running =
    state.status === 'playing' ||
    state.status === 'paused' ||
    playback.isCritiquing ||
    playback.isLoading;
  const selection = useCanvasStore((store) => store.selectedElementIds);
  const selectedIds = useMemo(
    () => Object.keys(selection).filter((id) => selection[id]),
    [selection],
  );
  const previousIds = useMemo(() => {
    for (let index = thread.turns.length - 1; index >= 0; index--) {
      const turn = thread.turns[index];
      if (turn.status === 'done' && turn.artwork?.length) return turn.artwork;
    }
    return [];
  }, [thread]);
  const [reference, setReference] = useState<Scope>();
  const scope =
    reference ??
    (selectedIds.length ? 'selection' : previousIds.length ? 'last' : 'new');
  const scene = useCanvasStore((store) => store.elements);
  const finished = useRef<typeof scene | null>(null);
  const stale = !!finished.current && finished.current !== scene && !running;
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (open && ready) {
      input.current?.focus();
      const container = list.current;
      if (container) container.scrollTop = container.scrollHeight;
    }
  }, [open, ready]);
  const pinned = useRef(true);
  useEffect(() => {
    const container = list.current;
    if (!container || !open || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) container.scrollTop = container.scrollHeight;
    });
    observer.observe(container);
    if (container.firstElementChild)
      observer.observe(container.firstElementChild);
    return () => observer.disconnect();
  }, [open]);
  useEffect(() => {
    if (
      !active ||
      !['completed', 'cancelled', 'error'].includes(state.status) ||
      playback.isCritiquing
    )
      return;
    playback.closeBatch();
    finished.current = useCanvasStore.getState().elements;
    const artwork = playback.player.getArtwork().map((element) => element.id);
    const status =
      state.status === 'completed'
        ? 'done'
        : state.status === 'error'
          ? 'error'
          : 'stopped';
    setThread((previous) => ({
      ...previous,
      turns: previous.turns.map((turn) =>
        turn.id === active
          ? {
              ...turn,
              status,
              artwork: turn.artwork?.length
                ? [...new Set([...turn.artwork, ...artwork])]
                : artwork,
            }
          : turn,
      ),
    }));
  }, [
    active,
    state.status,
    playback.player,
    playback.isCritiquing,
    playback.closeBatch,
    setThread,
  ]);
  const scroll = () =>
    requestAnimationFrame(() => {
      const container = list.current;
      if (container) container.scrollTop = container.scrollHeight;
    });
  const send = async (prompt: string) => {
    if (
      !ready ||
      !prompt.trim() ||
      abort.current ||
      running ||
      voice.isRecording
    )
      return;
    if (!selected) return onSettings();
    const controller = new AbortController();
    abort.current = controller;
    const turn: Turn = {
      id: crypto.randomUUID(),
      prompt: prompt.trim(),
      answer: '',
      status: 'done',
      files,
    };
    setPending(turn);
    setReceived(0);
    setDraft('');
    setFiles([]);
    scroll();
    let started = false;
    let offset: number | undefined;
    const current = () =>
      abort.current === controller &&
      useBoardStore.getState().activeBoardId === boardId;
    try {
      const store = useCanvasStore.getState();
      const targets = resolveScope(
        scope,
        store.getNonDeletedElements(),
        scope === 'last' ? previousIds : selectedIds,
        store,
      );
      const canStream = scope !== 'board' && scope !== 'viewport';
      const applied = new Set<string>();
      const apply = (
        { plan, session, ids }: Omit<Awaited<ReturnType<typeof requestTurn>>, 'stats'>,
        streaming: boolean,
      ) => {
        if (!current() || controller.signal.aborted || !plan.steps.length)
          return;
        if (
          targets.some(
            (element) =>
              ids.includes(element.id) &&
              !applied.has(element.id) &&
              useCanvasStore.getState().scene.getElementById(element.id) !==
                element,
          )
        )
          throw new Error('引用已变化，请重新发送');
        for (const id of ids) applied.add(id);
        if (scope === 'new')
          offset =
            placeNewDrawing(plan, store.getNonDeletedElements(), offset) ?? 0;
        turn.steps = plan.steps.length;
        if (started) {
          playback.player.extend(plan, ids);
          return;
        }
        finished.current = null;
        setActive(turn.id);
        playback.playTurn(
          plan,
          ids,
          session,
          streaming ? controller : undefined,
        );
        started = true;
      };
      const result = await requestTurn(
        thread,
        turn.prompt,
        targets,
        controller.signal,
        (answer) => {
          if (!controller.signal.aborted) setPending({ ...turn, answer });
        },
        files,
        canStream ? (value) => apply(value, true) : undefined,
        setReceived,
      );
      const { plan, ids } = result;
      controller.signal.throwIfAborted();
      if (useBoardStore.getState().activeBoardId !== boardId) return;
      turn.answer = plan.summary;
      turn.stats = result.stats;
      if (plan.steps.length) {
        if (
          (scope === 'board' || scope === 'viewport') &&
          ids.length &&
          !window.confirm(`本轮将操作 ${ids.length} 个已有图形，确认应用？`)
        ) {
          turn.status = 'stopped';
          turn.answer = '已取消，画板未修改';
          return;
        }
        if (scope === 'last') turn.artwork = previousIds;
        apply(result, false);
        playback.finishStream(controller, ids);
      }
    } catch (error) {
      const stopped = controller.signal.aborted;
      if (started && current()) {
        playback.cancel();
        turn.steps = playback.player.getExecutedCount();
        turn.artwork = playback.player
          .getArtwork()
          .map((element) => element.id);
      }
      turn.status = stopped ? 'stopped' : 'error';
      turn.answer = stopped
        ? '已停止'
        : started
          ? `生成中断，已保留 ${turn.steps} 步`
          : error instanceof Error
            ? error.message
            : '请求失败，请重试';
    } finally {
      if (
        abort.current === controller &&
        useBoardStore.getState().activeBoardId === boardId
      ) {
        abort.current = null;
        setPending(null);
        setReference(undefined);
        setThread((previous) => ({
          ...previous,
          turns: [...previous.turns, turn],
        }));
        scroll();
      }
    }
  };
  const reset = (id?: string) => {
    voice.cancel();
    playback.close();
    void switchThread(id);
    setHistory(false);
    setActive('');
    setDraft('');
    setFiles([]);
    setReference(undefined);
    setLimit(30);
  };
  return (
    <aside
      hidden={!open}
      className="lk-chat"
      aria-label="画板对话"
      data-lk-floating
      onPaste={(event) => {
        event.stopPropagation();
        if (event.clipboardData.files.length) {
          event.preventDefault();
          attach(event.clipboardData.files);
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        attach(event.dataTransfer.files);
      }}
    >
      <button
        type="button"
        className="lk-chat-grip"
        aria-label="调整侧栏宽度"
        onPointerDown={(event) =>
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.style.transform = `translateX(${event.clientX - (event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0)}px)`;
        }}
        onPointerUp={(event) => {
          event.currentTarget.style.transform = '';
          onResize(window.innerWidth - event.clientX);
        }}
        onPointerCancel={(event) => {
          event.currentTarget.style.transform = '';
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
            onResize(
              (event.currentTarget.parentElement?.clientWidth ?? 380) +
                (event.key === 'ArrowLeft' ? 24 : -24),
            );
        }}
      />
      <header>
        <SparklesIcon size={18} />
        <strong>画板对话</strong>
        <button
          type="button"
          className="lk-icon-btn"
          title="对话历史"
          aria-label="对话历史"
          aria-expanded={history}
          disabled={!ready || !!pending || running}
          onClick={() => setHistory(!history)}
        >
          <HistoryIcon size={17} />
        </button>
        <button
          type="button"
          className="lk-icon-btn"
          title="新对话"
          aria-label="新对话"
          disabled={!ready || !!pending || running}
          onClick={() => reset()}
        >
          <PlusIcon size={17} />
        </button>
        <button
          type="button"
          className="lk-icon-btn"
          title="收起侧栏"
          aria-label="收起侧栏"
          onClick={onClose}
        >
          <CloseIcon size={17} />
        </button>
      </header>
      {history && (
        <section className="lk-chat-history">
          {!titles.length
            ? '这个画板还没有历史对话'
            : titles.map((entry) => (
                <button
                  type="button"
                  className="lk-btn lk-btn-ghost"
                  key={entry.id}
                  onClick={() => reset(entry.id)}
                >
                  {entry.title}
                </button>
              ))}
        </section>
      )}
      {failed && <div role="alert">历史存储不可用，本次对话仅临时保留</div>}
      <div
        ref={list}
        className="lk-chat-list"
        onScroll={(event) => {
          const container = event.currentTarget;
          pinned.current =
            container.scrollHeight -
              container.clientHeight -
              container.scrollTop <
            30;
        }}
      >
        <div>
          {!thread.turns.length && !pending && (
            <div className="lk-chat-empty">
              <div className="lk-chat-symbol">
                <SparklesIcon size={24} />
              </div>
              <h2>想画点什么？</h2>
              <p>描述你的想法，或选中图形继续修改。</p>
              {[
                '画一张订单审核流程图',
                '画一只正在写代码的小鳄鱼',
                '帮我分析这张图的结构',
              ].map((text) => (
                <button
                  type="button"
                  key={text}
                  onClick={() => {
                    setDraft(text);
                    input.current?.focus();
                  }}
                >
                  {text}
                  <span>↗</span>
                </button>
              ))}
            </div>
          )}
          {thread.turns.length > limit && (
            <button
              type="button"
              className="lk-btn lk-btn-ghost"
              onClick={() => setLimit((count) => count + 30)}
            >
              加载更早消息
            </button>
          )}
          {thread.turns.slice(-limit).map((turn) => (
            <div key={turn.id}>
              <Message turn={turn} />
              {active === turn.id &&
                !pending &&
                !stale &&
                playback.hasSession && (
                  <section className="lk-chat-task">
                    <strong>
                      {playback.isCritiquing
                        ? '微调中'
                        : state.status === 'completed'
                          ? '绘制完成'
                          : state.status === 'paused'
                            ? '已暂停'
                            : state.status === 'cancelled'
                              ? '已停止'
                              : state.status === 'error'
                                ? '绘制失败'
                                : '正在绘制'}{' '}
                      · {state.currentIndex}/{state.total}
                    </strong>
                    <progress
                      value={
                        state.currentIndex +
                        (state.status === 'playing' ? state.progress : 0)
                      }
                      max={state.total || 1}
                    />
                    <div>{state.error || state.narration}</div>
                    <div className="lk-chat-row">
                      <button
                        type="button"
                        className="lk-btn lk-btn-sm"
                        disabled={playback.isCritiquing}
                        onClick={
                          state.status === 'playing'
                            ? playback.pause
                            : playback.play
                        }
                      >
                        {state.status === 'playing'
                          ? '暂停'
                          : state.status === 'paused'
                            ? '继续'
                            : '回放'}
                      </button>
                      <button
                        type="button"
                        className="lk-btn lk-btn-sm"
                        onClick={() => {
                          playback.rollback();
                          setActive('');
                          setThread((previous) => ({
                            ...previous,
                            turns: previous.turns.map((item) =>
                              item.id === turn.id
                                ? { ...item, status: 'undone' }
                                : item,
                            ),
                          }));
                        }}
                      >
                        撤销本轮
                      </button>
                      <Select
                        aria-label="播放速度"
                        value={String(state.speed)}
                        options={[0.5, 1, 1.5, 2, 3].map((speed) => ({
                          value: String(speed),
                          label: `${speed}x`,
                        }))}
                        onChange={(value) => playback.setSpeed(Number(value))}
                      />
                    </div>
                  </section>
                )}
            </div>
          ))}
          {pending && (
            <div aria-live="polite">
              <Attachments files={pending.files} />
              <div className="lk-chat-user">{pending.prompt}</div>
              <div className="lk-chat-answer">{pending.answer}</div>
              <section className="lk-live-draw" role="status">
                <span className="lk-live-dot" />
                {active === pending.id ? (
                  <>
                    <span>
                      {state.status === 'paused' && !state.awaitingMore
                        ? '已暂停'
                        : state.awaitingMore
                          ? `已画 ${state.currentIndex} 步，正在生成下一步`
                          : `第 ${state.currentIndex + 1} 步 · ${state.narration}`}
                    </span>
                    {!state.awaitingMore && (
                      <button
                        type="button"
                        className="lk-btn lk-btn-sm"
                        onClick={
                          state.status === 'playing'
                            ? playback.pause
                            : playback.play
                        }
                      >
                        {state.status === 'playing' ? '暂停' : '继续'}
                      </button>
                    )}
                  </>
                ) : (
                  <span>
                    {received
                      ? `已收到 ${received} 个步骤，正在整理`
                      : pending.answer
                        ? '正在接收后续内容…'
                        : '正在准备回答…'}
                  </span>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
      {settings && (
        <div className="lk-chat-options">
          <div className="lk-chat-row">
            <span>自动微调上限</span>
            <Select
              aria-label="自动微调次数"
              value={String(rounds)}
              options={AUTO_ADJUST_ROUND_OPTIONS.map((value) => ({
                value: String(value),
                label: value ? `${value} 次` : '关闭',
              }))}
              onChange={(value) =>
                setRounds(setAutoAdjustRounds(Number(value)))
              }
            />
          </div>
        </div>
      )}
      <div className="lk-chat-composer">
        <Attachments
          files={files}
          remove={(file) => setFiles(files.filter((item) => item !== file))}
        />
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept={acceptedFiles}
          onChange={(event) => {
            if (event.target.files) attach(event.target.files);
            event.target.value = '';
          }}
        />
        <div className="lk-chat-scope">
          <Select
            aria-label="引用范围"
            popupMinWidth={170}
            disabled={!!pending || running}
            value={scope}
            options={[
              { value: 'new', label: '仅新增' },
              {
                value: 'selection',
                label: `选中图形 · ${selectedIds.length}`,
                disabled: !selectedIds.length,
              },
              {
                value: 'last',
                label: `上次作品 · ${previousIds.length}`,
                disabled: !previousIds.length,
              },
              { value: 'viewport', label: '当前视口' },
              { value: 'board', label: '整个画板' },
            ]}
            onChange={(value) => setReference(value as Scope)}
          />
        </div>
        <div className="lk-chat-input-row">
          <textarea
            ref={input}
            className="lk-chat-input"
            aria-label="发送给画板助手"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="描述你的想法…"
            rows={2}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void send(draft);
              }
            }}
          />
        </div>
        <div className="lk-chat-row lk-chat-tools">
          <button
            type="button"
            className="lk-icon-btn"
            title="添加图片或文本文件"
            aria-label="添加附件"
            onClick={() => picker.current?.click()}
          >
            <AttachIcon size={18} />
          </button>
          <button
            type="button"
            className="lk-icon-btn"
            aria-label="对话设置"
            title="对话设置"
            aria-expanded={settings}
            onClick={() => setSettings(!settings)}
          >
            <SettingsIcon size={18} />
          </button>
          {provider ? (
            <Select
              aria-label="选择模型"
              className="lk-chat-model"
              popupClassName="lk-chat-model-popup"
              popupMinWidth={284}
              value={selected}
              groups={options}
              searchable
              displayValue={model}
              placeholder="选择模型"
              footerAction={{ label: '模型设置', onClick: onSettings }}
              customOption={(query) =>
                query ? `使用自定义模型「${query}」· ${provider.name}` : null
              }
              onOpen={() => {
                setSettings(false);
                void refreshStaleProviders().then(() =>
                  refreshModel(readSettings()),
                );
              }}
              onChange={(value) => {
                const option = findModelOption(value, groups);
                saveSelection(
                  option ?? { providerId: provider.id, model: value },
                );
                refreshModel(readSettings());
                input.current?.focus();
              }}
            />
          ) : (
            <button
              type="button"
              className="lk-btn lk-btn-ghost lk-btn-sm"
              onClick={onSettings}
            >
              配置模型
            </button>
          )}
          <div className="lk-chat-send-area">
            <MicButton
              voice={voice}
              size="sm"
              className="lk-chat-inline-mic"
              disabled={!ready || !!pending || running}
            />
            {pending || running ? (
            <button
              type="button"
              className="lk-chat-send"
              aria-label="停止"
              onClick={() => {
                if (pending) abort.current?.abort();
                else if (playback.isCritiquing) playback.cancelCritic();
                else playback.cancel();
              }}
            >
              <StopIcon size={16} />
            </button>
          ) : (
            <button
              type="button"
              className="lk-chat-send"
              aria-label="发送"
              disabled={!ready || voice.isRecording || !draft.trim()}
              onClick={() => void send(draft)}
            >
              <SendIcon size={18} strokeWidth={2.2} />
            </button>
          )}
          </div>
        </div>
      </div>
    </aside>
  );
}
