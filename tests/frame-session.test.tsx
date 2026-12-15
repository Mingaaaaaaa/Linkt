import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createElementFromAI } from '../src/canvas/components/ai/frame/elementFactory';
import { normalizePlan } from '../src/canvas/components/ai/frame/normalize';
import { snapshotCanvas } from '../src/canvas/components/ai/frame/snapshot';
import { useFramePlayback } from '../src/canvas/components/ai/frame/useFramePlayback';
import { useCanvasStore } from '../src/store';
import { requestTurn } from '../src/canvas/components/ai/chat/request';
import { newThread } from '../src/canvas/components/ai/chat/thread';

const stream = vi.hoisted(() => vi.fn());
vi.mock('../src/canvas/components/ai/generate', () => ({
  getStreamText: async () => stream,
}));
vi.mock('../src/canvas/components/ai/config', () => ({
  getCurrentModel: () => ({}),
  getAutoAdjustRounds: () => 3,
}));
vi.mock('../src/canvas/components/ai/frame/snapshot', () => ({
  snapshotCanvas: vi.fn(async () => ({
    dataURL: 'data:image/png;base64,AA==',
  })),
}));

let controller: ReturnType<typeof useFramePlayback>;
let root: ReturnType<typeof createRoot>;
const store = useCanvasStore.getState;
const old = createElementFromAI({ type: 'rectangle', x: 100 }, 'old');
const draw = {
  summary: '示意图',
  steps: [
    { action: 'create', elements: [{ ref: 'node', type: 'ellipse', x: 500 }] },
  ],
};

const reply = (value: unknown) => {
  const text = JSON.stringify(value);
  return {
    text: Promise.resolve(text),
    fullStream: [{ type: 'text-delta', text }],
  };
};

function Harness() {
  controller = useFramePlayback();
  return null;
}

async function start(editIds?: string[]) {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  store().replaceAllElements(
    editIds ? [old, { ...old, id: 'unselected' }] : [old],
  );
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Harness)));
  await act(async () => controller.start('只画圆形节点', editIds));
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
}

afterEach(async () => {
  if (root)
    await act(async () => {
      controller.close();
      root.unmount();
    });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  stream.mockReset();
});

it('画完后继续对话，沿用原模型与截图，越界修改不进入回放', async () => {
  stream
    .mockReturnValueOnce(reply(draw))
    .mockReturnValueOnce(reply({ steps: [] }));
  await start();
  const [node] = controller.player.getArtwork();
  stream.mockReturnValueOnce(
    reply({
      steps: [
        {
          action: 'update',
          target: node.id,
          changes: { backgroundColor: '#67c874' },
        },
        { action: 'move', target: 'old', dx: 25 },
      ],
    }),
  );
  await act(async () => {
    const pending = controller.followUp('把头涂绿');
    await vi.advanceTimersByTimeAsync(2500);
    await pending;
  });
  const turn = stream.mock.calls[2][0];
  expect(turn.model).toBe(stream.mock.calls[0][0].model);
  expect(turn.messages[0].content).toContain('只画圆形节点');
  expect(turn.messages.at(-1).content[0].text).toContain('把头涂绿');
  expect(controller.player.getArtwork()[0].backgroundColor).toBe('#67c874');
  expect(controller.state.total).toBe(2);
  expect(store().scene.getElementById('old')?.x).toBe(100);
});

it('编辑选区只把选中的旧图发给模型，撤销不删除原件', async () => {
  stream
    .mockReturnValueOnce(
      reply({
        summary: '改色',
        steps: [
          {
            action: 'update',
            target: 'old',
            changes: { backgroundColor: '#67c874' },
          },
          { action: 'move', target: 'unselected', dx: 50 },
          { action: 'delete', target: 'old' },
        ],
      }),
    )
    .mockReturnValueOnce(reply({ steps: [] }));
  await start(['old']);
  expect(controller.state.total).toBe(1);
  expect(JSON.stringify(stream.mock.calls[0][0].messages)).not.toContain(
    'unselected',
  );
  expect(controller.player.getArtwork().map((element) => element.id)).toEqual([
    'old',
  ]);
  expect(store().scene.getElementById('old')?.backgroundColor).toBe('#67c874');
  expect(store().scene.getElementById('unselected')?.x).toBe(100);
  await act(async () => controller.rollback());
  expect(store().scene.getElementById('old')?.backgroundColor).toBe(
    'transparent',
  );
  expect(store().getNonDeletedElements()).toHaveLength(2);
});

