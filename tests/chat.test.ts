import { expect, it } from 'vitest';
import {
  chatPlan,
  placeNewDrawing,
  resolveScope,
} from '../src/canvas/components/ai/chat/scope';
import {
  conversation,
  newThread,
} from '../src/canvas/components/ai/chat/thread';
import type { NonDeletedExcalidrawElement } from '../src/canvas/types';

it('同坐标再次新增时整体避让，保留图形间距', () => {
  const item = {
    id: 'one',
    x: 0,
    y: 15,
    type: 'rectangle',
    width: 60,
    height: 30,
  } as NonDeletedExcalidrawElement;
  const { plan } = chatPlan(
    {
      steps: [
        { action: 'create', elements: [item, { ...item, id: 'two', y: 85 }] },
      ],
    },
    [],
  );
  placeNewDrawing(plan, [item]);
  const [first, second] = plan.steps[0].elements ?? [];
  expect(first.y).toBeGreaterThan(45);
  expect(Number(second.y) - Number(first.y)).toBe(70);
});

it('仅授权当前引用，过滤删除原图和越界修改，不把未改动的图形交给微调', () => {
  const { plan, ids } = chatPlan(
    {
      steps: [
        { action: 'move', target: 'one', dx: 5 },
        { action: 'delete', target: 'two' },
        { action: 'update', target: 'outside', changes: { width: 5 } },
      ],
    },
    ['one', 'two'],
  );
  expect(ids).toEqual(['one']);
  expect(plan.steps).toHaveLength(1);
  expect(() =>
    chatPlan({ steps: [{ action: 'delete', target: 'one' }] }, ['one']),
  ).toThrow('画板未修改');
  expect(() => chatPlan({ steps: [{ action: 'invalid' }] }, [])).toThrow(
    '未能识别',
  );
  expect(chatPlan({ steps: [], summary: '回答' }, []).plan.steps).toHaveLength(
    0,
  );
});

it('视口考虑缩放与平移，排除锁定、已删除和屏外对象，引用失效不降级整板', () => {
  const item = {
    id: 'one',
    x: 100,
    y: 0,
    type: 'rectangle',
    width: 10,
    height: 12,
    angle: 0,
  } as NonDeletedExcalidrawElement;
  const scene = [
    item,
    { ...item, id: 'two', locked: true },
    { ...item, id: 'three', x: 200 },
  ];
  const view = {
    width: 100,
    height: 100,
    scrollX: -150,
    scrollY: 0,
    zoom: { value: 2 },
  };
  expect(resolveScope('viewport', scene, [], view)).toEqual([item]);
  expect(resolveScope('new', scene, [], view)).toEqual([]);
  expect(resolveScope('board', scene, [], view)).toHaveLength(2);
  expect(() => resolveScope('last', scene, ['two'], view)).toThrow();
  expect(() =>
    resolveScope('selection', scene, ['one', 'absent'], view),
  ).toThrow();
});

it('会话独立于播放器，撤回、取消、异常轮次不进入下轮请求', () => {
  const thread = newThread('board');
  for (const status of ['stopped', 'undone', 'done', 'error'] as const) {
    thread.turns.push({ id: status, prompt: status, answer: '结果', status });
  }
  expect(conversation(thread)).toEqual([
    { role: 'user', content: 'done' },
    { role: 'assistant', content: '结果' },
  ]);
  expect(conversation(newThread('board'))).toEqual([]);
});
