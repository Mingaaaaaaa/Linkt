import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createRectangle } from '../src/canvas/ElementUtils';
import { useCollaborationSync } from '../src/canvas/hooks/useCollaborationSync';
import { CollaborationEvent, collaborationService } from '../src/services/CollaborationService';
import { useCanvasStore } from '../src/store';

const local = createRectangle(40, 20, 80, 60, { id: 'local', version: 3 });
const peer = createRectangle(300, 40, 100, 80, { id: 'peer' });
const session = { roomId: 'shared', userId: 'owner', username: 'A', connectedUsers: [], isConnected: true };
const store = useCanvasStore.getState;

function connect() {
  store().replaceAllElements([local]);
  vi.spyOn(collaborationService, 'getSession').mockReturnValue(session);
  const sync = vi.spyOn(collaborationService, 'syncScene').mockImplementation(() => {});
  const options = {
    ...store(), collaborationSession: session, onCollaborationSessionChange: vi.fn(),
    forceRender: vi.fn(), handleAddElementWithCollaboration: vi.fn(),
    handleUpdateElementWithCollaboration: vi.fn(), handleDeleteElementWithCollaboration: vi.fn(),
    lastCursorPositionRef: {current: null},
  };
  renderHook(() => useCollaborationSync(options));
  const emit = (event: CollaborationEvent, data: unknown) =>
    Reflect.get(collaborationService, 'emit').call(collaborationService, event, data);
  const receive = (elements: typeof local[], roomId = session.roomId) =>
    emit(CollaborationEvent.SYNC_SCENE, { roomId, userId: 'guest', elements, appState: {} });
  return { receive, emit, sync };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store().replaceAllElements([]);
});

it('空白用户加入不会清空已有画板，已有成员主动提供场景', () => {
  const { receive, emit, sync } = connect();
  receive([]);
  expect(store().getNonDeletedElements()).toEqual([local]);
  emit(CollaborationEvent.USER_JOINED, { id: 'guest' });
  expect(sync).toHaveBeenCalledWith([local], expect.any(Object));
});

it('快照不能覆盖高版本、本地独有或已删除元素，也不跨房间', () => {
  const { receive } = connect();
  receive([peer], 'another');
  expect(store().getNonDeletedElements()).toEqual([local]);
  receive([peer, { ...local, x: 90, version: 2 }]);
  expect(store().getNonDeletedElements()).toEqual([local, peer]);
  store().deleteElement(peer.id);
  receive([peer]);
  expect(store().getNonDeletedElements()).toEqual([local]);
  receive([{ ...local, x: 100, version: 4 }]);
  expect(store().getNonDeletedElements()).toEqual([{ ...local, x: 100, version: 4 }]);
});
