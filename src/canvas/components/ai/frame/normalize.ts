import type { ExcalidrawElement } from '../../../types';
import type {
  AIDrawPlan,
  AIStep,
  AIStepAction,
  AIStepElementTemplate,
} from './types';

const VALID_ACTIONS: AIStepAction[] = [
  'create',
  'update',
  'move',
  'delete',
  'connect',
  'wait',
];
const VALID_ELEMENT_TYPES: ExcalidrawElement['type'][] = [
  'rectangle',
  'ellipse',
  'diamond',
  'line',
  'arrow',
  'text',
  'freeDraw',
  'image',
];

/** 从元素模板中提取出真正的元素属性（去掉 ref / id 等控制字段） */
const TEMPLATE_CONTROL_KEYS = new Set([
  'ref',
  'element',
  'id',
  'isDeleted',
  'startBinding',
  'endBinding',
  'boundElements',
  'groupIds',
]);

const pickElementProps = (
  raw: Record<string, unknown>,
): Partial<ExcalidrawElement> => {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (TEMPLATE_CONTROL_KEYS.has(key)) continue;
    if (value === undefined || value === null) continue;
    if (key === 'points') {
      if (!Array.isArray(value)) throw new Error('绘图坐标必须是点列表');
      result.points = value.map((point) => {
        const horizontal = toNumber(Array.isArray(point) ? point[0] : point?.x);
        const vertical = toNumber(Array.isArray(point) ? point[1] : point?.y);
        if (horizontal === undefined || vertical === undefined)
          throw new Error('绘图坐标缺少有效的横坐标或纵坐标');
        return [horizontal, vertical];
      });
      continue;
    }
    result[key] = value;
  }
  return result as Partial<ExcalidrawElement>;
};

const normalizeTemplate = (raw: unknown): AIStepElementTemplate | null => {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  // 支持 { element: {...} } 或者直接平铺属性
  const nested =
    record.element && typeof record.element === 'object'
      ? (record.element as Record<string, unknown>)
      : null;

  const props = pickElementProps({ ...record, ...(nested || {}) });
  if (!props.type && !props.text && !props.points) return null;

  return {
    ref: typeof record.ref === 'string' ? record.ref : undefined,
    id: typeof record.id === 'string' ? record.id : undefined,
    ...props,
  };
};

const toNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const ACTION_LABELS: Record<AIStepAction, string> = {
  create: '正在绘制',
  update: '正在调整',
  move: '正在移动',
  delete: '正在擦除',
  connect: '正在连接',
  wait: '思考中',
};

const ELEMENT_LABELS: Record<string, string> = {
  rectangle: '矩形',
  ellipse: '椭圆',
  line: '线条',
  arrow: '箭头',
  text: '文字',
  freeDraw: '笔迹',
  image: '图片',
};

/** 为缺少解说的步骤生成兜底文案 */
export const defaultNarration = (
  action: AIStepAction,
  templates: AIStepElementTemplate[] = [],
): string => {
  if (action === 'wait') return '让我想一想下一步…';
  if (templates.length > 0) {
    const names = templates
      .map((t) => (t.type ? ELEMENT_LABELS[t.type] || '图形' : '图形'))
      .join('、');
    return `${ACTION_LABELS[action]}${names}`;
  }
  return ACTION_LABELS[action];
};

/**
 * 把 AI 返回的原始 JSON 规范化为可播放的计划：
 * - 校验步骤结构
 * - 补全 id / 解说 / 动作文案
 * - 把 `elementsId`、`elementId`、`target` 等不同写法统一成 `target`
 */
