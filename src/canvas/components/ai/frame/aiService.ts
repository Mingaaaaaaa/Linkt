import type { ExcalidrawElement } from '../../../types';
import { getCurrentModel } from '../config';
import type { GenerateTextFn } from '../generate';
import { getGenerateText } from '../generate';
import { buildCanvasContext, normalizePlan } from './normalize';
import { STEP_PLAN_SYSTEM_PROMPT } from './prompt';
import type { AIDrawPlan } from './types';

/** 从可能包含 Markdown 围栏的文本中提取 JSON */
export const extractJson = (text: string): unknown => {
  const trimmed = text.trim();

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // 尝试截取第一个 { 到最后一个 }
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('AI 返回的内容不是合法 JSON');
  }
};

/** 只保留可读的推理文本（ai v7 中 reasoning 是分块数组） */
const readReasoningText = (parts: unknown): string => {
  if (!parts) return '';
  if (typeof parts === 'string') return parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && 'text' in part) {
        return String((part as { text: unknown }).text ?? '');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
};

export interface GeneratePlanOptions {
  prompt: string;
  elements: readonly ExcalidrawElement[];
  /** 注入自定义生成函数，便于测试 */
  generate?: GenerateTextFn;
}

/** 调用大模型把自然语言转换为逐帧绘图计划 */
export const generateDrawPlan = async ({
  prompt,
  elements,
  generate,
}: GeneratePlanOptions): Promise<AIDrawPlan> => {
  const model = getCurrentModel();
  if (!model) {
    throw new Error('未配置 API Key 或 AI 提供商不可用');
  }

  const generateText = await getGenerateText(generate);
  const result = await generateText({
    model,
    system: STEP_PLAN_SYSTEM_PROMPT,
    prompt: `${buildCanvasContext(elements)}

用户需求: ${prompt}`,
  });

  const reasoning = readReasoningText(result.reasoning);
  if (reasoning) {
    console.log('AI 推理过程:', reasoning);
  }

  const parsed = extractJson(result.text);
  return normalizePlan(parsed);
};
