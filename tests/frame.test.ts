/**
 * AI 逐帧绘图的纯逻辑测试（不依赖浏览器 / Canvas）。
 * 运行: node --experimental-strip-types tests/frame.test.ts
 */
import assert from 'node:assert/strict';
import type { ExcalidrawElement } from '../src/canvas/types.ts';
// 测试内保留一份与 src/canvas/Scene.ts 等价的实现（那里使用无扩展名导入，Node 无法直接加载）
class Scene {
  elements: ExcalidrawElement[] = [];
  getElements() {
    return this.elements;
  }
  getNonDeletedElements() {
    return this.elements.filter((el) => !el.isDeleted);
  }
  replaceAllElements(next: readonly ExcalidrawElement[]) {
    this.elements = next.filter((el) => !el.isDeleted);
  }
  addElement(element: ExcalidrawElement) {
    this.elements = [...this.elements, element];
  }
  updateElement(id: string, updates: Partial<ExcalidrawElement>) {
    this.elements = this.elements.map((el) => (el.id === id ? { ...el, ...updates } : el));
  }
  deleteElement(id: string) {
    this.elements = this.elements.map((el) => (el.id === id ? { ...el, isDeleted: true } : el));
  }
  getElementById(id: string) {
    return this.elements.find((el) => el.id === id);
  }
}

import { createElementFromAI } from '../src/canvas/components/ai/frame/elementFactory.ts';
import { extractJson } from '../src/canvas/components/ai/frame/aiService.ts';
import { normalizePlan } from '../src/canvas/components/ai/frame/normalize.ts';
import {
  generateDrawPlan,
  type GeneratePlanOptions,
} from '../src/canvas/components/ai/frame/aiService.ts';
import {
  describeAIError,
  getRememberedModel,
  isConnectionComplete,
  missingConnectionFields,
  resolveBaseURL,
  setConnection,
} from '../src/canvas/components/ai/config.ts';
import {
  LEGACY_DEFAULT_BG,
  resolveCanvasBackground,
} from '../src/ui/theme.ts';
import { AIPlanPlayer } from '../src/canvas/components/ai/frame/player.ts';
import type { PlaybackHost } from '../src/canvas/components/ai/frame/types.ts';

// ---------------------------------------------------------------- 微型测试框架
const tests: { name: string; fn: () => void | Promise<void> }[] = [];
const test = (name: string, fn: () => void | Promise<void>) => tests.push({ name, fn });

// ---------------------------------------------------------------- 测试用画布
class TestHost implements PlaybackHost {
  scene = new Scene();
  broadcasts: string[] = [];
  private index = new Map<string, ExcalidrawElement>();
  focused: (string | null)[] = [];

  addElement(element: ExcalidrawElement) {
    this.scene.addElement(element);
    this.index.set(element.id, element);
    this.broadcasts.push(`add:${element.id}`);
  }
  updateElement(id: string, updates: Partial<ExcalidrawElement>) {
    this.scene.updateElement(id, updates);
    const current = this.index.get(id);
    if (current) this.index.set(id, { ...current, ...updates });
    this.broadcasts.push(`update:${id}`);
  }
  deleteElement(id: string) {
    this.scene.deleteElement(id);
    const current = this.index.get(id);
    if (current) this.index.set(id, { ...current, isDeleted: true });
    this.broadcasts.push(`delete:${id}`);
  }
  getElement(id: string) {
    return this.index.get(id);
  }
  broadcast(op: { type: string; id?: string; element?: ExcalidrawElement }) {
    this.broadcasts.push(`sync-${op.type}:${op.id ?? op.element?.id}`);
  }
  setFocus(id: string | null) {
    this.focused.push(id);
  }
  /** 预置一个“用户原有”的元素 */
  seed(element: ExcalidrawElement) {
    this.scene.addElement(element);
    this.index.set(element.id, element);
  }
  /** 与 store 一致：删除是软删除（保留元素但 isDeleted=true） */
  live() {
    return this.scene.getElements().filter((el) => !el.isDeleted);
  }
}

/** 可手动推进的时钟 + 动画帧队列 */
const makeClock = () => {
  let time = 0;
  let nextId = 1;
  const queue = new Map<number, (t: number) => void>();
  return {
    now: () => time,
    raf: (cb: (t: number) => void) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    },
    caf: (id: number) => {
      queue.delete(id);
    },
    /** 推进时钟并执行所有待处理的动画帧 */
    step(ms: number) {
      time += ms;
      const pending = [...queue.values()];
      queue.clear();
      for (const cb of pending) cb(time);
    },
    flush() {
      return queue.size;
    },
  };
};

