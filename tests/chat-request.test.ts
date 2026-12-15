import { expect, it, vi } from 'vitest';
import { validateFiles } from '../src/canvas/components/ai/chat/Attachments';
import { requestTurn } from '../src/canvas/components/ai/chat/request';
import { chatPlan } from '../src/canvas/components/ai/chat/scope';
import { newThread } from '../src/canvas/components/ai/chat/thread';
import { createElementFromAI } from '../src/canvas/components/ai/frame/elementFactory';
import { artworkBounds } from '../src/canvas/components/ai/frame/viewport';

const stream = vi.hoisted(() => vi.fn());

it('主请求记录用量和耗时，不重复计入分步用量，不猜测缺失用量', async () => {
  const usage = { inputTokens: 120, outputTokens: 30, totalTokens: 150 };
  const text = { type: 'text-delta', text: '你好' };
  const send = () => requestTurn(newThread('board'), '你好', [], new AbortController().signal, vi.fn());
  stream.mockReturnValueOnce({ fullStream: [text, { type: 'finish-step', usage }, { type: 'finish', totalUsage: usage }] });
  const first = await send();
  expect(first.stats).toMatchObject(usage);
  expect(first.stats.durationMs).toBeGreaterThanOrEqual(0);
  stream.mockReturnValueOnce({ fullStream: [text] });
  expect((await send()).stats).toEqual({ durationMs: expect.any(Number) });
});

it('模型返回对象坐标时，三角形可以计算居中范围并继续编辑', () => {
  const points = [
    { x: 0, y: 180 },
    { x: 200, y: 180 },
    { x: 100, y: 0 },
    { x: 0, y: 180 },
  ];
  const { plan } = chatPlan(
    {
      steps: [
        {
          action: 'create',
          elements: [{ type: 'freeDraw', ref: 'tri', x: 450, y: 434, points }],
        },
        { action: 'update', target: 'tri', changes: { points } },
      ],
    },
    [],
    'triangle',
  );
  const template = plan.steps[0].elements?.[0];
  if (!template) throw new Error('缺少三角形');
  const element = createElementFromAI({ ...template }, 'tri');
  expect(artworkBounds([element])).toEqual({
    x1: 450,
    y1: 434,
    x2: 650,
    y2: 614,
  });
  expect(plan.steps[1].changes?.points).toEqual([
    [0, 180],
    [200, 180],
    [100, 0],
    [0, 180],
  ]);
});

it('说明文字后的独立绘图计划只展示摘要，执行闭合三角形', async () => {
  const text =
    '在画板中部偏上位置画一个绿色三角形，并填充绿色。\n\n{"summary":"在画板中上部绘制一个绿色填充的三角形。","steps":[{"id":"s1","action":"create","elements":[{"ref":"tri","type":"line","x":780,"y":300,"points":[[80,0],[0,140],[160,140],[80,0]],"strokeColor":"#1b7f3b","strokeWidth":3,"backgroundColor":"#3fbf5f","fillStyle":"solid","roughness":1}],"narration":"先画出三角形的三条边并首尾闭合。"},{"id":"s2","action":"wait","wait":500,"narration":"三角形完成，绿色填充使其呈现为一个完整的绿色三角形。"}]}';
  stream.mockReturnValueOnce({ fullStream: [{ type: 'text-delta', text }] });
  const { plan } = await requestTurn(
    newThread('board'),
    '画一个绿色三角形',
    [],
    new AbortController().signal,
    vi.fn(),
  );
  expect(plan.summary).toBe('在画板中上部绘制一个绿色填充的三角形。');
  expect(plan.steps[0].elements?.[0].backgroundColor).toBe('#3fbf5f');
});

it('正文中的代码示例不是绘图请求', async () => {
  const text =
    '示例：`{"summary":"示例","steps":[{"action":"create","elements":[{"type":"rectangle"}]}]}`';
  stream.mockReturnValueOnce({ fullStream: [{ type: 'text-delta', text }] });
  const { plan } = await requestTurn(
    newThread('board'),
    '解释格式',
    [],
    new AbortController().signal,
    vi.fn(),
  );
  expect(plan).toEqual({ summary: text, steps: [] });
});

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
