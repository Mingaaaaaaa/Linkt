import type { ExcalidrawElement } from '../../../types';
import { describeAIError, getCurrentModel } from '../config';
import type { StreamTextFn } from '../generate';
import { getStreamText } from '../generate';
import type { CanvasViewport } from './normalize';
import { buildCanvasContext, normalizePlan } from './normalize';
import { STEP_PLAN_SYSTEM_PROMPT } from './prompt';
import { createPlanStreamParser } from './streamPlan';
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

export interface GeneratePlanOptions {
  prompt: string;
  elements: readonly ExcalidrawElement[];
  /** 当前可视画布尺寸，用于让模型知道该画多大 */
  viewport?: CanvasViewport;
  /** 注入自定义生成函数，便于测试 */
  generate?: StreamTextFn;
  /**
   * 每解析出一个完整步骤就回调一次（首帧即可开始播放，不必等整个响应）。
   * 同一份计划在结束时仍会通过返回值完整给出。
   */
  onStep?: (step: unknown, index: number) => void;
  /** 解说到达时回调（通常在第一个步骤之前）。 */
  onSummary?: (summary: string) => void;
}

/** 调用大模型把自然语言转换为逐帧绘图计划（流式：解析出一步就回调一步） */
export const generateDrawPlan = async ({
  prompt,
  elements,
  viewport,
  generate,
  onStep,
  onSummary,
}: GeneratePlanOptions): Promise<AIDrawPlan> => {
  // 注入了自定义生成函数（测试 / 预览）时不需要真实模型配置
  const model = generate ? null : getCurrentModel();
  if (!generate && !model) {
    throw new Error('AI 配置不完整，请先填写 API 地址、Key 和模型名');
  }

  const streamText = await getStreamText(generate);

  // 增量解析：每凑齐一个完整步骤就交给播放器，用户不用等整包 JSON
  let lastSummary: string | null = null;
  const parser = createPlanStreamParser((step, index) => {
    onStep?.(step, index);
  });

  const userPrompt = `${buildCanvasContext(elements, viewport)}

用户需求: ${prompt}`;
  const result = streamText({
    // model 仅在真实调用时必有；注入自定义生成器时由调用方负责
    model: model as NonNullable<typeof model>,
    system: STEP_PLAN_SYSTEM_PROMPT,
    prompt: userPrompt,
  });

  let full = '';
  try {
    for await (const part of result.fullStream) {
      if (part.type === 'error') {
        throw part.error instanceof Error
          ? part.error
          : new Error(String(part.error));
      }
      if (part.type !== 'text-delta') continue;
      full += part.text;
      const summary = parser.push(part.text);
      if (summary && summary !== lastSummary) {
        lastSummary = summary;
        onSummary?.(summary);
      }
    }
  } catch (error) {
    // 网络 / 鉴权类错误翻译成用户能看懂的一句话
    throw new Error(describeAIError(error));
  }

  // 流为空（例如 SDK 重试后）时回退到最终文本
  const text = full.trim() ? full : await result.text;
  const plan = normalizePlan(extractJson(text));
  // 增量解析器一个都没送出（无流 / 非常规分帧）时，在结束时补齐
  if (parser.count === 0) {
    for (const [index, step] of plan.steps.entries()) {
      onStep?.({ ...step }, index);
    }
  }
  return plan;
};
