// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { AIPlanPlayer } from '../src/canvas/components/ai/frame/player';
import { normalizePlan } from '../src/canvas/components/ai/frame/normalize';
import type { AIDrawPlan, PlaybackHost } from '../src/canvas/components/ai/frame/types';
import type { ExcalidrawElement } from '../src/canvas/types';

/**
 * Streaming playback: a plan arrives step by step while the player already draws.
 * The player must (a) not declare "completed" when it merely ran out of received steps,
 * (b) resume automatically when more steps are appended, and (c) finish exactly once
 * when the stream ends.
 */

const makeClock = () => {
  let time = 0;
  const queue = new Map<number, (t: number) => void>();
  let nextId = 1;
  return {
    now: () => time,
    raf: (cb: (t: number) => void) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    },
    caf: (id: number) => queue.delete(id),
    /** Advances the clock and runs every queued animation frame (one "tick"). */
    advance(ms: number) {
      time += ms;
      const pending = [...queue.values()];
      queue.clear();
      for (const cb of pending) cb(time);
    },
    /** Runs several ticks so multi-frame animations can progress. */
    run(ticks: number, ms = 16) {
      for (let i = 0; i < ticks; i++) this.advance(ms);
    },
  };
};

const makeHost = () => {
  const placed = new Map<string, ExcalidrawElement>();
  let seq = 0;
  const host: PlaybackHost = {
    addElement: (element) => {
      const el = { ...element, id: element.id ?? `el-${seq++}` };
      placed.set(el.id, el);
      return el;
    },
    updateElement: (id, updates) => {
      const cur = placed.get(id);
      if (cur) placed.set(id, { ...cur, ...updates });
    },
    deleteElement: (id) => {
      placed.delete(id);
    },
    getElement: (id) => placed.get(id),
  } as PlaybackHost;
  return { host, placed };
};

const step = (id: string) =>
  normalizePlan({ summary: 's', steps: [{ id, action: 'create', animate: false, elements: [{ type: 'rectangle', x: 10, y: 10, width: 50, height: 40 }] }] }).steps[0];

const planOf = (ids: string[]): AIDrawPlan => ({ summary: 's', steps: ids.map(step) });

describe('AIPlanPlayer streaming', () => {
  it('does not finish when it only ran out of streamed steps, and resumes when extended', () => {
    const clock = makeClock();
    const player = new AIPlanPlayer({ raf: clock.raf, caf: clock.caf, now: clock.now });
    const { host } = makeHost();
    player.setStreaming(true);
    player.load(planOf(['a']), host);
    player.play();
    clock.run(400);
    expect(player.getState().status).toBe('paused');
    expect(player.getState().awaitingMore).toBe(true);
    expect(player.getState().currentIndex).toBe(1);

    // the next step arrives
    player.extend(planOf(['a', 'b']));
    clock.run(400);
    expect(player.getState().currentIndex).toBe(2);

    // stream ends: the plan must complete
    player.extend(planOf(['a', 'b']));
    player.setStreaming(false);
    clock.run(400);
    expect(player.getState().status).toBe('completed');
  });

  it('finishes when the stream is already closed', async () => {
    const clock = makeClock();
    const player = new AIPlanPlayer({ raf: clock.raf, caf: clock.caf, now: clock.now });
    const { host } = makeHost();
    player.setStreaming(false);
    player.load(planOf(['a', 'b']), host);
    player.play();
    // non-animated steps advance on a short real timer, so let it run
    clock.run(400);
    await new Promise((r) => setTimeout(r, 600));
    clock.run(10);
    expect(player.getState().status).toBe('completed');
    expect(player.getExecutedCount()).toBe(2);
  });

  it('executes every streamed step exactly once', async () => {
    const clock = makeClock();
    const player = new AIPlanPlayer({ raf: clock.raf, caf: clock.caf, now: clock.now });
    const { host } = makeHost();
    player.setStreaming(true);
    player.load(planOf(['a']), host);
    player.play();
    clock.run(400);
    player.extend(planOf(['a', 'b']));
    clock.run(400);
    player.extend(planOf(['a', 'b', 'c']));
    clock.run(400);
    player.setStreaming(false);
    clock.run(400);
    await new Promise((r) => setTimeout(r, 600));
    clock.run(10);
    expect(player.getState().status).toBe('completed');
    expect(player.getExecutedCount()).toBe(3);
  });
});
