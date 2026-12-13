import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Select } from '../../../../ui/Select';
import type { CriticResult } from './critic';
import type { AIDrawPlan, PlaybackState } from './types';
import './frame.css';

interface PlaybackPanelProps {
  plan: AIDrawPlan | null;
  state: PlaybackState;
  isLoading: boolean;
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onSpeedChange: (speed: number) => void;
  /** 拖动进度条跳到指定步骤 */
  onSeek: (index: number) => void;
  /** 拖动结束（松手），用于把整段拖动记录成一条撤销 */
  onSeekCommit?: () => void;
  onCancel: () => void;
  onRollback: () => void;
  /** 视觉自检：只检查并报告问题 */
  onCheck?: () => void;
  /** 视觉自检 + 自动修复（最多若干轮） */
  onAutoFix?: () => void;
  isChecking?: boolean;
  critic?: CriticResult | null;
  criticError?: string | null;
  onCommit: () => void;
  /** 同一句需求让 AI 重新生成一版 */
  onRegenerate?: () => void;
  /** 是否还能重画（已记录需求且当前不在生成中） */
  canRegenerate?: boolean;
  onClose: () => void;
}

const SPEEDS = [0.5, 1, 1.5, 2, 3];

const STATUS_LABEL: Record<PlaybackState['status'], string> = {
  idle: '待播放',
  playing: 'AI 正在绘制',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已停止',
  error: '出错',
};

const STEP_KIND: Record<string, string> = {
  create: '绘制',
  update: '修改',
  move: '移动',
  delete: '删除',
  wait: '解说',
};