export const normalizePlan = (
  raw: unknown,
  options: {
    idScope?: string;
    stepIdPrefix?: string;
    editableIds?: readonly string[];
    protectedIds?: readonly string[];
  } = {},
): AIDrawPlan => {
  if (!raw || typeof raw !== 'object') {
    throw new Error('AI 返回的数据不是对象');
  }

  const record = raw as Record<string, unknown>;
  const summary =
    typeof record.summary === 'string' ? record.summary : 'AI 绘制方案';
  const rawSteps = Array.isArray(record.steps) ? record.steps : [];

  if (rawSteps.length === 0 && !options.editableIds) {
    throw new Error('AI 未返回任何绘制步骤');
  }

  const steps: AIStep[] = [];
  const refMap = new Map<string, string>(); // ref -> 解析后的 id 引用
  const editable = new Set(options.editableIds);

  rawSteps.forEach((rawStep, index) => {
    if (!rawStep || typeof rawStep !== 'object') return;
    const step = rawStep as Record<string, unknown>;

    const rawAction =
      typeof step.action === 'string'
        ? step.action
        : typeof step.type === 'string'
          ? step.type
          : 'create';
    const action = (VALID_ACTIONS as string[]).includes(rawAction)
      ? (rawAction as AIStepAction)
      : 'create';

    const rawElements = Array.isArray(step.elements)
      ? step.elements
      : step.element
        ? [step.element]
        : action === 'create'
          ? []
          : [];
    const templates = rawElements
      .map(normalizeTemplate)
      .filter((t): t is AIStepElementTemplate => t !== null)
      .map((template) => {
        // 只保留合法的元素类型
        if (template.type && !VALID_ELEMENT_TYPES.includes(template.type)) {
          return { ...template, type: undefined };
        }
        return template;
      });

    if (action === 'create' && templates.length === 0) {
      // 没有可创建元素的步骤降级为解说帧
      return;
    }

    const resolveRef = (value: unknown): string | undefined => {
      if (typeof value !== 'string' || !value.trim()) return undefined;
      const ref = value.trim();
      return refMap.get(ref) ?? ref;
    };

    let target: string | undefined =
      typeof step.target === 'string'
        ? step.target
        : typeof step.elementId === 'string'
          ? step.elementId
          : typeof step.elementsId === 'string'
            ? step.elementsId
            : undefined;

    target = resolveRef(target);

    // connect 步骤：只关心「从谁连到谁」，几何交给 arrowRouting
    const from = resolveRef(step.from ?? step.source ?? step.start);
    // 注意：connect 的终点不能用 `target` 兜底——normalize 会把 target 解析成
    // update/move/delete 的别名，且很多模型会把 `target` 误写成起点 id
    const to = resolveRef(step.to ?? step.end ?? step.destination);
    const label =
      typeof step.label === 'string' && step.label.trim()
        ? step.label.trim()
        : undefined;

    if (
      action === 'connect' &&
      (!from ||
        !to ||
        (options.idScope && (!editable.has(from) || !editable.has(to))))
    ) {
      // 连线的两端缺一不可：跳过而不是画一条没有意义的箭头
      return;
    }

    if (
      (action === 'update' || action === 'move' || action === 'delete') &&
      (!target || (options.idScope && !editable.has(target)))
    ) {
      // 缺少目标引用的非创建步骤没有意义，跳过
      return;
    }

    const rawId =
      typeof step.id === 'string' && step.id.trim()
        ? step.id.trim()
        : `${action}-${index}`;
    const id = options.stepIdPrefix ? `${options.stepIdPrefix}${rawId}` : rawId;

    if (options.editableIds && action === 'wait') return;
    if (action === 'delete' && target) {
      if (options.protectedIds?.includes(target)) return;
      editable.delete(target);
    }
    if (action === 'create') {
      for (const [position, template] of templates.entries()) {
        const alias = template.ref || template.id;
        let resolvedId = template.id || (alias && `ref-${alias}`);
        if (options.idScope) {
          const fallback = `new-${options.idScope}-${index}-${position}`;
          resolvedId = alias ? `ref-${options.idScope}-${alias}` : fallback;
          if (editable.has(resolvedId)) resolvedId = fallback;
        }
        if (!resolvedId) continue;
        editable.add(resolvedId);
        if (template.ref) refMap.set(template.ref, resolvedId);
        if (template.id) refMap.set(template.id, resolvedId);
        template.id = resolvedId;
      }
    }

    const narration =
      typeof step.narration === 'string' && step.narration.trim()
        ? step.narration.trim()
        : action === 'connect'
          ? label
            ? `把两个元素连起来，并标注「${label}」`
            : '把两个元素连起来'
          : defaultNarration(action, templates);

    const actionText =
      typeof step.actionText === 'string' && step.actionText.trim()
        ? step.actionText.trim()
        : undefined;

    const rawChanges =
      step.changes && typeof step.changes === 'object'
        ? (step.changes as Record<string, unknown>)
        : typeof step.updates === 'object' && step.updates !== null
          ? (step.updates as Record<string, unknown>)
          : undefined;

    const dx = toNumber(step.dx);
    const dy = toNumber(step.dy);
    const duration = toNumber(step.duration);
    const wait = toNumber(step.wait);

    const baseId = id;

    steps.push({
      id: baseId,
      action,
      narration,
      actionText,
      target,
      elements: templates.length > 0 ? templates : undefined,
      animate: step.animate === false ? false : undefined,
      changes: rawChanges ? pickElementProps(rawChanges) : undefined,
      dx,
      dy,
      from: action === 'connect' ? from : undefined,
      to: action === 'connect' ? to : undefined,
      label: action === 'connect' ? label : undefined,
      duration: duration && duration > 0 ? duration : undefined,
      wait: wait && wait > 0 ? wait : undefined,
      raw: rawStep,
    });
  });

  if (steps.length === 0 && !options.editableIds) {
    throw new Error('AI 返回的步骤均无效，无法播放');
  }

  return { summary, steps };
};