it('微调只读写本次作品，下一轮看到新坐标，越界动作不进回放', async () => {
  stream
    .mockReturnValueOnce(reply(draw))
    .mockImplementationOnce(() => {
      store().addElementQuiet({ ...old, id: 'peer' });
      const node = store().elements.find((el) => el.type === 'ellipse');
      if (!node) throw new Error('缺少新节点');
      return reply({
        summary: '删除旧图',
        steps: [
          { action: 'move', target: 'old', dx: 100 },
          { action: 'update', target: 'peer', changes: { x: 300 } },
          { action: 'delete', target: 'old' },
          { action: 'connect', from: node.id, to: 'old' },
          { action: 'move', target: node.id, dx: 10 },
        ],
      });
    })
    .mockReturnValueOnce(reply({ steps: [] }));
  await start();
  expect.soft(store().scene.getElementById('old')?.x).toBe(100);
  expect.soft(store().scene.getElementById('peer')?.x).toBe(100);
  expect.soft(controller.plan?.summary).toBe('示意图');
  expect.soft(controller.state.total).toBe(2);
  expect.soft(store().getNonDeletedElements()).toHaveLength(3);
  const shots = vi
    .mocked(snapshotCanvas)
    .mock.calls.map(([elements]) => elements.map((el) => el.x));
  expect.soft(shots).toEqual([[500], [510]]);
  expect(stream).toHaveBeenCalledTimes(3);
  const [initial, fix, review] = stream.mock.calls.map(([call]) => call);
  expect(fix.model).toBe(initial.model);
  expect(review.model).toBe(initial.model);
  expect(review.system).toBe(initial.system);
  expect(initial.system).not.toMatch(/不追求写实|少量可编辑|审批|按职责分层/);
  expect(fix.messages.map(({ role }) => role)).toEqual([
    'user',
    'assistant',
    'user',
  ]);
  expect(fix.messages[0].content).toContain('只画圆形节点');
  expect(fix.messages[1].content).toContain('示意图');
  expect(fix.messages[2].content).toContainEqual(
    expect.objectContaining({
      type: 'file',
      mediaType: 'image/png',
      data: 'data:image/png;base64,AA==',
    }),
  );
  expect(review.messages.map(({ role }) => role)).toEqual([
    'user',
    'assistant',
    'user',
    'assistant',
    'user',
  ]);
  expect(review.messages[3].content).toContain('"dx":10');
  expect(JSON.stringify(review.messages)).not.toMatch(
    /old|peer|空白区|删除旧图/,
  );
  expect(JSON.stringify(review.messages).match(/base64/g)).toHaveLength(1);
  expect(review.messages[4].content[0].text).toContain('"x":510');
  await act(async () => {
    controller.play();
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(
    store()
      .getNonDeletedElements()
      .map((el) => el.x),
  ).toEqual([100, 100, 510]);
  await act(async () => controller.rollback());
  expect(
    store()
      .getNonDeletedElements()
      .map((el) => el.id),
  ).toEqual(['old', 'peer']);
});

it('续画只新增时微调看得见上轮参照物，但不能改它', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  store().replaceAllElements([old, { ...old, id: 'unrelated' }]);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Harness)));
  stream.mockReturnValueOnce(reply(draw)).mockReturnValueOnce(
    reply({ steps: [{ action: 'move', target: old.id, dx: 20 }] }),
  );
  const result = await requestTurn(newThread('board'), '在矩形右边画圆', [old], new AbortController().signal, vi.fn());
  expect(result.ids).toEqual([]);
  await act(async () => controller.playTurn(result.plan, result.ids, result.session));
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(snapshotCanvas).toHaveBeenCalledTimes(2);
  expect(vi.mocked(snapshotCanvas).mock.calls[1][0].map(element => element.id)).toEqual([
    old.id, controller.player.getArtwork()[0].id,
  ]);
  expect(store().scene.getElementById(old.id)?.x).toBe(100);
  expect(controller.state.total).toBe(1);
});

it('微调请求期间手动编辑，旧建议不能覆盖新位置', async () => {
  stream.mockReturnValueOnce(reply(draw)).mockImplementationOnce(() => {
    const [node] = controller.player.getArtwork();
    store().updateElementQuiet(node.id, { x: 700 });
    return reply({ steps: [{ action: 'move', target: node.id, dx: 10 }] });
  });
  await start();
  expect(controller.player.getArtwork()[0].x).toBe(700);
  expect(controller.state.total).toBe(1);
});

it('模型提供的同名 ID 只是本次别名，不能复用旧图或附加外部绑定', async () => {
  const plan = normalizePlan(
    {
      steps: [
        { action: 'move', target: 'old', dx: 20 },
        { action: 'create', elements: [{ id: 'old', type: 'rectangle' }] },
        {
          action: 'update',
          target: 'old',
          changes: { x: 10, startBinding: { elementId: 'peer' } },
        },
        { action: 'delete', target: 'old' },
        { action: 'move', target: 'old', dx: 1 },
      ],
    },
    { idScope: 'test' },
  );
  expect(plan.steps.map((step) => step.action)).toEqual([
    'create',
    'update',
    'delete',
  ]);
  expect(plan.steps[1].target).toBe('ref-test-old');
  expect(plan.steps[1].changes).toEqual({ x: 10 });
});

it('微调全部越界时结束，不继续请求或覆盖标题', async () => {
  stream.mockReturnValueOnce(reply(draw)).mockReturnValueOnce(
    reply({
      summary: '清理',
      steps: [{ action: 'delete', target: 'old' }],
    }),
  );
  await start();
  expect(stream).toHaveBeenCalledTimes(2);
  expect(controller.plan?.summary).toBe('示意图');
  expect(controller.state.total).toBe(1);
  expect(controller.isCritiquing).toBe(false);
});

it('新绘制不带上一幅图的消息，空调整直接结束', async () => {
  stream
    .mockReturnValueOnce(reply(draw))
    .mockReturnValueOnce(reply({ steps: [] }));
  await start();
  expect(stream).toHaveBeenCalledTimes(2);
  expect(stream.mock.calls[1][0].messages).toHaveLength(3);
  stream
    .mockReturnValueOnce(reply(draw))
    .mockReturnValueOnce(reply({ steps: [] }));
  await act(async () => controller.start('第二幅图'));
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  const second = stream.mock.calls[3][0];
  expect(second.messages).toHaveLength(3);
  expect(second.messages[0].content).toContain('第二幅图');
  expect(JSON.stringify(second.messages)).not.toContain('只画圆形节点');
});
