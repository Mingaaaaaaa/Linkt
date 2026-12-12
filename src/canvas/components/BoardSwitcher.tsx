import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useBoardStore } from '../../store/boards';
import {
  BoardIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from '../../ui/icons';
import { toast } from '../../ui/Toast';
import './BoardSwitcher.css';

interface BoardSwitcherProps {
  /** 切换画板前的回调，用于先保存当前内容 */
  onBeforeSwitch?: () => void;
  onSwitch: (id: string) => void;
  /** 菜单展开状态变化（画布层据此让位，避免浮层重叠） */
  onOpenChange?: (open: boolean) => void;
}

/** 顶部画板切换器：显示当前画板名，点击展开列表 */
export const BoardSwitcher: React.FC<BoardSwitcherProps> = ({
  onBeforeSwitch,
  onSwitch,
  onOpenChange,
}) => {
  const boards = useBoardStore((state) => state.boards);
  const activeBoardId = useBoardStore((state) => state.activeBoardId);
  const createBoard = useBoardStore((state) => state.createBoard);
  const renameBoard = useBoardStore((state) => state.renameBoard);
  const deleteBoard = useBoardStore((state) => state.deleteBoard);
  const duplicateBoard = useBoardStore((state) => state.duplicateBoard);

  const [open, setOpen] = useState(false);

  // 把展开状态同步给画布层（用于让位样式面板）
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);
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
        <BoardIcon size={17} strokeWidth={1.75} />
        <span className="lk-board-name">{active?.name ?? '画板'}</span>
        <ChevronDownIcon size={14} />
      </button>

      {open ? (
        <div
          className="lk-board-menu"
          role="listbox"
          data-lk-overlay-open="true"
        >
          <div className="lk-board-menu-title">画板</div>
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
                  <span className="lk-board-check">
                    {board.id === activeBoardId ? (
                      <CheckIcon size={15} strokeWidth={2.2} />
                    ) : null}
                  </span>
                  <span className="lk-board-item-name">{board.name}</span>
                </button>
              )}
              <div className="lk-board-actions">
                <button
                  type="button"
                  className="lk-board-icon-btn"
                  title="重命名"
                  aria-label="重命名画板"
                  onClick={() => startRename(board.id, board.name)}
                >
                  <PencilIcon size={15} strokeWidth={1.9} />
                </button>
                <button
                  type="button"
                  className="lk-board-icon-btn"
                  title="复制画板"
                  aria-label="复制画板"
                  onClick={() => {
                    onBeforeSwitch?.();
                    duplicateBoard(board.id);
                    onSwitch(useBoardStore.getState().activeBoardId);
                    setOpen(false);
                  }}
                >
                  <CopyIcon size={15} strokeWidth={1.9} />
                </button>
                <button
                  type="button"
                  className="lk-board-icon-btn lk-board-icon-danger"
                  title="删除画板"
                  aria-label="删除画板"
                  onClick={() => handleDelete(board.id)}
                >
                  <TrashIcon size={15} strokeWidth={1.9} />
                </button>
              </div>
            </div>
          ))}
          <button type="button" className="lk-board-new" onClick={handleCreate}>
            <PlusIcon size={15} strokeWidth={1.9} />
            新建画板
          </button>
        </div>
      ) : null}
    </div>
  );
};