/** 让出事件循环，使步骤之间的 setTimeout 能执行 */
const tick = () => new Promise((r) => setTimeout(r, 15));

/**
 * 推进虚拟时钟 duration 毫秒。
 * 播放器里既用 rAF（动画帧）也用 setTimeout（步骤间隔），
 * 因此每推进一步都要让出事件循环一次。
 */
const run = async (clock: ReturnType<typeof makeClock>, duration = 3000, stepMs = 50) => {
  for (let elapsed = 0; elapsed < duration; elapsed += stepMs) {
    clock.step(stepMs);
    await tick();
  }
};

/** 当前测试的播放器：每个用例结束时销毁，模拟 React 卸载 */
let activePlayer: AIPlanPlayer | null = null;
const createPlayer = (clock: ReturnType<typeof makeClock>) => {
  activePlayer?.destroy();
  const player = new AIPlanPlayer({
    raf: clock.raf,
    caf: clock.caf,
    now: clock.now,
  });
  activePlayer = player;
  return player;
};

const rect = (extra: Record<string, unknown> = {}) => ({
  type: 'rectangle',
  x: 10,
  y: 20,
  width: 100,
  height: 60,
  strokeColor: '#ff0000',
  backgroundColor: '#ffffff',
  seed: 42,
  ...extra,
});

// ---------------------------------------------------------------- normalizePlan
test('normalizePlan: 保留步骤顺序并补全缺失的 id / 解说', () => {
  const plan = normalizePlan({
    summary: '画一个太阳',
    steps: [
      { action: 'create', elements: [{ element: { type: 'ellipse', x: 0, y: 0, width: 50, height: 50 } }] },
      { action: 'create', narration: '再加一笔光芒', elements: [rect()] },
    ],
  });
  assert.equal(plan.summary, '画一个太阳');
  assert.equal(plan.steps.length, 2);
  assert.ok(plan.steps[0].id);
  assert.ok(plan.steps[0].narration.length > 0, '缺省解说应自动生成');
  assert.equal(plan.steps[1].narration, '再加一笔光芒');
  assert.equal(plan.steps[0].elements?.[0].type, 'ellipse');
});

test('normalizePlan: 解析 ref 引用并在后续 update 中解析 target', () => {
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', elements: [{ ref: 'sun', element: { type: 'ellipse', width: 10, height: 10 } }] },
      { action: 'update', target: 'sun', changes: { strokeColor: '#ffcc00' }, narration: '上色' },
    ],
  });
  assert.equal(plan.steps[0].elements?.[0].id, 'ref-sun');
  assert.equal(plan.steps[1].target, 'ref-sun');
});

test('normalizePlan: 丢弃没有元素的 create 与没有目标的 update', () => {
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', elements: [] },
      { action: 'update', changes: { x: 1 } },
      { action: 'wait', narration: '让我想想' },
      { action: 'create', elements: [rect()] },
    ],
  });
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].action, 'wait');
  assert.equal(plan.steps[1].action, 'create');
});

test('normalizePlan: 没有有效步骤时抛错', () => {
  assert.throws(() => normalizePlan({ summary: 's', steps: [] }), /未返回任何绘制步骤/);
  assert.throws(() => normalizePlan(null), /不是对象/);
});

test('extractJson: 支持 Markdown 围栏和夹杂文本', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('好的，结果如下：{"a":2} 完成'), { a: 2 });
});

// ---------------------------------------------------------------- elementFactory
test('createElementFromAI: 补全默认样式并估算文字尺寸', () => {
  const el = createElementFromAI({ type: 'text', x: 5, y: 6, text: '你好世界', fontSize: 20 }, 'x1');
  assert.equal(el.type, 'text');
  assert.ok(el.width > 0 && el.height > 0, '文字应自动计算宽高');
  assert.equal(el.strokeColor, '#1e1e1e');
  assert.equal(el.backgroundColor, 'transparent');
  assert.equal(el.version, 1);
  assert.equal(el.id, 'x1');
});

test('createElementFromAI: 非 hex 颜色回退，freeDraw 根据点计算尺寸', () => {
  const el = createElementFromAI(
    {
      type: 'freeDraw',
      x: 0,
      y: 0,
      strokeColor: 'red',
      points: [[0, 0], [30, 10], [10, 40]],
    },
    'fd',
  );
  assert.equal(el.strokeColor, '#1e1e1e');
  assert.equal(el.width, 30);
  assert.equal(el.height, 40);
});

