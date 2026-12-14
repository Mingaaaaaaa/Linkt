import assert from 'node:assert/strict';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { describe, expect, it } from 'vitest';
import {
  type DrawingSession,
  generateDrawPlan,
} from '../src/canvas/components/ai/frame/aiService';
import { ADJUST_DRAWING_PROMPT } from '../src/canvas/components/ai/frame/prompt';
import { snapshotCanvas } from '../src/canvas/components/ai/frame/snapshot';

describe('snapshotCanvas 截图（视觉自检的输入）', () => {
  it('没有元素时返回 null，不产生空图调用', async () => {
    assert.equal(await snapshotCanvas([]), null);
  });

  it('所有元素都已删除时同样返回 null', async () => {
    const deleted = [{ id: 'a', isDeleted: true }] as never[];
    assert.equal(await snapshotCanvas(deleted), null);
  });
});

it('OpenAI 兼容接口发出连续对话，最新截图以 PNG 传输', async () => {
  const requests: { role: string; content: unknown }[][] = [];
  const model = createOpenAICompatible({
    name: 'fixture',
    baseURL: 'https://fixture.invalid/v1',
    fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)).messages);
      const content = JSON.stringify({
        steps:
          requests.length === 1
            ? [
                {
                  action: 'create',
                  elements: [{ type: 'ellipse', ref: 'circle' }],
                },
              ]
            : [],
      });
      const chunk = JSON.stringify({
        choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }],
      });
      return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  })('test-vision');
  const session: DrawingSession = { model, history: [], generate: undefined };
  const imageDataURL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  await generateDrawPlan({
    session,
    prompt: '画一个圆',
    elements: [],
    idScope: 'first',
  });
  await generateDrawPlan({
    session,
    prompt: ADJUST_DRAWING_PROMPT,
    imageDataURL,
    elements: [],
    idScope: 'second',
  });
  expect(requests).toHaveLength(2);
  expect(requests[1].map(({ role }) => role)).toEqual([
    'system',
    'user',
    'assistant',
    'user',
  ]);
  expect(requests[1][1].content).toContain('画一个圆');
  expect(requests[1][2].content).toContain('ellipse');
  expect(requests[1][3].content).toContainEqual(
    expect.objectContaining({
      type: 'image_url',
      image_url: expect.objectContaining({ url: imageDataURL }),
    }),
  );
});
