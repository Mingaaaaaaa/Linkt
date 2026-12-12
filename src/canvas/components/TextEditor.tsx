import type React from 'react';
import { useEffect, useRef } from 'react';
import type { TextEditingInfo } from '../types/interactionTypes';

interface TextEditorProps {
  editingText: TextEditingInfo;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  handleTextInputChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  handleTextInputBlur: () => void;
  handleTextInputKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}

export const TextEditor: React.FC<TextEditorProps> = ({
  editingText,
  canvasRef,
  handleTextInputChange,
  handleTextInputBlur,
  handleTextInputKeyDown,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 打开后自动聚焦并全选，方便直接输入；同时让高度适配内容
  // 依赖元素 id：切换到另一个文本元素时重新聚焦
  const editingElementId = editingText?.element.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅在开始编辑新元素时执行一次
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.select();
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, el.clientHeight)}px`;
  }, [editingElementId]);

  if (!editingText) return null;

  return (
    <textarea
      ref={textareaRef}
      className="lk-text-editor"
      data-lk-floating
      value={editingText.inputValue}
      onChange={handleTextInputChange}
      onBlur={handleTextInputBlur}
      onKeyDown={handleTextInputKeyDown}
      style={{
        position: 'absolute',
        left: `${
          editingText.x + (canvasRef.current?.getBoundingClientRect().left || 0)
        }px`,
        top: `${
          editingText.y + (canvasRef.current?.getBoundingClientRect().top || 0)
        }px`,
        width: `${editingText.width}px`,
        height: `${editingText.height}px`,
        padding: '0',
        margin: '0',
        resize: 'none',
        overflow: 'hidden',
        lineHeight: '1.2',
        textAlign: editingText.element.textAlign || 'left',
        verticalAlign: 'top',
      }}
    />
  );
};