// ---------------------------------------------------------------- player
test('player: 按顺序执行步骤并最终完成', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', narration: '画矩形', elements: [rect({ id: 'r1' })] },
      { action: 'create', id: 's2', narration: '画文字', elements: [{ type: 'text', id: 't1', x: 0, y: 0, text: 'Hi' }] },
    ],
  });
  player.load(plan, host);
  player.play();

  // 第一帧：矩形已进入数据层但被标记隐藏（尚未落笔）
  const created = host.getElement('r1');
  assert.ok(created, '元素应立即进入 store 以便协同同步');
  assert.equal((created as { __aiHidden?: boolean }).__aiHidden, true);
  assert.equal(player.getState().narration, '画矩形');

  await run(clock);

  assert.equal(player.getState().status, 'completed', player.getState().error);
  assert.equal((created as { __aiHidden?: boolean }).__aiHidden, undefined, '完成后应可见');
  assert.equal(host.live().length, 2);
});

test('player: 暂停后不再推进；next 单步执行', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', narration: '画矩形', elements: [rect({ id: 'r1' })] },
      { action: 'create', id: 's2', narration: '画文字', elements: [{ type: 'text', id: 't1', text: 'Hi' }] },
    ],
  });
  player.load(plan, host);
  player.play();
  clock.step(20);
  player.pause();
  assert.equal(player.getState().status, 'paused');
  const pausedIndex = player.getState().currentIndex;
  const pausedProgress = player.getState().progress;

  await run(clock, 2000);
  assert.equal(player.getState().currentIndex, pausedIndex, '暂停时不应推进');
  assert.equal(player.getState().progress, pausedProgress, '暂停时进度不应变化');

  // 单步：立即完成当前帧
  player.next();
  await tick();
  assert.equal(player.getState().currentIndex, pausedIndex + 1, '下一步应完成当前帧');
  assert.equal(
    (host.getElement('r1') as { __aiHidden?: boolean }).__aiHidden,
    undefined,
    '完成的帧应可见',
  );

  // 静止状态下再次单步：执行下一帧
  player.next();
  await tick();
  assert.ok(host.getElement('t1'), '下一步应开始执行新的一帧');
  assert.equal(player.getState().status, 'playing');
});

test('player: cancel 回退未完成帧并保留已完成步骤', () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', elements: [rect({ id: 'r1' })] },
      { action: 'wait', id: 's2', narration: '接着画', wait: 5000 },
    ],
  });
  player.load(plan, host);
  player.play();
  // 完成第一步
  for (let i = 0; i < 30; i++) clock.step(100);
  assert.equal(player.getState().currentIndex, 1);
  assert.ok(host.getElement('r1'));

  // 第二步进行中取消
  player.cancel();
  assert.equal(player.getState().status, 'cancelled');
  assert.ok(host.getElement('r1'), '已完成的步骤应保留');
  assert.equal(player.getExecutedCount(), 1);
});

test('player: rollback 撤销所有已完成步骤（创建/修改/移动/删除）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const base = createElementFromAI(rect({ id: 'base', x: 500, y: 500 }), 'base');
  host.seed(base);

  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', animate: false, elements: [rect({ id: 'r1' })] },
      { action: 'update', id: 's2', animate: false, target: 'base', changes: { strokeColor: '#00ff00' } },
      { action: 'move', id: 's3', animate: false, target: 'base', dx: 50, dy: 0 },
      { action: 'delete', id: 's4', animate: false, target: 'r1' },
    ],
  });
  player.load(plan, host);
  player.play();
  player.setSpeed(4);
  await run(clock, 2000);
  assert.equal(player.getState().status, 'completed', '回滚测试需要先完整播放');
  assert.equal(player.getState().status, 'completed', String(player.getState().error));
  assert.equal(host.getElement('base')?.strokeColor, '#00ff00');
  assert.equal(host.getElement('base')?.x, 550);
  assert.equal(host.getElement('r1')?.isDeleted, true);

  // 回滚时的视觉收尾是异步的（下一帧才落地），这里让它跑完
  player.rollback();
  await run(clock, 200);

  assert.equal(host.getElement('base')?.strokeColor, base.strokeColor, '颜色应恢复');
  assert.equal(host.getElement('base')?.x, 500, '位置应恢复');
  assert.equal(host.live().length, 1, '回滚后只剩原始元素');
  assert.equal(host.live()[0].id, 'base');
  assert.equal(player.getExecutedCount(), 0);
});

