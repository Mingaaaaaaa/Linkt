import type { NonDeletedExcalidrawElement } from '../../../types';
import { getCurrentModel } from '../config';
import { getStreamText } from '../generate';

/** 自检结论 */
export interface CriticIssue {
  /** 问题描述，直接展示给用户 */
  problem: string;
  /** 具体怎么改 */
  fix: string;
  /** 严重程度：blocker 影响辨识，minor 属打磨 */
  severity: 'blocker' | 'minor';
}

export interface CriticResult {
  /** 整体是否可用 */
  acceptable: boolean;
  issues: CriticIssue[];
  /** 模型给出的总体评价 */
  summary: string;
}

const CRITIC_SYSTEM_PROMPT = `你是白板插画的审稿人。用户会给你一张刚画完的图，以及画布上用到的元素清单。
你的任务是判断这张图**看起来对不对**，而不是评价画风。

重点检查（按重要性排序）：
1. 能不能认出主体？如果主体轮廓都认不出来，这是 blocker。
2. 部件之间是否咬合？例如头是否接在身体上、轮子是否贴着地面、箭头是否连到端点。
   部件悬空、穿插、错位都是问题。
3. 比例是否失调？例如嘴比身体还大、眼睛大小不一致、四肢长短悬殊。
4. 是否有元素重叠成一团、或者跑出画面看不见。
5. 文字是否压在图形上导致看不清。

不要提这些问题（它们不是本次要改的）：
- 风格、配色偏好、线条粗细是否好看
- 缺少的背景装饰或额外细节
- 想要更多元素点缀

如果没有明显问题，acceptable 设为 true，issues 返回空数组。
最多列 5 条问题，只列最影响辨识的。

输出纯 JSON（不要 Markdown、不要代码块围栏）：
{
  "acceptable": true 或 false,
  "summary": "一句话总体评价",
  "issues": [
    { "problem": "问题", "fix": "怎么改", "severity": "blocker" 或 "minor" }
  ]
}`;

/** 把元素转成简短的清单，帮助模型把图和坐标对应起来 */
const describeElements = (
  elements: readonly NonDeletedExcalidrawElement[],
): string =>
  elements
    .slice(0, 60)
    .map(
      (el) =>
        `- ${el.type} @ (${Math.round(el.x)},${Math.round(el.y)}) ${Math.round(
          el.width,
        )}x${Math.round(el.height)}${el.text ? ` "${el.text.slice(0, 20)}"` : ''}`,
    )
    .join('\n');

/** 从可能带围栏的文本里取出 JSON 对象 */
const parseJson = (text: string): unknown => {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('自检没有返回可用结果');
  return JSON.parse(candidate.slice(start, end + 1));
};

/** 把模型返回的 JSON 收敛成稳定结构，容忍缺字段 */
export const normalizeCritic = (raw: unknown): CriticResult => {
  const value = (raw ?? {}) as Record<string, unknown>;
  const issues = Array.isArray(value.issues)
    ? value.issues
        .map((item) => {
          const issue = (item ?? {}) as Record<string, unknown>;
          const problem =
            typeof issue.problem === 'string' ? issue.problem.trim() : '';
          if (!problem) return null;
          return {
            problem,
            fix: typeof issue.fix === 'string' ? issue.fix.trim() : '',
            severity: issue.severity === 'blocker' ? 'blocker' : 'minor',
          } satisfies CriticIssue;
        })
        .filter((item): item is CriticIssue => item !== null)
        .slice(0, 5)
    : [];
  return {
    acceptable: value.acceptable === true || issues.length === 0,
    issues,
    summary: typeof value.summary === 'string' ? value.summary.trim() : '',
  };
};

export interface RunCriticOptions {
  /** 截图 dataURL */
  imageDataURL: string;
  elements: readonly NonDeletedExcalidrawElement[];
  /** 用户最初的需求，帮助模型判断"画的是不是这个" */
  intent?: string;
}

/**
 * 让多模态模型看一眼当前画面，指出问题。
 *
 * 只负责"发现问题"，不做修改——修改由调用方转成新的绘图步骤，
 * 这样自检结果可以走撤销栈、可以回退，也符合逐帧播放的交互。
 */
export const runVisualCritic = async ({
  imageDataURL,
  elements,
  intent,
}: RunCriticOptions): Promise<CriticResult> => {
  const model = getCurrentModel();
  if (!model) {
    throw new Error('AI 配置不完整，无法进行自检');
  }

  const streamText = await getStreamText();
  const base64 = imageDataURL.replace(/^data:image\/\w+;base64,/, '');

  const result = streamText({
    model,
    system: CRITIC_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              intent ? `用户的需求：${intent}` : '',
              '画布元素清单：',
              describeElements(elements),
              '',
              '请检查这张图并返回 JSON。',
            ]
              .filter(Boolean)
              .join('\n'),
          },
          { type: 'image', image: base64 },
        ],
      },
    ],
  });

  const text = await result.text;
  return normalizeCritic(parseJson(text));
};
