import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useBoardStore } from '../../store/boards';
import { ChevronDownIcon } from '../../ui/icons';
import { toast } from '../../ui/Toast';
import './BoardSwitcher.css';

interface BoardSwitcherProps {
  /** 切换画板前的回调，用于先保存当前内容 */
  onBeforeSwitch?: () => void;
  onSwitch: (id: string) => void;
}

/** 顶部画板切换器：显示当前画板名，点击展开列表 */
export const BoardSwitcher: React.FC<BoardSwitcherProps> = ({
  onBeforeSwitch,
  onSwitch,
}) => {
  const boards = useBoardStore((state) => state.boards);
  const activeBoardId = useBoardStore((state) => state.activeBoardId);
  const createBoard = useBoardStore((state) => state.createBoard);
  const renameBoard = useBoardStore((state) => state.renameBoard);
  const deleteBoard = useBoardStore((state) => state.deleteBoard);
  const duplicateBoard = useBoardStore((state) => state.duplicateBoard);

  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const active = boards.find((b) => b.id === activeBoardId);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const handleSwitch = (id: string) => {
    if (id === activeBoardId) {
      setOpen(false);
      return;
    }
    onBeforeSwitch?.();
    onSwitch(id);
    setOpen(false);
  };

  const handleCreate = () => {
    onBeforeSwitch?.();
    const id = createBoard();
    onSwitch(id);
    setOpen(false);
    toast.success('已新建画板');
  };

  const startRename = (id: string, name: string) => {
    setRenamingId(id);
    setDraftName(name);
  };

  const commitRename = () => {
    if (renamingId) renameBoard(renamingId, draftName);
    setRenamingId(null);
  };

  const handleDelete = (id: string) => {
    if (boards.length <= 1) {
      toast.info('至少需要保留一个画板');
      return;
    }
    const wasActive = id === activeBoardId;
    deleteBoard(id);
    if (wasActive) {
      const next = useBoardStore.getState().activeBoardId;
      onSwitch(next);
    }
    toast.success('已删除画板');
  };

  return (
    <div className="lk-board-switcher" ref={rootRef} data-lk-floating>
      <button
        type="button"
        className="lk-board-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="切换画板"
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M3 9h18" />
        </svg>
        <span className="lk-board-name">{active?.name ?? '画板'}</span>
        <ChevronDownIcon size={14} />
      </button>

      {open ? (
        <div className="lk-board-menu" role="listbox">
          {boards.map((board) => (
            <div
              key={board.id}
              className={`lk-board-item ${board.id === activeBoardId ? 'is-active' : ''}`}
            >
              {renamingId === board.id ? (
                <input
                  className="lk-input lk-board-rename"
                  value={draftName}
                  // biome-ignore lint/a11y/noAutofocus: 点了重命名即为立即输入
                  autoFocus
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitRename();
                    if (e.key === 'Escape') setRenamingId(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="lk-board-select"
                  onClick={() => handleSwitch(board.id)}
                  onDoubleClick={() => startRename(board.id, board.name)}
                >
                  <span className="lk-board-item-name">{board.name}</span>
                </button>
              )}
              <div className="lk-board-actions">
                <button
                  type="button"
                  className="lk-board-icon-btn"
                  title="重命名"
                  onClick={() => startRename(board.id, board.name)}
                >
                  ✎
                </button>
                <button
                  type="button"
                  className="lk-board-icon-btn"
                  title="复制画板"
                  onClick={() => {
                    onBeforeSwitch?.();
                    duplicateBoard(board.id);
                    onSwitch(useBoardStore.getState().activeBoardId);
                    setOpen(false);
                  }}
                >
                  ⧉
                </button>
                <button
                  type="button"
                  className="lk-board-icon-btn lk-board-icon-danger"
                  title="删除画板"
                  onClick={() => handleDelete(board.id)}
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
          <button type="button" className="lk-board-new" onClick={handleCreate}>
            + 新建画板
          </button>
        </div>
      ) : null}
    </div>
  );
};
