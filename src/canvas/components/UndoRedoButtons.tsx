import type React from 'react';
import { useCanvasStore } from '../../store';
import { RedoIcon, UndoIcon } from './Icons';
import { Tooltip } from './Tooltip';

interface UndoRedoButtonsProps {
  className?: string;
}

/** 撤销 / 重做按钮组 */
export const UndoRedoButtons: React.FC<UndoRedoButtonsProps> = ({
  className,
}) => {
  const undo = useCanvasStore((state) => state.undo);
  const redo = useCanvasStore((state) => state.redo);
  const undoStack = useCanvasStore((state) => state.undoStack);
  const redoStack = useCanvasStore((state) => state.redoStack);

  const isUndoDisabled = !undoStack || undoStack.length === 0;
  const isRedoDisabled = !redoStack || redoStack.length === 0;

  return (
    <div className={`lk-undo-redo ${className ?? ''}`}>
      <Tooltip text="撤销 (Ctrl+Z)">
        <button
          type="button"
          className="lk-icon-btn"
          onClick={undo}
          disabled={isUndoDisabled}
          aria-label="撤销"
        >
          <UndoIcon size={19} />
        </button>
      </Tooltip>
      <Tooltip text="重做 (Ctrl+Shift+Z)">
        <button
          type="button"
          className="lk-icon-btn"
          onClick={redo}
          disabled={isRedoDisabled}
          aria-label="重做"
        >
          <RedoIcon size={19} />
        </button>
      </Tooltip>
    </div>
  );
};
