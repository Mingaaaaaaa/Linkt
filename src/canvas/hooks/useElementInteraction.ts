import { useState } from 'react';
import { polylineGeometry, rotateVector } from '../core/geometry';
import { ResizeHandle } from '../Renderer';
import type { NonDeletedExcalidrawElement, PointerCoords } from '../types';
import type {
  DragInfo,
  ResizeInfo,
  SelectionBox,
} from '../types/interactionTypes';

/**
 * Geometry used while dragging and resizing. Pure functions so the exact formulas can
 * be property-tested; the hook below only holds interaction state.
 */

/** New geometry for a resize drag. Returns null when the element does not exist. */
export const computeResize = (
  info: ResizeInfo,
  sceneX: number,
  sceneY: number,
): Partial<NonDeletedExcalidrawElement> & {
  x: number;
  y: number;
  width: number;
  height: number;
} => {
  const { element, handle, originalElement, originalMouseX, originalMouseY } =
    info;
  const deltaX = sceneX - originalMouseX;
  const deltaY = sceneY - originalMouseY;
  if (originalElement.angle) {
    const angle = originalElement.angle;
    const local = rotateVector(deltaX, deltaY, -angle);
    const flat = { ...originalElement, angle: 0 };
    const resized = computeResize(
      { ...info, originalElement: flat, element: flat },
      originalMouseX + local.x,
      originalMouseY + local.y,
    );
    const offsetX = resized.x - flat.x + (resized.width - flat.width) / 2;
    const offsetY = resized.y - flat.y + (resized.height - flat.height) / 2;
    const world = rotateVector(offsetX, offsetY, angle);
    resized.x += world.x - offsetX;
    resized.y += world.y - offsetY;
    return resized;
  }
  const MIN = 10;
  let newX = element.x;
  let newY = element.y;
  let newWidth = element.width;
  let newHeight = element.height;

  if (element.type === 'line' || element.type === 'arrow') {
    const origPts =
      originalElement.points && originalElement.points.length >= 2
        ? originalElement.points
        : ([
            [0, 0],
            [originalElement.width, originalElement.height],
          ] as Array<[number, number]>);
    const first = origPts[0];
    const last = origPts[origPts.length - 1];
    const closed = element.type === 'line' && origPts.length >= 4 && first[0] === last[0] && first[1] === last[1];
    const vertices = element.type === 'arrow' ? [first, last] : origPts;
    const path = vertices.map(([left, top], index) => {
      const moveStart = index === 0 && (closed || handle === ResizeHandle.Start);
      const moveEnd = index === vertices.length - 1 && (closed || handle === ResizeHandle.End);
      return moveStart || moveEnd ? { x: left + deltaX, y: top + deltaY } : { x: left, y: top };
    });
    const bounds = polylineGeometry(path);
    return {
      ...bounds,
      x: originalElement.x + bounds.x,
      y: originalElement.y + bounds.y,
      startBinding: undefined,
      endBinding: undefined,
    };
  } else {
    switch (handle) {
      case ResizeHandle.TopLeft:
        newX = originalElement.x + deltaX;
        newY = originalElement.y + deltaY;
        newWidth = originalElement.width - deltaX;
        newHeight = originalElement.height - deltaY;
        break;
      case ResizeHandle.TopRight:
        newY = originalElement.y + deltaY;
        newWidth = originalElement.width + deltaX;
        newHeight = originalElement.height - deltaY;
        break;
      case ResizeHandle.BottomLeft:
        newX = originalElement.x + deltaX;
        newWidth = originalElement.width - deltaX;
        newHeight = originalElement.height + deltaY;
        break;
      case ResizeHandle.BottomRight:
        newWidth = originalElement.width + deltaX;
        newHeight = originalElement.height + deltaY;
        break;
      default:
        break;
    }
  }

  // 确保宽度和高度不为负。被拖动的边钉在原来的对边上，所以拖过自身时元素只会
  // 停在最小尺寸，不会跳走（原始实现把 x 钉在固定位置，元素会跳动）。
  if (newWidth < MIN) {
    newWidth = MIN;
    if (
      handle === ResizeHandle.TopLeft ||
      handle === ResizeHandle.BottomLeft ||
      handle === ResizeHandle.Start
    ) {
      newX = originalElement.x + originalElement.width - MIN;
    } else if (
      handle === ResizeHandle.TopRight ||
      handle === ResizeHandle.BottomRight ||
      handle === ResizeHandle.End
    ) {
      newX = originalElement.x;
    }
  }
  if (newHeight < MIN) {
    newHeight = MIN;
    if (
      handle === ResizeHandle.TopLeft ||
      handle === ResizeHandle.TopRight ||
      handle === ResizeHandle.Start
    ) {
      newY = originalElement.y + originalElement.height - MIN;
    } else if (
      handle === ResizeHandle.BottomLeft ||
      handle === ResizeHandle.BottomRight ||
      handle === ResizeHandle.End
    ) {
      newY = originalElement.y;
    }
  }
  return { x: newX, y: newY, width: newWidth, height: newHeight };
};

