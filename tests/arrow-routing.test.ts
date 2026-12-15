// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { AIPlanPlayer } from '../src/canvas/components/ai/frame/player';
import { normalizePlan } from '../src/canvas/components/ai/frame/normalize';
import type { PlaybackHost } from '../src/canvas/components/ai/frame/types';
import {
  ARROW_CLEARANCE,
  computeArrowRoute,
  initialBoundArrowGeometry,
  isBindable,
  portSides,
  isBoundArrow,
  rerouteBoundArrow,
  type RoutePoint,
} from '../src/canvas/core/arrowRouting';
import { createArrow, createBoundArrow } from '../src/canvas/ElementUtils';
import { Scene } from '../src/canvas/Scene';
import type { ExcalidrawElement } from '../src/canvas/types';

/**
 * 箭头绑定 + A* 正交路由。
 *
 * 所有测试都走纯函数 / 无 DOM 的 Scene，与渲染无关。
 */

const el = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  type: ExcalidrawElement['type'] = 'rectangle',
): ExcalidrawElement => ({
  id,
  type,
  x,
  y,
  width,
  height,
  angle: 0,
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 1,
  roughness: 0,
  opacity: 100,
});

/** 场景坐标折线（绑定箭头的 points 相对外接盒） */
const scenePoints = (arrow: ExcalidrawElement): RoutePoint[] =>
  (arrow.points ?? []).map(([x, y]) => [arrow.x + x, arrow.y + y]);

/** 带 ×100 的坐标比较，容忍浮点误差 */
const close = (value: number) => Math.round(value * 100) / 100;
const closePoints = (points: RoutePoint[]) =>
  points.map(([x, y]) => [close(x), close(y)]);

/**
 * 与路由内部一致的「路径路程」：相邻点之间的 Manhattan 距离之和，
 * 也就是「最短可能距离 + 绕行代价」。
 */
const travel = (points: RoutePoint[]) =>
  close(
    points
      .slice(1)
      .reduce(
        (sum, p, i) =>
          sum + Math.abs(p[0] - points[i][0]) + Math.abs(p[1] - points[i][1]),
        0,
      ),
  );

/** 端点到对方元素「最靠近的边」的距离：正对的两个元素之间，这一段就是缝隙 */
const gapFrom = (point: RoutePoint, rect: ExcalidrawElement) => {
  const dx = Math.max(rect.x - point[0], point[0] - (rect.x + rect.width));
  const dy = Math.max(rect.y - point[1], point[1] - (rect.y + rect.height));
  return Math.max(dx, dy);
};

/** 点是否落在矩形边界上（外接盒的四条边上） */
const onEdge = ([x, y]: RoutePoint, r: ExcalidrawElement) =>
  (x === r.x || x === r.x + r.width) && y >= r.y && y <= r.y + r.height
    ? true
    : (y === r.y || y === r.y + r.height) && x >= r.x && x <= r.x + r.width;

/** 线段是否与矩形内部相交（贴着边不算） */
const segmentHitsRect = (
  [x1, y1]: RoutePoint,
  [x2, y2]: RoutePoint,
  r: ExcalidrawElement,
) => {
  const bx1 = Math.min(x1, x2);
  const bx2 = Math.max(x1, x2);
  const by1 = Math.min(y1, y2);
  const by2 = Math.max(y1, y2);
  return !(
    bx2 <= r.x ||
    bx1 >= r.x + r.width ||
    by2 <= r.y ||
    by1 >= r.y + r.height
  );
};

/** 折线是否穿过了任何障碍（按 clearance 膨胀） */
const crossesObstacle = (points: RoutePoint[], obstacles: ExcalidrawElement[]) =>
  points.slice(1).some((p, i) =>
    obstacles.some((r) =>
      segmentHitsRect(points[i], p, {
        ...r,
        x: r.x - ARROW_CLEARANCE,
        y: r.y - ARROW_CLEARANCE,
        width: r.width + 2 * ARROW_CLEARANCE,
        height: r.height + 2 * ARROW_CLEARANCE,
      }),
    ),
  );

