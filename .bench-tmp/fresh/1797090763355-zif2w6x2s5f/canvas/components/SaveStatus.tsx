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

const formatAgo = (ts: number) => {
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 5) return '刚刚保存';
  if (seconds < 60) return `${seconds} 秒前保存`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前保存`;
  return `${Math.floor(minutes / 60)} 小时前保存`;
};

/** 自动保存状态指示：已保存 / 保存中 / 保存失败 */
export const SaveStatus: React.FC<SaveStatusProps> = ({
  state,
  savedAt,
  error,
}) => {
  // 让「几秒前」随时间刷新
  const [, forceTick] = useState(0);
  useEffect(() => {
    if (state !== 'saved' || !savedAt) return;
    const timer = setInterval(() => forceTick((n) => n + 1), 10000);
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
