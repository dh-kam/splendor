import { useEffect } from 'react';
import { MatchReplay } from './MatchReplay';

/**
 * Modal shell hosting the interactive visual MatchReplay theater.
 * Closes cleanly on backdrop click or Escape key.
 */
export function ReplayModal({ apiOrigin = '', initialMatchId = null, staticMode = false, onClose }) {
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="steam-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="경기 기보 및 시각 보드 복기"
      data-testid="replay-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <MatchReplay
        apiOrigin={apiOrigin}
        initialMatchId={initialMatchId}
        staticMode={staticMode}
        onClose={onClose}
      />
    </div>
  );
}