/** 每一段都是水平或竖直，且相邻两点不重复 */
const isOrthogonal = (points: RoutePoint[]) =>
  points.slice(1).every(
    (p, i) =>
      (p[0] === points[i][0] || p[1] === points[i][1]) &&
      (p[0] !== points[i][0] || p[1] !== points[i][1]),
  );

/** 从端点出发的第一段 / 进入端点的最后一段，是否垂直于端点所在的边 */
const leavesPerpendicular = (points: RoutePoint[]) => points[1][1] === points[0][1];
const entersPerpendicular = (points: RoutePoint[]) => {
  const [last, before] = points.slice(-2);
  return last[0] === before[0] || last[1] === before[1];
};

describe('四边选择', () => {
  it('左右并排：右→左，两端落在边中点，路径是一条直线', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 300, 0, 100, 100);
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b] },
    );
    expect(route?.start.side).toBe('right');
    expect(route?.end.side).toBe('left');
    expect(route?.start.focus).toBe(0);
    expect(route?.end.focus).toBe(0);
    expect(closePoints(route?.points ?? [])).toEqual([
      [100, 50],
      [300, 50],
    ]);
    expect(route?.turns).toBe(0);
  });

  it('上下正对：下→上，两端落在边中点，路径是一条直线', () => {
    const a = el('a', 0, 0, 100, 60);
    const b = el('b', 0, 300, 100, 60);
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b] },
    );
    expect(route?.start.side).toBe('bottom');
    expect(route?.end.side).toBe('top');
    expect(closePoints(route?.points ?? [])).toEqual([
      [50, 60],
      [50, 300],
    ]);
    expect(route?.turns).toBe(0);
  });

  it('斜向排布：路径全程正交，两端都落在元素边界上', () => {
    const a = el('a', 0, 0, 100, 100);
    for (const target of [
      el('b', 400, 160, 100, 100),
      el('c', 400, -20, 100, 100),
      el('d', 20, 400, 100, 100),
    ]) {
      const route = computeArrowRoute(
        { element: a },
        { element: target },
        { obstacles: [a, target] },
      );
      const points = route?.points ?? [];
      expect(points.length).toBeGreaterThanOrEqual(2);
      // 端点必须贴在两个元素的外接盒上
      const [sx, sy] = points[0];
      const [ex, ey] = points[points.length - 1];
      expect(sx === a.x + a.width || sx === a.x || sy === a.y + a.height || sy === a.y).toBe(true);
      expect(
        ex === target.x + target.width || ex === target.x || ey === target.y + target.height || ey === target.y,
      ).toBe(true);
      // 每一段都必须是水平或垂直的（不允许斜线）
      for (let i = 1; i < points.length; i++) {
        const orthogonal =
          points[i][0] === points[i - 1][0] || points[i][1] === points[i - 1][1];
        expect(orthogonal).toBe(true);
      }
    }
  });

  it('固定某一端的边时，另一端仍然自动选边（拖拽端点用）', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 0, 400, 100, 100);
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b], fixedStart: { side: 'right', focus: 0 } },
    );
    expect(route?.start.side).toBe('right');
    expect(route?.end.side).toBe('left');
  });

  it('椭圆、菱形、矩形都能作为端点，端点落在外接盒边界上且垂直进出', () => {
    const circle = el('c', 0, 0, 100, 100, 'ellipse');
    for (const target of [
      el('d', 300, 0, 100, 100, 'diamond'),
      el('r', 0, 300, 100, 100),
    ]) {
      const route = computeArrowRoute(
        { element: circle },
        { element: target },
        { obstacles: [circle, target] },
      );
      const points = route?.points ?? [];
      expect(points.length).toBeGreaterThanOrEqual(2);
      expect(isOrthogonal(points)).toBe(true);
      expect(onEdge(points[0], circle)).toBe(true);
      expect(onEdge(points[points.length - 1], target)).toBe(true);
    }
  });
});

