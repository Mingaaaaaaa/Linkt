// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PlaybackPanel } from '../src/canvas/components/ai/frame/PlaybackPanel';
import type {
  AIDrawPlan,
  PlaybackState,
} from '../src/canvas/components/ai/frame/types';

/**
 * 播放面板的呈现约定：
 * - 绘制过程中不放进度条（那时它既有连续 progress 又有离散 currentIndex，天然对不齐）
 * - 画完之后才出现可拖动的「回看」进度条
 */

beforeAll(() => {
  // jsdom 没有 scrollIntoView，面板的自动滚动会直接抛错
  Element.prototype.scrollIntoView = () => undefined;
});

const plan: AIDrawPlan = {
  summary: '测试方案',
  steps: [
    { id: 's1', action: 'create', narration: '第一步' },
    { id: 's2', action: 'wait', narration: '解说' },
    { id: 's3', action: 'create', narration: '第三步' },
  ],
};

const baseState: PlaybackState = {
  status: 'playing',
  currentIndex: 1,
  total: 3,
  activeIndex: 1,
  progress: 0.4,
  speed: 1,
  narration: '解说',
  actionText: '',
  pen: null,
};

let container: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;

const renderPanel = async (state: Partial<PlaybackState>) => {
  const React = await import('react');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const merged = { ...baseState, ...state };
  const noop = () => undefined;
  await act(async () => {
    root?.render(
      React.createElement(PlaybackPanel, {
        plan,
        state: merged,
        isLoading: false,
        onPlay: noop,
        onPause: noop,
        onNext: noop,
        onSpeedChange: noop,
        onSeek: noop,
        onSeekCommit: noop,
        onCancel: noop,
        onRollback: noop,
        onCommit: noop,
        onRegenerate: noop,
        canRegenerate: true,
        onClose: noop,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  return container;
};

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

describe('PlaybackPanel 进度呈现', () => {
  it('倍速菜单独立于窄按钮，展开后右对齐', async () => {
    const panel = await renderPanel({ status: 'completed', speed: 3 });
    const trigger = panel.querySelector<HTMLButtonElement>(
      'button[aria-label="播放速度"]',
    );
    if (!trigger) throw new Error('缺少倍速按钮');
    trigger.getBoundingClientRect = () => new DOMRect(350, 500, 54, 32);
    await act(async () => trigger.click());
    const popup = document.querySelector<HTMLElement>('.lk-select2-popup');
    if (!popup) throw new Error('缺少倍速菜单');
    const width = Number.parseFloat(popup.style.width);
    expect(width).toBeGreaterThanOrEqual(88);
    expect(Number.parseFloat(popup.style.left) + width).toBe(404);
    expect(popup.querySelector('[aria-selected="true"]')?.textContent).toBe(
      '3x',
    );
  });

  it('绘制中不显示进度条，只显示第几步', async () => {
    const el = await renderPanel({ status: 'playing', currentIndex: 1 });

    expect(el.querySelector('.aif-scrubber')).toBeNull();
    expect(el.querySelector('.aif-playing-status')).not.toBeNull();
    expect(el.querySelector('.aif-step-counter')?.textContent).toContain(
      '第 2 / 3 步',
    );
    // 不要这种废话：状态在标题栏已有，用户也知道画完能用进度条
    expect(el.textContent).not.toContain('画完可拖动回看');
    expect(el.textContent).not.toContain('准备开始');
  });

  it('拖动进度条后状态变为暂停，进度条必须还在（不能一拖就消失）', async () => {
    // 拖动 = seekTo → paused。若这里不显示进度条，用户根本没法继续拖
    const el = await renderPanel({ status: 'paused', currentIndex: 2 });

    const scrubber = el.querySelector<HTMLInputElement>('.aif-scrubber');
    expect(scrubber).not.toBeNull();
    expect(scrubber?.value).toBe('2');
    expect(el.querySelector('.aif-status-hint')).toBeNull();
  });

  it('画完之后才出现回看进度条，且滑块停在最后一帧', async () => {
    const el = await renderPanel({ status: 'completed', currentIndex: 3 });

    const scrubber = el.querySelector<HTMLInputElement>('.aif-scrubber');
    expect(scrubber).not.toBeNull();
    expect(scrubber?.value).toBe('3');
    expect(scrubber?.max).toBe('3');
    // 填充与滑块位置一致：不再出现「点追不上进度」的错位
    expect(scrubber?.getAttribute('style')).toContain('100%');
    expect(el.querySelector('.aif-playing-status')).toBeNull();
  });

  it('回看到中间时，滑块与填充同时停在对应位置', async () => {
    const el = await renderPanel({ status: 'completed', currentIndex: 1 });

    const scrubber = el.querySelector<HTMLInputElement>('.aif-scrubber');
    expect(scrubber?.value).toBe('1');
    expect(scrubber?.getAttribute('style')).toContain('33%');
  });

  it('按钮分两层：重画属于「结果处置」，不在回放控制里', async () => {
    const el = await renderPanel({ status: 'completed', currentIndex: 3 });

    const outcome = el.querySelector('.aif-controls-outcome');
    const playback = el.querySelector('.aif-controls-playback');
    expect(outcome).not.toBeNull();
    expect(playback).not.toBeNull();

    // 只取真正的操作按钮：倍速下拉的触发器也是 <button>，不算在内
    const texts = (node: Element | null) =>
      Array.from(node?.querySelectorAll('button.aif-btn') ?? []).map((b) =>
        b.textContent?.trim(),
      );

    // 「重画」会丢掉当前这版，必须和「撤销绘制」同组
    expect(texts(outcome)).toEqual(['↺ 撤销绘制', '保留', '↻ 重画']);
    // 回放区只放轻量操作
    expect(texts(playback)).toEqual(['↻ 重播', '下一步 ›']);
  });

  it('播放中：结果处置区是「停止并保留」，回放区是「暂停」', async () => {
    const el = await renderPanel({ status: 'playing', currentIndex: 1 });

    const outcome = Array.from(
      el.querySelectorAll('.aif-controls-outcome button.aif-btn'),
    ).map((b) => b.textContent?.trim());
    const playback = Array.from(
      el.querySelectorAll('.aif-controls-playback button.aif-btn'),
    ).map((b) => b.textContent?.trim());

    expect(outcome).toEqual(['■ 停止并保留', '↻ 重画']);
    expect(playback).toEqual(['❚❚ 暂停', '下一步 ›']);
  });

  it('倍速下拉列出完整的档位文字（0.5x 不能被截成 0…）', async () => {
    const el = await renderPanel({ status: 'completed', currentIndex: 3 });

    const trigger = el.querySelector<HTMLButtonElement>(
      '.aif-speed-wrap .lk-select2-trigger',
    );
    expect(trigger).not.toBeNull();
    // 当前值本身要完整显示
    expect(trigger?.textContent).toContain('1x');

    await act(async () => {
      trigger?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const labels = Array.from(
      document.querySelectorAll('.lk-select2-option-label'),
    ).map((n) => n.textContent);
    expect(labels).toEqual(['0.5x', '1x', '1.5x', '2x', '3x']);
  });

  it('手动停止后也能回看', async () => {
    const el = await renderPanel({ status: 'cancelled', currentIndex: 2 });

    const scrubber = el.querySelector<HTMLInputElement>('.aif-scrubber');
    expect(scrubber).not.toBeNull();
    expect(scrubber?.value).toBe('2');
  });
});
