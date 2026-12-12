import type { ExcalidrawElement } from '../../types';

/**
 * AI 返回的元素：模型输出可能缺少字段，因此除 type 外全部可选。
 * 渲染预览与插入画板前都会经过规范化。
 */
export type AIDrawElement = Partial<Omit<ExcalidrawElement, 'type'>> & {
  type: ExcalidrawElement['type'];
  points?: Array<[number, number]>;
  text?: string;
  fontSize?: number;
};