/** Normalised selection rectangle from an anchor point and the current pointer. */
export const computeSelectionBox = (
  box: SelectionBox,
  sceneX: number,
  sceneY: number,
): SelectionBox => {
  const width = sceneX - box.startX;
  const height = sceneY - box.startY;
  return {
    ...box,
    x: width < 0 ? box.startX + width : box.startX,
    y: height < 0 ? box.startY + height : box.startY,
    width: Math.abs(width),
    height: Math.abs(height),
  };
};

export const useElementInteraction = (
  updateElements: (
    updates: Array<{
      id: string;
      changes: Partial<NonDeletedExcalidrawElement>;
    }>,
  ) => void,
  updateElement: (
    id: string,
    props: Partial<NonDeletedExcalidrawElement>,
  ) => void,
  deleteElement: (id: string) => void,
  getNonDeletedElements: () => readonly NonDeletedExcalidrawElement[],
  getElementAt: (
    x: number,
    y: number,
  ) => NonDeletedExcalidrawElement | undefined,
  render: () => void,
) => {
  const [dragInfo, setDragInfo] = useState<DragInfo | null>(null);
  const [resizeInfo, setResizeInfo] = useState<ResizeInfo | null>(null);
  const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);

  // 处理橡皮擦工具：删除指针下最上层的元素
  const handleEraserMouseDown = (sceneCoords: PointerCoords) => {
    const hit = getElementAt(sceneCoords.x, sceneCoords.y);
    if (hit) deleteElement(hit.id);
  };

  const handleElementDrag = (sceneCoords: PointerCoords, info: DragInfo) => {
    if (!info) return;
    const deltaX = sceneCoords.x - info.startX;
    const deltaY = sceneCoords.y - info.startY;
    // One store publish for the whole selection, then one frame.
    updateElements(
      info.elementIds.map((id, i) => ({
        id,
        changes: {
          x: info.originalElements[i].x + deltaX,
          y: info.originalElements[i].y + deltaY,
        },
      })),
    );
    render();
  };

  const handleElementResize = (
    sceneCoords: PointerCoords,
    info: ResizeInfo,
  ) => {
    if (!info) return;
    updateElement(
      info.element.id,
      computeResize(info, sceneCoords.x, sceneCoords.y),
    );
    render();
  };

  const updateSelectionBox = (
    sceneCoords: PointerCoords,
    box: SelectionBox,
  ) => {
    if (!box) return;
    setSelectionBox(computeSelectionBox(box, sceneCoords.x, sceneCoords.y));
  };

  return {
    dragInfo,
    setDragInfo,
    resizeInfo,
    setResizeInfo,
    selectionBox,
    setSelectionBox,
    handleEraserMouseDown,
    handleElementDrag,
    handleElementResize,
    updateSelectionBox,
    getNonDeletedElements,
  };
};