test('player: 目标元素不存在时跳过而不是报错', () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'update', id: 's1', target: 'ghost', changes: { x: 1 } },
      { action: 'create', id: 's2', elements: [rect({ id: 'r1' })] },
    ],
  });
  player.load(plan, host);
  player.play();
  clock.step(10);
  assert.equal(player.getState().status, 'playing');
  assert.match(player.getState().narration, /已不存在.*已跳过/);
});

test('player: 每步都只有一个撤销记录；commit 后不能再回滚', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', elements: [rect({ id: 'r1' })] },
      { action: 'create', id: 's2', elements: [rect({ id: 'r2' })] },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock);
  assert.equal(player.getState().status, 'completed');
  assert.equal(player.getExecutedCount(), 2);

  player.commit();
  assert.equal(player.getExecutedCount(), 0);
  player.rollback();
  assert.equal(host.live().length, 2, 'commit 后画布内容应保留');
});

test('player: 播放每一步都广播给协作伙伴', () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [{ action: 'create', id: 's1', elements: [rect({ id: 'r1' })] }],
  });
  player.load(plan, host);
  player.play();
  clock.step(10);
  assert.ok(host.broadcasts.includes('sync-add:r1'));
});

test('player: 回退后可以整段重播，且不会把上一次的删除带到新元素上', async () => {
  const clock = makeClock();
  const host = new TestHost();
  host.seed({ ...rect({ id: 'base', x: 500, y: 500 }), angle: 0 } as ExcalidrawElement);
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', animate: false, elements: [rect({ id: 'r1' })] },
      { action: 'update', id: 's2', animate: false, target: 'base', changes: { strokeColor: '#00ff00' } },
      { action: 'delete', id: 's3', animate: false, target: 'r1' },
    ],
  });
  player.load(plan, host);
  player.play();
  player.setSpeed(4);
  await run(clock, 1500);
  assert.equal(player.getState().status, 'completed');
  assert.equal(host.getElement('r1')?.isDeleted, true);
  player.rollback();
  await run(clock, 200);
  assert.equal(host.live().length, 1);

  // 重新播放：会重新创建 r1（新元素），并再次按计划删除它，整段流程依然能正常完成
  host.broadcasts = [];
  player.play();
  await run(clock, 1500);
  assert.equal(player.getState().status, 'completed');
  assert.equal(host.getElement('base')?.strokeColor, '#00ff00', '修改帧应重新生效');
  // 回滚第二次播放后，画布回到只有 base 的状态
  player.rollback();
  await run(clock, 200);
  assert.equal(host.live().length, 1, '重播产生的元素也能被完整撤销');
  assert.equal(host.live()[0].id, 'base');
});

test('player: 播放中停止，未完成帧被回退且已完成的帧保留', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', animate: false, elements: [rect({ id: 'r1' })] },
      { action: 'create', id: 's2', elements: [rect({ id: 'r2', x: 200 })] },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 400);
  assert.equal(player.getState().currentIndex, 1, '第一帧应已完成并进入第二帧');

  player.cancel();
  assert.equal(player.getState().status, 'cancelled');
  // 第一帧的结果保留且可见
  const r1 = host.getElement('r1') as { __aiHidden?: boolean } | undefined;
  assert.ok(r1);
  assert.equal(r1.__aiHidden, undefined, '已完成的帧必须可见');
  // 未完成的第二帧被回退，不会留下半个隐藏元素
  const r2 = host.getElement('r2');
  if (r2) assert.equal(r2.isDeleted, true, '被回退的元素应不可见');
  assert.equal(
    host.live().filter((el) => (el as { __aiHidden?: boolean }).__aiHidden).length,
    0,
    '画布上不应残留隐藏元素',
  );
});

