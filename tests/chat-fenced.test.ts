import { expect, it, vi } from 'vitest';
import { requestTurn } from '../src/canvas/components/ai/chat/request';
import { newThread } from '../src/canvas/components/ai/chat/thread';

const stream = vi.hoisted(() => vi.fn());
vi.mock('../src/canvas/components/ai/generate', () => ({ getStreamText: async () => stream }));
vi.mock('../src/canvas/components/ai/config', () => ({ getCurrentModel: () => ({}), describeAIError: String }));

const payload = JSON.stringify({ summary: '增加蓝色方块', steps: [
  { action: 'create', elements: [{ type: 'rectangle', x: 20, y: 30, width: 80, height: 80 }] },
] });
const block = `\n\n\`\`\`json\n${payload}\n\`\`\``;

it.each([
  ['画蓝色方块', '在红圆右侧增加一个蓝色方块。', 1],
  ['解释绘图格式', '这是一个代码示例：', 0],
  ['解释绘图格式', 'Here is an example:', 0],
  ['解释绘图格式', '以下是两种写法：' + block, 0],
] as const)('说明后附代码块：%s %s', async (prompt, prefix, count) => {
  const publish = vi.fn();
  stream.mockReturnValueOnce({ fullStream: [prefix, block].map(text => ({ type: 'text-delta', text })) });
  const { plan } = await requestTurn(newThread('board'), prompt, [], new AbortController().signal, vi.fn(), [], publish);
  expect(plan.steps).toHaveLength(count);
  expect(plan.summary).toBe(count ? '增加蓝色方块' : prefix + block);
  expect(publish).not.toHaveBeenCalled();
});
