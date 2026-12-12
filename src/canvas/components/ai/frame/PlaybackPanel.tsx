import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Select } from '../../../../ui/Select';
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
  onCommit: () => void;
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
  onCommit,
  onClose,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const total = state.total || plan?.steps.length || 0;
  const doneRatio = total === 0 ? 0 : state.currentIndex / total;
  const activeRatio =
    total === 0
      ? 0
      : (state.currentIndex +
          (state.status === 'playing' ? state.progress : 0)) /
        total;
  const percent = Math.round(
    Math.min(1, Math.max(doneRatio, activeRatio)) * 100,
  );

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
              <div>
                <input
                  type="range"
                  className="aif-scrubber"
                  min={0}
                  max={total}
                  step={1}
                  value={state.currentIndex}
                  onChange={(e) => onSeek(Number(e.target.value))}
                  onPointerUp={() => onSeekCommit?.()}
                  onKeyUp={() => onSeekCommit?.()}
                  aria-label="拖动以回退或前进到任意步骤"
                  title="拖动可回退到任意一帧"
                  style={{ ['--aif-fill' as string]: `${percent}%` }}
                />
                <div className="aif-progress">
                  <progress
                    className="aif-progress-native"
                    value={percent}
                    max={100}
                    aria-label="AI 绘制进度"
                  >
                    {percent}%
                  </progress>
                  <div
                    className="aif-progress-fill"
                    style={{ width: `${percent}%` }}
                  />
                  <div className="aif-progress-segments" aria-hidden="true">
                    {Array.from({ length: total }).map((_, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: 分段只用于装饰
                      <span key={i} className="aif-progress-segment" />
                    ))}
                  </div>
                </div>
                <div className="aif-progress-meta" style={{ marginTop: 4 }}>
                  <span className="aif-step-counter">
                    第{' '}
                    {Math.min(
                      state.currentIndex + (state.status === 'playing' ? 1 : 0),
                      total,
                    )}{' '}
                    / {total} 步
                  </span>
                  <span>{percent}%</span>
                </div>
              </div>

              <div className="aif-narration" aria-live="polite">
                {state.actionText && (
                  <div className="aif-action-text">{state.actionText}</div>
                )}
                <div className="aif-narration-text">
                  {state.narration || '准备开始…'}
                </div>
              </div>

              {state.error && <div className="aif-error">{state.error}</div>}

              <div className="aif-controls">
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
                      state.status === 'completed'
                        ? '从第一帧重新播放'
                        : '播放 (空格)'
                    }
                  >
                    {state.status === 'completed' ? '↻ 重播' : '▶ 播放'}
                  </button>
                )}
                <button
                  type="button"
                  className="aif-btn"
                  onClick={onNext}
                  // 完成后已在最后一帧，没有“下一步”可走；中途暂停时可单步
                  disabled={isFinished || !plan}
                  title={
                    isFinished
                      ? '已到最后一帧；拖动上方进度条可回退'
                      : '执行下一帧（不连续播放）'
                  }
                >
                  下一步 ›
                </button>

                <div className="aif-speed-wrap">
                  <Select
                    value={String(state.speed)}
                    onChange={(value) => onSpeedChange(Number(value))}
                    options={SPEEDS.map((speed) => ({
                      value: String(speed),
                      label: `${speed}x`,
                    }))}
                    aria-label="播放速度"
                  />
                </div>

                <span className="aif-spacer" />

                {state.status === 'playing' ||
                state.status === 'paused' ||
                state.status === 'idle' ? (
                  <button
                    type="button"
                    className="aif-btn aif-btn-danger"
                    onClick={onCancel}
                    title="停止播放，保留已完成部分"
                  >
                    ■ 停止
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="aif-btn aif-btn-danger"
                      onClick={onRollback}
                      title="撤销这次 AI 绘制"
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
              </div>

              <div className="aif-steps" ref={listRef}>
                {plan?.steps.map((step, index) => {
                  const isDone = index < state.currentIndex;
                  const isActive = index === state.activeIndex;
                  return (
                    <div
                      key={step.id}
                      className={`aif-step ${isDone ? 'aif-step-done' : ''} ${
                        isActive ? 'aif-step-active' : ''
                      }`}
                    >
                      <span className="aif-step-index">
                        {isDone ? '✓' : index + 1}
                      </span>
                      <span className="aif-step-text">{step.narration}</span>
                      <span className="aif-step-kind">
                        {STEP_KIND[step.action]}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};
