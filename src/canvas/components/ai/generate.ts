import type { generateText } from 'ai';

/**
 * AI SDK 体积较大（含 zod 与各提供商 schema），
 * 只有在真正需要调用模型时才按需加载，避免拖慢首屏。
 */
export type GenerateTextFn = typeof generateText;

let loader: Promise<GenerateTextFn> | null = null;

const loadGenerateText = (): Promise<GenerateTextFn> => {
  if (!loader) {
    loader = import('ai').then((mod) => mod.generateText);
  }
  return loader;
};

/** 获取按需加载的 generateText（首次调用会触发 chunk 下载） */
export const getGenerateText = async (
  injected?: GenerateTextFn,
): Promise<GenerateTextFn> => (injected ? injected : loadGenerateText());
