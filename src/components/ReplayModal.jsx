import { lazy, Suspense, useEffect } from 'react';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';

const LazyMatchReplay = lazy(() =>
  import('./MatchReplay').then((m) => ({ default: m.MatchReplay }))
);

/**
 * Modal shell hosting the interactive visual MatchReplay theater.
 * Closes cleanly on backdrop click or Escape key and traps keyboard focus.
 */
export function ReplayModal({ apiOrigin = '', initialMatchId = null, staticMode = false, onClose }) {
  const dialogRef = useDialogFocusTrap(true);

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
      ref={dialogRef}
      tabIndex={-1}
      className="steam-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="경기 기보 및 시각 보드 복기"
      data-testid="replay-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <Suspense
        fallback={
          <div className="steam-modal-card replay-loading-card">
            <p className="replay-empty-note">경기 기보 뷰어를 불러오는 중...</p>
          </div>
        }
      >
        <LazyMatchReplay
          apiOrigin={apiOrigin}
          initialMatchId={initialMatchId}
          staticMode={staticMode}
          onClose={onClose}
        />
      </Suspense>
    </div>
  );
}
