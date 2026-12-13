import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'vitest';

/**
 * 工具快捷键可配置：读写、冲突检测、非法值回退。
 * 用一个内存版 localStorage 隔离，避免污染真实环境。
 */
const store = new Map<string, string>();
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

const {
  DEFAULT_TOOL_KEYS,
  findConflict,
  getToolKeys,
  resetToolKeys,
  saveToolKeys,
  toolForKey,
} = await import('../src/canvas/shortcuts');

describe('工具快捷键配置', () => {
  beforeEach(() => {
    store.clear();
  });

  it('没有存储时返回默认映射', () => {
    assert.deepEqual(getToolKeys(), DEFAULT_TOOL_KEYS);
  });

  it('保存后能读回', () => {
    saveToolKeys({ ...DEFAULT_TOOL_KEYS, rectangle: 'k' });
    assert.equal(getToolKeys().rectangle, 'k');
  });

  it('恢复默认后回到默认值', () => {
    saveToolKeys({ ...DEFAULT_TOOL_KEYS, rectangle: 'k' });
    resetToolKeys();
    assert.equal(getToolKeys().rectangle, 'r');
  });

  it('非法值（多字符、符号、类型错误）回退到默认', () => {
    store.set(
      'linkt_tool_shortcuts',
      JSON.stringify({ rectangle: 'Ctrl', ellipse: '@', line: 42 }),
    );
    const keys = getToolKeys();
    assert.equal(keys.rectangle, 'r');
    assert.equal(keys.ellipse, 'o');
    assert.equal(keys.line, 'l');
  });

  it('数据损坏时整体回退默认', () => {
    store.set('linkt_tool_shortcuts', 'not-json');
    assert.deepEqual(getToolKeys(), DEFAULT_TOOL_KEYS);
  });

  it('冲突检测：同一个键被其它工具占用时能查出', () => {
    const keys = { ...DEFAULT_TOOL_KEYS };
    // 'r' 已被矩形占用
    assert.equal(findConflict(keys, 'r', 'ellipse'), 'rectangle');
    // 排除自己则不算冲突
    assert.equal(findConflict(keys, 'r', 'rectangle'), null);
    // 没被占用的键
    assert.equal(findConflict(keys, 'z'), null);
  });

  it('由键名反查工具', () => {
    saveToolKeys(DEFAULT_TOOL_KEYS);
    assert.equal(toolForKey('v'), 'selection');
    assert.equal(toolForKey('R'), 'rectangle');
    assert.equal(toolForKey('z'), undefined);
  });

  it('改键后反查结果同步更新', () => {
    saveToolKeys({ ...DEFAULT_TOOL_KEYS, rectangle: 'k' });
    assert.equal(toolForKey('k'), 'rectangle');
    assert.equal(toolForKey('r'), undefined);
  });
});