// ---------------------------------------------------------------- 模型接口配置
test('resolveBaseURL: OpenAI 兼容接口保留 /v1，并去掉用户误粘贴的完整路径', () => {
  assert.equal(resolveBaseURL('openai', 'https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1');
  assert.equal(resolveBaseURL('openai', 'https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
  assert.equal(
    resolveBaseURL('openai', 'https://api.openai.com/v1/chat/completions'),
    'https://api.openai.com/v1',
  );
  assert.equal(resolveBaseURL('openai', 'http://localhost:11434/v1'), 'http://localhost:11434/v1');
  assert.equal(resolveBaseURL('openai', '  https://openrouter.ai/api/v1  '), 'https://openrouter.ai/api/v1');
});

test('resolveBaseURL: Anthropic 协议去掉末尾 /v1（SDK 会自行拼接）', () => {
  assert.equal(resolveBaseURL('anthropic', 'https://api.anthropic.com/v1'), 'https://api.anthropic.com');
  assert.equal(resolveBaseURL('anthropic', 'https://api.anthropic.com/v1/'), 'https://api.anthropic.com');
  assert.equal(resolveBaseURL('anthropic', 'https://api.anthropic.com'), 'https://api.anthropic.com');
});

test('isConnectionComplete: 地址 / Key / 模型名缺一不可', () => {
  const ok = { protocol: 'openai' as const, baseURL: 'https://a/v1', apiKey: 'k', model: 'm' };
  assert.equal(isConnectionComplete(ok), true);
  assert.deepEqual(missingConnectionFields({ ...ok, apiKey: '' }), ['API Key']);
  assert.equal(isConnectionComplete({ ...ok, baseURL: '  ' }), false);
  assert.deepEqual(missingConnectionFields({ ...ok, baseURL: '', model: '' }), ['API 地址', '模型名']);
});

// ---------------------------------------------------------------- 错误提示
test('describeAIError: 把常见的上游错误翻译成人话', () => {
  const cases: [string, RegExp][] = [
    ['AI_APICallError: Unauthorized (401)', /Key 无效或没有权限/],
    ['Error: 403 Forbidden', /Key 无效或没有权限/],
    ['AI_APICallError: Model Not Found (404)', /接口地址或模型名不正确/],
    ['Error: 429 Too Many Requests: rate limit exceeded', /频繁或额度不足/],
    ['Error: 500 Internal Server Error', /上游服务暂时异常/],
    ['TypeError: Failed to fetch', /无法连接该地址/],
    ['Unknown error occurred', /调用失败：Unknown error occurred/],
  ];
  for (const [raw, pattern] of cases) {
    const message = describeAIError(new Error(raw));
    assert.match(message, pattern, `"${raw}" -> "${message}"`);
  }
});

test('describeAIError: 空错误也有兜底文案', () => {
  assert.match(describeAIError(null), /调用失败/);
  assert.match(describeAIError(undefined), /调用失败/);
});

test('player: seekTo 可以前后拖动进度条（逐帧回退与前进）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', animate: false, elements: [rect({ id: 'a' })] },
      { action: 'create', id: 's2', animate: false, elements: [rect({ id: 'b', x: 200 })] },
      { action: 'create', id: 's3', animate: false, elements: [rect({ id: 'c', x: 400 })] },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 2000);
  assert.equal(player.getState().status, 'completed');
  assert.equal(host.live().length, 3);

  // 逐帧回退
  player.seekTo(2);
  assert.equal(host.live().length, 2, '回退到第 2 帧应只剩 2 个元素');
  player.seekTo(1);
  assert.deepEqual(host.live().map((el) => el.id), ['a']);
  player.seekTo(0);
  assert.equal(host.live().length, 0, '回退到 0 应清空');

  // 再向前重做
  player.seekTo(1);
  assert.deepEqual(host.live().map((el) => el.id), ['a']);
  player.seekTo(3);
  assert.equal(host.live().length, 3, '前进到底应恢复全部');
  assert.equal(player.getState().currentIndex, 3);
});

test('player: seekTo 不会越过边界', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [{ action: 'create', id: 's1', animate: false, elements: [rect({ id: 'a' })] }],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 1000);
  player.seekTo(99);
  assert.equal(player.getState().currentIndex, 1);
  player.seekTo(-5);
  assert.equal(player.getState().currentIndex, 0);
  assert.equal(host.live().length, 0);
});

test('player: 播放完成后可以重播（回到第一帧重新画）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', animate: false, elements: [rect({ id: 'a' })] },
      { action: 'create', id: 's2', animate: false, elements: [rect({ id: 'b', x: 200 })] },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 1500);
  assert.equal(player.getState().status, 'completed');
  assert.equal(host.live().length, 2);

  // 完成后再次播放：应回到第一帧重新开始，而不是被忽略
  player.play();
  assert.equal(player.getState().status, 'playing', '完成后 play() 应触发重播');
  assert.equal(player.getState().currentIndex, 0, '重播应从第 0 帧开始');

  await run(clock, 1500);
  assert.equal(player.getState().status, 'completed', '重播应再次完成');
  assert.equal(host.live().length, 2, '重播后元素数量应恢复');
});

