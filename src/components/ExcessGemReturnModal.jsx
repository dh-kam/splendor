import { Check } from 'lucide-react';
import { GemChip } from './SplendorVisuals';
import { ALL_GEM_COLORS, GEM_META } from '../utils/gemMeta';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';

export function ExcessGemReturnModal({
  player,
  returnSelection,
  selectedReturnTotal,
  excessToReturn,
  onAdjustColor,
  onSubmit,
}) {
  const dialogRef = useDialogFocusTrap(Boolean(player));
  if (!player) return null;

  return (
    <div className="steam-modal-backdrop" role="dialog" aria-modal="true" aria-label="초과 보석 반납">
      <div ref={dialogRef} tabIndex={-1} className="steam-modal-card">
        <div className="modal-header-row">
          <h2 className="modal-title">보석 10개 초과 반납</h2>
          <span className="numeric" style={{ color: 'var(--gold-bright)', fontWeight: 700 }}>
            {selectedReturnTotal} / {excessToReturn}개 선택
          </span>
        </div>
        <p style={{ fontSize: '0.88rem', color: 'var(--ink-secondary)' }}>
          {`보유 보석은 최대 10개까지입니다. 반납할 보석 ${excessToReturn}개를 선택하세요.`}
        </p>
        <div style={{ display: 'flex', justifyContent: 'space-around', flexWrap: 'wrap', gap: '10px' }}>
          {ALL_GEM_COLORS.map((color) => {
            const held = player.gems?.[color] || 0;
            const picked = returnSelection[color] || 0;
            if (held === 0) return null;
            return (
              <div key={color} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
                <GemChip
                  color={color}
                  count={held - picked}
                  selectedCount={picked}
                  showLabel
                  interactive
                  onClick={() => onAdjustColor(color, 1)}
                />
                {picked > 0 && (
                  <button
                    type="button"
                    className="floating-cancel-btn"
                    style={{ padding: '2px 8px', fontSize: '0.72rem' }}
                    aria-label={`${GEM_META[color]?.label || color} 반납 수량 1개 줄이기`}
                    onClick={() => onAdjustColor(color, -1)}
                  >
                    -1
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="btn-gilded-primary"
          disabled={selectedReturnTotal !== excessToReturn}
          onClick={onSubmit}
        >
          <Check size={18} /> 선택한 보석 반납하기
        </button>
      </div>
    </div>
  );
}
