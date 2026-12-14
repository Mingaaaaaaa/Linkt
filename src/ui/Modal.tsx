import type React from 'react';
import { useEffect } from 'react';

interface ModalProps {
  open: boolean;
  title: React.ReactNode;
  icon?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** 头部右侧额外内容 */
  headerExtra?: React.ReactNode;
  width?: number;
  labelledBy?: string;
}

/** 通用模态框：遮罩 + 卡片 + 头部/内容/底部三区 */
export const Modal: React.FC<ModalProps> = ({
  open,
  title,
  icon,
  onClose,
  children,
  footer,
  headerExtra,
  width = 760,
}) => {
  // Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 遮罩点击关闭是鼠标辅助操作，键盘用户可按 Esc 关闭
    <div
      className="lk-overlay"
      data-lk-overlay-open="true"
      data-lk-modal-open="true"
      data-lk-floating=""
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      onMouseMove={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div
        className="lk-modal"
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        style={{ width: `min(${width}px, 100%)` }}
      >
        <header className="lk-modal-header">
          {icon}
          <h2 className="lk-modal-title">{title}</h2>
          {headerExtra}
          <button
            type="button"
            className="lk-icon-btn lk-icon-btn-sm"
            onClick={onClose}
            aria-label="关闭"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </header>
        <div className="lk-modal-body">{children}</div>
        {footer ? <footer className="lk-modal-footer">{footer}</footer> : null}
      </div>
    </div>
  );
};
