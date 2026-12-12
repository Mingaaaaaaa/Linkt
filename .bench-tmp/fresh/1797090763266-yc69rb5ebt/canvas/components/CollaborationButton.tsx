import type React from 'react';
import type { CollaborationSession } from '../../services/CollaborationService';
import { ShareIcon } from './Icons';

interface CollaborationButtonProps {
  onOpenDialog?: () => void;
  collaborationSession?: CollaborationSession | null;
}

/** 右上角协同按钮：未连接时是强调按钮，已连接时显示在线人数 */
export const CollaborationButton: React.FC<CollaborationButtonProps> = ({
  onOpenDialog,
  collaborationSession,
}) => {
  const connected = Boolean(collaborationSession);

  return (
    <button
      id="collaboration-button"
      type="button"
      className={`lk-btn ${connected ? 'lk-btn-collab-live' : 'lk-btn-primary'}`}
      onClick={onOpenDialog}
      title={connected ? '协同会话' : '与他人一起编辑'}
    >
      <ShareIcon size={16} />
      {connected ? (
        <>
          <span className="lk-live-dot" aria-hidden="true" />
          协同中
          <span className="lk-collab-count">
            {collaborationSession?.connectedUsers.length ?? 0}
          </span>
        </>
      ) : (
        '协同编辑'
      )}
    </button>
  );
};