test('player: seekTo 会同步步骤指针与解说（列表必须跟着进度条走）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', narration: '第一步', animate: false, elements: [rect({ id: 'a' })] },
      { action: 'create', id: 's2', narration: '第二步', animate: false, elements: [rect({ id: 'b', x: 200 })] },
      { action: 'create', id: 's3', narration: '第三步', animate: false, elements: [rect({ id: 'c', x: 400 })] },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 2000);
  assert.equal(player.getState().status, 'completed');

  // 拖到第 2 帧：高亮应停在刚完成的第 2 步，解说同步，而不是整列失去高亮
  player.seekTo(2);
  let state = player.getState();
  assert.equal(state.currentIndex, 2);
  assert.equal(state.activeIndex, 1, '拖到第 2 帧应高亮第 2 行');
  assert.equal(state.narration, '第二步', '解说应跟随拖到的帧');
  assert.equal(state.status, 'paused', '拖动后应停住，不能显示为播放中');

  // 拖到第 0 帧：没有任何高亮行
  player.seekTo(0);
  state = player.getState();
  assert.equal(state.currentIndex, 0);
  assert.equal(state.activeIndex, -1);

  // 再拖回最后一帧
  player.seekTo(3);
  state = player.getState();
  assert.equal(state.currentIndex, 3);
  assert.equal(state.activeIndex, 2);
  assert.equal(state.narration, '第三步');
});

test('player: 播放中拖动进度条会停住，不会自己继续往前播', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', narration: '一', animate: false, elements: [rect({ id: 'a' })] },
      { action: 'create', id: 's2', narration: '二', animate: false, elements: [rect({ id: 'b', x: 200 })] },
      { action: 'create', id: 's3', narration: '三', animate: false, elements: [rect({ id: 'c', x: 400 })] },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 600);
  assert.equal(player.getState().status, 'playing');

  // 播放途中把进度条拖回第 0 帧：应停在暂停态，画面清空
  player.seekTo(0);
  assert.equal(player.getState().status, 'paused', '拖动后必须停住，不能继续播');
  assert.equal(player.getState().currentIndex, 0);
  assert.equal(host.live().length, 0);

  // 之后没有任何东西再偷偷推进
  await run(clock, 2000);
  assert.equal(player.getState().currentIndex, 0, '拖动后位置必须保持不动');
  assert.equal(host.live().length, 0, '画布不应自己长出新元素');
  assert.equal(player.getState().status, 'paused');
});

/** 构造一个可控的假 streamText：每次调用返回不同的一版计划，并记录 AI 看到的画布 */
const makeFakeStreamText = () => {
  const seen: number[] = [];
  const responses: unknown[] = [];
  const fn = (opts: { prompt?: string }) => {
    const text = String(opts.prompt ?? '');
    const empty = text.includes('当前画布为空');
    seen.push(empty ? 0 : (text.match(/- id="/g) || []).length);
    const round = seen.length;
    const out = JSON.stringify({
      summary: `第 ${round} 版`,
      steps: [
        {
          id: 's1',
          action: 'create',
          narration: `第 ${round} 版第一步`,
          animate: false,
          elements: [rect({ id: `r${round}`, x: 100 + (round - 1) * 60 })],
        },
      ],
    });
    responses.push(out);
    const parts = [{ type: 'text-delta', text: out }];
    return {
      fullStream: {
        [Symbol.asyncIterator]() {
          let i = 0;
          return {
            next: async () =>
              i < parts.length
                ? { value: parts[i++], done: false }
                : { value: undefined, done: true },
          };
        },
      },
      text: Promise.resolve(out),
    };
  };
  return { fn: fn as unknown as GeneratePlanOptions['generate'], seen };
};

test('单步：点「下一步」只走一步，然后停住', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', narration: '一', animate: false, elements: [rect({ id: 'a' })] },
      { action: 'create', id: 's2', narration: '二', animate: false, elements: [rect({ id: 'b', x: 200 })] },
      { action: 'create', id: 's3', narration: '三', animate: false, elements: [rect({ id: 'c', x: 400 })] },
    ],
  });
  player.load(plan, host);
  assert.equal(player.getState().status, 'idle');

  player.next();
  await run(clock, 800);
  assert.equal(player.getState().currentIndex, 1, '单步只应推进一帧');
  assert.equal(host.live().length, 1);
  assert.equal(player.getState().status, 'paused', '单步后必须停住，不能继续播');

  // 再走一步
  player.next();
  await run(clock, 800);
  assert.equal(player.getState().currentIndex, 2);
  assert.equal(player.getState().status, 'paused');

  // 不会自己跑完
  await run(clock, 2000);
  assert.equal(player.getState().currentIndex, 2, '不点下一步就不能自己往下走');
});

