/**
 * Incremental extraction of a draw plan from a streamed model response.
 *
 * The model streams `{"summary": "...", "steps": [{...}, {...}, ...]}`. Waiting for the
 * closing brace means the user stares at a spinner for the whole generation; instead we
 * emit every `steps[]` entry the moment it is complete and well-formed, so playback can
 * start after the first step (~ a fraction of the total time).
 */

export interface PlanStreamProgress {
  /** Number of complete steps discovered so far. */
  steps: number;
  /** Characters received. */
  chars: number;
}

const findObjectEnd = (text: string, start: number): number => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
};

/**
 * Returns the parsed `summary` string, or null while the field has not fully arrived.
 * An empty string is a valid (already received) value and must not be confused with
 * "not seen yet": that distinction is what lets playback start on the first step.
 */
const readSummary = (text: string): string | null => {
  const m = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return null;
  }
};

/**
 * Feeds streamed text chunks in and calls `onStep` for each complete step.
 * Returns the summary once the `summary` field has fully arrived.
 */
export const createPlanStreamParser = (
  onStep: (step: unknown, index: number) => void,
) => {
  let buffer = '';
  let stepsKeyAt = -1;
  let cursor = -1; // scan position inside the steps array
  let emitted = 0;

  const locateSteps = (): boolean => {
    if (stepsKeyAt !== -1) return true;
    const m = /"steps"\s*:\s*\[/.exec(buffer);
    if (!m) return false;
    stepsKeyAt = m.index + m[0].length;
    cursor = stepsKeyAt;
    return true;
  };

  const drain = () => {
    if (!locateSteps()) return;
    for (;;) {
      // skip whitespace and commas between elements
      while (cursor < buffer.length && /[\s,]/.test(buffer[cursor])) cursor++;
      if (cursor >= buffer.length) return;
      if (buffer[cursor] !== '{') return; // end of array or unknown token: stop here
      const end = findObjectEnd(buffer, cursor);
      if (end === -1) return; // step not finished yet
      const slice = buffer.slice(cursor, end + 1);
      cursor = end + 1;
      let parsed: unknown;
      try {
        parsed = JSON.parse(slice);
      } catch {
        continue; // malformed element: skip it rather than aborting the whole plan
      }
      onStep(parsed, emitted);
      emitted++;
    }
  };

  return {
    /** Appends a delta; complete steps are delivered through `onStep`. */
    push(delta: string): string | null {
      buffer += delta;
      drain();
      return readSummary(buffer);
    },
    /** Current complete-step count. */
    get count() {
      return emitted;
    },
    get raw() {
      return buffer;
    },
  };
};

export type PlanStreamParser = ReturnType<typeof createPlanStreamParser>;

/** Exposed for reuse by the service and by tests. */
export { findObjectEnd };
