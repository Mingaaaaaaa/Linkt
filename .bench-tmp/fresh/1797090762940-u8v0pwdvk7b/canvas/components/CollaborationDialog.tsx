import type React from 'react';
import { useEffect, useState } from 'react';
import {
  CollaborationEvent,
  type CollaborationSession,
  collaborationService,
} from '../../services/CollaborationService';
import { Modal } from '../../ui/Modal';

interface CollaborationDialogProps {
  onClose: () => void;
  onJoinRoom: (session: CollaborationSession) => void;
}

export const CollaborationDialog: React.FC<CollaborationDialogProps> = ({
  onClose,
  onJoinRoom,
}) => {
  const [serverUrl, setServerUrl] = useState<string>('https://localhost:3000/');
  const [roomId, setRoomId] = useState<string>('');
  const [username, setUsername] = useState<string>(
    `用户_${Math.floor(Math.random() * 1000)}`,
  );
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [transport, setTransport] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<
    'disconnected' | 'connecting' | 'connected'
  >('disconnected');

  // 监听连接状态变化
  useEffect(() => {
    const handleConnected = () => {
      setConnectionStatus('connected');
      setTransport(collaborationService.getTransportType());
      setError(null);
    };

    const handleDisconnected = () => {
      setConnectionStatus('disconnected');
      setTransport(null);
    };

    const handleError = (err: { message: string }) => {
      setError(err.message);
      setIsConnecting(false);
      setConnectionStatus('disconnected');
    };

    const handleJoinRoom = (session: CollaborationSession) => {
      setIsConnecting(false);
      setError(null);
      onJoinRoom(session);
    };

    // 添加事件监听
    collaborationService.on(CollaborationEvent.CONNECT, handleConnected);
    collaborationService.on(CollaborationEvent.UPGRADE, handleConnected);
    collaborationService.on(CollaborationEvent.DISCONNECT, handleDisconnected);
    collaborationService.on(CollaborationEvent.ERROR, handleError);
    collaborationService.on(CollaborationEvent.JOIN_ROOM, handleJoinRoom);

    // 清理事件监听
    return () => {
      collaborationService.off(CollaborationEvent.CONNECT, handleConnected);
      collaborationService.off(
        CollaborationEvent.DISCONNECT,
        handleDisconnected,
      );
      collaborationService.off(CollaborationEvent.ERROR, handleError);
      collaborationService.off(CollaborationEvent.JOIN_ROOM, handleJoinRoom);
    };
  }, [onJoinRoom]);

  const handleConnect = () => {
    setConnectionStatus('connecting');
    collaborationService.init(serverUrl);
  };

  const handleJoinClick = () => {
    if (!roomId.trim()) {
      setError('请输入房间ID');
      return;
    }

    if (!username.trim()) {
      setError('请输入用户名');
      return;
    }

    setIsConnecting(true);
    setError(null);
    collaborationService.joinRoom(roomId.trim(), username.trim());
  };

  const handleCreateRoom = () => {
    // 创建一个随机房间ID
    const newRoomId = `room_${Date.now()}_${Math.random()
      .toString(36)
      .substring(2, 9)}`;
    setRoomId(newRoomId);
  };

  const statusText =
    connectionStatus === 'connected'
      ? '已连接'
      : connectionStatus === 'connecting'
        ? '连接中…'
        : '未连接';
  const statusClass =
    connectionStatus === 'connected'
      ? 'lk-status-live'
      : connectionStatus === 'connecting'
        ? 'lk-status-pending'
        : 'lk-status-off';

  const connected = connectionStatus === 'connected';

  return (
    <Modal
      open
      onClose={onClose}
      title="协同编辑"
      width={440}
      footer={
        <>
          <button
            type="button"
            className="lk-btn"
            onClick={onClose}
            disabled={isConnecting}
          >
            取消
          </button>
          <button
            type="button"
            className="lk-btn lk-btn-primary"
            onClick={handleJoinClick}
            disabled={!connected || isConnecting}
          >
            {isConnecting ? '加入中…' : '加入房间'}
          </button>
        </>
      }
    >
      <div className="lk-collab-dialog">
        <div className={`lk-status-row`}>
          <span className="lk-status-dot" />
          <span className={statusClass}>{statusText}</span>
          {transport ? <span className="lk-chip">{transport}</span> : null}
          {!connected ? (
            <button
              type="button"
              className="lk-btn lk-btn-primary lk-btn-sm lk-push-right"
              onClick={handleConnect}
              disabled={connectionStatus === 'connecting'}
            >
              连接服务器
            </button>
          ) : null}
        </div>

        <label className="lk-field">
          <span className="lk-label">服务器地址</span>
          <input
            className="lk-input"
            type="text"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="输入服务器地址"
            disabled={connectionStatus === 'connecting'}
          />
        </label>

        <label className="lk-field">
          <span className="lk-label">房间 ID</span>
          <div className="lk-input-group">
            <input
              className="lk-input"
              type="text"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="输入房间 ID 或创建新房间"
              disabled={!connected}
            />
            <button
              type="button"
              className="lk-btn"
              onClick={handleCreateRoom}
              disabled={!connected}
            >
              新建
            </button>
          </div>
        </label>

        <label className="lk-field">
          <span className="lk-label">用户名</span>
          <input
            className="lk-input"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="其他人会看到这个名称"
            disabled={!connected}
          />
        </label>

        {error && <div className="lk-alert lk-alert-danger">{error}</div>}
      </div>
    </Modal>
  );
};