test('倍速：真的加快落笔动画，而不是只影响等待步骤', async () => {
  const makeAt = async (speed: number) => {
    const clock = makeClock();
    const host = new TestHost();
    const player = createPlayer(clock);
    const plan = normalizePlan({
      summary: 's',
      steps: [
        {
          action: 'create',
          id: 's1',
          narration: '画圆',
          elements: [{ type: 'ellipse', x: 0, y: 0, width: 200, height: 200 }],
        },
      ],
    });
    player.load(plan, host);
    player.setSpeed(speed);
    player.play();
    // 固定推进 300ms，看完成了多少
    await run(clock, 300, 25);
    return player.getState().progress;
  };

  const slow = await makeAt(0.5);
  const normal = await makeAt(1);
  const fast = await makeAt(3);

  assert.ok(slow < normal, `0.5x 应比 1x 慢（${slow} vs ${normal}）`);
  assert.ok(normal < fast, `3x 应比 1x 快（${normal} vs ${fast}）`);
});

test('重画：残留的上一版会被 AI 看到，所以重画前必须清干净', async () => {
  const { fn, seen } = makeFakeStreamText();

  // ① 不清理直接重画：AI 会看到上一版的元素（这正是要避免的）
  await generateDrawPlan({
    prompt: '画一个流程图',
    elements: [rect({ id: 'r1' }), rect({ id: 'r2' })],
    generate: fn,
  });

  // ② 重画前恢复到基线（本次 AI 开始画之前的画布），再重新规划
  await generateDrawPlan({
    prompt: '画一个流程图',
    elements: [],
    generate: fn,
  });

  assert.deepEqual(seen, [2, 0], '没有清理时 AI 看到 2 个残留元素；清理后应为空画布');
});

test('模型记忆：每个 API 分别记住自己选过的模型', () => {
  const store = new Map<string, string>();
  const original = globalThis.localStorage;
  // 测试环境提供最小 localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    },
    configurable: true,
    writable: true,
  });

  try {
    const A = { protocol: 'openai' as const, baseURL: 'https://api.deepseek.com/v1' };
    const B = { protocol: 'openai' as const, baseURL: 'https://openrouter.ai/api/v1' };

    setConnection({ ...A, apiKey: 'k1', model: 'deepseek-chat' });
    assert.equal(getRememberedModel(A), 'deepseek-chat');

    setConnection({ ...B, apiKey: 'k2', model: 'openai/gpt-4o-mini' });
    assert.equal(getRememberedModel(B), 'openai/gpt-4o-mini');
    assert.equal(
      getRememberedModel(A),
      'deepseek-chat',
      'B 的模型不应覆盖 A 的',
    );

    // 尾部斜杠视为同一 API
    assert.equal(
      getRememberedModel({ ...A, baseURL: 'https://api.deepseek.com/v1/' }),
      'deepseek-chat',
    );
    // 不同协议分别记忆
    assert.equal(getRememberedModel({ protocol: 'anthropic', baseURL: A.baseURL }), null);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', {
      value: original,
      configurable: true,
      writable: true,
    });
  }
});

test('画布背景：空值与旧版默认灰都回退到主题色（避免渲染成全黑）', () => {
  // 模拟浅色主题
  const g = globalThis as unknown as {
    document?: unknown;
  };
  const originalDoc = g.document;
  g.document = { documentElement: { dataset: { theme: 'light' } } };
  try {
    assert.equal(resolveCanvasBackground(''), '#fafafc', '空字符串应回退到主题色');
    assert.equal(resolveCanvasBackground(undefined), '#fafafc');
    assert.equal(resolveCanvasBackground('   '), '#fafafc', '纯空白同样回退');
    assert.equal(
      resolveCanvasBackground(LEGACY_DEFAULT_BG),
      '#fafafc',
      '旧版默认灰应视为未设置',
    );
    assert.equal(resolveCanvasBackground('#fff3bf'), '#fff3bf', '用户选的颜色要保留');

    g.document = { documentElement: { dataset: { theme: 'dark' } } };
    assert.equal(resolveCanvasBackground(''), '#141419', '深色主题下回退到深色底');
  } finally {
    g.document = originalDoc;
  }
});

