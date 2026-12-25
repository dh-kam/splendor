import { memo, lazy, Suspense, useRef, useCallback, useEffect } from 'react';
import {
  Volume2,
  VolumeX,
  Music,
  SlidersHorizontal,
  ScrollText,
  RotateCcw,
  Home,
  X,
  Bookmark,
  Cast,
  Play,
  Bot,
  SkipForward,
} from 'lucide-react';
import {
  SplendorEmblem,
  FacetedGemSvg,
  PokerChipStack3D,
  SteamDeckStack3D,
  DevelopmentCard,
  NobleTile,
  OpponentPortraitPlaque,
} from '../components/SplendorVisuals';
import {
  VelvetAmbience,
  TabletopEffectsLayer,
  TurnCountdownSlamOverlay,
  TurnTransitionCrest,
  PortraitTurnBanner,
} from '../components/TabletopEffects';
import { AudioControlStrip } from '../components/AudioControlStrip';
import { SoundThemePopover } from '../components/SoundThemePopover';
import { TurnGlowBorder } from '../components/TurnGlowBorder';
import { CommentaryTicker } from '../components/CommentaryTicker';
import { CardActionModal } from '../components/CardActionModal';
import { ExcessGemReturnModal } from '../components/ExcessGemReturnModal';
import { ReplayModal } from '../components/ReplayModal';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';
import { GEM_META, GEM_COLORS, STEAM_TOKEN_ORDER, getPlayerPortrait } from '../utils/gemMeta';
import { getSoundTheme } from '../utils/soundThemes';
import { canAffordCard, resolveLiveInspectCard } from '../utils/cardEconomy';

const LazyVictoryModal = lazy(() =>
  import('../components/VictoryModal').then((m) => ({ default: m.VictoryModal }))
);
const LazyMcpConnectDrawer = lazy(() =>
  import('../components/McpConnectDrawer').then((m) => ({ default: m.McpConnectDrawer }))
);

const TabletopMarketZone = memo(function TabletopMarketZone({
  deckCounts,
  board,
  focusMap,
  newlyDealtIds,
  interactiveBoard,
  canInspectTabletop,
  humanPlayer,
  onReserveCard,
  onInspectCard,
}) {
  const focusedIds = new Set(Object.values(focusMap || {}));
  const newlyDealtSet = new Set(newlyDealtIds || []);
  const reserveCapReached = (humanPlayer?.reserved?.length || 0) >= 3;

  return (
    <section className="steam-market-zone" aria-label="개발 카드 시장">
      {[3, 2, 1].map((tier) => (
        <div key={tier} className="steam-tier-row" data-tier={tier}>
          <SteamDeckStack3D
            tier={tier}
            count={deckCounts?.[tier] ?? 0}
            interactive={interactiveBoard}
            disabled={!interactiveBoard || reserveCapReached}
            onClick={() => onReserveCard(null, tier)}
          />
          {(board?.[tier] || []).map((card) => {
            const isFocused = focusedIds.has(card.id);
            const affordable = interactiveBoard && canAffordCard(humanPlayer, card);
            const isNew = newlyDealtSet.has(card.id);
            return (
              <DevelopmentCard
                key={card.id}
                card={card}
                affordable={affordable}
                isFocused={isFocused}
                isNew={isNew}
                interactive={canInspectTabletop}
                onClick={canInspectTabletop ? () => onInspectCard(card, false) : undefined}
              />
            );
          })}
        </div>
      ))}
    </section>
  );
});

const TabletopChipBank = memo(function TabletopChipBank({
  gems,
  selectedGems,
  interactiveBoard,
  canAutoCancel,
  onToggleGemPick,
  onCancelAutoMode,
}) {
  return (
    <section className="steam-chip-bank-col" aria-label="보석 은행 토큰">
      {STEAM_TOKEN_ORDER.map((color) => {
        const count = gems?.[color] || 0;
        const picked = selectedGems.filter((c) => c === color).length;
        return (
          <PokerChipStack3D
            key={color}
            color={color}
            count={count}
            selectedCount={picked}
            interactive={interactiveBoard}
            disabled={!interactiveBoard}
            onClick={() => onToggleGemPick(color)}
            onAutoCancel={canAutoCancel ? () => onCancelAutoMode() : null}
          />
        );
      })}
    </section>
  );
});

const TabletopNoblesCol = memo(function TabletopNoblesCol({ nobles }) {
  return (
    <aside className="steam-nobles-col" aria-label="귀족 타일">
      {(nobles || []).map((noble, idx) => (
        <NobleTile key={noble.id} noble={noble} index={idx} />
      ))}
    </aside>
  );
});

