import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import {
  Plus,
  Compass,
  Tv,
  Smartphone,
  QrCode,
  Bot,
  Cpu,
  User,
  Clock,
  Radio,
  Trash2,
  Sparkles,
} from 'lucide-react';
import { SplendorEmblem } from '../components/SplendorVisuals';
import { VelvetAmbience } from '../components/TabletopEffects';
import { SetupPortraitCard } from '../components/SetupPortraitCard';
import { SetupRenaissanceBackdrop } from '../components/SetupRenaissanceBackdrop';
import { AudioControlStrip } from '../components/AudioControlStrip';
import { ReplayModal } from '../components/ReplayModal';
import { PORTRAITS, pub } from '../utils/gemMeta';
import { MAX_PARTY_PLAYERS, sanitizeRoomCodeInput } from '../utils/castBridge';

const LazyAgentSettingsModal = lazy(() =>
  import('../components/AgentSettingsModal').then((m) => ({ default: m.AgentSettingsModal }))
);

const SETUP_SPEC_SEATS = [
  {
    name: '로렌초',
    role: 'AI 상인',
    img: PORTRAITS.lorenzo,
    videoSrc: pub('videos/portrait_lorenzo_gesture.mp4'),
    portraitPos: '50% 40%',
    isHuman: false,
  },
  {
    name: '베아트리체',
    role: 'AI 상인',
    img: PORTRAITS.beatrice,
    videoSrc: pub('videos/portrait_beatrice_gesture.mp4?v=3'),
    portraitPos: '50% 22%',
    isHuman: false,
  },
  {
    name: '코시모',
    role: 'AI 상인',
    img: PORTRAITS.cosimo,
    videoSrc: pub('videos/portrait_cosimo_gesture.mp4'),
    portraitPos: '50% 28%',
    isHuman: false,
  },
  {
    name: '이사벨라',
    role: 'AI 상인',
    img: PORTRAITS.duchess,
    videoSrc: null,
    portraitPos: '50% 20%',
    isHuman: false,
  },
];

const SETUP_PVE_SEATS = [
  {
    name: '베네치아 상인',
    role: '플레이어',
    img: PORTRAITS.player,
    videoSrc: pub('videos/portrait_player_gesture.mp4'),
    portraitPos: '50% 24%',
    isHuman: true,
  },
  {
    name: '로렌초',
    role: 'AI 상인',
    img: PORTRAITS.lorenzo,
    videoSrc: pub('videos/portrait_lorenzo_gesture.mp4'),
    portraitPos: '50% 40%',
    isHuman: false,
  },
  {
    name: '베아트리체',
    role: 'AI 상인',
    img: PORTRAITS.beatrice,
    videoSrc: pub('videos/portrait_beatrice_gesture.mp4?v=3'),
    portraitPos: '50% 22%',
    isHuman: false,
  },
  {
    name: '코시모',
    role: 'AI 상인',
    img: PORTRAITS.cosimo,
    videoSrc: pub('videos/portrait_cosimo_gesture.mp4'),
    portraitPos: '50% 28%',
    isHuman: false,
  },
];

