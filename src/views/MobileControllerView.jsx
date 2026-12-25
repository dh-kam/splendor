import { QrCode, Cast, Users, Sparkles, Play } from 'lucide-react';
import { SplendorEmblem, DevelopmentCard, GemChip } from '../components/SplendorVisuals';
import { AudioControlStrip } from '../components/AudioControlStrip';
import { CardActionModal } from '../components/CardActionModal';
import { ExcessGemReturnModal } from '../components/ExcessGemReturnModal';
import { PartyQrModal } from '../components/PartyQrModal';
import { VictoryModal } from '../components/VictoryModal';
import { ReplayModal } from '../components/ReplayModal';
import { GEM_COLORS } from '../utils/gemMeta';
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
  inspectCard,
  setInspectCard,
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
  onInspectCard,
  onAdjustReturnColor,
  onSubmitGemReturn,
  onRestartEndOfGame,
  onOpenReplayArchive,
  onCloseReplayModal,
}) {
  const joinedMe = players.find((p) => p.id === playerId);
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
                    ? '당신의 턴입니다'
                    : `${currentPlayer?.name || ''} 진행 중`}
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
          <div className="setup-mode-tabs" style={{ width: '100%', justifyContent: 'space-between' }}>
            <button
              type="button"
              className={`setup-tab-btn ${mobileTab === 'gems' ? 'is-active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => setMobileTab('gems')}
            >
              보석 채집
            </button>
            <button
              type="button"
              className={`setup-tab-btn ${mobileTab === 'cards' ? 'is-active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => setMobileTab('cards')}
            >
              시장 카드
            </button>
            <button
              type="button"
              className={`setup-tab-btn ${mobileTab === 'reserved' ? 'is-active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => setMobileTab('reserved')}
            >
              킵 ({joinedMe.reserved?.length || 0})
            </button>
          </div>

          {mobileTab === 'gems' && (
            <section className="mobile-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                {GEM_COLORS.map((color) => {
                  const picked = selectedGems.filter((c) => c === color).length;
                  return (
                    <GemChip
                      key={color}
                      color={color}
                      count={gameState.gems?.[color] || 0}
                      selectedCount={picked}
                      interactive={mobileIsMyTurn}
                      disabled={!mobileIsMyTurn || (gameState.gems?.[color] || 0) === 0}
                      onClick={() => onToggleGemPick(color)}
                    />
                  );
                })}
              </div>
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
              {[3, 2, 1].map((tier) => (
                <div key={tier} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--gold-primary)', fontWeight: 700 }}>
                    {tier === 3 ? 'III단계' : tier === 2 ? 'II단계' : 'I단계'}
                  </div>
                  <div className="mobile-card-grid">
                    {(gameState.board?.[tier] || []).map((card) => (
                      <DevelopmentCard
                        key={card.id}
                        card={card}
                        affordable={canAffordCard(joinedMe, card)}
                        interactive={mobileIsMyTurn}
                        onClick={
                          mobileIsMyTurn
                            ? () =>
                                onInspectCard
                                  ? onInspectCard(card, false)
                                  : setInspectCard({ card, fromReserved: false })
                            : undefined
                        }
                      />
                    ))}
                  </div>
                </div>
              ))}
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
                      interactive={mobileIsMyTurn}
                      onClick={
                        mobileIsMyTurn
                          ? () =>
                              onInspectCard
                                ? onInspectCard(card, true)
                                : setInspectCard({ card, fromReserved: true })
                          : undefined
                      }
                    />
                  ))}
                </div>
              )}
            </section>
          )}
        </>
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
            onClose={() => setInspectCard(null)}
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
        <PartyQrModal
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
      )}

      {gameState?.status === 'finished' && (
        <VictoryModal
          key={`mob-${gameState.roomId || 'match'}-${gameState.winner?.id || 'win'}-${gameState.turnSequence || 0}`}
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
