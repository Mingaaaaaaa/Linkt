import { expect, it, vi } from 'vitest';
import { normalizePlan } from '../src/canvas/components/ai/frame/normalize';
import { AIPlanPlayer } from '../src/canvas/components/ai/frame/player';
import {
  isFullyVisible,
  maybeCenter,
  visibleSceneBox,
} from '../src/canvas/components/ai/frame/viewport';
import { Scene } from '../src/canvas/Scene';

it('退款连线在节点移动后仍跟随两端，不把装饰箭头绑到节点', async () => {
  const scene = new Scene();
  const player = new AIPlanPlayer();
  const plan = normalizePlan({
    steps: [
      {
        action: 'create',
        animate: false,
        elements: [
          {
            type: 'rectangle',
            x: 305,
            y: 165,
            width: 170,
            height: 76,
            text: '已支付',
          },
          {
            type: 'arrow',
            x: 390,
            y: 245,
            width: 0,
            height: 155,
            points: [
              [0, 0],
              [0, 155],
            ],
          },
          {
            type: 'rectangle',
            x: 305,
            y: 405,
            width: 950,
            height: 76,
            text: '申请退款',
          },
          { type: 'arrow', x: 390, y: 245, width: 0, height: 60 },
        ],
      },
    ],
  });
  player.load(plan, {
    addElement: (element) => scene.addElement(element),
    updateElement: (id, patch) => scene.updateElement(id, patch),
    deleteElement: (id) => scene.deleteElement(id),
    getElement: (id) => scene.getElementById(id),
    getAllElements: () => scene.getElements(),
  });
  player.play();
  await vi.waitFor(() => expect(player.getState().status).toBe('completed'));
  const [paid, arrow, refund, decoration] = scene.getElements();
  expect(decoration.startBinding).toBeUndefined();
  expect(arrow.startBinding?.elementId).toBe(paid.id);
  expect(arrow.endBinding?.elementId).toBe(refund.id);
  expect(arrow.x).toBeCloseTo(390);
  scene.updateElement(paid.id, { y: 115 });
  expect(scene.getElementById(arrow.id)?.y).toBeCloseTo(191);
  player.destroy();
});

it('订单图完成后首尾都在画板内并给工具栏留出空间', () => {
  const viewport = { width: 1060, height: 760 };
  const content = { x1: 45, y1: 30, x2: 1255, y2: 1236 };
  const view = maybeCenter(
    content,
    { zoom: 1, scrollX: 0, scrollY: 0 },
    viewport,
    72,
  );
  expect(view).not.toBeNull();
  if (view)
    expect(
      isFullyVisible(content, visibleSceneBox(view, viewport), 70 / view.zoom),
    ).toBe(true);
});