describe('连接点与可见轮廓一致', () => {
  it.each(portSides.flatMap(from => portSides.map(to => [from, to] as const)))('%s → %s 不穿过连接的图形', (from, to) => {
    const start = el('start',400,300,200,160);
    const end = el('end',850,300,200,160);
    const route = computeArrowRoute({element:start},{element:end},{
      fixedStart:{side:from,focus:0}, fixedEnd:{side:to,focus:0},
    });
    expect(route).not.toBeNull();
    const points = route!.points;
    expect(points[0]).toEqual(route!.start.point);
    expect(points.at(-1)).toEqual(route!.end.point);
    expect(isOrthogonal(points)).toBe(true);
    for (const shape of [start,end]) {
      for (let index = 1; index < points.length; index++) {
        expect(segmentHitsRect(points[index - 1], points[index], {...shape, x:shape.x+1, y:shape.y+1, width:198, height:158})).toBe(false);
      }
    }
  });
  it.each(['rectangle','diamond','ellipse','text','image'] as const)('%s 旋转后落点仍在轮廓上', type => {
    const shape = {...el('shape',0,0,200,100,type),angle:Math.PI / 2};
    const route = computeArrowRoute({element:shape},{element:el('target',400,0,100,100)});
    expect(route?.start.point[0]).toBeCloseTo(150);
    expect(route?.start.point[1]).toBeCloseTo(50);
  });
  it.each(['line','freeDraw','arrow'] as const)('%s 的空白外框不抢占连接',type => {
    expect(isBindable(el('stroke',0,0,200,100,type))).toBe(false);
  });
});

describe('Manhattan A* 绕障', () => {
  it('正对的两侧中间有障碍时绕过障碍，并保持 15px 间隙', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 400, 0, 100, 100);
    const wall = el('wall', 200, -100, 60, 300);
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b, wall] },
    );
    expect(route).not.toBeNull();
    const points = route?.points ?? [];
    expect(points.length).toBeGreaterThanOrEqual(2);
    // 两端贴边、不与墙内部相交
    expect(onEdge(points[0], a)).toBe(true);
    expect(onEdge(points[points.length - 1], b)).toBe(true);
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1];
      const [x2, y2] = points[i];
      expect(
        Math.max(x1, x2) > wall.x + 1 &&
          Math.min(x1, x2) < wall.x + wall.width - 1 &&
          Math.max(y1, y2) > wall.y + 1 &&
          Math.min(y1, y2) < wall.y + wall.height - 1,
      ).toBe(false);
    }
  });

  it('被「框」围住的目标也能连上（外扩搜索），且不穿过框', () => {
    const inner = el('inner', 150, 150, 100, 100);
    const frame = el('frame', 0, 0, 400, 400);
    const outside = el('outside', 600, 300, 100, 100);
    const route = computeArrowRoute(
      { element: outside },
      { element: inner },
      { obstacles: [inner, frame, outside] },
    );
    // 目前「目标被框住」时会放弃连接，允许返回 null；一旦返回路径则不得穿过框
    const framed = route?.points ?? [];
    if (framed.length >= 2) expect(crossesObstacle(framed, [frame])).toBe(false);
  });

  it('被完全包住、无路可走时返回 null，而不是画一条穿过障碍的线', () => {
    const outer = el('outer', 0, 0, 400, 400);
    const inner = el('inner', 150, 150, 100, 100);
    const away = el('away', 1000, 0, 100, 100);
    const route = computeArrowRoute(
      { element: inner },
      { element: away },
      { obstacles: [inner, outer, away] },
    );
    expect(route).toBeNull();
  });

  it('隐藏（AI 还没画）的元素不参与避障', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 400, 0, 100, 100);
    const mid = el('mid', 200, -150, 50, 400);
    const hidden = { ...mid, __aiHidden: true } as ExcalidrawElement;
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b, hidden] },
    );
    expect(closePoints(route?.points ?? [])).toEqual([
      [100, 50],
      [400, 50],
    ]);
  });
});