export function SetupView({
  toastMsg,
  audio,
  setupTab,
  setSetupTab,
  setupCount,
  setSetupCount,
  playerName,
  setPlayerName,
  joinRoomInput,
  setJoinRoomInput,
  agentRegistry,
  onRegistryUpdated,
  seatProfileMap,
  onAssignSeatProfile,
  showAgentSettings,
  setShowAgentSettings,
  agentSeats,
  agentTimeoutMs,
  setAgentTimeoutMs,
  onUpdateAgentSeat,
  onAddAgentSeat,
  onRemoveAgentSeat,
  onCreateAgentRoom,
  onCreatePartyRoom,
  onJoinPartyRoom,
  onOpenTvForRoom,
  onLaunchSandboxGame,
  onOpenReplayArchive,
  showReplayModal,
  replayInitialMatchId,
  onCloseReplayModal,
  serverOrigin,
  staticMode = false,
}) {
  const [spotlightSeatIdx, setSpotlightSeatIdx] = useState(null);
  const spotlightRestTimerRef = useRef(null);
  const lastSpotlightSeatRef = useRef(-1);
  const startButtonPointerRef = useRef(null);

  // Title-screen portrait spotlight scheduler: starts static, highlights one card at a time
  useEffect(() => {
    if (spotlightRestTimerRef.current) {
      clearTimeout(spotlightRestTimerRef.current);
      spotlightRestTimerRef.current = null;
    }
    if (setupTab === 'local' || setupTab === 'mcp') {
      return undefined;
    }

    const playableCount = setupTab === 'spec' ? Math.min(setupCount, 3) : setupCount;
    if (spotlightSeatIdx !== null && spotlightSeatIdx < playableCount) {
      return undefined;
    }

    const delayMs = lastSpotlightSeatRef.current < 0 ? 1100 : 1400;
    spotlightRestTimerRef.current = setTimeout(() => {
      const nextIdx = (lastSpotlightSeatRef.current + 1) % playableCount;
      lastSpotlightSeatRef.current = nextIdx;
      setSpotlightSeatIdx(nextIdx);
    }, delayMs);

    return () => {
      if (spotlightRestTimerRef.current) {
        clearTimeout(spotlightRestTimerRef.current);
        spotlightRestTimerRef.current = null;
      }
    };
  }, [setupTab, setupCount, spotlightSeatIdx]);

  const handleSpotlightComplete = useCallback((finishedIdx) => {
    lastSpotlightSeatRef.current = finishedIdx;
    setSpotlightSeatIdx((curr) => (curr === finishedIdx ? null : curr));
  }, []);

  const handleRequestSpotlight = useCallback((targetIdx) => {
    if (spotlightRestTimerRef.current) {
      clearTimeout(spotlightRestTimerRef.current);
      spotlightRestTimerRef.current = null;
    }
    lastSpotlightSeatRef.current = targetIdx;
    setSpotlightSeatIdx((curr) => (curr === targetIdx ? curr : targetIdx));
  }, []);

  const handleRemoveFourthSeat = useCallback(() => {
    setSetupCount(3);
    setSpotlightSeatIdx((curr) => (curr === 3 ? null : curr));
  }, [setSetupCount]);

  const nobleRuleCount = setupCount === 4 ? 5 : 4;
  const gemRuleCount = setupCount === 4 ? 7 : 5;
  const seatConfigs = setupTab === 'spec' ? SETUP_SPEC_SEATS : SETUP_PVE_SEATS;
  const assignableSandboxProfiles = (agentRegistry?.profiles || []).filter(
    (p) => p.verified && (p.provider === 'builtin' || p.provider === 'gemini')
  );
  const verifiedGeminiProfiles = assignableSandboxProfiles.filter((p) => p.provider === 'gemini');
  const hasVerifiedGemini = verifiedGeminiProfiles.length > 0;
  const modeKey = setupTab === 'spec' ? 'spec' : 'pve';

  const triggerLaunch = () => {
    startButtonPointerRef.current = null;
    onLaunchSandboxGame(modeKey, setupCount);
  };

  return (
    <main className="setup-stage">
      <SetupRenaissanceBackdrop />
      <VelvetAmbience variant="setup" />
      {toastMsg && (
        <div className="steam-toast" role="alert">
          {toastMsg}
        </div>
      )}

      <AudioControlStrip
        variant="setup"
        audio={audio}
        onOpenAgentSettings={
          staticMode
            ? undefined
            : () => {
                audio.setShowSoundPanel(false);
                setShowAgentSettings(true);
              }
        }
        verifiedGeminiCount={staticMode ? 0 : verifiedGeminiProfiles.length}
        onOpenReplayArchive={(mid) => {
          audio.setShowSoundPanel(false);
          onOpenReplayArchive(mid);
        }}
      />

      <div className="setup-top-bar">
        <SplendorEmblem />
        <div className="setup-mode-tabs" role="tablist" aria-label="게임 모드 선택">
          <button
            type="button"
            role="tab"
            aria-selected={setupTab === 'pve'}
            className={`setup-tab-btn ${setupTab === 'pve' ? 'is-active' : ''}`}
            onClick={() => setSetupTab('pve')}
          >
            솔로 대전 (1인 vs AI)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={setupTab === 'spec'}
            className={`setup-tab-btn ${setupTab === 'spec' ? 'is-active' : ''}`}
            onClick={() => setSetupTab('spec')}
          >
            AI 관전
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={setupTab === 'mcp'}
            className={`setup-tab-btn ${setupTab === 'mcp' ? 'is-active' : ''}`}
            data-testid="setup-tab-mcp"
            onClick={() => setSetupTab('mcp')}
          >
            MCP 에이전트
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={setupTab === 'local'}
            className={`setup-tab-btn ${setupTab === 'local' ? 'is-active' : ''}`}
            onClick={() => setSetupTab('local')}
          >
            TV · 모바일 로컬
          </button>
        </div>
      </div>

      {setupTab === 'local' ? (
        <section className="local-multi-grid">
          {staticMode && (
            <div className="setup-static-banner" role="status" data-testid="static-mode-banner">
              정적 호스팅(GitHub Pages) 모드에서는 솔로 대전·AI 관전·브라우저 기보 복기만 즉시 이용할 수 있습니다.
              TV·모바일 파티 방을 열려면 백엔드 서버 URL을 <code>?server=https://...</code> 쿼리로 연결해 주세요.
            </div>
          )}
          <div className="local-mode-card">
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="local-card-icon-row">
                <QrCode size={42} color="#e2bd6d" />
                <span className="local-cap-badge">본인 포함 최대 {MAX_PARTY_PLAYERS}명</span>
              </div>
              <h3>호스트 파티 방 만들기 (QR 초대)</h3>
              <p>
                내 휴대폰이 방장(1번)이 되어 새 파티 방을 열고, 친구 최대 3명을 QR 코드로 초대합니다.
                Chromecast에 연결하면 현재 게임 보드가 TV에 실시간 표시됩니다.
              </p>
              <input
                type="text"
                className="setup-name-input"
                value={playerName}
                maxLength={14}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="방장 상인 이름"
                aria-label="방장 상인 이름"
              />
            </div>
            <button
              type="button"
              className="btn-gilded-primary"
              data-testid="create-party-btn"
              onClick={onCreatePartyRoom}
            >
              <QrCode size={18} />
              파티 방 만들기 (QR 초대)
            </button>
          </div>

          <div className="local-mode-card">
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="local-card-icon-row">
                <Tv size={42} color="#e2bd6d" />
                <span className="local-cap-badge">코드 참가 · TV 보드</span>
              </div>
              <h3>친구 방 참가 / Chromecast TV 보드</h3>
              <p>
                친구가 공유한 방 코드를 입력해 모바일로 참가하거나,
                거실 TV·모니터에서 해당 방의 공용 게임 보드를 바로 열 수 있습니다.
              </p>
              <input
                type="text"
                className="setup-name-input local-room-input numeric"
                value={joinRoomInput}
                maxLength={10}
                onChange={(e) => setJoinRoomInput(sanitizeRoomCodeInput(e.target.value))}
                placeholder="방 코드 4~10자리 (예: K8M4QX)"
                aria-label="참가할 방 코드"
              />
            </div>
            <div className="local-dual-actions">
              <button
                type="button"
                className="btn-gilded-primary"
                onClick={() => onJoinPartyRoom(joinRoomInput)}
              >
                <Smartphone size={17} />
                {joinRoomInput ? '코드로 참가' : '모바일 참가'}
              </button>
              <button
                type="button"
                className="btn-gilded-secondary"
                onClick={() => onOpenTvForRoom(joinRoomInput)}
              >
                <Tv size={17} />
                TV 보드 열기
              </button>
            </div>
          </div>
        </section>
      ) : setupTab === 'mcp' ? (
        <section
          className="mcp-setup-grid"
          aria-label="MCP AI 에이전트 혼합 대국 설정"
          data-testid="mcp-setup-panel"
        >
          {staticMode && (
            <div className="setup-static-banner" role="status" data-testid="static-mode-banner">
              정적 호스팅(GitHub Pages) 모드에서는 실시간 <code>/mcp</code> 에이전트 방을 생성할 수 없습니다.
              실시간 Node 서버(<code>?server=https://...</code>)에 연결하면 MCP·Gemini 대전이 활성화됩니다.
            </div>
          )}
          <div className="local-mode-card mcp-setup-card">
            <div className="mcp-setup-card-head">
              <div className="local-card-icon-row">
                <Bot size={36} color="#e2bd6d" aria-hidden="true" />
                <span className="local-cap-badge">인간 · MCP 에이전트 · 내장 AI 혼합</span>
              </div>
              <h3>좌석 구성 ({agentSeats.length} / 4인)</h3>
              <p>
                각 좌석을 플레이어, 외부 MCP AI 에이전트, 내장 AI 중 원하는 조합으로 자유롭게 구성하세요.
              </p>
            </div>

            <div className="mcp-builder-seats">
              {agentSeats.map((seat, idx) => (
                <div key={`cfg-seat-${idx}`} className="mcp-builder-row">
                  <span className="mcp-seat-idx numeric">{idx + 1}</span>
                  <div className="mcp-seat-type-group" role="group" aria-label={`${idx + 1}번 좌석 유형`}>
                    {[
                      { id: 'human', label: '플레이어', Icon: User },
                      { id: 'gemini-agent', label: 'Gemini AI', Icon: Sparkles },
                      { id: 'mcp-agent', label: 'MCP AI', Icon: Bot },
                      { id: 'builtin-ai', label: '내장 AI', Icon: Cpu },
                    ].map(({ id, label, Icon }) => {
                      const disabledGemini = id === 'gemini-agent' && !hasVerifiedGemini;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`mcp-type-btn ${seat.seatType === id ? 'is-active' : ''}`}
                          aria-pressed={seat.seatType === id}
                          disabled={disabledGemini}
                          title={disabledGemini ? '상단 [AI 설정]에서 Gemini 동작 검증 후 선택 가능' : label}
                          onClick={() => onUpdateAgentSeat(idx, { seatType: id })}
                        >
                          <Icon size={13} aria-hidden="true" />
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                  {seat.seatType === 'gemini-agent' && hasVerifiedGemini ? (
                    <select
                      className="mcp-seat-name-input"
                      value={seat.profileId || verifiedGeminiProfiles[0]?.id || ''}
                      aria-label={`${idx + 1}번 좌석 검증된 Gemini 프로필`}
                      onChange={(e) => {
                        const picked = verifiedGeminiProfiles.find((p) => p.id === e.target.value);
                        onUpdateAgentSeat(idx, {
                          profileId: e.target.value,
                          name: picked?.name || seat.name,
                        });
                      }}
                    >
                      {verifiedGeminiProfiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          ✓ {p.name} ({p.model})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      className="mcp-seat-name-input"
                      maxLength={20}
                      value={seat.seatType === 'human' && idx === 0 && !seat.name ? playerName : seat.name}
                      onChange={(e) => {
                        if (seat.seatType === 'human' && idx === 0) setPlayerName(e.target.value);
                        onUpdateAgentSeat(idx, { name: e.target.value });
                      }}
                      placeholder={seat.seatType === 'human' ? '플레이어 이름' : '에이전트 이름'}
                      aria-label={`${idx + 1}번 좌석 이름`}
                    />
                  )}
                  {agentSeats.length > 2 && (
                    <button
                      type="button"
                      className="mcp-seat-remove-btn"
                      onClick={() => onRemoveAgentSeat(idx)}
                      aria-label={`${idx + 1}번 좌석 제거`}
                      title="좌석 제거"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {!staticMode && !hasVerifiedGemini && (
              <p className="mcp-gemini-hint" role="note">
                Gemini AI 좌석을 선택하려면 상단 <strong>[AI 설정]</strong>에서 서버 Gemini 키 동작 검증을 먼저 완료해 주세요.
              </p>
            )}

            {agentSeats.length < 4 && (
              <button
                type="button"
                className="btn-gilded-secondary"
                style={{ padding: '9px 14px', fontSize: '0.88rem' }}
                onClick={onAddAgentSeat}
              >
                <Plus size={15} aria-hidden="true" /> 좌석 추가 (최대 4인)
              </button>
            )}
          </div>

          <div className="local-mode-card mcp-setup-card">
            <div className="mcp-setup-card-head">
              <div className="local-card-icon-row">
                <Radio size={36} color="#e2bd6d" aria-hidden="true" />
                <span className="local-cap-badge">/mcp Streamable HTTP · 전지적 중계 · 자동 기보</span>
              </div>
              <h3>에이전트 턴 제한 및 MCP 연결</h3>
              <p>
                외부 AI 에이전트는 <code>/mcp</code> 엔드포인트로 규칙 스킬·합법 행동 조회 및 카드/보석 제어를 수행하며, 별도 중계 AI는 비공개 킵 카드까지 관찰해 화면 상단 자막으로 실시간 중계합니다.
              </p>
            </div>

            <div className="mcp-timeout-block">
              <span className="mcp-field-caption">
                <Clock size={13} aria-hidden="true" /> MCP 에이전트 턴 제한시간 (인간 좌석은 기본 30초)
              </span>
              <div className="mcp-timeout-options" role="group" aria-label="에이전트 턴 제한시간 선택">
                {[
                  { ms: 30000, label: '30초' },
                  { ms: 60000, label: '60초' },
                  { ms: 90000, label: '90초' },
                  { ms: 0, label: '무제한' },
                ].map((opt) => (
                  <button
                    key={opt.ms}
                    type="button"
                    className={`mcp-type-btn ${agentTimeoutMs === opt.ms ? 'is-active' : ''}`}
                    aria-pressed={agentTimeoutMs === opt.ms}
                    onClick={() => setAgentTimeoutMs(opt.ms)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mcp-feature-summary">
              <span>• MCP 스킬 리소스 제공 (규칙 · 전략 · 중계 · 복기 가이드)</span>
              <span>• 경기 종료 시 턴별 선택·사고 근거를 로컬 JSON 기보로 영구 저장</span>
            </div>

            <button
              type="button"
              className="btn-gilded-primary"
              data-testid="create-agent-room-btn"
              onClick={onCreateAgentRoom}
            >
              <Bot size={18} aria-hidden="true" />
              MCP 대전 방 생성 · 토큰 발급
            </button>
          </div>
        </section>
      ) : (
        <section className="setup-workspace" aria-label="대전 설정">
          {/* Left 2x2 Ornate Portrait Grid */}
          <div className="setup-portrait-grid">
            {seatConfigs.slice(0, 3).map((seat, idx) => (
              <SetupPortraitCard
                key={`${setupTab}-seat-${idx}`}
                seat={seat}
                seatIndex={idx}
                isSpotlight={spotlightSeatIdx === idx}
                onSpotlightComplete={handleSpotlightComplete}
                onRequestSpotlight={handleRequestSpotlight}
                playerName={seat.isHuman ? playerName : undefined}
                onPlayerNameChange={seat.isHuman ? setPlayerName : undefined}
                assignedProfileId={seatProfileMap[`${modeKey}:${idx}`] || 'builtin-guild'}
                verifiedProfiles={assignableSandboxProfiles}
                hasVerifiedGemini={hasVerifiedGemini}
                onAssignProfile={staticMode ? undefined : onAssignSeatProfile}
                onOpenAgentSettings={staticMode ? undefined : () => setShowAgentSettings(true)}
              />
            ))}

            {/* 4th Seat: Toggleable between + Add Merchant and 4th AI Portrait */}
            {setupCount === 4 ? (
              <SetupPortraitCard
                key={`${setupTab}-seat-3`}
                seat={seatConfigs[3]}
                seatIndex={3}
                isSpotlight={spotlightSeatIdx === 3}
                onSpotlightComplete={handleSpotlightComplete}
                onRequestSpotlight={handleRequestSpotlight}
                onRemoveSeat={handleRemoveFourthSeat}
                assignedProfileId={seatProfileMap[`${modeKey}:3`] || 'builtin-guild'}
                verifiedProfiles={assignableSandboxProfiles}
                hasVerifiedGemini={hasVerifiedGemini}
                onAssignProfile={staticMode ? undefined : onAssignSeatProfile}
                onOpenAgentSettings={staticMode ? undefined : () => setShowAgentSettings(true)}
              />
            ) : (
              <button
                type="button"
                className="setup-seat-add"
                onClick={() => setSetupCount(4)}
                aria-label="4번째 AI 상인 추가하여 4인 대전으로 변경"
              >
                <div className="setup-add-medallion">
                  <Compass size={42} />
                </div>
                <span className="setup-add-label">
                  <Plus size={19} style={{ display: 'inline', verticalAlign: '-3px' }} /> 4번째 상인 추가
                </span>
                <span className="setup-add-hint">클릭하여 4인 대전으로 확장</span>
              </button>
            )}
          </div>

          {/* Right Antique Dark-Plum Rulebook Plaque */}
          <aside className="setup-rulebook" aria-label="대전 규칙 요약">
            <span className="setup-card-sheen is-rulebook" aria-hidden="true" />
            <span className="setup-card-glint glint-a" aria-hidden="true" />
            <span className="setup-card-glint glint-b" aria-hidden="true" />
            <div className="setup-rule-header">
              <h2 className="setup-rule-title">{setupCount}인 길드 대전</h2>
              <div className="setup-rule-divider" />
            </div>

            <ul className="setup-rule-list">
              <li>
                <span className="setup-rule-key">참가 귀족 타일</span>
                <span className="setup-rule-val numeric">{nobleRuleCount}명</span>
              </li>
              <li>
                <span className="setup-rule-key">황금 조커 토큰</span>
                <span className="setup-rule-val numeric">5개</span>
              </li>
              <li>
                <span className="setup-rule-key">색상별 보석 토큰</span>
                <span className="setup-rule-val numeric">{gemRuleCount}개</span>
              </li>
            </ul>

            <div className="setup-victory-seal">
              <div className="setup-seal-circle" aria-label="승리 목표 승점 15점">
                <span className="setup-seal-num">15</span>
              </div>
              <span className="setup-seal-caption">15점 달성 시 승리</span>
            </div>

            <button
              type="button"
              className="btn-gilded-primary"
              data-start="true"
              onPointerDown={(e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                startButtonPointerRef.current = {
                  pointerId: e.pointerId,
                  x: e.clientX,
                  y: e.clientY,
                };
              }}
              onPointerCancel={() => {
                startButtonPointerRef.current = null;
              }}
              onPointerUp={(e) => {
                const down = startButtonPointerRef.current;
                startButtonPointerRef.current = null;
                if (!down || down.pointerId !== e.pointerId) return;
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
                if (dist <= 14) {
                  triggerLaunch();
                }
              }}
              onClick={triggerLaunch}
            >
              {setupTab === 'spec' ? 'AI 대전 관전 시작' : '게임 시작'}
            </button>
          </aside>
        </section>
      )}

      <p className="setup-control-hint">
        {setupTab === 'local'
          ? 'TV 보드의 QR 코드를 스마트폰으로 스캔해 최대 4인 로컬 멀티플레이를 즐기세요'
          : setupTab === 'mcp'
            ? 'Streamable HTTP /mcp로 AI 에이전트와 중계 AI를 연결하고, 경기 후 기보 복기로 전략을 고도화하세요'
            : 'Enter · Space 바로 시작  ·  보석 3종 수집 · 개발 카드 구매 · 귀족 후원 15점 선취'}
      </p>

      {showReplayModal && (
        <ReplayModal
          apiOrigin={serverOrigin}
          initialMatchId={replayInitialMatchId}
          staticMode={staticMode}
          onClose={onCloseReplayModal}
        />
      )}

      {!staticMode && showAgentSettings && (
        <Suspense fallback={null}>
          <LazyAgentSettingsModal
            apiOrigin={serverOrigin}
            registry={agentRegistry}
            onRegistryUpdated={onRegistryUpdated}
            onClose={() => setShowAgentSettings(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
