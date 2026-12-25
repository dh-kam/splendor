import { useState, lazy, Suspense } from 'react';
import { QrCode, Cast, Users, Sparkles, Play, Bookmark, LogOut, SkipForward, Crown } from 'lucide-react';
import { SplendorEmblem, DevelopmentCard, GemChip, NobleTile, FacetedGemSvg } from '../components/SplendorVisuals';
import { AudioControlStrip } from '../components/AudioControlStrip';
import { CardActionModal } from '../components/CardActionModal';
import { ExcessGemReturnModal } from '../components/ExcessGemReturnModal';
import { ReplayModal } from '../components/ReplayModal';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';
import { GEM_COLORS, ALL_GEM_COLORS, GEM_META } from '../utils/gemMeta';

const LazyPartyQrModal = lazy(() =>
  import('../components/PartyQrModal').then((m) => ({ default: m.PartyQrModal }))
);
const LazyVictoryModal = lazy(() =>
  import('../components/VictoryModal').then((m) => ({ default: m.VictoryModal }))
);
import { canAffordCard, resolveLiveInspectCard } from '../utils/cardEconomy';
import {
  MAX_PARTY_PLAYERS,
  sanitizeRoomCodeInput,
  normalizeClientRoomCode,
} from '../utils/castBridge';

export function MobileControllerView({
  toastMsg,
  audio,
  gameState,
  players,
  currentPlayer,
  playerId,
  playerName,
  setPlayerName,
  partyRoomCode,
  activeRoomCode,
  joinRoomInput,
  setJoinRoomInput,
  mobileTab,
  setMobileTab,
  selectedGems,
  setSelectedGems,
  canSubmitGemPick,
  gemSelectionHint = '',
  canPassTurn = false,
  inspectCard,
  setInspectCard,
  onCloseInspectCard,
  mustReturnGems,
  returnSelection,
  selectedReturnTotal,
  excessToReturn,
  turnRemainingSec,
  showPartyQrModal,
  setShowPartyQrModal,
  partyJoinUrl,
  castTvUrl,
  hasAndroidBridge,
  castConnected,
  canControlActiveRoom,
  showReplayModal,
  replayInitialMatchId,
  serverOrigin,
  staticMode = false,
  onCreatePartyRoom,
  onJoinPartyRoom,
  onAddPartyAi,
  onStartPartyGame,
  onCastCurrentRoom,
  onLeaveParty,
  onCancelAutoMode,
  onToggleGemPick,
  onConfirmGems,
  onBuyCard,
  onReserveCard,
  onPassTurn,
  onInspectCard,
  onAdjustReturnColor,
  onSubmitGemReturn,
  onRestartEndOfGame,
  onOpenReplayArchive,
  onCloseReplayModal,
}) {
  const [confirmMobileLeave, setConfirmMobileLeave] = useState(false);
  const leaveDialogRef = useDialogFocusTrap(confirmMobileLeave);
  const joinedMe = players.find((p) => p.id === playerId);
  const myTotalGems = joinedMe
    ? ALL_GEM_COLORS.reduce((sum, c) => sum + (Number(joinedMe.gems?.[c]) || 0), 0)
    : 0;
  const closeCardModal = () => {
    if (onCloseInspectCard) onCloseInspectCard();
    else setInspectCard(null);
  };
  const isPartyHost = Boolean(gameState?.hostId && gameState.hostId === playerId);
  const maxSeats = gameState?.maxPlayers || MAX_PARTY_PLAYERS;
  const remainingSeats = Math.max(0, maxSeats - players.length);
  const mobileIsMyTurn =
    gameState?.status === 'playing' &&
    Boolean(joinedMe) &&
    currentPlayer?.id === joinedMe.id &&
    !joinedMe.requiresGemReturn;

  if (!joinedMe) {
    const targetCode = normalizeClientRoomCode(joinRoomInput || partyRoomCode);
    return (
      <main className="mobile-shell" style={{ justifyContent: 'center' }}>
        {toastMsg && (
          <div className="steam-toast" role="alert">
            {toastMsg}
          </div>
        )}
        <div style={{ textAlign: 'center', marginBottom: '8px' }}>
          <SplendorEmblem compact />
        </div>
        <div className="mobile-panel">
          <h2 className="modal-title">
            {targetCode ? `파티 방 참가 (${targetCode})` : '상인 길드 입장'}
          </h2>
          <p className="mobile-join-hint">
            {targetCode
              ? `방장 포함 최대 ${MAX_PARTY_PLAYERS}명까지 함께 플레이할 수 있습니다.`
              : '방 코드를 입력해 친구 방에 참가하거나 새 파티 방을 만드세요.'}
          </p>
          <input
            type="text"
            className="setup-name-input"
            value={playerName}
            maxLength={14}
            onChange={(e) => setPlayerName(e.target.value)}
            placeholder="상인 이름"
            aria-label="상인 이름"
          />
          <input
            type="text"
            className="setup-name-input local-room-input numeric"
            value={joinRoomInput}
            maxLength={10}
            onChange={(e) => setJoinRoomInput(sanitizeRoomCodeInput(e.target.value))}
            placeholder="방 코드 4~10자리 (QR 스캔 시 자동 입력)"
            aria-label="참가할 방 코드"
          />
          <button
            type="button"
            className="btn-gilded-primary"
            data-testid="mobile-join-submit"
            onClick={() => onJoinPartyRoom(joinRoomInput || partyRoomCode)}
          >
            {targetCode ? '파티 방 참가하기' : '테이블 참가하기'}
          </button>
          {!targetCode && (
            <button
              type="button"
              className="btn-gilded-secondary"
              onClick={onCreatePartyRoom}
            >
              <QrCode size={16} />
              새 파티 방 만들기 (호스트)
            </button>
          )}
          <button
            type="button"
            className="btn-gilded-secondary"
            onClick={onLeaveParty}
          >
            메인 화면으로
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="mobile-shell">
      {toastMsg && (
        <div className="steam-toast" role="alert">
          {toastMsg}
        </div>
      )}
      <AudioControlStrip variant="mobile" audio={audio} />

      <header className="mobile-panel mobile-header-bar">
        <div className="mobile-header-left">
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontWeight: 700, fontSize: '0.98rem', flexWrap: 'wrap' }}>
            <span>{joinedMe.name}</span>
            {activeRoomCode && (
              <span className="mobile-room-chip numeric" data-testid="mobile-room-code">
                {activeRoomCode}
              </span>
            )}
            {joinedMe.autoMode && (
              <button
                type="button"
                className="auto-mode-badge is-sm"
                data-auto-mode="true"
                onClick={() => onCancelAutoMode()}
                title="AUTO 모드 해제"
              >
                <span className="auto-mode-dot" aria-hidden="true" />
                <span>AUTO</span>
              </button>
            )}
          </div>
          <div style={{ fontSize: '0.78rem', color: mobileIsMyTurn ? 'var(--gold-bright)' : 'var(--ink-muted)' }}>
            {gameState?.status === 'lobby'
              ? `파티 대기실 · ${players.length}/${maxSeats}명`
              : gameState?.status === 'finished'
                ? '대전 종료'
                : joinedMe.autoMode
                  ? mobileIsMyTurn
                    ? `AUTO 모드 · ${turnRemainingSec ?? 10}초 후 자동 선택 (터치 시 해제)`
                    : 'AUTO 모드 활성화 (터치 시 해제)'
                  : mobileIsMyTurn
                    ? `당신의 턴입니다${turnRemainingSec != null ? ` · ${turnRemainingSec}초` : ''}`
                    : `${currentPlayer?.name || ''} 진행 중${turnRemainingSec != null ? ` · ${turnRemainingSec}초` : ''}`}
          </div>
        </div>
        <div className="mobile-header-actions">
          {activeRoomCode && (
            <button
              type="button"
              className="mobile-qr-btn"
              data-testid="mobile-qr-btn"
              onClick={() => setShowPartyQrModal(true)}
              aria-label="친구 초대 QR 코드 표시"
            >
              <QrCode size={16} />
              <span>QR 초대</span>
            </button>
          )}
          {hasAndroidBridge && (
            <button
              type="button"
              className={`mobile-cast-icon-btn ${castConnected ? 'is-connected' : ''}`}
              onClick={onCastCurrentRoom}
              aria-label="Chromecast TV 연결"
              title={castConnected ? 'Chromecast 연결됨' : 'Chromecast 연결'}
            >
              <Cast size={16} />
            </button>
          )}
          {gameState?.status === 'playing' && (
            <button
              type="button"
              className="mobile-cast-icon-btn"
              onClick={() => setConfirmMobileLeave(true)}
              aria-label="파티 방 나가기"
              title="파티 방 나가기"
            >
              <LogOut size={15} />
            </button>
          )}
          <div className="prestige-medal is-sm">{joinedMe.points}</div>
        </div>
      </header>

      {gameState?.status === 'lobby' && (
        <section className="mobile-panel mobile-lobby-panel" aria-label="파티 대기실">
          <div className="party-roster-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Users size={15} color="#e2bd6d" />
              참가 상인 ({players.length} / {maxSeats}명)
            </span>
            <span className="party-roster-count">
              {remainingSeats > 0
                ? `친구 ${remainingSeats}명 추가 초대 가능`
                : '최대 정원 (4명)'}
            </span>
          </div>

          <div className="party-roster-list">
            {Array.from({ length: maxSeats }).map((_, idx) => {
              const p = players[idx];
              if (!p) {
                return (
                  <div key={`lobby-empty-${idx}`} className="party-seat-row is-empty">
                    <span className="party-seat-num numeric">{idx + 1}</span>
                    <span className="party-seat-empty-text">친구 QR 참가 대기 중...</span>
                  </div>
                );
              }
              const seatIsHost = p.id === gameState?.hostId;
              return (
                <div key={p.id} className={`party-seat-row ${seatIsHost ? 'is-host' : ''}`}>
                  <span className="party-seat-num numeric">{idx + 1}</span>
                  <span className="party-seat-name">{p.name}</span>
                  <span className="party-seat-tags">
                    {seatIsHost && <span className="party-seat-badge is-host">방장</span>}
                    {p.id === playerId && !seatIsHost && <span className="party-seat-badge">나</span>}
                    {p.isAi && <span className="party-seat-badge is-ai">AI</span>}
                  </span>
                </div>
              );
            })}
          </div>

          {activeRoomCode && (
            <button
              type="button"
              className="btn-gilded-secondary mobile-show-qr-wide"
              onClick={() => setShowPartyQrModal(true)}
            >
              <QrCode size={17} />
              QR 코드 표시 · 친구 초대 (최대 3명)
            </button>
          )}

          {isPartyHost ? (
            <div className="mobile-host-actions">
              {remainingSeats > 0 && (
                <button
                  type="button"
                  className="btn-gilded-secondary"
                  onClick={onAddPartyAi}
                >
                  <Sparkles size={15} />
                  AI 추가
                </button>
              )}
              <button
                type="button"
                className="btn-gilded-primary"
                data-testid="party-start-btn"
                disabled={players.length < 2}
                onClick={onStartPartyGame}
              >
                <Play size={16} />
                게임 시작 ({players.length}인)
              </button>
            </div>
          ) : (
            <p className="mobile-wait-host-note">
              방장이 게임을 시작하면 모바일 컨트롤러와 TV 보드가 동시에 시작됩니다.
            </p>
          )}

          <button
            type="button"
            className="btn-gilded-secondary"
            style={{ fontSize: '0.84rem', padding: '9px 14px' }}
            onClick={onLeaveParty}
          >
            파티 나가기
          </button>
        </section>
      )}

      {gameState?.status === 'playing' && (
        <>
          {/* Own Gems + Discounts + 10-Gem Cap HUD */}
          <section className="mobile-panel mobile-economy-hud" aria-label="내 보유 보석 및 카드 할인 현황">
            <div className="mobile-economy-head">
              <span>내 보석 · 할인</span>
              <span className={`numeric mobile-gem-cap ${myTotalGems >= 10 ? 'is-full' : ''}`}>
                보석 {myTotalGems} / 10 · 킵 {joinedMe.reserved?.length || 0}/3
              </span>
            </div>
            <div className="mobile-economy-strip">
              {ALL_GEM_COLORS.map((color) => {
                const gemCnt = joinedMe.gems?.[color] || 0;
                const discCnt = color === 'gold' ? 0 : joinedMe.discounts?.[color] || 0;
                return (
                  <div
                    key={color}
                    className={`mobile-econ-cell is-${color}`}
                    aria-label={`${GEM_META[color]?.label} 보석 ${gemCnt}개${color !== 'gold' ? `, 할인 ${discCnt}` : ''}`}
                  >
                    <FacetedGemSvg color={color} size={15} />
                    <span className="numeric mobile-econ-gem">{gemCnt}</span>
                    {color !== 'gold' && (
                      <span className="numeric mobile-econ-disc">+{discCnt}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {canPassTurn && (
            <div className="mobile-panel mobile-pass-banner" role="status">
              <span style={{ fontSize: '0.82rem', color: '#fde68a' }}>
                은행 보석이 고갈되고 킵/구매 가능한 카드가 없습니다.
              </span>
              <button
                type="button"
                className="btn-gilded-primary"
                onClick={onPassTurn}
                data-pass-turn="true"
              >
                <SkipForward size={15} /> 턴 패스하기
              </button>
            </div>
          )}

          <div className="mobile-play-tabs" role="tablist" aria-label="모바일 컨트롤러 탭">
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'gems'}
              className={`setup-tab-btn ${mobileTab === 'gems' ? 'is-active' : ''}`}
              onClick={() => setMobileTab('gems')}
            >
              보석 채집
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'cards'}
              className={`setup-tab-btn ${mobileTab === 'cards' ? 'is-active' : ''}`}
              onClick={() => setMobileTab('cards')}
            >
              시장 카드
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'reserved'}
              className={`setup-tab-btn ${mobileTab === 'reserved' ? 'is-active' : ''}`}
              onClick={() => setMobileTab('reserved')}
            >
              킵 ({joinedMe.reserved?.length || 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'status'}
              className={`setup-tab-btn ${mobileTab === 'status' ? 'is-active' : ''}`}
              onClick={() => setMobileTab('status')}
            >
              현황
            </button>
          </div>

          {mobileTab === 'gems' && (
            <section className="mobile-panel">
              <div className="mobile-gem-bank-row">
                {GEM_COLORS.map((color) => {
                  const picked = selectedGems.filter((c) => c === color).length;
                  const bankCount = gameState.gems?.[color] || 0;
                  const remainingAfterPick = Math.max(0, bankCount - picked);
                  return (
                    <GemChip
                      key={color}
                      color={color}
                      count={remainingAfterPick}
                      selectedCount={picked}
                      showLabel
                      interactive={mobileIsMyTurn}
                      disabled={!mobileIsMyTurn || bankCount === 0}
                      onClick={() => onToggleGemPick(color)}
                    />
                  );
                })}
                <GemChip
                  color="gold"
                  count={gameState.gems?.gold || 0}
                  showLabel
                  interactive={false}
                />
              </div>
              {gemSelectionHint && (
                <p
                  className="mobile-gem-hint"
                  role="status"
                  aria-live="polite"
                >
                  {gemSelectionHint}
                </p>
              )}
              {selectedGems.length > 0 && (
                <div className="mobile-gem-confirm-bar">
                  <button
                    type="button"
                    className="btn-gilded-primary"
                    disabled={!canSubmitGemPick}
                    onClick={onConfirmGems}
                    data-confirm-gems="true"
                  >
                    보석 가져오기 ({selectedGems.length})
                  </button>
                  <button
                    type="button"
                    className="btn-gilded-secondary"
                    onClick={() => setSelectedGems([])}
                  >
                    취소
                  </button>
                </div>
              )}
            </section>
          )}

          {mobileTab === 'cards' && (
            <section className="mobile-panel">
              {[3, 2, 1].map((tier) => {
                const deckLeft = gameState.deckCounts?.[tier] || 0;
                const canBlindReserve =
                  mobileIsMyTurn && (joinedMe.reserved?.length || 0) < 3 && deckLeft > 0;
                return (
                  <div key={tier} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div className="mobile-tier-row">
                      <span style={{ fontSize: '0.8rem', color: 'var(--gold-primary)', fontWeight: 700 }}>
                        {tier === 3 ? 'III단계' : tier === 2 ? 'II단계' : 'I단계'} (덱 {deckLeft}장)
                      </span>
                      {canBlindReserve && (
                        <button
                          type="button"
                          className="mobile-blind-reserve-btn"
                          onClick={() => onReserveCard(null, tier)}
                        >
                          <Bookmark size={12} /> 덱 비공개 킵
                        </button>
                      )}
                    </div>
                    <div className="mobile-card-grid">
                      {(gameState.board?.[tier] || []).map((card) => (
                        <DevelopmentCard
                          key={card.id}
                          card={card}
                          affordable={canAffordCard(joinedMe, card)}
                          interactive
                          onClick={() =>
                            onInspectCard
                              ? onInspectCard(card, false)
                              : setInspectCard({ card, fromReserved: false })
                          }
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {mobileTab === 'reserved' && (
            <section className="mobile-panel">
              {(joinedMe.reserved?.length || 0) === 0 ? (
                <p style={{ fontSize: '0.86rem', color: 'var(--ink-muted)' }}>보유 중인 킵 카드가 없습니다.</p>
              ) : (
                <div className="mobile-card-grid">
                  {joinedMe.reserved.map((card) => (
                    <DevelopmentCard
                      key={card.id}
                      card={card}
                      affordable={canAffordCard(joinedMe, card)}
                      interactive
                      onClick={() =>
                        onInspectCard
                          ? onInspectCard(card, true)
                          : setInspectCard({ card, fromReserved: true })
                      }
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {mobileTab === 'status' && (
            <section className="mobile-panel mobile-status-panel" aria-label="귀족 및 상인 현황">
              <div className="mobile-status-section">
                <div className="mobile-status-heading">
                  <Crown size={14} color="#e2bd6d" /> 귀족 타일 ({gameState.nobles?.length || 0})
                </div>
                <div className="mobile-nobles-strip">
                  {(gameState.nobles || []).map((noble, idx) => (
                    <NobleTile key={noble.id} noble={noble} index={idx} compact />
                  ))}
                </div>
              </div>
              <div className="mobile-status-section">
                <div className="mobile-status-heading">
                  <Users size={14} color="#e2bd6d" /> 상인별 점수 · 보석
                </div>
                <div className="mobile-opponents-list">
                  {players.map((p) => {
                    const pGems = ALL_GEM_COLORS.reduce((s, c) => s + (Number(p.gems?.[c]) || 0), 0);
                    const isTurn = currentPlayer?.id === p.id;
                    return (
                      <div key={p.id} className={`mobile-opp-row ${isTurn ? 'is-active' : ''}`}>
                        <div className="mobile-opp-top">
                          <strong>
                            {p.name}
                            {p.id === playerId ? ' (나)' : ''}
                          </strong>
                          <span className="numeric" style={{ color: 'var(--gold-bright)' }}>
                            {p.points} PV
                          </span>
                        </div>
                        <div className="mobile-opp-meta numeric">
                          보석 {pGems}/10 · 카드 {p.cardCount ?? 0}장 · 킵 {p.reservedCount ?? p.reserved?.length ?? 0}/3
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          )}
        </>
      )}

      {confirmMobileLeave && (
        <div
          className="steam-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="파티 나가기 확인"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmMobileLeave(false);
          }}
        >
          <div ref={leaveDialogRef} tabIndex={-1} className="steam-modal-card dock-confirm-modal">
            <h2 className="modal-title">파티 방에서 나가시겠습니까?</h2>
            <p className="dock-confirm-modal-desc">
              진행 중인 대전에서 나가면 메인 화면으로 이동합니다.
            </p>
            <div className="dock-confirm-modal-actions">
              <button
                type="button"
                className="dock-confirm-modal-yes"
                onClick={() => {
                  setConfirmMobileLeave(false);
                  onLeaveParty();
                }}
              >
                나가기
              </button>
              <button
                type="button"
                className="dock-confirm-modal-no"
                onClick={() => setConfirmMobileLeave(false)}
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}

      {inspectCard && joinedMe && (() => {
        const liveCard = resolveLiveInspectCard(gameState, joinedMe, inspectCard);
        if (!liveCard) return null;
        return (
          <CardActionModal
            card={liveCard}
            fromReserved={inspectCard.fromReserved}
            player={joinedMe}
            canAct={mobileIsMyTurn}
            onBuy={() => onBuyCard(liveCard)}
            onReserve={() => onReserveCard(liveCard)}
            onClose={closeCardModal}
          />
        );
      })()}

      {mustReturnGems && joinedMe && (
        <ExcessGemReturnModal
          player={joinedMe}
          returnSelection={returnSelection}
          selectedReturnTotal={selectedReturnTotal}
          excessToReturn={excessToReturn}
          onAdjustColor={onAdjustReturnColor}
          onSubmit={onSubmitGemReturn}
        />
      )}

      {showPartyQrModal && activeRoomCode && (
        <Suspense fallback={null}>
          <LazyPartyQrModal
            roomCode={activeRoomCode}
            joinUrl={partyJoinUrl}
            tvUrl={castTvUrl}
            players={players}
            hostId={gameState?.hostId}
            myId={playerId}
            gameStatus={gameState?.status || 'lobby'}
            maxPlayers={maxSeats}
            hasAndroidBridge={hasAndroidBridge}
            castConnected={castConnected}
            onCastToTv={onCastCurrentRoom}
            onAddAi={onAddPartyAi}
            onStartGame={onStartPartyGame}
            onClose={() => setShowPartyQrModal(false)}
          />
        </Suspense>
      )}

      {gameState?.status === 'finished' && (
        <Suspense fallback={null}>
          <LazyVictoryModal
            key={`mob-${gameState.roomId || 'match'}-${gameState.matchEpoch || 1}-${gameState.winner?.id || 'win'}`}
            winner={gameState.winner}
            winners={gameState.winners || []}
            players={players}
            myId={playerId}
            muted={audio.muted}
            lastSavedMatchId={gameState.lastSavedMatchId}
            onOpenReplay={(mid) => onOpenReplayArchive(mid)}
            onRestart={canControlActiveRoom ? onRestartEndOfGame : undefined}
            onReturnHome={onLeaveParty}
          />
        </Suspense>
      )}

      {showReplayModal && (
        <ReplayModal
          apiOrigin={serverOrigin}
          initialMatchId={replayInitialMatchId}
          staticMode={staticMode}
          onClose={onCloseReplayModal}
        />
      )}
    </main>
  );
}