test('player: 完成后续播不会清空画布（自检修补依赖这一点）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const first = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', animate: false, elements: [rect({ id: 'a' })] },
      { action: 'create', id: 's2', animate: false, elements: [rect({ id: 'b', x: 200 })] },
    ],
  });
  player.load(first, host);
  player.play();
  await run(clock, 1500);
  assert.equal(player.getState().status, 'completed');
  assert.equal(host.live().length, 2);

  // 模拟自检修补：追加步骤后用 continuePlaying 续播
  const fix = normalizePlan({
    summary: 's',
    steps: [{ action: 'create', id: 's3', animate: false, elements: [rect({ id: 'c', x: 400 })] }],
  });
  player.extend(fix);
  player.continuePlaying();

  // 关键：续播不能触发 restart()，画布上的 a、b 必须还在
  assert.equal(host.live().length >= 2, true, '续播开始时已有元素不能被清空');

  await run(clock, 1500);
  assert.equal(player.getState().status, 'completed');
  assert.equal(host.live().length, 3, '续播后应包含新步骤');
});

test('player: play() 在完成后仍是重播（区别于 continuePlaying）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [{ action: 'create', id: 's1', animate: false, elements: [rect({ id: 'a' })] }],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 800);
  assert.equal(player.getState().status, 'completed');

  // continuePlaying 在没有新步骤时不应回退
  player.continuePlaying();
  assert.equal(player.getState().status, 'completed', '没有新步骤时续播应立即结束');
  assert.equal(host.live().length, 1, '元素不能被清空');
});

test('player: 完成后 onArtworkComplete 被调用一次（用于自动自检/居中）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  let completions = 0;
  // TestHost 的方法在原型上，展开复制会丢失——直接挂到实例上
  (host as unknown as Record<string, unknown>).onArtworkComplete = () => {
    completions += 1;
  };
  const hostWithHook = host as never;
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 's1', animate: false, elements: [rect({ id: 'a' })] },
      { action: 'create', id: 's2', animate: false, elements: [rect({ id: 'b', x: 200 })] },
    ],
  });
  player.load(plan, hostWithHook);
  player.play();
  await run(clock, 1500);
  assert.equal(player.getState().status, 'completed');
  assert.equal(completions, 1, '完成时应恰好通知一次');
});


test('player: 不会删除画布上原有的元素（只做新增）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  // 画布上已有一个旧元素
  const existing = rect({ id: 'old', x: 500, y: 500 });
  host.addElement(existing);

  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      // 模型试图删除旧元素
      { action: 'delete', id: 'd1', animate: false, target: 'old' },
      // 模型试图移动旧元素
      { action: 'move', id: 'm1', animate: false, target: 'old', dx: 100, dy: 100 },
      // 正常新增
      { action: 'create', id: 'c1', animate: false, elements: [rect({ id: 'new' })] },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 2500);

  const live = host.live();
  assert.ok(
    live.some((el) => el.id === 'old'),
    '画布上原有的元素必须保留（模型不能自作主张删掉它）',
  );
  assert.ok(
    live.some((el) => el.id === 'new'),
    '新元素应该被画出来，不能被跳过逻辑卡住',
  );
});

test('player: 可以修改本次绘制的元素（会话内更新不受限制）', async () => {
  const clock = makeClock();
  const host = new TestHost();
  const player = createPlayer(clock);
  const plan = normalizePlan({
    summary: 's',
    steps: [
      { action: 'create', id: 'c1', animate: false, elements: [rect({ id: 'mine', x: 0, y: 0 })] },
      { action: 'update', id: 'u1', animate: false, target: 'mine', changes: { backgroundColor: '#ff0000' } },
    ],
  });
  player.load(plan, host);
  player.play();
  await run(clock, 2000);
  assert.equal(
    host.getElement('mine')?.backgroundColor,
    '#ff0000',
    '本次会话创建的元素应该可以更新',
  );
});

// ---------------------------------------------------------------- 运行
let failed = 0;
for (const { name, fn } of tests) {
  try {
    activePlayer?.destroy();
    activePlayer = null;
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => setTimeout(() => reject(new Error('测试超时')), 5000)),
    ]);
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name}`);
    console.error(err instanceof Error ? err.stack : err);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed > 0 ? 1 : 0);
