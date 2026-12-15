import type { ModelMessage } from 'ai';

export interface TurnStats {
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface Turn {
  id: string;
  prompt: string;
  answer: string;
  steps?: number;
  stats?: TurnStats;
  artwork?: string[];
  files?: File[];
  status: 'done' | 'stopped' | 'undone' | 'error';
}

export interface Thread {
  id: string;
  boardId: string;
  turns: Turn[];
}

export const newThread = (boardId: string): Thread => ({
  id: crypto.randomUUID(),
  boardId,
  turns: [],
});

export const conversation = (thread: Thread): ModelMessage[] => {
  const messages: ModelMessage[] = [];
  let remaining = 24000;
  for (let index = thread.turns.length - 1; index >= 0; index--) {
    const turn = thread.turns[index];
    if (turn.status !== 'done') continue;
    remaining -= turn.prompt.length + turn.answer.length;
    if (remaining < 0) break;
    messages.unshift(
      { role: 'user', content: turn.prompt },
      { role: 'assistant', content: turn.answer },
    );
  }
  return messages;
};