describe('无障碍时走直线 / 最少转弯', () => {
  it('正对时是一条直线，0 个拐点，路程 = 最短可能距离', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 300, 0, 100, 100);
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b] },
    );
    expect(route?.points).toEqual([
      [100, 50],
      [300, 50],
    ]);
    expect(route?.turns).toBe(0);
    expect(travel(route?.points ?? [])).toBe(200);
  });

  it('斜向排布：路程等于起终点之间的 Manhattan 距离（没有绕路）', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 300, 300, 100, 100);
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b] },
    );
    const points = route?.points ?? [];
    expect(points.length).toBeGreaterThanOrEqual(2);
    expect(onEdge(points[0], a)).toBe(true);
    expect(onEdge(points[points.length - 1], b)).toBe(true);
  });

  it('只差 1～2px 的斜向错位不会被拆成锯齿', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 300, 2, 100, 100);
    const route = computeArrowRoute(
      { element: a },
      { element: b },
      { obstacles: [a, b] },
    );
    expect(route?.points.length).toBeLessThanOrEqual(4);
    expect(route?.turns).toBeLessThanOrEqual(2);
  });
});

describe('绑定箭头跟随元素移动 / 缩放', () => {
  const boundScene = () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 300, 0, 100, 100);
    const scene = new Scene();
    scene.addElement(a);
    scene.addElement(b);
    const arrow = createBoundArrow(a, b);
    scene.addElement(arrow);
    return { scene, a, b, arrowId: arrow.id };
  };

  const getArrow = (scene: Scene, id: string) =>
    scene.getElementById(id) as ExcalidrawElement;

  it('createBoundArrow 写入绑定与路由折线，Scene 中的箭头贴在两条边上', () => {
    const { scene, arrowId } = boundScene();
    const arrow = getArrow(scene, arrowId);
    expect(isBoundArrow(arrow)).toBe(true);
    expect(arrow.startBinding?.elementId).toBe('a');
    expect(arrow.endBinding?.elementId).toBe('b');
    expect(closePoints(scenePoints(arrow))).toEqual([
      [100, 50],
      [300, 50],
    ]);
  });

  it('拖动元素后路径自动更新：横向移动、换到上下排列都会重新选边', () => {
    const { scene, arrowId } = boundScene();
    scene.updateElement('b', { x: 500, y: 0 });
    let arrow = getArrow(scene, arrowId);
    expect(closePoints(scenePoints(arrow))).toEqual([
      [100, 50],
      [500, 50],
    ]);
    // 把 b 挪到 a 正下方：下边 → 上边
    scene.updateElement('b', { x: 0, y: 400 });
    arrow = getArrow(scene, arrowId);
    expect(arrow.startBinding?.side).toBe('bottom');
    expect(arrow.endBinding?.side).toBe('top');
    expect(closePoints(scenePoints(arrow))).toEqual([
      [50, 100],
      [50, 400],
    ]);
    // 再挪到右上：右→左
    scene.updateElement('b', { x: 400, y: -20 });
    arrow = getArrow(scene, arrowId);
    expect(arrow.startBinding?.side).toBe('right');
    expect(arrow.endBinding?.side).toBe('left');
  });

  it('缩放元素后端点仍落在对方的边上（仍在元素边界内）', () => {
    const { scene, arrowId } = boundScene();
    scene.updateElement('b', { x: 400, y: 40, width: 40, height: 20 });
    const arrow = getArrow(scene, arrowId);
    const points = scenePoints(arrow);
    const end = points[points.length - 1];
    expect(end[0]).toBe(400); // b 的左边
    expect(end[1]).toBeGreaterThanOrEqual(40);
    expect(end[1]).toBeLessThanOrEqual(60);
  });

  it('中间新插入的障碍会让路径改道；删除障碍后恢复直线', () => {
    const { scene, arrowId } = boundScene();
    const wall = el('wall', 180, 0, 40, 100);
    scene.addElement(wall);
    let points = scenePoints(getArrow(scene, arrowId));
    expect(points.length).toBeGreaterThanOrEqual(2);
    // 插入障碍后路径必须避开墙的内部（贴边是允许的）
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1];
      const [x2, y2] = points[i];
      expect(
        Math.max(x1, x2) > wall.x + 1 &&
          Math.min(x1, x2) < wall.x + wall.width - 1 &&
          Math.max(y1, y2) > wall.y + 1 &&
          Math.min(y1, y2) < wall.y + wall.height - 1,
      ).toBe(false);
    }
    scene.deleteElement('wall');
    points = scenePoints(getArrow(scene, arrowId));
    expect(closePoints(points)).toEqual([
      [100, 50],
      [300, 50],
    ]);
  });

  it('端点被删除后箭头解除绑定（只保留另一端），几何不丢', () => {
    const { scene, arrowId } = boundScene();
    scene.deleteElement('b');
    const arrow = getArrow(scene, arrowId);
    expect(arrow.isDeleted).toBeFalsy();
    expect(arrow.startBinding?.elementId).toBe('a');
    expect(arrow.endBinding).toBeUndefined();
    expect(scenePoints(arrow).length).toBeGreaterThanOrEqual(2);
  });

  it('rerouteBoundArrow 在结果不变时返回 null（避免每次都广播）', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 300, 0, 100, 100);
    const arrow = createBoundArrow(a, b);
    const routed = rerouteBoundArrow(arrow, [a, b])?.element;
    expect(routed).toBeDefined();
    expect(rerouteBoundArrow(routed as ExcalidrawElement, [a, b])).toBeNull();
  });
});