/** AI 逐帧绘图的对白窗口：解说 + 进度 + 播放控制 */
export const PlaybackPanel: React.FC<PlaybackPanelProps> = ({
  plan,
  state,
  isLoading,
  onPlay,
  onPause,
  onNext,
  onSpeedChange,
  onSeek,
  onSeekCommit,
  onCancel,
  onRollback,
  onCheck,
  onAutoFix,
  isChecking = false,
  critic = null,
  criticError = null,
  onCommit,
  onRegenerate,
  canRegenerate = false,
  onClose,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  /** 重画需要二次确认：重画会清掉当前这版 */
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const total = state.total || plan?.steps.length || 0;
  /*
   * 进度条只在「已经画完」时出现，此时它表示「回看到第几帧」，是离散的；
   * 绘制过程中不放进度条：那时它既有连续 progress 又有离散 currentIndex，
   * 两者节奏不同，滑块永远追不上填充条，看起来就是"对不齐"。
   */
  const percent =
    total === 0
      ? 0
      : Math.round((Math.min(state.currentIndex, total) / total) * 100);

  // 自动滚动到当前步骤（读取 state.currentIndex，随每次状态更新触发）
  // biome-ignore lint/correctness/useExhaustiveDependencies: 需要每次进度更新后重新定位
  useEffect(() => {
    const container = listRef.current;
    if (!container || collapsed) return;
    const active = container.querySelector<HTMLElement>('.aif-step-active');
    if (active) {
      active.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [state, collapsed]);

  const isFinished =
    state.status === 'completed' ||
    state.status === 'cancelled' ||
    state.status === 'error';

  /** 回看时进度条的位置 = 当前停在第几帧 */
  const scrubberValue = Math.min(state.currentIndex, total);

  /** 播放中显示的「第 n 步」：算上正在画的这一步 */
  const playingStep = Math.min(
    state.currentIndex + (state.status === 'playing' ? 1 : 0),
    total,
  );

  /**
   * 是否展示「回看进度条」。
   * 除了「画完 / 手动停止」，暂停也算：拖动进度条本身会把状态变成 paused，
   * 如果这里只认 completed，用户一拖进度条它就自己消失了。
   */
  const showTimeline =
    plan !== null &&
    total > 0 &&
    (state.status === 'completed' ||
      state.status === 'cancelled' ||
      state.status === 'paused');

  const statusClass = `aif-status-${state.status}`;
  const title = useMemo(() => plan?.summary || 'AI 逐帧绘制', [plan]);

  return (
    <section
      className={`aif-panel ${collapsed ? 'aif-panel-collapsed' : ''}`}
      data-lk-floating
      aria-label="AI 逐帧绘制"
    >
      <div className="aif-panel-header">
        <span className="aif-badge">AI</span>
        <span className="aif-title" title={title}>
          {title}
        </span>
        {!isLoading && (
          <span className={`aif-status-pill ${statusClass}`}>
            {STATUS_LABEL[state.status]}
          </span>
        )}
        <button
          type="button"
          className="aif-btn aif-btn-ghost"
          style={{ height: 24, minWidth: 24, padding: 0 }}
          onClick={() => setCollapsed((v) => !v)}
          title={collapsed ? '展开' : '收起'}
          aria-label={collapsed ? '展开面板' : '收起面板'}
        >
          {collapsed ? '▢' : '—'}
        </button>
        <button
          type="button"
          className="aif-btn aif-btn-ghost"
          style={{ height: 24, minWidth: 24, padding: 0 }}
          onClick={onClose}
          title="关闭面板（画布上已完成的内容会保留）"
          aria-label="关闭面板"
        >
          ✕
        </button>
      </div>

      {!collapsed && (
        <div className="aif-body">
          {isLoading ? (
            <div className="aif-thinking">
              <span className="aif-spinner" />
              <span>AI 正在构思绘制步骤…</span>
            </div>
          ) : (
            <>
              {showTimeline ? (
                /* 画完了：出现可拖动的回看进度条，逐帧调节 */
                <div>
                  <input
                    type="range"
                    className="aif-scrubber"
                    min={0}
                    max={total}
                    step={1}
                    value={scrubberValue}
                    onChange={(e) => onSeek(Number(e.target.value))}
                    onPointerUp={() => onSeekCommit?.()}
                    onKeyUp={() => onSeekCommit?.()}
                    aria-label="拖动以回退或前进到任意步骤"
                    title="拖动可回退到任意一帧"
                    style={{ ['--aif-fill' as string]: `${percent}%` }}
                  />
                  <div className="aif-progress-meta">
                    <span className="aif-step-counter">
                      回看第 {scrubberValue} / {total} 步
                    </span>
                    <span>{percent}%</span>
                  </div>
                </div>
              ) : (
                /*
                 * 绘制中只报「第几步」。状态（正在绘制 / 已暂停）在标题栏已有，
                 * 这里不再重复，也不写「画完可拖动回看」这种用户早就知道的话。
                 */
                <div className="aif-playing-status" aria-live="polite">
                  <span className="aif-step-counter">
                    第 {playingStep} / {total} 步
                  </span>
                </div>
              )}

              {/*
                解说是唯一需要展示的正文。
                actionText（“正在绘制矩形”）与标题栏的状态标签说的是同一件事，去掉以免三处重复。
              */}
              <div className="aif-narration" aria-live="polite">
                <div className="aif-narration-text">{state.narration}</div>
              </div>

              {state.error && <div className="aif-error">{state.error}</div>}

              {/* 步骤列表：点击任意一行可跳到该帧 */}
              <div className="aif-steps" ref={listRef}>
                {plan?.steps.map((step, index) => {
                  const isDone = index < state.currentIndex;
                  const isActive = index === state.activeIndex;
                  return (
                    <button
                      type="button"
                      key={step.id}
                      className={`aif-step ${isDone ? 'aif-step-done' : ''} ${
                        isActive ? 'aif-step-active' : ''
                      }`}
                      onClick={() => {
                        onSeek(index + 1);
                        onSeekCommit?.();
                      }}
                      title={`跳到第 ${index + 1} 步`}
                    >
                      <span className="aif-step-index">
                        {isDone ? '✓' : index + 1}
                      </span>
                      <span className="aif-step-text">{step.narration}</span>
                      <span className="aif-step-kind">
                        {STEP_KIND[step.action]}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/*
                控制区分两层，语义各自单一：
                ① 结果处置——本次绘制留下的东西怎么办（停止 / 撤销 / 保留 / 重画）。
                   「重画」会丢掉当前这版，所以和「撤销绘制」放在一起，避免被当成轻量播放操作误点。
                ② 回放控制——怎么看已经画好的东西（播放 / 下一步 / 倍速）。
              */}
              {criticError ? (
                <div className="aif-critic aif-critic-error">{criticError}</div>
              ) : null}

              {critic ? (
                <div className="aif-critic">
                  <div className="aif-critic-summary">
                    <span
                      className={`aif-critic-badge ${
                        critic.acceptable ? 'is-ok' : 'is-warn'
                      }`}
                    >
                      {critic.acceptable ? '看起来没问题' : '发现可改进之处'}
                    </span>
                    {critic.summary ? <span>{critic.summary}</span> : null}
                  </div>
                  {critic.issues.length > 0 ? (
                    <ul className="aif-critic-issues">
                      {critic.issues.map((issue) => (
                        <li
                          key={issue.problem}
                          className={
                            issue.severity === 'blocker' ? 'is-blocker' : ''
                          }
                        >
                          <strong>{issue.problem}</strong>
                          {issue.fix ? <span>{issue.fix}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              <div className="aif-controls aif-controls-outcome">
                {state.status === 'playing' ||
                state.status === 'paused' ||
                state.status === 'idle' ? (
                  <button
                    type="button"
                    className="aif-btn aif-btn-danger"
                    onClick={onCancel}
                    title="停止播放，画布上已画完的部分会保留"
                  >
                    ■ 停止并保留
                  </button>
                ) : (
                  <>
                    {onCheck && (
                      <button
                        type="button"
                        className="aif-btn"
                        onClick={onCheck}
                        disabled={isChecking}
                        title="让 AI 看一眼画好的图，指出哪里不对"
                      >
                        {isChecking ? '检查中…' : '检查效果'}
                      </button>
                    )}
                    {onAutoFix && (
                      <button
                        type="button"
                        className="aif-btn"
                        onClick={onAutoFix}
                        disabled={isChecking}
                        title="检查并自动修正，最多 3 轮；每一轮修复都以逐帧步骤画出，可撤销"
                      >
                        {isChecking ? '修正中…' : '检查并修正'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="aif-btn aif-btn-danger"
                      onClick={onRollback}
                      title="撤销这次 AI 绘制的全部结果"
                    >
                      ↺ 撤销绘制
                    </button>
                    <button
                      type="button"
                      className="aif-btn"
                      onClick={onCommit}
                      title="保留画布上的绘制结果"
                    >
                      保留
                    </button>
                  </>
                )}

                <span className="aif-spacer" />

                {onRegenerate && (
                  <button
                    type="button"
                    className={`aif-btn ${
                      confirmRegenerate ? 'aif-btn-danger' : ''
                    }`}
                    onClick={() => {
                      if (!confirmRegenerate) {
                        setConfirmRegenerate(true);
                        return;
                      }
                      setConfirmRegenerate(false);
                      onRegenerate();
                    }}
                    onBlur={() => setConfirmRegenerate(false)}
                    disabled={!canRegenerate || state.status === 'playing'}
                    title={
                      canRegenerate
                        ? '用同一句需求重新生成一版（会先撤掉当前这版）'
                        : '已记录需求后才能重画'
                    }
                  >
                    {confirmRegenerate ? '确认重画？' : '↻ 重画'}
                  </button>
                )}
              </div>

              <div className="aif-controls aif-controls-playback">
                {state.status === 'playing' ? (
                  <button
                    type="button"
                    className="aif-btn aif-btn-primary"
                    onClick={onPause}
                    title="暂停 (空格)"
                  >
                    ❚❚ 暂停
                  </button>
                ) : (
                  <button
                    type="button"
                    className="aif-btn aif-btn-primary"
                    onClick={onPlay}
                    disabled={!plan || state.status === 'error'}
                    title={
                      state.status === 'completed' ||
                      state.status === 'cancelled'
                        ? '从第一帧重新播放'
                        : '播放 (空格)'
                    }
                  >
                    {state.status === 'completed' ||
                    state.status === 'cancelled'
                      ? '↻ 重播'
                      : '▶ 播放'}
                  </button>
                )}
                <button
                  type="button"
                  className="aif-btn"
                  onClick={onNext}
                  // 完成后已在最后一帧，没有“下一步”可走；暂停时可逐帧前进
                  disabled={isFinished || !plan}
                  title={
                    isFinished
                      ? '已到最后一帧；拖动上方进度条可回退'
                      : '只前进一帧'
                  }
                >
                  下一步 ›
                </button>

                <span className="aif-spacer" />

                <div className="aif-speed-wrap">
                  <span className="aif-speed-label" aria-hidden="true">
                    速度
                  </span>
                  <Select
                    className="aif-speed-select"
                    value={String(state.speed)}
                    onChange={(value) => onSpeedChange(Number(value))}
                    options={SPEEDS.map((speed) => ({
                      value: String(speed),
                      label: `${speed}x`,
                    }))}
                    aria-label="播放速度"
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};
