import type React from 'react';
import type { PenState } from './types';
import './frame.css';

interface PenOverlayProps {
  pen: PenState | null;
  zoom: number;
  scrollX: number;
  scrollY: number;
  label?: string;
}

/**
 * 在画布上跟随笔迹位置显示一个“AI 笔尖/抓手”，
 * 让用户看到 AI 此刻正指向哪里。
 */
export const PenOverlay: React.FC<PenOverlayProps> = ({
  pen,
  zoom,
  scrollX,
  scrollY,
  label,
}) => {
  if (!pen) return null;

  const screenX = pen.x * zoom + scrollX;
  const screenY = pen.y * zoom + scrollY;

  return (
    <div className="aif-pen-layer" aria-hidden="true">
      <div
        className={`aif-pen ${pen.kind === 'hand' ? 'aif-pen-hand' : ''}`}
        style={{
          left: screenX,
          top: screenY,
          color: pen.kind === 'hand' ? '#fff' : pen.color,
        }}
      />
      {label && (
        <div className="aif-pen-label" style={{ left: screenX, top: screenY }}>
          {label}
        </div>
      )}
    </div>
  );
};