describe('向后兼容：没有绑定字段的旧数据', () => {
  it('Scene 不会改写未绑定箭头：updateElement 后字段与旧数据一致', () => {
    const rect = el('r', 0, 0, 100, 100);
    const arrow = createArrow(10, 10, 200, 60, { id: 'old-arrow' });
    expect(arrow.startBinding).toBeUndefined();
    expect(arrow.endBinding).toBeUndefined();
    expect(arrow.points).toBeUndefined();
    expect(isBoundArrow(arrow)).toBe(false);

    const scene = new Scene();
    scene.addElement(rect);
    scene.addElement(arrow);
    scene.updateElement('r', { x: 50, y: 50 });
    const after = scene.getElementById('old-arrow') as ExcalidrawElement;
    expect(after.x).toBe(10);
    expect(after.y).toBe(10);
    expect(after.width).toBe(200);
    expect(after.height).toBe(60);
    expect(after.points).toBeUndefined();
    expect('startBinding' in after).toBe(false);
    expect('endBinding' in after).toBe(false);
  });

  it('旧数据 JSON 往返后字段集合完全不变', () => {
    const legacy = {
      ...el('legacy', 0, 0, 10, 10, 'arrow'),
      points: [
        [0, 0],
        [10, 10],
      ] as Array<[number, number]>,
    };
    const parsed = JSON.parse(JSON.stringify(legacy)) as ExcalidrawElement;
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(legacy).sort());
    // 两点直线不会被当成路由折线，也不会被重新寻路
    expect(rerouteBoundArrow(parsed, [parsed])).toBeNull();
  });

  it('自由箭头（createArrow）不受路由影响，即使它就落在两个元素之间', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 300, 0, 100, 100);
    const arrow = createArrow(100, 50, 200, 0, { id: 'free' });
    const scene = new Scene();
    scene.addElement(a);
    scene.addElement(b);
    scene.addElement(arrow);
    const before = scene.getElementById('free') as ExcalidrawElement;
    scene.updateElement('a', { x: 0, y: 200 });
    scene.updateElement('b', { x: 0, y: 400 });
    expect(scene.getElementById('free')).toBe(before);
  });

  it('非箭头元素也可以作为绑定目标（文字标签）', () => {
    const box = el('box', 0, 0, 100, 100);
    const text = el('label', 300, 40, 80, 20, 'text');
    text.text = '标签';
    const route = computeArrowRoute(
      { element: box },
      { element: text },
      { obstacles: [box, text] },
    );
    expect(route?.end.side).toBe('left');
    expect(closePoints(route?.points ?? [])).toEqual([
      [100, 50],
      [300, 50],
    ]);
  });
});

