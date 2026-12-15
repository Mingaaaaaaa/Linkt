import { useEffect } from 'react';
import {
  CollaborationEvent,
  type CollaborationSession,
  type CollaborationUser,
  collaborationService,
} from '../../services/CollaborationService';
import { useCanvasStore } from '../../store';
import type { ExcalidrawElement } from '../types';

interface UseCollaborationSyncOptions {
  collaborationSession: CollaborationSession | null | undefined;
  onCollaborationSessionChange: (
    session: CollaborationSession | null | undefined,
  ) => void;
  forceRender: () => void;
  getElements: () => readonly ExcalidrawElement[];
  handleAddElementWithCollaboration: (
    element: ExcalidrawElement,
    source?: 'local' | 'remote',
  ) => void;
  handleUpdateElementWithCollaboration: (
    elementId: string,
    updates: Partial<ExcalidrawElement>,
    source?: 'local' | 'remote',
  ) => void;
  handleDeleteElementWithCollaboration: (
    elementId: string,
    source?: 'local' | 'remote',
  ) => void;
  lastCursorPositionRef: React.RefObject<{ x: number; y: number } | null>;
}

/** 远程用户的增量操作 */
const UPDATE_SOURCE = { LOCAL: 'local', REMOTE: 'remote' } as const;

/**
 * 协同编辑同步：接收远程增删改、定期发送光标、场景全量兜底同步。
 * 从 Canvas 中拆出，避免主组件继续膨胀。
 */
