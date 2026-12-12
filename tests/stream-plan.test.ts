// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createPlanStreamParser } from '../src/canvas/components/ai/frame/streamPlan';

/**
 * The streamed plan parser must behave exactly like JSON.parse on the complete payload,
 * no matter how the network splits the bytes — including splits inside escape
 * sequences, nested objects and the steps array.
 */

const stepArb = fc.record({
  id: fc.stringMatching(/^[a-z0-9-]{1,8}$/),
  action: fc.constantFrom('create', 'update', 'move', 'delete', 'wait'),
  elements: fc.array(
    fc.record({
      type: fc.constantFrom('rectangle', 'ellipse', 'text'),
      x: fc.integer({ min: -500, max: 500 }),
      y: fc.integer({ min: -500, max: 500 }),
      text: fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
    }),
    { maxLength: 3 },
  ),
});

const planArb = fc.record({
  summary: fc.string({ maxLength: 30 }),
  steps: fc.array(stepArb, { maxLength: 8 }),
});

/** Feeds `text` through the parser in random chunk boundaries. */
const feedInChunks = (text: string, cuts: number[]) => {
  const steps: unknown[] = [];
  const parser = createPlanStreamParser((step, index) => steps.push({ step, index }));
  const points = [0, ...cuts.filter((c) => c > 0 && c < text.length).sort((a, b) => a - b), text.length];
  let lastSummary: string | null = null;
  for (let i = 1; i < points.length; i++) {
    const s = parser.push(text.slice(points[i - 1], points[i]));
    // empty string is a valid summary; only null means "not received yet"
    if (s !== null) lastSummary = s;
  }
  return { steps: steps.map((s) => (s as { step: unknown }).step), summary: lastSummary, count: parser.count };
};

describe('streamed plan parser', () => {
  it('extracts every step regardless of chunk boundaries', () => {
    fc.assert(
      fc.property(planArb, fc.array(fc.nat(400), { maxLength: 12 }), (plan, cuts) => {
        const text = JSON.stringify(plan);
        const { steps, summary, count } = feedInChunks(text, cuts);
        expect(steps).toEqual(JSON.parse(text).steps);
        expect(count).toBe(plan.steps.length);
        expect(summary).toBe(plan.summary);
      }),
    );
  });

  it('delivers steps progressively (not only at the end)', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 2, maxLength: 6 }), (steps) => {
        const text = JSON.stringify({ summary: 's', steps });
        const parser = createPlanStreamParser(() => {});
        // feed everything except the last 40 chars: at least one step must be out
        parser.push(text.slice(0, Math.max(0, text.length - 40)));
        expect(parser.count).toBeGreaterThanOrEqual(1);
        expect(parser.count).toBeLessThanOrEqual(steps.length);
      }),
    );
  });

  it('is not confused by braces or escaped quotes inside strings', () => {
    const tricky = {
      summary: 'has {braces} and "quotes" and a \\ backslash',
      steps: [
        { id: 's1', action: 'create', elements: [{ type: 'text', text: 'a{b}c"d\\e' }] },
        { id: 's2', action: 'wait' },
      ],
    };
    const text = JSON.stringify(tricky);
    for (const cut of text.split('').map((_, i) => i)) {
      const { steps, count } = feedInChunks(text, [cut]);
      expect(count).toBe(2);
      expect(steps).toEqual(tricky.steps);
    }
  });

  it('tolerates a code fence around the payload', () => {
    const text = '```json\n' + JSON.stringify({ summary: 's', steps: [{ id: 'a', action: 'wait' }] }) + '\n```';
    const { steps } = feedInChunks(text, [7, 30, 60]);
    expect(steps).toEqual([{ id: 'a', action: 'wait' }]);
  });
});