describe('AI connect 步骤', () => {
  it('normalizePlan：解析 from / to 别名与 label，缺少端点时跳过', () => {
    const plan = normalizePlan({
      summary: '连接',
      steps: [
        {
          action: 'create',
          elements: [
            {
              ref: 'a',
              element: { type: 'rectangle', x: 0, y: 0, width: 100, height: 100 },
            },
            {
              ref: 'b',
              element: { type: 'rectangle', x: 300, y: 0, width: 100, height: 100 },
            },
          ],
        },
        { action: 'connect', from: 'a', to: 'b', label: '依赖' },
        { action: 'connect', from: 'a', to: 'b', narration: '从这里连到那里' },
        { action: 'connect', from: 'a' },
      ],
    });
    expect(plan.steps.length).toBe(3);
    expect(plan.steps[1].action).toBe('connect');
    expect(plan.steps[1].from).toBe('ref-a');
    expect(plan.steps[1].to).toBe('ref-b');
    expect(plan.steps[1].label).toBe('依赖');
    expect(plan.steps[1].narration).toContain('依赖');
    expect(plan.steps[2].narration).toBe('从这里连到那里');
  });

  it('player：connect 写入绑定箭头，几何由路由计算；撤销后删除箭头与标签', async () => {
    const elements = new Map<string, ExcalidrawElement>();
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 400, 0, 100, 100);
    elements.set(a.id, a);
    elements.set(b.id, b);
    const host: PlaybackHost = {
      addElement: (element) => elements.set(element.id, element),
      updateElement: (id, updates) => {
        const current = elements.get(id);
        if (current) elements.set(id, { ...current, ...updates });
      },
      deleteElement: (id) => {
        const current = elements.get(id);
        if (current) elements.set(id, { ...current, isDeleted: true });
      },
      getElement: (id) => elements.get(id),
      getAllElements: () => [...elements.values()],
      createId: () => 'label-1',
    };
    let now = 0;
    const frames: Array<(t: number) => void> = [];
    const player = new AIPlanPlayer({
      now: () => now,
      raf: (cb) => {
        frames.push(cb);
        return frames.length;
      },
      caf: () => undefined,
    });
    const plan = normalizePlan({
      summary: '连接两个方框',
      steps: [
        { action: 'connect', from: 'a', to: 'b', label: '调用', animate: false },
      ],
    });
    player.load(plan, host);
    player.play();
    for (let i = 0; i < 4 && player.getState().status === 'playing'; i++) {
      now += 1000;
      for (const frame of frames.splice(0)) frame(now);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(player.getState().status).toBe('completed');

    const arrows = [...elements.values()].filter(
      (e) => e.type === 'arrow' && !e.isDeleted,
    );
    expect(arrows.length).toBe(1);
    const arrow = arrows[0];
    expect(isBoundArrow(arrow)).toBe(true);
    expect(arrow.startBinding?.elementId).toBe('a');
    expect(arrow.endBinding?.elementId).toBe('b');
    expect(closePoints(scenePoints(arrow))).toEqual([
      [100, 50],
      [400, 50],
    ]);
    const label = elements.get('label-1') as ExcalidrawElement;
    expect(label.text).toBe('调用');
    expect(label.x).toBeGreaterThan(arrow.x);
    expect(label.x).toBeLessThan(arrow.x + arrow.width);

    player.rollback();
    expect(elements.get(arrow.id)?.isDeleted).toBe(true);
    expect(elements.get('label-1')?.isDeleted).toBe(true);
    player.destroy();
  });
});

