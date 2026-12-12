import { createRandomId } from '../../../ElementUtils';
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
  'wait',
];
const VALID_ELEMENT_TYPES: ExcalidrawElement['type'][] = [
  'rectangle',
  'ellipse',
  'line',
  'arrow',
  'text',
  'freeDraw',
  'image',
];

/** 从元素模板中提取出真正的元素属性（去掉 ref / id 等控制字段） */
const TEMPLATE_CONTROL_KEYS = new Set(['ref', 'element', 'id']);

const pickElementProps = (
  raw: Record<string, unknown>,
): Partial<ExcalidrawElement> => {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (TEMPLATE_CONTROL_KEYS.has(key)) continue;
    if (value === undefined || value === null) continue;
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
export const normalizePlan = (raw: unknown): AIDrawPlan => {
  if (!raw || typeof raw !== 'object') {
    throw new Error('AI 返回的数据不是对象');
  }

  const record = raw as Record<string, unknown>;
  const summary =
    typeof record.summary === 'string' ? record.summary : 'AI 绘制方案';
  const rawSteps = Array.isArray(record.steps) ? record.steps : [];

  if (rawSteps.length === 0) {
    throw new Error('AI 未返回任何绘制步骤');
  }

  const steps: AIStep[] = [];
  const refMap = new Map<string, string>(); // ref -> 解析后的 id 引用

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

    let target: string | undefined =
      typeof step.target === 'string'
        ? step.target
        : typeof step.elementId === 'string'
          ? step.elementId
          : typeof step.elementsId === 'string'
            ? step.elementsId
            : undefined;

    if (target && refMap.has(target)) target = refMap.get(target);

    if (
      (action === 'update' || action === 'move' || action === 'delete') &&
      !target
    ) {
      // 缺少目标引用的非创建步骤没有意义，跳过
      return;
    }

    const id =
      typeof step.id === 'string' && step.id.trim()
        ? step.id
        : `${action}-${index}-${createRandomId()}`;

    // 登记 create 步骤中的引用，供后续步骤使用
    for (const template of templates) {
      const resolvedId =
        template.id || (template.ref ? `ref-${template.ref}` : undefined);
      if (template.ref && resolvedId) refMap.set(template.ref, resolvedId);
      if (resolvedId && !template.id) template.id = resolvedId;
    }

    const narration =
      typeof step.narration === 'string' && step.narration.trim()
        ? step.narration.trim()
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
      duration: duration && duration > 0 ? duration : undefined,
      wait: wait && wait > 0 ? wait : undefined,
      raw: rawStep,
    });
  });

  if (steps.length === 0) {
    throw new Error('AI 返回的步骤均无效，无法播放');
  }

  return { summary, steps };
};

/** 在提示词中注入已有画布元素摘要 */
export const buildCanvasContext = (elements: readonly ExcalidrawElement[]) => {
  const brief = elements
    .filter((el) => !el.isDeleted)
    .slice(0, 40)
    .map(
      (el) =>
        `- id="${el.id}" type=${el.type} x=${Math.round(el.x)} y=${Math.round(
          el.y,
        )} w=${Math.round(el.width)} h=${Math.round(el.height)}${
          el.text ? ` text="${el.text.slice(0, 40)}"` : ''
        }`,
    );
  if (brief.length === 0) return '当前画布为空。';
  return `当前画布已有元素（按层级从下到上）:\n${brief.join('\n')}\n
如果用户要求修改/移动/删除已有元素，请在步骤中使用上述元素的 id 作为 target。`;
};

export const describeAction = (action: AIStepAction): string =>
  ACTION_LABELS[action];