export interface CanvasViewport {
  width: number;
  height: number;
}

export const describeArtwork = (elements: readonly ExcalidrawElement[]) => {
  const ids = new Set(elements.map((element) => element.id));
  const endpoint = (id?: string) => (id && ids.has(id) ? id : undefined);
  return elements
    .map((element) =>
      JSON.stringify({
        id: element.id,
        type: element.type,
        x: Math.round(element.x),
        y: Math.round(element.y),
        width: Math.round(element.width),
        height: Math.round(element.height),
        backgroundColor: element.backgroundColor,
        strokeColor: element.strokeColor,
        text: element.text?.slice(0, 80),
        from: endpoint(element.startBinding?.elementId),
        to: endpoint(element.endBinding?.elementId),
      }),
    )
    .join('\n');
};

/**
 * 在提示词中注入画布上下文。
 *
 * 关键点：不仅列出已有元素，还要告诉模型**哪些区域已经被占用**、
 * 以及新图形可以画在哪。否则模型只能瞎猜位置，画出互相重叠的图。
 */
export const buildCanvasContext = (
  elements: readonly ExcalidrawElement[],
  viewport?: CanvasViewport,
) => {
  const live = elements.filter((el) => !el.isDeleted);

  const viewSize = viewport
    ? `当前可视画布区域约 ${Math.round(viewport.width)} x ${Math.round(
        viewport.height,
      )} 像素；这是**无限画布**，坐标可以超出这个范围，也可以为负数。`
    : '这是**无限画布**，坐标可以为负数，不受屏幕尺寸限制。';

  if (live.length === 0) {
    return `${viewSize}\n当前画布为空。`;
  }

  const brief = live
    .slice(0, 40)
    .map(
      (el) =>
        `- id="${el.id}" type=${el.type} x=${Math.round(el.x)} y=${Math.round(
          el.y,
        )} w=${Math.round(el.width)} h=${Math.round(el.height)}${
          el.text ? ` text="${el.text.slice(0, 40)}"` : ''
        }`,
    );

  // 已有内容的整体占用范围：新图形必须避开这块
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of live) {
    minX = Math.min(minX, el.x);
    minY = Math.min(minY, el.y);
    maxX = Math.max(maxX, el.x + el.width);
    maxY = Math.max(maxY, el.y + el.height);
  }
  const box = {
    x1: Math.round(minX),
    y1: Math.round(minY),
    x2: Math.round(maxX),
    y2: Math.round(maxY),
  };

  const more =
    live.length > 40
      ? `\n（画布上还有 ${live.length - 40} 个元素未逐一列出，它们都在上述占用范围内）`
      : '';

  return `${viewSize}

当前画布已有 ${live.length} 个元素（按层级从下到上）:
${brief.join('\n')}${more}

【占用区域】已有内容整体占据的范围是 x ${box.x1}~${box.x2}, y ${box.y1}~${box.y2}。未指定位置时可参考这个范围避开已有内容。`;
};

export const describeAction = (action: AIStepAction): string =>
  ACTION_LABELS[action];