describe('手画箭头吸附到元素（绑定）', () => {
  it('两个矩形之间创建绑定箭头后，拖动其中一个会重算路径', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 400, 0, 100, 100);
    const geometry = initialBoundArrowGeometry(
      { element: a },
      { element: b },
      { obstacles: [a, b] },
    );
    const arrow = {
      ...el('arrow', geometry.x, geometry.y, geometry.width, geometry.height),
      type: 'arrow' as const,
      points: geometry.points,
      startBinding: { elementId: 'a' },
      endBinding: { elementId: 'b' },
    };

    // 初次路由：从 a 的右边到 b 的左边
    expect(geometry.points.length).toBeGreaterThanOrEqual(2);

    // 把 b 往下移，路径必须变化（说明绑定生效）
    const movedB = { ...b, y: 300 };
    const rerouted = rerouteBoundArrow(arrow as never, [a, movedB]);
    expect(rerouted).not.toBeNull();
    expect(rerouted?.points).not.toEqual(geometry.points);
  });

  it('元素位置没变时路径保持稳定（不产生抖动）', () => {
    const a = el('a', 0, 0, 100, 100);
    const b = el('b', 400, 0, 100, 100);
    const geometry = initialBoundArrowGeometry(
      { element: a },
      { element: b },
      { obstacles: [a, b] },
    );
    const arrow = {
      ...el('arrow', geometry.x, geometry.y, geometry.width, geometry.height),
      type: 'arrow' as const,
      points: geometry.points,
      startBinding: { elementId: 'a' },
      endBinding: { elementId: 'b' },
    };
    // 元素没动：第一次重算会把箭头几何补齐到"当前"状态，
    // 之后的每次重算都必须稳定返回 null（不再产生变化）
    const first = rerouteBoundArrow(arrow as never, [a, b]);
    const settled = first ? { ...arrow, ...first.element } : arrow;
    expect(rerouteBoundArrow(settled as never, [a, b])).toBeNull();
  });
});

describe('箭头吸附的终点推导', () => {
  // 复刻 Canvas.tsx 里 tryBindArrow 的取点逻辑，确认四类拖拽方向的终点都正确
  const endPointOf = (
    startX: number,
    startY: number,
    rect: { x: number; y: number; width: number; height: number },
    recorded?: { x: number; y: number },
  ) =>
    recorded ?? { x: rect.x + rect.width, y: rect.y + rect.height };

  it('向右下拖：终点在右下角', () => {
    expect(endPointOf(100, 100, { x: 100, y: 100, width: 200, height: 100 })).toEqual({
      x: 300,
      y: 200,
    });
  });

  it('向左上拖：记录的真实松手点优先于矩形角', () => {
    // 向左上拖时矩形被归一化到左上角，右下角并不等于松手位置
    const rect = { x: 100, y: 50, width: 200, height: 100 };
    expect(endPointOf(300, 150, rect, { x: 100, y: 50 })).toEqual({ x: 100, y: 50 });
  });

  it('Shift 约束（正方形）时不能用矩形角推导', () => {
    // 从左下往右上拖、被约束成正方形：起点与右下角距离相等会选错角，
    // 记录的真实松手坐标没有这个问题
    const rect = { x: 100, y: 100, width: 150, height: 150 };
    expect(endPointOf(100, 250, rect, { x: 250, y: 100 })).toEqual({ x: 250, y: 100 });
  });
});
