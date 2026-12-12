import type { streamText } from 'ai';

/**
 * AI SDK 体积较大（含 zod 与各提供商 schema），
 * 只有在真正需要调用模型时才按需加载，避免拖慢首屏。
 */
export type StreamTextFn = typeof streamText;

let loader: Promise<StreamTextFn> | null = null;

const loadStreamText = (): Promise<StreamTextFn> => {
  if (!loader) {
    loader = import('ai').then((mod) => mod.streamText);
  }
  return loader;
};

/** 获取按需加载的 streamText（首次调用会触发 chunk 下载） */
export const getStreamText = async (
  injected?: StreamTextFn,
): Promise<StreamTextFn> => (injected ? injected : loadStreamText());