export function TabletopView({
  viewMode,
  sandboxMode,
  isCastReceiver,
  activeRoomCode,
  shareOrigin,
  serverOrigin,
  staticMode = false,
  toastMsg,
  audio,
  fx,
  gameState,
  players,
  currentPlayer,
  humanPlayer,
  dockMerchant,
  leftOpponents,
  playerId,
  isHumanTurn,
  isHumanActiveClock,
  isTurnClockPaused,
  isTurnUrgent,
  turnRemainingSec,
  turnProgress,
  selectedGems,
  setSelectedGems,
  canSubmitGemPick,
  gemSelectionHint,
  canPassTurn = false,
  inspectCard,
  setInspectCard,
  inspectedPlayerId,
  setInspectedPlayerId,
  mustReturnGems,
  returnSelection,
  selectedReturnTotal,
  excessToReturn,
  showChronicle,
  setShowChronicle,
  confirmRestart,
  setConfirmRestart,
  confirmExit,
  setConfirmExit,
  needsExitConfirm,
  canControlActiveRoom,
  mcpRoomInfo,
  showMcpDrawer,
  setShowMcpDrawer,
  showReplayModal,
  replayInitialMatchId,
  onOpenMcpDrawer,
  onStartPartyGame,
  onInspectCard,
  onToggleGemPick,
  onRemovePickedGemAt,
  onConfirmGems,
  onBuyCard,
  onReserveCard,
  onPassTurn,
  onCancelAutoMode,
  onAdjustReturnColor,
  onSubmitGemReturn,
  onExplicitRestart,
  onEndOfGameRestart,
  onResetLocalTable,
  onReturnHomeFromTabletop,
  onReturnHomeFromVictory,
  onOpenReplayArchive,
  onCloseReplayModal,
}) {
  const showRestartConfirm = Boolean(confirmRestart && canControlActiveRoom);
  const showExitConfirm = Boolean(confirmExit && needsExitConfirm);
  const confirmDialogRef = useDialogFocusTrap(Boolean(gameState && (showRestartConfirm || showExitConfirm)));

  // Stable callback proxies so 1-Hz clockNow ticks never force memoized Market/Bank/Nobles re-renders
  const boardHandlersRef = useRef({
    onReserveCard,
    onInspectCard,
    onToggleGemPick,
    onCancelAutoMode,
  });
  useEffect(() => {
    boardHandlersRef.current = {
      onReserveCard,
      onInspectCard,
      onToggleGemPick,
      onCancelAutoMode,
    };
  });
  const stableReserveCard = useCallback((card, tier) => boardHandlersRef.current.onReserveCard?.(card, tier), []);
  const stableInspectCard = useCallback((card, fromReserved) => boardHandlersRef.current.onInspectCard?.(card, fromReserved), []);
  const stableToggleGemPick = useCallback((color) => boardHandlersRef.current.onToggleGemPick?.(color), []);
  const stableCancelAutoMode = useCallback(() => boardHandlersRef.current.onCancelAutoMode?.(), []);

  if (!gameState) {
    return (
      <main className="setup-stage">
        {toastMsg && (
          <div className="steam-toast" role="alert">
            {toastMsg}
          </div>
        )}
        <SplendorEmblem />
        <p style={{ color: 'var(--ink-secondary)' }}>르네상스 보석 테이블을 준비하는 중...</p>
        {!isCastReceiver && typeof onReturnHomeFromTabletop === 'function' && (
          <button
            type="button"
            className="btn-gilded-secondary"
            style={{ marginTop: '12px' }}
            onClick={onReturnHomeFromTabletop}
          >
            설정 화면으로 돌아가기
          </button>
        )}
      </main>
    );
  }

  const canInspectTabletop = viewMode === 'sandbox' || viewMode === 'agent';
  const interactiveBoard =
    (viewMode === 'sandbox' && sandboxMode === 'pve' && isHumanTurn) ||
    (viewMode === 'agent' && isHumanTurn);
  const dockGemTotal = dockMerchant
    ? Object.values(dockMerchant.gems || {}).reduce((a, b) => a + b, 0)
    : 0;
  const dockIsCurrent = dockMerchant && currentPlayer?.id === dockMerchant.id;

  return (
    <div
      className={`steam-tabletop ${isCastReceiver ? 'is-cast-receiver' : ''} ${interactiveBoard && selectedGems.length > 0 ? 'has-gem-pick' : ''}`}
      data-cast-receiver={isCastReceiver ? 'true' : 'false'}
    >
      <VelvetAmbience />
      <TabletopEffectsLayer
        flyingChips={fx.flyingChips}
        flyingCards={fx.flyingCards}
        sparkles={fx.sparkles}
        scorePops={fx.scorePops}
        banner={fx.fxBanner}
        turnTransition={fx.turnTransition}
        showTurnCrest={false}
      />

      {/* Live Omniscient AI Broadcast Commentary Ribbon */}
      <CommentaryTicker commentary={gameState.commentary || []} />

      {/* Agent Room Lobby Floating Control Strip */}
      {viewMode === 'agent' && gameState.status === 'lobby' && (
        <div className="agent-lobby-strip" data-testid="agent-lobby-strip">
          <span>
            <Bot size={14} aria-hidden="true" /> MCP 방 <strong className="numeric">{activeRoomCode}</strong> 대기 중
          </span>
          <button type="button" className="mcp-copy-btn is-sm" onClick={onOpenMcpDrawer}>
            연결 토큰 보기
          </button>
          <button
            type="button"
            className="floating-confirm-btn"
            style={{ padding: '5px 12px', fontSize: '0.8rem' }}
            onClick={onStartPartyGame}
          >
            <Play size={13} aria-hidden="true" /> 대전 시작
          </button>
        </div>
      )}

      {/* TOP IN-GAME AUDIO & ROOM STATUS BAR */}
      {!isCastReceiver ? (
        <AudioControlStrip
          variant="tabletop"
          audio={audio}
          renderPopover={false}
          onSettingsOpenSideEffect={() => setShowChronicle(false)}
          leftSlot={
            viewMode === 'tv' && activeRoomCode ? (
              <div className="tv-room-code-badge is-inline" data-testid="tv-room-code-badge">
                <span>방 {activeRoomCode}</span>
              </div>
            ) : null
          }
        />
      ) : (
        viewMode === 'tv' &&
        activeRoomCode && (
          <div className="tv-room-code-badge" data-testid="tv-room-code-badge">
            <Cast size={13} aria-hidden="true" />
            <span>방 {activeRoomCode}</span>
          </div>
        )
      )}

      {/* MAIN VELVET PLAYMAT: Left Opponents | Center 3x5 Market | Right Poker Chips | Far-Right Nobles */}
      <main className="steam-playmat" aria-label="스플렌더 게임 테이블">
        {/* 1. LEFT EDGE: OPPONENT PORTRAIT PLAQUES */}
        <aside className="steam-opponents-col" aria-label="상대 상인 현황">
          {leftOpponents.map((opp, idx) => {
            const oppIsActive = gameState.status === 'playing' && currentPlayer?.id === opp.id;
            return (
              <OpponentPortraitPlaque
                key={opp.id}
                player={opp}
                index={idx + 1}
                isActive={oppIsActive}
                isInspected={inspectedPlayerId === opp.id}
                scorePulse={fx.scorePulseIds.includes(opp.id)}
                turnRemainingSec={oppIsActive ? turnRemainingSec : null}
                turnProgress={oppIsActive ? turnProgress : 1}
                isTurnUrgent={oppIsActive && isTurnUrgent}
                onClick={
                  sandboxMode === 'spec' || viewMode === 'tv'
                    ? () => setInspectedPlayerId(opp.id)
                    : undefined
                }
              />
            );
          })}
        </aside>

        {/* DEDICATED IN-FLOW NOTICE LANE */}
        <div className="tabletop-notice-lane" data-notice-lane="true">
          {fx.turnTransition && !fx.turnTransition.hideCrest && (
            <TurnTransitionCrest transition={fx.turnTransition} />
          )}
          {fx.opponentWhisper && (
            <div
              key={fx.opponentWhisper.id}
              className="opponent-action-whisper is-in-lane"
              role="status"
              aria-live="polite"
              data-opponent-whisper="true"
            >
              {fx.opponentWhisper.playerName && (
                <>
                  <span className="opponent-whisper-actor">{fx.opponentWhisper.playerName}</span>
                  <span className="opponent-whisper-sep" aria-hidden="true">·</span>
                </>
              )}
              <span className="opponent-whisper-text">{fx.opponentWhisper.text}</span>
            </div>
          )}
          {isHumanActiveClock && isTurnUrgent && (
            <TurnCountdownSlamOverlay
              secondsLeft={turnRemainingSec}
              lifted={selectedGems.length > 0}
              autoMode={Boolean(humanPlayer?.autoMode)}
              onCancelAutoMode={
                humanPlayer && !humanPlayer.isAi && humanPlayer.autoMode
                  ? () => onCancelAutoMode()
                  : null
              }
            />
          )}
          {toastMsg && (
            <div className="steam-toast" role="alert">
              {toastMsg}
            </div>
          )}
        </div>

        {/* 2. CENTER: 3x5 DEVELOPMENT CARD MARKET ON OPEN VELVET (memoized against 1Hz clock ticks) */}
        <TabletopMarketZone
          deckCounts={gameState.deckCounts}
          board={gameState.board}
          focusMap={gameState.focusMap}
          newlyDealtIds={fx.newlyDealtIds}
          interactiveBoard={interactiveBoard}
          canInspectTabletop={canInspectTabletop}
          humanPlayer={humanPlayer}
          onReserveCard={stableReserveCard}
          onInspectCard={stableInspectCard}
        />

        {/* 3. RIGHT-CENTER: VERTICAL 3D STACKED POKER CHIP COLUMN (memoized against 1Hz clock ticks) */}
        <TabletopChipBank
          gems={gameState.gems}
          selectedGems={selectedGems}
          interactiveBoard={interactiveBoard}
          canAutoCancel={Boolean(humanPlayer && !humanPlayer.isAi && humanPlayer.autoMode)}
          onToggleGemPick={stableToggleGemPick}
          onCancelAutoMode={stableCancelAutoMode}
        />

        {/* 4. FAR-RIGHT: VERTICAL SQUARE NOBLE TILES (memoized against 1Hz clock ticks) */}
        <TabletopNoblesCol nobles={gameState.nobles} />
      </main>

      {/* FLOATING GEM SELECTION CONFIRM BAR */}
      {interactiveBoard && selectedGems.length > 0 && (
        <div
          className={`floating-gem-bar ${canSubmitGemPick ? 'is-ready' : 'is-incomplete'}`}
          role="region"
          aria-label="선택한 보석 확정"
        >
          <div className="floating-gem-main">
            <div className="floating-gem-picks">
              {selectedGems.map((color, idx) => (
                <button
                  key={`${color}-${idx}`}
                  type="button"
                  className={`picked-chip-pill cost-${color}`}
                  onClick={() => onRemovePickedGemAt(idx)}
                  title="클릭하여 선택 해제"
                >
                  <FacetedGemSvg color={color} size={15} />
                  <span>{GEM_META[color]?.short}</span>
                  <X size={12} />
                </button>
              ))}
            </div>

            <div className="floating-gem-actions">
              <button
                type="button"
                className="floating-confirm-btn"
                disabled={!canSubmitGemPick}
                onClick={onConfirmGems}
                data-confirm-gems="true"
                title={!canSubmitGemPick ? gemSelectionHint : '선택한 보석 가져오기'}
              >
                보석 가져오기
              </button>

              <button
                type="button"
                className="floating-cancel-btn"
                onClick={() => setSelectedGems([])}
              >
                취소
              </button>
            </div>
          </div>

          <span
            className={`floating-gem-hint ${canSubmitGemPick ? 'is-ready' : 'is-guide'}`}
            data-gem-hint="true"
            role={!canSubmitGemPick ? 'status' : undefined}
            aria-live={!canSubmitGemPick ? 'polite' : undefined}
          >
            {gemSelectionHint}
          </span>
        </div>
      )}

      {/* PASS TURN BAR (only when zero legal actions exist: empty bank + 3 reserves + 0 affordable cards) */}
      {canPassTurn && selectedGems.length === 0 && (
        <div className="floating-gem-bar" role="region" aria-label="턴 패스 안내">
          <span className="floating-gem-hint is-guide">
            가능한 보석 채집·카드 구매·킵이 없어 턴을 패스할 수 있습니다.
          </span>
          <button
            type="button"
            className="floating-confirm-btn"
            onClick={onPassTurn}
            data-pass-turn="true"
          >
            <SkipForward size={14} style={{ verticalAlign: '-2px', marginRight: '4px' }} />
            턴 패스
          </button>
        </div>
      )}

      {/* CHRONICLE LOG POPOVER */}
      {showChronicle && (
        <aside className="chronicle-popover" aria-label="길드 기록">
          <div className="chronicle-header">
            <span>길드 연대기</span>
            <button
              type="button"
              className="dock-icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => setShowChronicle(false)}
              aria-label="길드 기록 닫기"
            >
              <X size={15} />
            </button>
          </div>
          <div className="chronicle-list">
            {(gameState.logs || []).length === 0 ? (
              <div className="chronicle-item">아직 기록이 없습니다.</div>
            ) : (
              gameState.logs.map((entry, idx) => {
                const key = typeof entry === 'object' && entry?.id ? entry.id : idx;
                const time = typeof entry === 'object' ? entry?.time : null;
                const text = typeof entry === 'string' ? entry : entry?.text || '';
                return (
                  <div key={key} className="chronicle-item">
                    {time && (
                      <span style={{ color: 'var(--ink-muted)', marginRight: '6px', fontSize: '0.72rem' }}>
                        [{time}]
                      </span>
                    )}
                    <span>{text}</span>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* SOUND THEME POPOVER */}
      {audio.showSoundPanel && (
        <SoundThemePopover
          soundTheme={audio.soundTheme}
          onSelectTheme={audio.handleSelectSoundTheme}
          bgmEnabled={audio.bgmEnabled}
          onToggleBgm={audio.handleToggleBgm}
          bgmVolume={audio.bgmVolume}
          onBgmVolumeChange={audio.handleBgmVolumeChange}
          muted={audio.muted}
          onToggleMute={audio.toggleMute}
          volume={audio.soundVolume}
          onVolumeChange={audio.handleVolumeChange}
          onClose={() => audio.setShowSoundPanel(false)}
          placement={audio.soundPanelPlacement}
        />
      )}

      {/* BOTTOM HORIZONTAL MERCHANT DOCK */}
      <footer
        className={`steam-bottom-dock ${dockIsCurrent && gameState.status === 'playing' ? 'is-my-turn' : ''} ${dockIsCurrent && isTurnUrgent ? 'is-urgent' : ''} ${dockMerchant?.autoMode && !dockMerchant?.isAi ? 'is-auto-mode' : ''}`}
        aria-label="내 상인 트레이"
        data-dock-merchant={dockMerchant?.id || ''}
        data-dock-auto={dockMerchant?.autoMode && !dockMerchant?.isAi ? 'true' : 'false'}
      >
        <TurnGlowBorder
          active={Boolean(dockIsCurrent && gameState.status === 'playing')}
          rx={10}
          inset={3}
          urgent={Boolean(dockIsCurrent && isTurnUrgent)}
        />

        {/* Dock Left: Merchant Portrait & Prestige Medal */}
        {dockMerchant ? (
          <div className="dock-merchant-identity">
            {((viewMode === 'sandbox' && sandboxMode === 'pve') || viewMode === 'agent') &&
              gameState.status === 'playing' &&
              dockIsCurrent &&
              !dockMerchant.isAi &&
              dockMerchant.seatType !== 'mcp-agent' && (
                <PortraitTurnBanner
                  key={`your-turn-${gameState.turnSequence ?? 0}`}
                  turnSequence={gameState.turnSequence}
                  urgent={Boolean(isTurnUrgent)}
                />
              )}
            <div className="dock-avatar-wrap">
              <div className="dock-avatar-frame">
                <img
                  src={getPlayerPortrait(dockMerchant, 0)}
                  alt={dockMerchant.name}
                  className="dock-avatar-img"
                />
              </div>
              {!dockMerchant.isAi && dockMerchant.autoMode && (
                <button
                  type="button"
                  className="auto-mode-badge is-dock-crest"
                  data-auto-mode="true"
                  onClick={dockMerchant.id === humanPlayer?.id ? () => onCancelAutoMode() : undefined}
                  disabled={dockMerchant.id !== humanPlayer?.id}
                  title="AUTO 모드 활성화 (10초 후 자동 선택 · 클릭하거나 보석/카드 선택 시 해제)"
                  aria-label="AUTO 모드 활성화 중, 클릭하여 자동 모드 해제"
                >
                  <span className="auto-mode-dot" aria-hidden="true" />
                  <span>AUTO</span>
                </button>
              )}
            </div>

            <div className="dock-merchant-info">
              <div className="dock-name-row">
                <span className="dock-merchant-name">
                  {dockMerchant.name.replace(' (AI)', '')}
                </span>
                <div
                  className={`prestige-medal is-sm ${fx.scorePulseIds.includes(dockMerchant.id) ? 'is-score-pop' : ''}`}
                  aria-label={`현재 승점 ${dockMerchant.points}점`}
                >
                  {dockMerchant.points}
                </div>
                {dockIsCurrent && gameState.status === 'playing' && turnRemainingSec !== null && (
                  <span
                    className={`turn-timer-pill numeric ${isTurnUrgent ? 'is-urgent' : ''}`}
                    data-turn-timer="dock"
                    data-turn-paused={isTurnClockPaused ? 'true' : 'false'}
                    title={
                      dockMerchant.autoMode && !dockMerchant.isAi
                        ? 'AUTO 모드: 10초 후 자동 선택 (터치 시 해제)'
                        : '턴 제한 시간 30초 (초과 시 AUTO 모드 전환)'
                    }
                  >
                    {turnRemainingSec}s
                  </span>
                )}
                {!dockMerchant.isAi && dockMerchant.autoMode && (
                  <button
                    type="button"
                    className="auto-mode-badge is-sm is-dock-inline"
                    data-auto-mode-inline="true"
                    onClick={dockMerchant.id === humanPlayer?.id ? () => onCancelAutoMode() : undefined}
                    disabled={dockMerchant.id !== humanPlayer?.id}
                    title="AUTO 모드 활성화 (10초 후 자동 선택 · 클릭하거나 보석/카드 선택 시 해제)"
                    aria-label="AUTO 모드 활성화 중, 클릭하여 자동 모드 해제"
                  >
                    <span className="auto-mode-dot" aria-hidden="true" />
                    <span>AUTO</span>
                  </button>
                )}
              </div>

              {!dockMerchant.isAi &&
              dockMerchant.autoMode &&
              dockMerchant.id === humanPlayer?.id &&
              gameState.status !== 'finished' ? (
                <button
                  type="button"
                  className={`dock-turn-status is-auto is-auto-trigger ${interactiveBoard ? 'is-turn' : ''}`}
                  onClick={() => onCancelAutoMode()}
                  data-auto-status-cancel="true"
                  title="클릭하여 AUTO 모드 해제"
                >
                  {interactiveBoard ? (
                    <>
                      <span className="dock-turn-status-full">
                        {`AUTO · ${turnRemainingSec ?? 10}초 후 자동 선택 (터치 해제)`}
                      </span>
                      <span className="dock-turn-status-compact">
                        {`${turnRemainingSec ?? 10}초 후 자동 · 터치 해제`}
                      </span>
                    </>
                  ) : mustReturnGems ? (
                    <>
                      <span className="dock-turn-status-full">AUTO · 초과 보석 반납 대기</span>
                      <span className="dock-turn-status-compact">초과 보석 반납 대기</span>
                    </>
                  ) : (
                    <>
                      <span className="dock-turn-status-full">
                        {`AUTO 대기 · ${currentPlayer?.name?.replace(' (AI)', '') || '상대'} 차례 (터치 해제)`}
                      </span>
                      <span className="dock-turn-status-compact">AUTO 대기 · 터치 해제</span>
                    </>
                  )}
                </button>
              ) : (
                <span
                  className={`dock-turn-status ${interactiveBoard ? 'is-turn' : ''} ${!dockMerchant.isAi && dockMerchant.autoMode ? 'is-auto' : ''}`}
                >
                  {gameState.status === 'finished' ? (
                    '대전 종료'
                  ) : !dockMerchant.isAi && dockMerchant.autoMode ? (
                    interactiveBoard ? (
                      <>
                        <span className="dock-turn-status-full">
                          {`AUTO · ${turnRemainingSec ?? 10}초 후 자동 선택 (터치 해제)`}
                        </span>
                        <span className="dock-turn-status-compact">
                          {`${turnRemainingSec ?? 10}초 후 자동 · 터치 해제`}
                        </span>
                      </>
                    ) : mustReturnGems ? (
                      <>
                        <span className="dock-turn-status-full">AUTO · 초과 보석 반납 대기</span>
                        <span className="dock-turn-status-compact">초과 보석 반납 대기</span>
                      </>
                    ) : (
                      <>
                        <span className="dock-turn-status-full">
                          {`AUTO 대기 · ${currentPlayer?.name?.replace(' (AI)', '') || '상대'} 차례`}
                        </span>
                        <span className="dock-turn-status-compact">
                          {`대기 중 · ${currentPlayer?.name?.replace(' (AI)', '') || '상대'} 차례`}
                        </span>
                      </>
                    )
                  ) : interactiveBoard ? (
                    isTurnUrgent ? (
                      `${turnRemainingSec}초 후 자동 선택!`
                    ) : (
                      '당신의 턴 · 보석·카드 선택'
                    )
                  ) : sandboxMode === 'spec' ? (
                    `AI 관전 중 · ${currentPlayer?.name?.replace(' (AI)', '') || ''} 차례`
                  ) : dockIsCurrent ? (
                    mustReturnGems ? (
                      '초과 보석 반납 필요'
                    ) : (
                      '진행 중'
                    )
                  ) : (
                    `${currentPlayer?.name?.replace(' (AI)', '') || '상대'} 차례`
                  )}
                </span>
              )}

              {dockIsCurrent && gameState.status === 'playing' && turnRemainingSec !== null && (
                <div className={`turn-timer-track is-dock ${isTurnUrgent ? 'is-urgent' : ''}`} aria-hidden="true">
                  <div
                    className="turn-timer-fill"
                    style={{ width: `${Math.max(0, Math.min(100, turnProgress * 100))}%` }}
                  />
                </div>
              )}
            </div>
          </div>
        ) : (
          <div />
        )}

        {/* Dock Center: 5 Bonus Card Stacks + Held Chips + Gold Joker */}
        {dockMerchant ? (
          <div className="dock-economy-board">
            {GEM_COLORS.map((color) => {
              const disc = dockMerchant.discounts?.[color] || 0;
              const chip = dockMerchant.gems?.[color] || 0;
              return (
                <div
                  key={color}
                  className="dock-color-slot"
                  data-dock-color={color}
                  title={`${GEM_META[color].label} · 영구 보너스 ${disc}, 보유 보석 ${chip}`}
                  aria-label={`${GEM_META[color].label} 영구 할인 ${disc}, 보유 보석 ${chip}`}
                >
                  <div className={`dock-bonus-card cost-${color} ${disc === 0 ? 'is-zero' : ''} numeric`}>
                    <span className="econ-symbol" aria-hidden="true">{GEM_META[color].symbol}</span>
                    <span>{disc}</span>
                  </div>
                  <div className="dock-chip-pill">
                    <span className={`dock-chip-circle cost-${color} ${chip === 0 ? 'is-zero' : ''} numeric`}>
                      {chip}
                    </span>
                  </div>
                </div>
              );
            })}

            <div
              className="dock-gold-slot"
              data-dock-gold="true"
              title={`황금 조커 토큰 ${dockMerchant.gems?.gold || 0}개`}
            >
              <span className="dock-gold-label">황금</span>
              <span
                className={`dock-chip-circle cost-gold ${(dockMerchant.gems?.gold || 0) === 0 ? 'is-zero' : ''} numeric`}
              >
                {dockMerchant.gems?.gold || 0}
              </span>
              <span className={`dock-cap-readout numeric ${dockGemTotal > 10 ? 'is-over' : ''}`}>
                보석 {dockGemTotal}/10
              </span>
            </div>
          </div>
        ) : (
          <div />
        )}

        {/* Dock Right-Center: 3 Reserved Card Mini-Slots */}
        <div className="dock-reserved-tray" data-dock-reserved="true" aria-label="킵한 카드 슬롯">
          {[0, 1, 2].map((slotIdx) => {
            const rCard = dockMerchant?.reserved?.[slotIdx];
            if (!rCard) {
              return (
                <div key={slotIdx} className="dock-reserved-empty" aria-label={`빈 킵 슬롯 ${slotIdx + 1}`}>
                  <Bookmark size={14} />
                  <span>킵 {slotIdx + 1}</span>
                </div>
              );
            }
            const canBuyRes =
              interactiveBoard &&
              dockMerchant?.id === humanPlayer?.id &&
              canAffordCard(humanPlayer, rCard);
            return (
              <DevelopmentCard
                key={rCard.id + slotIdx}
                card={rCard}
                compact
                affordable={canBuyRes}
                interactive={canInspectTabletop && rCard.id !== 'secret'}
                onClick={
                  canInspectTabletop && rCard.id !== 'secret'
                    ? () => onInspectCard(rCard, true)
                    : undefined
                }
              />
            );
          })}
        </div>

        {/* Dock Far-Right: Compact Tabletop Utility Controls */}
        <div className="dock-utils">
          <button
            type="button"
            className={`dock-icon-btn dock-audio-dup-btn ${audio.bgmEnabled ? 'is-active' : 'is-bgm-off'}`}
            onClick={audio.handleToggleBgm}
            data-bgm-toggle="true"
            aria-pressed={audio.bgmEnabled && audio.bgmPlaying}
            title={
              audio.bgmEnabled
                ? audio.bgmPlaying
                  ? '배경음악 끄기 (B)'
                  : '클릭하여 배경음악 재생 시작 (B)'
                : '배경음악 켜기 (B)'
            }
            aria-label={audio.bgmEnabled && audio.bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
          >
            <Music size={18} />
          </button>

          <button
            type="button"
            className={`dock-icon-btn dock-audio-dup-btn ${audio.muted ? '' : 'is-active'}`}
            onClick={audio.toggleMute}
            data-sfx-toggle="true"
            aria-pressed={!audio.muted}
            title={audio.muted ? '효과음 켜기 (M)' : '효과음 끄기 (M)'}
            aria-label={audio.muted ? '효과음 켜기' : '효과음 끄기'}
          >
            {audio.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>

          <button
            type="button"
            className={`dock-icon-btn dock-audio-dup-btn ${audio.showSoundPanel ? 'is-active' : ''}`}
            onClick={() => {
              audio.openSoundPanelAt('dock');
              setShowChronicle(false);
            }}
            data-sound-settings="true"
            title={`음향 설정 · 테마 (${getSoundTheme(audio.soundTheme).name})`}
            aria-label="르네상스 음향 테마 및 음량 설정"
            aria-expanded={audio.showSoundPanel}
          >
            <SlidersHorizontal size={17} />
          </button>

          <button
            type="button"
            className={`dock-icon-btn ${showChronicle ? 'is-active' : ''}`}
            onClick={() => {
              setShowChronicle((v) => !v);
              audio.setShowSoundPanel(false);
            }}
            title="길드 연대기 (기록)"
            aria-label="길드 기록 열기"
            aria-expanded={showChronicle}
          >
            <ScrollText size={18} />
          </button>

          {(viewMode === 'agent' || mcpRoomInfo) && (
            <button
              type="button"
              className={`dock-icon-btn ${showMcpDrawer ? 'is-active' : ''}`}
              onClick={onOpenMcpDrawer}
              data-testid="dock-mcp-btn"
              title="MCP AI 에이전트 · 중계 연결 토큰"
              aria-label="MCP 연결 정보 열기"
              aria-expanded={showMcpDrawer}
            >
              <Bot size={18} />
            </button>
          )}

          {!isCastReceiver && (
            <>
              {canControlActiveRoom && (
                <button
                  type="button"
                  className={`dock-icon-btn ${showRestartConfirm ? 'is-active' : ''}`}
                  aria-expanded={showRestartConfirm}
                  onClick={() => {
                    setConfirmExit(false);
                    audio.setShowSoundPanel(false);
                    setShowChronicle(false);
                    setConfirmRestart((prev) => !prev);
                  }}
                  title="새 게임 다시 시작"
                  aria-label="새 게임 다시 시작"
                >
                  <RotateCcw size={18} />
                </button>
              )}

              <button
                type="button"
                className={`dock-icon-btn ${showExitConfirm ? 'is-active' : ''}`}
                aria-expanded={needsExitConfirm ? showExitConfirm : undefined}
                onClick={() => {
                  if (needsExitConfirm) {
                    setConfirmRestart(false);
                    audio.setShowSoundPanel(false);
                    setShowChronicle(false);
                    setConfirmExit((prev) => !prev);
                    return;
                  }
                  onReturnHomeFromTabletop();
                }}
                title="설정 화면으로 돌아가기"
                aria-label="설정 화면으로 돌아가기"
              >
                <Home size={18} />
              </button>
            </>
          )}
        </div>
      </footer>

      {/* RESTART / EXIT CONFIRMATION OVERLAY MODAL */}
      {(showRestartConfirm || showExitConfirm) && (
        <div
          className="steam-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={showRestartConfirm ? '새 게임 다시 시작 확인' : '설정 화면 이동 확인'}
          data-confirm-restart={showRestartConfirm ? 'true' : undefined}
          data-confirm-exit={showExitConfirm ? 'true' : undefined}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setConfirmRestart(false);
              setConfirmExit(false);
            }
          }}
        >
          <div ref={confirmDialogRef} tabIndex={-1} className="steam-modal-card dock-confirm-modal">
            <div className="modal-header-row">
              <h2 className="modal-title">
                {showRestartConfirm ? '새 게임 다시 시작' : '설정 화면으로 돌아가기'}
              </h2>
              <button
                type="button"
                className="dock-icon-btn"
                style={{ width: 30, height: 30 }}
                onClick={() => {
                  setConfirmRestart(false);
                  setConfirmExit(false);
                }}
                aria-label="창 닫기"
              >
                <X size={16} />
              </button>
            </div>
            <p className="dock-confirm-modal-message">
              {showRestartConfirm
                ? '현재 게임을 초기화하고 새 게임을 시작할까요? 진행 상황이 사라집니다.'
                : '게임을 종료하고 설정으로 돌아갈까요? 진행 상황이 사라집니다.'}
            </p>
            <div className="dock-confirm-modal-actions">
              <button
                type="button"
                className="dock-confirm-modal-yes"
                data-confirm-restart-yes={showRestartConfirm ? 'true' : undefined}
                data-confirm-exit-yes={showExitConfirm ? 'true' : undefined}
                onClick={showRestartConfirm ? onExplicitRestart : onReturnHomeFromTabletop}
              >
                확인
              </button>
              <button
                type="button"
                className="dock-confirm-modal-no"
                data-confirm-restart-no={showRestartConfirm ? 'true' : undefined}
                data-confirm-exit-no={showExitConfirm ? 'true' : undefined}
                onClick={() => {
                  setConfirmRestart(false);
                  setConfirmExit(false);
                }}
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CARD DETAIL / ACTION MODAL */}
      {inspectCard && (() => {
        const modalPlayer = humanPlayer || dockMerchant;
        const liveCard = resolveLiveInspectCard(gameState, modalPlayer, inspectCard);
        if (!liveCard) return null;
        return (
          <CardActionModal
            card={liveCard}
            fromReserved={inspectCard.fromReserved}
            player={modalPlayer}
            canAct={interactiveBoard}
            onBuy={() => onBuyCard(liveCard)}
            onReserve={() => onReserveCard(liveCard)}
            onClose={() => setInspectCard(null)}
          />
        );
      })()}

      {/* EXCESS GEM RETURN MODAL (>10 TOKENS) */}
      {mustReturnGems && humanPlayer && (
        <ExcessGemReturnModal
          player={humanPlayer}
          returnSelection={returnSelection}
          selectedReturnTotal={selectedReturnTotal}
          excessToReturn={excessToReturn}
          onAdjustColor={onAdjustReturnColor}
          onSubmit={onSubmitGemReturn}
        />
      )}

      {/* ELABORATE VICTORY CEREMONY OVERLAY */}
      {gameState.status === 'finished' && (
        <Suspense fallback={null}>
          <LazyVictoryModal
            key={`${gameState.roomId || 'match'}-${gameState.matchEpoch || 1}-${gameState.winner?.id || 'win'}`}
            winner={gameState.winner}
            winners={gameState.winners || []}
            players={players}
            myId={playerId}
            muted={audio.muted}
            lastSavedMatchId={gameState.lastSavedMatchId}
            onOpenReplay={(mid) => onOpenReplayArchive(mid)}
            onRestart={canControlActiveRoom ? onEndOfGameRestart : undefined}
            onReturnHome={onResetLocalTable || onReturnHomeFromVictory}
          />
        </Suspense>
      )}

      {/* MCP AI AGENT & COMMENTATOR CONNECTION DRAWER */}
      {showMcpDrawer && mcpRoomInfo && (
        <Suspense fallback={null}>
          <LazyMcpConnectDrawer
            mcpInfo={mcpRoomInfo}
            players={players}
            shareOrigin={shareOrigin}
            gameStatus={gameState.status}
            onStartMatch={onStartPartyGame}
            onClose={() => setShowMcpDrawer(false)}
          />
        </Suspense>
      )}

      {/* MATCH REPLAY & STRATEGIC ANALYSIS MODAL */}
      {showReplayModal && (
        <ReplayModal
          apiOrigin={serverOrigin}
          initialMatchId={replayInitialMatchId}
          staticMode={staticMode}
          onClose={onCloseReplayModal}
        />
      )}
    </div>
  );
}