export const useCollaborationSync = (options: UseCollaborationSyncOptions) => {
  const {
    collaborationSession,
    onCollaborationSessionChange,
    forceRender,
    getElements,
    handleAddElementWithCollaboration,
    handleUpdateElementWithCollaboration,
    handleDeleteElementWithCollaboration,
    lastCursorPositionRef,
  } = options;

  useEffect(() => {
    // 存储上次处理的操作时间戳，用于防止重复处理
    const lastProcessedOperations = {
      update: new Map<string, number>(),
      add: new Map<string, number>(),
      delete: new Map<string, number>(),
    };

    // 元素更新事件处理优化
    const handleElementUpdate = (data: {
      elementId: string;
      updates: Partial<ExcalidrawElement>;
      userId: string;
      timestamp?: number;
      version?: number;
    }) => {
      // 忽略自己发出的更新
      if (collaborationSession && data.userId === collaborationSession.userId) {
        return;
      }

      // 检查是否已处理过该操作（防止在不同连接收到重复消息）
      const operationKey = `${data.userId}-${data.elementId}-${
        data.timestamp || Date.now()
      }`;
      const lastTimestamp =
        lastProcessedOperations.update.get(operationKey) || 0;
      const currentTimestamp = data.timestamp || Date.now();

      if (currentTimestamp <= lastTimestamp) {
        return;
      }

      // 更新处理时间戳
      lastProcessedOperations.update.set(operationKey, currentTimestamp);

      // 冲突处理: 检查本地元素的版本和时间戳
      const localElement = useCanvasStore
        .getState()
        .scene.getElementById(data.elementId);

      if (localElement) {
        const localVersion = localElement.version || 1;
        const localTimestamp = localElement.lastModified || 0;
        const remoteVersion = data.updates.version || data.version || 1;
        const remoteTimestamp = data.timestamp || Date.now();

        // 检查是否存在冲突(本地也有修改)
        if (localVersion !== (data.updates.originalVersion || 1)) {
          // 优先使用版本号较大的更改
          if (remoteVersion > localVersion) {
            handleUpdateElementWithCollaboration(
              data.elementId,
              data.updates,
              UPDATE_SOURCE.REMOTE,
            );
          } else if (remoteVersion < localVersion) {
            // 但发送我们的版本到远程，确保同步
            collaborationService.updateElement(data.elementId, localElement);
          } else {
            // 版本号相同，使用时间戳决定
            if (remoteTimestamp > localTimestamp) {
              handleUpdateElementWithCollaboration(
                data.elementId,
                data.updates,
                UPDATE_SOURCE.REMOTE,
              );
            } else {
              collaborationService.updateElement(data.elementId, localElement);
            }
          }
        } else {
          // 没有冲突，直接应用远程更新
          handleUpdateElementWithCollaboration(
            data.elementId,
            data.updates,
            UPDATE_SOURCE.REMOTE,
          );
        }
      } else {
        // 本地不存在此元素，直接应用远程更新
        handleUpdateElementWithCollaboration(
          data.elementId,
          data.updates,
          UPDATE_SOURCE.REMOTE,
        );
      }
      requestAnimationFrame(forceRender);
    };

    // 添加元素事件处理
    const handleElementAdd = (data: {
      element: ExcalidrawElement;
      userId: string;
      timestamp?: number;
    }) => {
      // 忽略自己发出的添加
      if (collaborationSession && data.userId === collaborationSession.userId) {
        return;
      }

      // 检查是否已处理过该操作
      const operationKey = `${data.userId}-${data.element.id}`;
      const lastTimestamp = lastProcessedOperations.add.get(operationKey) || 0;
      const currentTimestamp = data.timestamp || Date.now();

      if (currentTimestamp <= lastTimestamp) {
        return;
      }

      // 更新处理时间戳
      lastProcessedOperations.add.set(operationKey, currentTimestamp);

      if (useCanvasStore.getState().scene.getElementById(data.element.id)) return;
      handleAddElementWithCollaboration(data.element, UPDATE_SOURCE.REMOTE);

      requestAnimationFrame(forceRender);
    };

    // 删除元素事件处理优化
    const handleElementDelete = (data: {
      elementId: string;
      userId: string;
      timestamp?: number;
    }) => {
      // 忽略自己发出的删除
      if (collaborationSession && data.userId === collaborationSession.userId) {
        return;
      }

      // 检查是否已处理过该操作
      const operationKey = `${data.userId}-${data.elementId}-${
        data.timestamp || Date.now()
      }`;
      const lastTimestamp =
        lastProcessedOperations.delete.get(operationKey) || 0;
      const currentTimestamp = data.timestamp || Date.now();

      if (currentTimestamp <= lastTimestamp) {
        return;
      }

      // 更新处理时间戳
      lastProcessedOperations.delete.set(operationKey, currentTimestamp);

      // 使用标记为远程来源的方法应用删除
      handleDeleteElementWithCollaboration(
        data.elementId,
        UPDATE_SOURCE.REMOTE,
      );

      // 触发重新渲染
      requestAnimationFrame(forceRender);
    };

    // 场景同步事件处理
    const handleSceneSync = (data: {
      elements: ExcalidrawElement[];
      roomId?: string;
      userId: string;
    }) => {
      const session = collaborationService.getSession();
      if (!session?.isConnected || data.userId === session.userId ||
        (data.roomId && data.roomId !== session.roomId) || !data.elements?.length) return;

      const { scene } = useCanvasStore.getState();
      const merged = new Map(scene.getElements().map(element => [element.id, element]));
      let changed = false;
      for (const incoming of data.elements) {
        const current = merged.get(incoming.id);
        if (current?.isDeleted || incoming.isDeleted) continue;
        if (current) {
          const versionDelta = (incoming.version ?? 1) - (current.version ?? 1);
          if (versionDelta < 0 || (versionDelta === 0 &&
            (incoming.lastModified ?? 0) <= (current.lastModified ?? 0))) continue;
        }
        merged.set(incoming.id, incoming);
        changed = true;
      }
      if (!changed) return;
      scene.replaceAllElements([...merged.values()], { keepDeleted: true });
      useCanvasStore.setState({ elements: [...scene.getElements()] });
      requestAnimationFrame(forceRender);
    };

    const shareWithNewMember = (user: CollaborationUser) => {
      const session = collaborationService.getSession();
      if (!session?.isConnected || session.userId === user.id) return;
      const elements = useCanvasStore.getState().getNonDeletedElements();
      if (elements.length) collaborationService.syncScene([...elements], {});
    };

    // 用户加入事件处理
    const handleUserJoin = (data: {
      user: CollaborationUser;
      users: CollaborationUser[];
    }) => {
      if (collaborationSession && onCollaborationSessionChange) {
        // 更新会话中的用户列表
        const updatedSession = {
          ...collaborationSession,
          connectedUsers: data.users,
        };
        onCollaborationSessionChange(updatedSession);
      }
    };

    // 用户离开事件处理
    const handleUserLeave = (data: {
      userId: string;
      users: CollaborationUser[];
    }) => {
      if (collaborationSession && onCollaborationSessionChange) {
        // 更新会话中的用户列表
        const updatedSession = {
          ...collaborationSession,
          connectedUsers: data.users,
        };
        onCollaborationSessionChange(updatedSession);
      }
    };

    // 房间状态更新事件处理
    const handleRoomStatusUpdate = (data: {
      roomId: string;
      users: CollaborationUser[];
    }) => {
      if (
        collaborationSession &&
        onCollaborationSessionChange &&
        collaborationSession.roomId === data.roomId
      ) {
        // 更新会话中的用户列表
        const updatedSession = {
          ...collaborationSession,
          connectedUsers: data.users,
        };
        onCollaborationSessionChange(updatedSession);
      }
    };

    // 处理其他用户的光标位置
    const updateOtherCursor = (data: {
      userId: string;
      x: number;
      y: number;
    }) => {
      if (!collaborationSession) return;

      // 创建一个新的会话对象副本
      const newSession = { ...collaborationSession };
      const users = [...newSession.connectedUsers];

      // 查找并更新用户
      const userIndex = users.findIndex((user) => user.id === data.userId);
      if (userIndex === -1) return;

      // 创建新对象以确保引用变化
      const updatedUser = { ...users[userIndex] };
      updatedUser.cursor = { x: data.x, y: data.y };
      users[userIndex] = updatedUser;

      // 更新整个用户数组
      newSession.connectedUsers = users;

      // 更新状态，触发重新渲染
      onCollaborationSessionChange(newSession);
    };

    // 注册事件监听
    collaborationService.on(
      CollaborationEvent.UPDATE_ELEMENT,
      handleElementUpdate,
    );
    collaborationService.on(
      CollaborationEvent.DELETE_ELEMENT,
      handleElementDelete,
    );
    collaborationService.on(CollaborationEvent.ADD_ELEMENT, handleElementAdd);
    collaborationService.on(CollaborationEvent.SYNC_SCENE, handleSceneSync);
    collaborationService.on(CollaborationEvent.USER_JOINED, shareWithNewMember);
    collaborationService.on(CollaborationEvent.USER_JOIN, handleUserJoin);
    collaborationService.on(CollaborationEvent.USER_LEAVE, handleUserLeave);
    collaborationService.on(
      CollaborationEvent.ROOM_STATUS_UPDATE,
      handleRoomStatusUpdate,
    );
    collaborationService.on(
      CollaborationEvent.CURSOR_POSITION,
      updateOtherCursor,
    );

    // 清理函数
    return () => {
      collaborationService.off(
        CollaborationEvent.UPDATE_ELEMENT,
        handleElementUpdate,
      );
      collaborationService.off(
        CollaborationEvent.DELETE_ELEMENT,
        handleElementDelete,
      );
      collaborationService.off(
        CollaborationEvent.ADD_ELEMENT,
        handleElementAdd,
      );
      collaborationService.off(CollaborationEvent.SYNC_SCENE, handleSceneSync);
      collaborationService.off(CollaborationEvent.USER_JOINED, shareWithNewMember);
      collaborationService.off(CollaborationEvent.USER_JOIN, handleUserJoin);
      collaborationService.off(CollaborationEvent.USER_LEAVE, handleUserLeave);
      collaborationService.off(
        CollaborationEvent.ROOM_STATUS_UPDATE,
        handleRoomStatusUpdate,
      );
      collaborationService.off(
        CollaborationEvent.CURSOR_POSITION,
        updateOtherCursor,
      );
    };
  }, [
    collaborationSession,
    forceRender,
    onCollaborationSessionChange, // 本地不存在此元素，直接应用远程更新
    handleUpdateElementWithCollaboration, // 使用标记为远程来源的方法应用删除
    handleDeleteElementWithCollaboration, // 使用标记为远程来源的方法应用添加
    handleAddElementWithCollaboration,
  ]);

  // 修改定期发送光标位置的逻辑，提高更新频率
  // biome-ignore lint/correctness/useExhaustiveDependencies: 读取 ref 的当前值不是依赖项（ref 内容变化不应重建定时器）
  useEffect(() => {
    if (!collaborationSession?.isConnected) return;

    // 当有其他用户在房间时才发送光标位置
    if (collaborationSession.connectedUsers.length <= 1) return;

    const sendCursorPosition = () => {
      try {
        if (lastCursorPositionRef.current) {
          collaborationService.updateCursorPosition(
            lastCursorPositionRef.current.x,
            lastCursorPositionRef.current.y,
          );
        }
      } catch (error) {
        console.error('发送光标位置时发生错误:', error);
      }
    };

    // 提高发送频率到300ms，平衡网络负载和响应速度
    const intervalId = setInterval(sendCursorPosition, 300);

    return () => {
      clearInterval(intervalId);
    };
  }, [collaborationSession]);

  // 添加混合同步策略
  useEffect(() => {
    // 设定定期全量同步的间隔（比如每30秒）
    const syncInterval = 30000;

    // 定期全量同步
    const periodicSync = setInterval(() => {
      if (collaborationSession?.isConnected) {
        // 只有当有其他用户在房间时才进行同步
        if (collaborationSession.connectedUsers.length > 1) {
          const elements = getElements().filter(element => !element.isDeleted);
          if (elements.length) collaborationService.syncScene(elements, {});
        }
      }
    }, syncInterval);

    return () => {
      clearInterval(periodicSync);
    };
  }, [collaborationSession, getElements]);
};
