import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatSidebar from '../src/canvas/components/ai/chat/ChatSidebar';
import type { Thread } from '../src/canvas/components/ai/chat/thread';
import type { FramePlaybackController } from '../src/canvas/components/ai/frame';
import { createElementFromAI } from '../src/canvas/components/ai/frame/elementFactory';
import { useCanvasStore } from '../src/store';
import { useBoardStore } from '../src/store/boards';

const original = Array.from({ length: 101 }, (_, index) =>
  createElementFromAI({ type: 'ellipse' }, `old-${index}`),
);
const glasses = Array.from({ length: 8 }, (_, index) =>
  createElementFromAI({ type: 'ellipse' }, `new-${index}`),
);
vi.mock('../src/canvas/components/ai/chat/history', () => ({
  useHistory(boardId: string) {
    const [thread, setThread] = useState<Thread>({
      boardId,
      id: 'chat',
      turns: [
        {
          id: 'prior',
          status: 'done',
          answer: '鳄鱼',
          prompt: '画鳄鱼',
          artwork: original.map((item) => item.id),
        },
      ],
    });
    return { thread, setThread, ready: true, titles: [] };
  },
}));
vi.mock('../src/canvas/components/ai/chat/request', () => ({
  requestTurn: async () => ({
    plan: { steps: [{ action: 'create' }], summary: '加眼镜' },
    ids: [],
    session: {},
  }),
}));
vi.mock('../src/canvas/components/ai/config', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../src/canvas/components/ai/config')
  >()),
  resolveActiveSelection: () => ({ providerId: 'test', model: 'test' }),
}));

afterEach(() => {
  cleanup();
  useCanvasStore.getState().replaceAllElements([]);
});
it('续聊只新增眼镜后，继续引用原来的 101 个图形和 8 个新图形', async () => {
  const boardId = useBoardStore.getState().activeBoardId;
  useCanvasStore.getState().replaceAllElements(original);
  const playback = {
    state: { status: 'completed' },
    closeBatch: vi.fn(),
    player: { getArtwork: () => glasses },
    playTurn: () =>
      useCanvasStore.getState().replaceAllElements([...original, ...glasses]),
    finishStream: vi.fn(),
  } as unknown as FramePlaybackController;
  const view = render(
    <ChatSidebar
      boardId={boardId}
      configuring={false}
      open
      playback={playback}
      onClose={vi.fn()}
      onResize={vi.fn()}
      onSettings={vi.fn()}
      onVoiceSettings={vi.fn()}
    />,
  );
  const scope = () =>
    view.container.querySelector('.lk-chat-scope')?.textContent;
  expect(scope()).toContain('101');
  fireEvent.change(view.getByRole('textbox'), {
    target: { value: '加一副眼镜' },
  });
  fireEvent.click(view.getByLabelText('发送'));
  await waitFor(() => expect(scope()).toContain('109'));
});
