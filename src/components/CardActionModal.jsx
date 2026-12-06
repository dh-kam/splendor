import { X, ShoppingBag, Bookmark } from 'lucide-react';
import { DevelopmentCard, FacetedGemSvg } from './SplendorVisuals';
import { GEM_META } from '../utils/gemMeta';
import { getCardPaymentBreakdown } from '../utils/cardEconomy';

export function CardActionModal({
  card,
  fromReserved,
  player,
  canAct,
  onBuy,
  onReserve,
  onClose,
}) {
  const { items, goldNeeded, affordable } = getCardPaymentBreakdown(player, card);
  const canReserveMore = !fromReserved && (player?.reserved?.length || 0) < 3;

  return (
    <div
      className="steam-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="개발 카드 상세"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="steam-modal-card">
        <div className="modal-header-row">
          <h2 className="modal-title">
            {fromReserved ? '킵한 개발 카드' : `${card.level}단계 개발 카드`} · {GEM_META[card.color]?.label}
          </h2>
          <button
            type="button"
            className="dock-icon-btn"
            style={{ width: 30, height: 30 }}
            onClick={onClose}
            aria-label="창 닫기"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-card-preview-row">
          <DevelopmentCard card={card} affordable={affordable} />
          <div className="modal-cost-breakdown">
            <div style={{ fontSize: '0.82rem', color: 'var(--gold-primary)', fontWeight: 700 }}>
              필요 보석 (할인 적용)
            </div>
            {items.map((item) => (
              <div key={item.color} className="modal-cost-line">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <FacetedGemSvg color={item.color} size={16} />
                  <span>{GEM_META[item.color]?.short}</span>
                </span>
                <span className={`numeric ${item.shortfall === 0 ? 'modal-cost-ok' : 'modal-cost-short'}`}>
                  보유 {item.held} / 필요 {item.net}
                  {item.discount > 0 ? ` (-${item.discount})` : ''}
                </span>
              </div>
            ))}
            {goldNeeded > 0 && (
              <div className="modal-cost-line">
                <span style={{ color: 'var(--gold-bright)' }}>필요 황금 조커</span>
                <span className={`numeric ${affordable ? 'modal-cost-ok' : 'modal-cost-short'}`}>
                  {goldNeeded}개 (보유 {player?.gems?.gold || 0})
                </span>
              </div>
            )}
          </div>
        </div>

        <div className={`modal-actions-row ${fromReserved ? 'is-single' : ''}`}>
          <button
            type="button"
            className="modal-btn-buy"
            disabled={!canAct || !affordable}
            onClick={onBuy}
            data-action-buy="true"
          >
            <ShoppingBag size={16} />
            {affordable ? '구매하기' : '보석 부족'}
          </button>

          {!fromReserved && (
            <button
              type="button"
              className="modal-btn-reserve"
              disabled={!canAct || !canReserveMore}
              onClick={onReserve}
              data-action-reserve="true"
            >
              <Bookmark size={16} />
              {canReserveMore ? '킵하기 (+황금 1)' : '킵 슬롯 가득 참'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
