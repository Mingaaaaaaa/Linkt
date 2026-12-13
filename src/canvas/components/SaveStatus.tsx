import type React from 'react';
import { useEffect, useState } from 'react';
import './SaveStatus.css';

export type SaveState = 'saved' | 'saving' | 'error';

interface SaveStatusProps {
  state: SaveState;
  /** 最近一次保存成功的时间戳 */
  savedAt: number | null;
  /** 保存失败的提示 */
  error?: string | null;
}

/**
 * 相对时间文案。刚保存的几秒内统一显示「已保存」，
 * 之后按分钟/小时粗粒度显示，避免「50 秒前」这种精确但无意义的读数。
 */
const formatAgo = (ts: number) => {
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 10) return '已保存';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return '已保存';
  if (minutes < 60) return `${minutes} 分钟前保存`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时前保存`;
};

/** 自动保存状态指示：已保存 / 保存中 / 保存失败 */
export const SaveStatus: React.FC<SaveStatusProps> = ({
  state,
  savedAt,
  error,
}) => {
  // 文案随分钟推进，每 20 秒刷新一次即可
  const [, forceTick] = useState(0);
  useEffect(() => {
    if (state !== 'saved' || !savedAt) return;
    const timer = setInterval(() => forceTick((n) => n + 1), 20000);
    return () => clearInterval(timer);
  }, [state, savedAt]);

  const label =
    state === 'saving'
      ? '保存中…'
      : state === 'error'
        ? '保存失败'
        : savedAt
          ? formatAgo(savedAt)
          : '已保存到本地';

  return (
    <div
      className={`lk-save-status lk-save-${state}`}
      title={error ?? '内容自动保存在本机浏览器'}
    >
      <span className="lk-save-dot" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
};
