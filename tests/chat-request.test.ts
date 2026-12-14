import { expect, it, vi } from 'vitest';
import { validateFiles } from '../src/canvas/components/ai/chat/Attachments';
import { requestTurn } from '../src/canvas/components/ai/chat/request';
import { newThread } from '../src/canvas/components/ai/chat/thread';
import { createElementFromAI } from '../src/canvas/components/ai/frame/elementFactory';

const stream = vi.hoisted(() => vi.fn());

it('流未结束就交付完整步骤，后续引用与回放保持同一组元素 ID', async () => {
  const publish = vi.fn();
  async function* response() {
    yield {
      type: 'text-delta',
      text: '{"summary":"两个节点","steps":[{"action":"create","elements":[{"type":"rectangle","ref":"left"}]} ,',
    };
    expect(publish).toHaveBeenCalledTimes(1);
    yield {
      type: 'text-delta',
      text: '{"action":"move","target":"left","dx":10}]}',
    };
  }
  stream.mockReturnValueOnce({ fullStream: response() });
  const { plan } = await requestTurn(
    newThread('board'),
    '画框',
    [],
    new AbortController().signal,
    vi.fn(),
    [],
    publish,
  );
  expect(publish.mock.calls[0][0].plan.steps).toHaveLength(1);
  expect(publish.mock.calls[0][0].plan.steps[0].elements[0].id).toBe(
    plan.steps[1].target,
  );
  expect(plan.steps).toHaveLength(2);
});
vi.mock('../src/canvas/components/ai/generate', () => ({
  getStreamText: async () => stream,
}));
vi.mock('../src/canvas/components/ai/config', () => ({
  getCurrentModel: () => ({}),
  describeAIError: String,
}));
vi.mock('../src/canvas/components/ai/frame/snapshot', () => ({
  snapshotCanvas: async () => ({ dataURL: 'data:image/png;base64,AA==' }),
}));

it('续聊带上历史、引用截图和附件，流式纯回答不改画板', async () => {
  const thread = newThread('board');
  thread.turns.push({
    id: 'first',
    prompt: '画两个框',
    answer: '已绘制',
    status: 'done',
  });
  stream.mockReturnValueOnce({
    fullStream: [
      { type: 'text-delta', text: '{"summary":"绿' },
      { type: 'text-delta', text: '色","steps":[]}' },
    ],
  });
  const progress = vi.fn();
  const file = new File(['abc'], 'note.md');
  const shape = createElementFromAI({ type: 'rectangle', x: 100 }, 'one');
  const { plan } = await requestTurn(
    thread,
    '什么颜色？',
    [shape],
    new AbortController().signal,
    progress,
    [file],
  );
  const messages = stream.mock.calls[0][0].messages;
  expect(messages.map((message: { role: string }) => message.role)).toEqual([
    'user',
    'assistant',
    'user',
  ]);
  expect(messages[2].content[0].text).toContain('"id":"one"');
  expect(messages[2].content[1].mediaType).toBe('image/png');
  expect(messages[2].content[2].text).toContain('abc');
  expect(progress).toHaveBeenCalledWith('绿');
  expect(plan).toEqual({ summary: '绿色', steps: [] });
});

it('模型迟到的绘制指令不能越过停止操作', async () => {
  const controller = new AbortController();
  async function* late() {
    controller.abort();
    yield {
      type: 'text-delta',
      text: '{"summary":"完成","steps":[{"action":"create","elements":[{"type":"rectangle"}]}]}',
    };
  }
  stream.mockReturnValueOnce({ fullStream: late() });
  await expect(
    requestTurn(newThread('board'), '画框', [], controller.signal, vi.fn()),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('附件拒绝空文件、重复文件、不可读类型和超出大小的文本', () => {
  const file = new File(['abc'], 'test.md');
  expect(validateFiles([file])).toBeUndefined();
  expect(validateFiles([file, file])).toBeTruthy();
  expect(validateFiles([new File([], 'empty.md')])).toBeTruthy();
  expect(validateFiles([new File(['x'], 'test.zip')])).toBeTruthy();
  expect(
    validateFiles([new File(['x'.repeat(32769)], 'big.txt')]),
  ).toBeTruthy();
});
