import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { normalizeCritic } from '../src/canvas/components/ai/frame/critic';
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

describe('视觉自检结果归一化', () => {
  it('正常结果原样保留', () => {
    const r = normalizeCritic({
      acceptable: false,
      summary: '鸟嘴过大',
      issues: [{ problem: '嘴比身子大', fix: '把嘴缩短一半', severity: 'blocker' }],
    });
    assert.equal(r.acceptable, false);
    assert.equal(r.issues.length, 1);
    assert.equal(r.issues[0].severity, 'blocker');
    assert.equal(r.summary, '鸟嘴过大');
  });

  it('没有问题时视为可接受', () => {
    const r = normalizeCritic({ acceptable: true, issues: [] });
    assert.equal(r.acceptable, true);
    assert.deepEqual(r.issues, []);
  });

  it('缺字段 / 类型错误时安全降级', () => {
    const r = normalizeCritic({ issues: [{ problem: '重复' }, null, {}] });
    assert.equal(r.issues.length, 1, '只有带 problem 的条目保留');
    assert.equal(r.issues[0].severity, 'minor', '未知严重度按 minor 处理');
    assert.equal(r.issues[0].fix, '');
  });

  it('问题数量被限制在 5 条以内', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      problem: `问题 ${i}`,
      fix: 'x',
      severity: 'minor',
    }));
    assert.equal(normalizeCritic({ issues: many }).issues.length, 5);
  });

  it('完全畸形的输入不抛错', () => {
    assert.doesNotThrow(() => normalizeCritic(null));
    assert.doesNotThrow(() => normalizeCritic('not-json'));
    assert.doesNotThrow(() => normalizeCritic({ issues: 'oops' }));
  });
});
