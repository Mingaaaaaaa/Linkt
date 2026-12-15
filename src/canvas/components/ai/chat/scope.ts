import type { NonDeletedExcalidrawElement } from '../../../types';
import { exportBounds } from '../../../utils/exportUtils';
import { normalizePlan } from '../frame/normalize';
import type { AIDrawPlan } from '../frame/types';

export function placeNewDrawing(
  plan: AIDrawPlan,
  scene: readonly NonDeletedExcalidrawElement[],
  fixedOffset?: number,
) {
  if (fixedOffset !== undefined) {
    shiftDrawing(plan, fixedOffset);
    return fixedOffset;
  }
  const shapes = plan.steps.flatMap((step) =>
    step.action === 'create' ? (step.elements ?? []) : [],
  );
  if (!shapes.length || !scene.length) return;
  let top = Infinity,
    bottom = -Infinity,
    left = Infinity,
    right = -Infinity;
  for (const shape of shapes) {
    const x = Number(shape.x),
      y = Number(shape.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + Number(shape.height ?? 40));
    left = Math.min(left, x);
    right = Math.max(right, x + Number(shape.width ?? 80));
  }
  const blocks = scene.filter(
    (item) =>
      item.x <= right &&
      item.x + item.width >= left &&
      item.y + item.height >= top,
  );
  if (!blocks.some((item) => item.y <= bottom)) return;
  const offset =
    blocks.reduce((max, item) => Math.max(max, item.y + item.height), bottom) +
    64 -
    top;
  shiftDrawing(plan, offset);
  return offset;
}

function shiftDrawing(plan: AIDrawPlan, offset: number) {
  if (!offset) return;
  for (const step of plan.steps)
    for (const shape of step.elements ?? [])
      if (shape.y !== undefined) shape.y = Number(shape.y) + offset;
  for (const step of plan.steps)
    if (step.changes?.y !== undefined)
      step.changes.y = Number(step.changes.y) + offset;
}

export type Scope = 'new' | 'selection' | 'last' | 'viewport' | 'board';

export function resolveScope(
  scope: Scope,
  elements: readonly NonDeletedExcalidrawElement[],
  ids: string[],
  view: {
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    zoom: { value: number };
  },
) {
  if (scope === 'new') return [];
  const targets = new Set(ids);
  const result = elements.filter((element) => {
    if (element.isDeleted || element.locked) return false;
    if (scope === 'board') return true;
    if (scope !== 'viewport') return targets.has(element.id);
    const box = exportBounds([element], 0);
    if (!box) return false;
    const scale = view.zoom.value;
    return (
      box.x * scale + view.scrollX <= view.width &&
      box.y * scale + view.scrollY <= view.height &&
      (box.x + box.width) * scale + view.scrollX >= 0 &&
      (box.y + box.height) * scale + view.scrollY >= 0
    );
  });
  if (
    !result.length ||
    ((scope === 'selection' || scope === 'last') &&
      result.length !== targets.size)
  )
    throw new Error('引用的图形已变化、锁定或不存在，请重新选择范围');
  return result;
}

export function chatPlan(
  data: unknown,
  editableIds: string[],
  idScope: string = crypto.randomUUID(),
  partial = false,
) {
  if (
    !data ||
    typeof data !== 'object' ||
    !('steps' in data) ||
    !Array.isArray(data.steps) ||
    data.steps.some(
      (step) =>
        !['create', 'connect', 'update', 'move', 'delete', 'wait'].includes(
          step?.action,
        ),
    )
  )
    throw new Error('未能识别绘图步骤，画板未修改');
  const plan = normalizePlan(data, {
    idScope,
    editableIds,
    protectedIds: editableIds,
  });
  for (const [index, step] of plan.steps.entries())
    step.id = `${idScope}:${index}`;
  if (data.steps.length && !plan.steps.length && !partial)
    throw new Error('没有可执行的步骤，请检查引用范围。画板未修改');
  if (
    !partial &&
    !plan.steps.length &&
    (!('summary' in data) ||
      typeof data.summary !== 'string' ||
      !data.summary.trim())
  )
    throw new Error('模型未返回回答或绘图步骤');
  if (
    plan.steps.length <
    data.steps.filter((step) => step.action !== 'wait').length
  )
    plan.summary += '（已跳过无效或超出范围的步骤）';
  const used = new Set(
    plan.steps.flatMap((step) => [step.target, step.from, step.to]),
  );
  return { plan, ids: editableIds.filter((id) => used.has(id)) };
}
