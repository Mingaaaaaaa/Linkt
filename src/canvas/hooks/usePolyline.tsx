import { useEffect, useState } from 'react';
import { polylineGeometry } from '../core/geometry';
import { createLine } from '../ElementUtils';
import type { ExcalidrawElement, PointerCoords } from '../types';

export function usePolyline(
  active: boolean,
  boardId: string,
  zoom: number,
  scrollX: number,
  scrollY: number,
  add: (element: ExcalidrawElement) => void,
  select: (ids: Record<string, boolean>) => void,
) {
  const [vertices, setVertices] = useState<PointerCoords[]>([]);
  const [cursor, setCursor] = useState<PointerCoords | null>(null);
  useEffect(() => {
    setVertices([]);
    setCursor(null);
  }, [active, boardId]);

  function finish(path = vertices) {
    if (path.length < 2) return;
    const bounds = polylineGeometry(path);
    const line = createLine(bounds.x, bounds.y, bounds.width, bounds.height, { points: bounds.points });
    add(line);
    select({ [line.id]: true });
    setVertices([]);
    setCursor(null);
  }

  const near = (point: PointerCoords, other: PointerCoords) =>
    Math.hypot(point.x - other.x, point.y - other.y) * zoom <= 7;
  const canClose = (point: PointerCoords) => vertices.length >= 3 && near(point, vertices[0]);
  const closing = cursor && canClose(cursor);
  const preview = closing ? vertices[0] : cursor;
  const last = vertices[vertices.length - 1];
  return {
    addPoint(point: PointerCoords) {
      if (canClose(point)) return finish([...vertices, vertices[0]]);
      if (vertices.length && near(point, vertices[vertices.length - 1])) return;
      if (!vertices.length) select({});
      setVertices([...vertices, point]);
      setCursor(point);
    },
    move(point: PointerCoords) {
      if (vertices.length) setCursor(point);
    },
    finish,
    finishOnContextMenu() {
      if (!active || !vertices.length) return false;
      if (vertices.length === 1) setVertices([]);
      else finish();
      return true;
    },
    onKey(event: KeyboardEvent) {
      if (!active || !vertices.length) return false;
      if (event.key === 'Enter') finish();
      else if (event.key === 'Escape') setVertices([]);
      else if (event.key === 'Backspace' || event.key === 'Delete' ||
        ((event.metaKey || event.ctrlKey) && event.key === 'z')) setVertices(vertices.slice(0, -1));
      else return false;
      return true;
    },
    overlay: active && (
      <>
        <div className="lk-polyline-hint" onMouseEnter={() => setCursor(null)}>
          {!vertices.length ? '单击加点 · 右键、双击或回车结束 · 点起点闭合' : <>
            <button type="button" className="lk-btn lk-btn-ghost lk-btn-sm" aria-label="撤回上一个点" onClick={() => setVertices(vertices.slice(0, -1))}>撤一点</button>
            <button type="button" className="lk-btn lk-btn-ghost lk-btn-sm" aria-label="取消折线" onClick={() => setVertices([])}>取消</button>
            <button type="button" className="lk-btn lk-btn-ghost lk-btn-sm" aria-label="闭合折线" disabled={vertices.length < 3} onClick={() => finish([...vertices, vertices[0]])}>闭合</button>
            <button type="button" className="lk-btn lk-btn-primary lk-btn-sm" aria-label="完成折线" disabled={vertices.length < 2} onClick={() => finish()}>完成折线 ↵</button>
          </>}
        </div>
        {vertices.length > 0 && <svg aria-hidden="true" width="100%" height="100%" style={{position:'absolute',inset:0,pointerEvents:'none'}}>
          <g transform={`translate(${scrollX} ${scrollY}) scale(${zoom})`} stroke="var(--lk-accent)" strokeWidth={1.5 / zoom} fill="none">
            <polyline points={vertices.map(point => `${point.x},${point.y}`).join(' ')} />
            {preview && <line x1={last.x} y1={last.y} x2={preview.x} y2={preview.y} strokeDasharray={`${5 / zoom} ${4 / zoom}`} />}
            <circle cx={vertices[0].x} cy={vertices[0].y} r={(closing ? 7 : 4) / zoom} fill={closing ? 'var(--lk-accent)' : 'var(--lk-surface-raised)'} />
          </g>
        </svg>}
      </>
    ),
  };
}
