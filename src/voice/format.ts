import type { VoiceError } from './types';

/**
 * 与「输入框」相关的纯函数工具。
 * 之所以单独放一个文件：交互层只负责识别，把识别文本插入到哪个光标位置、
 * 怎么排版，交给调用方（textarea / contentEditable）决定。
 */

/** 录音时长格式化：45s → "0:45" */
export const formatDuration = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

/** 录音时长可视化：0.37 → 5 格（5 格 / 约 1 秒） */
export const durationLevel = (ms: number, stepMs = 500, levels = 10): number =>
  Math.min(levels, Math.max(0, Math.ceil(ms / stepMs)));

/** 中文上下文不需要空格，英文 / 数字之间补一个空格 */
const needsSpace = (left: string, right: string): boolean => {
  if (!left || !right) return false;
  return (
    !/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]$/.test(left) &&
    !/^[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(right)
  );
};

/**
 * 把识别文本合并进已有文本。
 * 规则（业界通用做法）：
 * - 输入框为空：直接填入，光标放到末尾
 * - 有已有文本：插入到光标处；光标两侧是英文/数字时自动补空格；
 *   插入点前已是句号 / 换行则不补
 * - 识别文本本身首尾空白会被去掉，内部换行折叠为空格（语音不会产生段落）
 *
 * @returns 合并后的文本和新的光标位置
 */
export const mergeTranscript = (
  current: string,
  transcript: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
): { text: string; caret: number } => {
  const spoken = transcript.replace(/\s*\n+\s*/g, ' ').trim();
  const base = current ?? '';
  if (!spoken) return { text: base, caret: base.length };

  const start = clampIndex(selectionStart, base.length);
  const end = clampIndex(selectionEnd ?? selectionStart, base.length);
  const left = base.slice(0, start);
  const right = base.slice(Math.max(start, end));

  const prefix = needsSpace(left, spoken) ? ' ' : '';
  const suffix =
    right.trim() === '' ? '' : needsSpace(spoken, right) ? ' ' : '';
  const inserted = `${prefix}${spoken}${suffix}`;
  const text = `${left}${inserted}${right}`;
  return { text, caret: left.length + inserted.length };
};

const clampIndex = (value: number | null | undefined, max: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return max;
  return Math.min(max, Math.max(0, Math.floor(value)));
};

/** 是否应在界面上显示为错误（用户主动取消不算） */
export const isActionableError = (error: VoiceError | null): boolean =>
  Boolean(error) && error?.code !== 'aborted';
