import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { ExcalidrawElement } from '../src/canvas/types';
import {
  artworkBounds,
  centerOnContent,
  isFullyVisible,
  maybeCenter,
  visibleSceneBox,
} from '../src/canvas/components/ai/frame/viewport';

const el = (x: number, y: number, w: number, h: number, deleted = false) =>
  ({
    id: `${x}-${y}`,
    type: 'rectangle',
    x,
    y,
    width: w,
    height: h,
    isDeleted: deleted,
  }) as ExcalidrawElement;

const VIEWPORT = { width: 1200, height: 800 };

describe('作品可见性判断与自动居中', () => {
  it('artworkBounds 计算所有元素的外接盒，忽略已删除元素', () => {
    const b = artworkBounds([el(100, 100, 50, 50), el(400, 300, 100, 100), el(9, 9, 9, 9, true)]);
    assert.deepEqual(b, { x1: 100, y1: 100, x2: 500, y2: 400 });
  });

  it('没有元素时返回 null', () => {
    assert.equal(artworkBounds([]), null);
    assert.equal(artworkBounds([el(0, 0, 10, 10, true)]), null);
  });

  it('visibleSceneBox 把视口换算成场景坐标', () => {
    const box = visibleSceneBox({ scrollX: 0, scrollY: 0, zoom: 1 }, VIEWPORT);
    assert.deepEqual(box, { x1: 0, y1: 0, x2: 1200, y2: 800 });
  });

  it('缩放后可见范围变小', () => {
    const box = visibleSceneBox({ scrollX: 0, scrollY: 0, zoom: 2 }, VIEWPORT);
    assert.deepEqual(box, { x1: 0, y1: 0, x2: 600, y2: 400 });
  });

  it('内容完全可见时不移动视图', () => {
    const view = { scrollX: 0, scrollY: 0, zoom: 1 };
    const content = { x1: 100, y1: 100, x2: 500, y2: 400 };
    assert.equal(maybeCenter(content, view, VIEWPORT), null);
  });

  it('内容在视口外时居中', () => {
    const view = { scrollX: 0, scrollY: 0, zoom: 1 };
    // 内容远在右下方，完全看不见
    const content = { x1: 3000, y1: 3000, x2: 3400, y2: 3300 };
    const next = maybeCenter(content, view, VIEWPORT);
    assert.ok(next, '应该返回新的视图状态');
    // 居中后内容中心应落在视口中心
    const visible = visibleSceneBox(next!, VIEWPORT);
    const cx = (content.x1 + content.x2) / 2;
    const cy = (content.y1 + content.y2) / 2;
    assert.ok(Math.abs((visible.x1 + visible.x2) / 2 - cx) < 1);
    assert.ok(Math.abs((visible.y1 + visible.y2) / 2 - cy) < 1);
  });

  it('内容部分超出边界时也居中', () => {
    const view = { scrollX: 0, scrollY: 0, zoom: 1 };
    // 左边在视口内，右边超出
    const content = { x1: 800, y1: 100, x2: 2000, y2: 300 };
    assert.ok(maybeCenter(content, view, VIEWPORT));
  });

  it('居中只平移不改变缩放', () => {
    const view = { scrollX: 50, scrollY: 60, zoom: 1.5 };
    const next = centerOnContent({ x1: 5000, y1: 5000, x2: 5400, y2: 5300 }, view, VIEWPORT);
    assert.equal(next.zoom, 1.5);
  });

  it('内容比视口大时仍居中到中心（而不是停在边缘）', () => {
    const view = { scrollX: 0, scrollY: 0, zoom: 1 };
    const content = { x1: 0, y1: 0, x2: 4000, y2: 3000 };
    const next = maybeCenter(content, view, VIEWPORT);
    assert.ok(next);
    const visible = visibleSceneBox(next!, VIEWPORT);
    assert.ok(Math.abs((visible.x1 + visible.x2) / 2 - 2000) < 1);
  });

  it('isFullyVisible 考虑边距', () => {
    const visible = { x1: 0, y1: 0, x2: 100, y2: 100 };
    assert.equal(isFullyVisible({ x1: 5, y1: 5, x2: 95, y2: 95 }, visible), true);
    assert.equal(isFullyVisible({ x1: 5, y1: 5, x2: 95, y2: 95 }, visible, 24), false);
  });

  it('没有内容时不做任何事', () => {
    assert.equal(maybeCenter(null, { scrollX: 0, scrollY: 0, zoom: 1 }, VIEWPORT), null);
  });
});
