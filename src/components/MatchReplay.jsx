import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  X,
  BookOpen,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  SkipBack,
  SkipForward,
  Play,
  Pause,
  Download,
  Upload,
  Trophy,
  Sparkles,
  AlertTriangle,
  Clock,
  RefreshCw,
  Crown,
  Radio,
  FolderOpen,
} from 'lucide-react';
import { GEM_META, getPlayerPortrait } from '../utils/gemMeta';
import { DevelopmentCard, NobleTile, FacetedGemSvg } from './SplendorVisuals';
import {
  REPLAY_GEM_COLORS,
  REPLAY_ALL_GEM_COLORS,
  reconstructReplayFrame,
  validateReplayJson,
  computeClientReplayAnalysis,
  buildSampleDemoReplay,
} from '../utils/replayBoardState';
import { listBrowserReplays } from '../utils/localGameTransport';

const FLAG_LABELS = {
  'missed-high-pv-buy': '고득점 구매 기회 놓침',
  'gem-cap-overflow': '보석 10개 한도 초과',
  'noble-visit': '귀족 방문 영입',
  'high-pv-buy': '고득점 카드 구매',
  'reserve-converted': '킵 카드 구매 전환',
  'final-round-trigger': '15점 최종 라운드 돌입',
  'timeout-auto': '시간 초과 자동 진행',
};

const SEAT_TYPE_LABELS = {
  human: '플레이어',
  'mcp-agent': 'MCP 에이전트',
  'gemini-agent': 'Gemini AI',
  'builtin-ai': '내장 AI',
};

const SPEED_OPTIONS = [1, 1.5, 2];

function describeAction(action) {
  if (!action || typeof action !== 'object') return '행동 정보 없음';
  switch (action.type) {
    case 'buy-card': {
      const c = action.card;
      const colorName = GEM_META[c?.color]?.short || (typeof c?.color === 'string' ? c.color : '');
      return `${action.fromReserved ? '[킵 카드] ' : ''}${c?.level || ''}단계 ${colorName} 카드 구매 (+${c?.points || 0} PV)`;
    }
    case 'reserve-card': {
      const c = action.card;
      const tier = c?.level || action.tier || '';
      return `${action.fromDeck ? '[덱 비공개] ' : ''}${tier}단계 카드 킵${action.gotGold ? ' · 황금 +1' : ''}`;
    }
    case 'take-gems': {
      const colors = Array.isArray(action.colors) ? action.colors : [];
      const names = colors.map((c) => GEM_META[c]?.short || String(c)).join(', ');
      return `보석 3색 채집 (${names})`;
    }
    case 'take-two-gems': {
      const name = GEM_META[action.color]?.short || (typeof action.color === 'string' ? action.color : '');
      return `${name} 보석 2개 채집`;
    }
    case 'return-gems': {
      const counts = action.gemCounts && typeof action.gemCounts === 'object' ? action.gemCounts : {};
      const parts = Object.entries(counts)
        .filter(([, cnt]) => Number(cnt) > 0)
        .map(([c, cnt]) => `${GEM_META[c]?.short || c} ${cnt}`);
      return `초과 보석 반납 (${parts.join(', ')})`;
    }
    case 'pass':
      return '턴 패스 (합법 행동 없음)';
    default:
      return typeof action.type === 'string' ? action.type : '행동 정보 없음';
  }
}

function formatDurationMs(ms) {
  if (ms == null) return '-';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}초`;
}

function summarizeReplayForList(replay, source = 'local') {
  const players = replay.finalStandings?.length ? replay.finalStandings : replay.initialPlayers || [];
  const playTurns = Array.isArray(replay.turns)
    ? replay.turns.filter((t) => t && t.action?.type !== 'return-gems').length
    : 0;
  const coWinners = Array.isArray(replay.winners) && replay.winners.length > 0 ? replay.winners : replay.winner ? [replay.winner] : [];
  return {
    matchId: replay.matchId,
    roomCode: replay.roomCode || null,
    mode: replay.mode || source,
    startedAt: replay.startedAt,
    finishedAt: replay.finishedAt || new Date().toISOString(),
    totalTurns: playTurns,
    winner: coWinners[0] || players[0] || null,
    winners: coWinners,
    source,
  };
}

/**
 * Interactive Visual Match Replay Component (경기 기보 · 시각 보드 복기).
 * Consumes server-persisted local JSON replay files (`/api/replays`) as well as
 * directly imported `.json` replay files from disk, allowing turn-by-turn stepping
 * with live visual Splendor board, gem bank, noble tile, and player state updates.
 */
export function MatchReplay({
  apiOrigin = '',
  initialMatchId = null,
  initialReplay = null,
  staticMode = false,
  onClose = null,
}) {
  const baseUrl = apiOrigin ? apiOrigin.replace(/\/+$/, '') : '';
  const fileInputRef = useRef(null);
  const scrubberRef = useRef(null);

  const [serverReplays, setServerReplays] = useState([]);
  const [localReplaysMap, setLocalReplaysMap] = useState(() => {
    const seeded = {};
    if (initialReplay) {
      const checked = validateReplayJson(initialReplay);
      if (checked.valid) {
        seeded[checked.replay.matchId] = checked.replay;
      }
    }
    for (const saved of listBrowserReplays()) {
      const checked = validateReplayJson(saved);
      if (checked.valid && !seeded[checked.replay.matchId]) {
        seeded[checked.replay.matchId] = checked.replay;
      }
    }
    if (staticMode && Object.keys(seeded).length === 0) {
      const demo = buildSampleDemoReplay();
      seeded[demo.matchId] = demo;
    }
    return seeded;
  });
  const [loadingList, setLoadingList] = useState(!initialReplay && !staticMode);
  const [selectedMatchId, setSelectedMatchId] = useState(() => {
    if (initialReplay) {
      const checked = validateReplayJson(initialReplay);
      if (checked.valid) return checked.replay.matchId;
    }
    if (initialMatchId) return initialMatchId;
    if (staticMode) {
      const saved = listBrowserReplays();
      if (saved[0]?.matchId) return saved[0].matchId;
      return buildSampleDemoReplay().matchId;
    }
    return null;
  });
  const [fetchedReplay, setFetchedReplay] = useState(null);
  const [fetchedAnalysis, setFetchedAnalysis] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);

  const [activeTab, setActiveTab] = useState('board'); // 'board' | 'analysis'
  const [stepIndex, setStepIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const localReplaysMapRef = useRef(localReplaysMap);

  useEffect(() => {
    localReplaysMapRef.current = localReplaysMap;
  }, [localReplaysMap]);

  // Merge local imported/demo replays with server archive list
  const combinedReplays = useMemo(() => {
    const localItems = Object.values(localReplaysMap).map((r) => summarizeReplayForList(r, 'local'));
    const localIds = new Set(localItems.map((i) => i.matchId));
    const merged = [...localItems, ...serverReplays.filter((s) => !localIds.has(s.matchId))];
    return merged;
  }, [localReplaysMap, serverReplays]);

  const fetchReplayList = useCallback(async () => {
    if (staticMode) return [];
    const res = await fetch(`${baseUrl}/api/replays?limit=40`);
    if (!res.ok) throw new Error('서버 기보 목록을 불러오지 못했습니다.');
    const data = await res.json();
    return Array.isArray(data.replays) ? data.replays : [];
  }, [baseUrl, staticMode]);

  const loadReplayList = useCallback(async () => {
    if (staticMode) {
      const refreshed = {};
      for (const saved of listBrowserReplays()) {
        const checked = validateReplayJson(saved);
        if (checked.valid && !refreshed[checked.replay.matchId]) {
          refreshed[checked.replay.matchId] = checked.replay;
        }
      }
      setLocalReplaysMap((prev) => ({ ...prev, ...refreshed }));
      setLoadingList(false);
      return;
    }
    setLoadingList(true);
    setErrorMsg(null);
    try {
      const list = await fetchReplayList();
      setServerReplays(list);
      const localMap = localReplaysMapRef.current;
      setSelectedMatchId((curr) => {
        if (curr && (localMap[curr] || list.some((m) => m.matchId === curr))) return curr;
        if (initialMatchId && list.some((m) => m.matchId === initialMatchId)) return initialMatchId;
        return list[0]?.matchId || Object.keys(localMap)[0] || null;
      });
    } catch (err) {
      setErrorMsg(err?.message || '기보 목록 조회 중 오류가 발생했습니다.');
    } finally {
      setLoadingList(false);
    }
  }, [fetchReplayList, initialMatchId, staticMode]);

  useEffect(() => {
    if (staticMode) return undefined;
    let cancelled = false;
    fetchReplayList()
      .then((list) => {
        if (cancelled) return;
        setServerReplays(list);
        const localMap = localReplaysMapRef.current;
        setSelectedMatchId((curr) => {
          if (curr && (localMap[curr] || list.some((m) => m.matchId === curr))) return curr;
          if (initialMatchId && list.some((m) => m.matchId === initialMatchId)) return initialMatchId;
          return list[0]?.matchId || Object.keys(localMap)[0] || null;
        });
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err?.message || '기보 목록 조회 중 오류가 발생했습니다.');
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchReplayList, initialMatchId, staticMode]);

  const isLocalSelected = Boolean(selectedMatchId && localReplaysMap[selectedMatchId]);

  useEffect(() => {
    if (staticMode || !selectedMatchId || isLocalSelected) return undefined;
    let cancelled = false;
    Promise.all([
      fetch(`${baseUrl}/api/replays/${encodeURIComponent(selectedMatchId)}`),
      fetch(`${baseUrl}/api/replays/${encodeURIComponent(selectedMatchId)}/analysis`),
    ])
      .then(async ([repRes, anaRes]) => {
        if (!repRes.ok) throw new Error('기보 상세 데이터를 찾을 수 없습니다.');
        const repJson = await repRes.json();
        const anaJson = anaRes.ok ? await anaRes.json() : null;
        if (cancelled) return;
        const checked = validateReplayJson(repJson.replay || repJson);
        if (!checked.valid) throw new Error(checked.error);
        setFetchedReplay(checked.replay);
        setFetchedAnalysis(anaJson?.analysis || computeClientReplayAnalysis(checked.replay));
        setStepIndex(0);
        setIsPlaying(false);
        setErrorMsg(null);
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err?.message || '기보 로드 실패');
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [baseUrl, selectedMatchId, isLocalSelected, staticMode]);

  const activeReplay = useMemo(() => {
    if (!selectedMatchId) return null;
    if (localReplaysMap[selectedMatchId]) return localReplaysMap[selectedMatchId];
    if (fetchedReplay?.matchId === selectedMatchId) return fetchedReplay;
    return null;
  }, [selectedMatchId, localReplaysMap, fetchedReplay]);

  const isDetailLoading = Boolean(
    loadingDetail || (!staticMode && selectedMatchId && !isLocalSelected && !activeReplay && !errorMsg)
  );

  const activeAnalysis = useMemo(() => {
    if (!activeReplay) return null;
    if (fetchedAnalysis?.matchId === activeReplay.matchId) return fetchedAnalysis;
    return computeClientReplayAnalysis(activeReplay);
  }, [activeReplay, fetchedAnalysis]);

  const maxStep = activeReplay?.turns?.length || 0;
  const clampedStep = Math.max(0, Math.min(maxStep, stepIndex));

  const frame = useMemo(
    () => (activeReplay ? reconstructReplayFrame(activeReplay, clampedStep) : null),
    [activeReplay, clampedStep]
  );

  // Auto-playback timer
  useEffect(() => {
    if (!isPlaying || !activeReplay) return undefined;
    if (clampedStep >= maxStep) {
      return undefined;
    }
    const intervalMs = Math.round(1450 / playbackSpeed);
    const timer = setTimeout(() => {
      setStepIndex((curr) => {
        const next = Math.min(maxStep, curr + 1);
        if (next >= maxStep) setIsPlaying(false);
        return next;
      });
    }, intervalMs);
    return () => clearTimeout(timer);
  }, [isPlaying, activeReplay, clampedStep, maxStep, playbackSpeed]);

  // Keyboard navigation for fast turn-by-turn stepping (scoped so volume sliders are never hijacked)
  useEffect(() => {
    if (!activeReplay || activeTab !== 'board') return undefined;
    const onKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      const isReplayScrubber =
        e.target === scrubberRef.current || e.target?.classList?.contains('replay-scrubber-range');
      if (tag === 'input' && !isReplayScrubber) return;
      if (tag === 'textarea' || tag === 'select') return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        setStepIndex((s) => Math.max(0, s - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        setStepIndex((s) => Math.min(maxStep, s + 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setIsPlaying(false);
        setStepIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setIsPlaying(false);
        setStepIndex(maxStep);
      } else if (e.key === ' ' && tag !== 'button') {
        e.preventDefault();
        setIsPlaying((playing) => {
          if (!playing && clampedStep >= maxStep) {
            setStepIndex(0);
            return true;
          }
          return !playing;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeReplay, activeTab, maxStep, clampedStep]);

  const handleSelectMatch = (matchId) => {
    if (matchId === selectedMatchId) return;
    setIsPlaying(false);
    setStepIndex(0);
    if (!localReplaysMap[matchId]) {
      setLoadingDetail(true);
    }
    setSelectedMatchId(matchId);
  };

  const handleTogglePlay = () => {
    if (maxStep === 0) return;
    if (!isPlaying && clampedStep >= maxStep) {
      setStepIndex(0);
      setIsPlaying(true);
      return;
    }
    setIsPlaying((p) => !p);
  };

  const handleCycleSpeed = () => {
    const idx = SPEED_OPTIONS.indexOf(playbackSpeed);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackSpeed(next);
  };

  const handleImportJsonFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('JSON 기보 파일 크기는 5MB 이하만 지원합니다.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const checked = validateReplayJson(parsed);
        if (!checked.valid) {
          setErrorMsg(checked.error);
          return;
        }
        setLocalReplaysMap((prev) => ({
          ...prev,
          [checked.replay.matchId]: checked.replay,
        }));
        setSelectedMatchId(checked.replay.matchId);
        setStepIndex(0);
        setIsPlaying(false);
        setActiveTab('board');
        setErrorMsg(null);
      } catch {
        setErrorMsg('올바른 JSON 파일이 아닙니다. 경기 기보 JSON 파일을 선택해 주세요.');
      }
    };
    reader.onerror = () => {
      setErrorMsg('파일을 읽는 중 오류가 발생했습니다.');
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleLoadSampleDemo = () => {
    const demo = buildSampleDemoReplay();
    setLocalReplaysMap((prev) => ({ ...prev, [demo.matchId]: demo }));
    setSelectedMatchId(demo.matchId);
    setStepIndex(0);
    setIsPlaying(false);
    setActiveTab('board');
    setErrorMsg(null);
  };

  const handleDownloadJson = () => {
    if (!activeReplay) return;
    const blob = new Blob([JSON.stringify(activeReplay, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeFilename = String(activeReplay.matchId || 'splendor_replay')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 64);
    a.download = `${safeFilename || 'splendor_replay'}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const turningPointStepSet = useMemo(() => {
    const set = new Set();
    if (!activeReplay?.turns || !activeAnalysis?.turningPoints) return set;
    for (const tp of activeAnalysis.turningPoints) {
      const idx = activeReplay.turns.findIndex((t) => t.turnNumber === tp.turnNumber);
      if (idx >= 0) set.add(idx + 1);
    }
    return set;
  }, [activeReplay, activeAnalysis]);

  const currentTurn = frame?.currentTurn || null;
  const actionCard = currentTurn?.action?.card || null;
  const playTurnTotal = frame?.playTurnCount ?? maxStep;
  const coWinnerIdSet = useMemo(() => {
    const ids = new Set();
    if (Array.isArray(activeReplay?.winners) && activeReplay.winners.length > 0) {
      activeReplay.winners.forEach((w) => {
        if (w?.id) ids.add(w.id);
      });
    } else if (activeReplay?.winner?.id) {
      ids.add(activeReplay.winner.id);
    }
    return ids;
  }, [activeReplay]);

  return (
    <div className="steam-modal-card replay-theater-shell" data-testid="match-replay">
      {/* Hidden local JSON file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={handleImportJsonFile}
        data-testid="replay-file-input"
      />

      {/* Header Row */}
      <div className="modal-header-row replay-theater-header">
        <div className="replay-header-title-group">
          <BookOpen size={20} color="#e2bd6d" aria-hidden="true" />
          <h2 className="modal-title">경기 기보 · 시각 보드 복기</h2>
          {activeReplay && (
            <span className="replay-header-meta numeric">
              {activeReplay.roomCode ? `방 ${activeReplay.roomCode}` : activeReplay.mode} · 총 {playTurnTotal}턴
              {playTurnTotal !== maxStep ? ` (${maxStep}스텝)` : ''}
            </span>
          )}
        </div>

        <div className="replay-header-actions">
          <button
            type="button"
            className="mcp-copy-btn is-sm"
            onClick={() => fileInputRef.current?.click()}
            data-testid="replay-import-json-btn"
            aria-label="로컬 JSON 기보 파일 열기"
          >
            <Upload size={13} aria-hidden="true" /> JSON 열기
          </button>

          <button
            type="button"
            className="mcp-copy-btn is-sm"
            onClick={handleLoadSampleDemo}
            data-testid="replay-load-demo-btn"
            aria-label="샘플 경기 기보 불러오기"
          >
            <FolderOpen size={13} aria-hidden="true" /> 샘플 경기
          </button>

          {activeReplay && (
            <button
              type="button"
              className="mcp-copy-btn is-sm"
              onClick={handleDownloadJson}
              aria-label="현재 기보 JSON 파일 저장"
            >
              <Download size={13} aria-hidden="true" /> JSON 저장
            </button>
          )}

          <button
            type="button"
            className="dock-icon-btn"
            style={{ width: 32, height: 32 }}
            onClick={loadReplayList}
            aria-label={staticMode ? '로컬 저장 기보 새로고침' : '서버 기보 목록 새로고침'}
            title={staticMode ? '로컬 저장 기보 새로고침' : '서버 기보 목록 새로고침'}
          >
            <RefreshCw size={14} />
          </button>

          {onClose && (
            <button
              type="button"
              className="dock-icon-btn"
              style={{ width: 32, height: 32 }}
              onClick={onClose}
              aria-label="기보 복기 창 닫기"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="replay-error-banner" role="alert">
          {errorMsg}
        </div>
      )}

      {/* Main Split: Archive Rail + Visual Board Stage */}
      <div className="replay-theater-grid">
        {/* Left Archive Rail */}
        <aside className="replay-match-list" aria-label="저장된 경기 기보 목록">
          <div className="replay-list-heading">저장된 경기 ({combinedReplays.length})</div>

          {loadingList && combinedReplays.length === 0 ? (
            <p className="replay-empty-note">기보 목록 불러오는 중...</p>
          ) : combinedReplays.length === 0 ? (
            <div className="replay-empty-box">
              <p className="replay-empty-note">
                아직 저장된 경기 기보가 없습니다. 경기가 끝나면 자동 저장되며, 로컬 JSON 파일을 열거나 샘플 경기를 바로 복기할 수 있습니다.
              </p>
              <button
                type="button"
                className="btn-gilded-primary replay-empty-cta"
                onClick={handleLoadSampleDemo}
              >
                샘플 경기로 시각 보드 복기 체험
              </button>
            </div>
          ) : (
            combinedReplays.map((item) => {
              const isSelected = item.matchId === selectedMatchId;
              const dateLabel = item.finishedAt
                ? new Date(item.finishedAt).toLocaleString([], {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : '';
              return (
                <button
                  key={item.matchId}
                  type="button"
                  className={`replay-match-item ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => handleSelectMatch(item.matchId)}
                  data-replay-item={item.matchId}
                >
                  <div className="replay-item-top">
                    <span className="replay-item-winner">
                      <Trophy size={13} color="#e2bd6d" aria-hidden="true" />
                      {Array.isArray(item.winners) && item.winners.length > 1
                        ? `${item.winners.map((w) => w.name).join(' · ')} 공동 우승 (${item.winner?.points ?? 0}점)`
                        : `${item.winner?.name || '무승부'} (${item.winner?.points ?? 0}점)`}
                    </span>
                    <span className="replay-item-turns numeric">{item.totalTurns}턴</span>
                  </div>
                  <div className="replay-item-sub">
                    <span>
                      {item.source === 'local' ? '로컬 JSON · ' : ''}
                      {item.roomCode ? `방 ${item.roomCode}` : item.mode}
                    </span>
                    <span className="numeric">{dateLabel}</span>
                  </div>
                </button>
              );
            })
          )}
        </aside>

        {/* Right Primary Stage */}
        <section className="replay-stage-pane">
          {isDetailLoading ? (
            <p className="replay-empty-note">경기 기보와 보드 스냅샷을 불러오는 중...</p>
          ) : !activeReplay || !frame ? (
            <div className="replay-empty-stage">
              <p className="replay-empty-note">
                왼쪽 목록에서 복기할 경기를 선택하거나, 상단의 <strong>JSON 열기</strong> 또는 <strong>샘플 경기</strong> 버튼을 눌러 턴별 보드 변화를 살펴보세요.
              </p>
            </div>
          ) : (
            <>
              {/* View Mode Switcher + Step Context */}
              <div className="replay-detail-toolbar">
                <div className="replay-tabs" role="tablist" aria-label="복기 화면 전환">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'board'}
                    className={`replay-tab-btn ${activeTab === 'board' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('board')}
                    data-testid="replay-board-tab"
                  >
                    <BookOpen size={14} aria-hidden="true" /> 시각 보드 복기 ({playTurnTotal}턴)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'analysis'}
                    className={`replay-tab-btn ${activeTab === 'analysis' ? 'is-active' : ''}`}
                    onClick={() => {
                      setIsPlaying(false);
                      setActiveTab('analysis');
                    }}
                    data-testid="replay-analysis-tab"
                  >
                    <BarChart3 size={14} aria-hidden="true" /> AI 전략 분석
                  </button>
                </div>

                {activeTab === 'board' && (
                  <div className="replay-step-summary numeric">
                    {frame.isInitial
                      ? '초기 보드 배치 (Turn 0)'
                      : `Round ${currentTurn?.roundNumber || 1} · Turn #${currentTurn?.turnNumber || clampedStep}`}
                  </div>
                )}
              </div>

              {activeTab === 'board' && (
                <div className="replay-board-workspace" data-testid="replay-board-workspace">
                  {/* Playback Transport Bar */}
                  <div className="replay-playback-deck" aria-label="기보 재생 제어">
                    <div className="replay-transport-btns">
                      <button
                        type="button"
                        className="replay-ctrl-btn"
                        disabled={clampedStep <= 0}
                        onClick={() => {
                          setIsPlaying(false);
                          setStepIndex(0);
                        }}
                        aria-label="처음 보드로 이동"
                        title="처음 보드 (Home)"
                      >
                        <SkipBack size={14} />
                      </button>
                      <button
                        type="button"
                        className="replay-ctrl-btn"
                        disabled={clampedStep <= 0}
                        onClick={() => {
                          setIsPlaying(false);
                          setStepIndex((s) => Math.max(0, s - 1));
                        }}
                        aria-label="이전 턴"
                        title="이전 턴 (←)"
                        data-testid="replay-prev-btn"
                      >
                        <ChevronLeft size={15} />
                      </button>
                      <button
                        type="button"
                        className={`replay-ctrl-btn is-primary ${isPlaying ? 'is-playing' : ''}`}
                        disabled={maxStep === 0}
                        onClick={handleTogglePlay}
                        aria-label={isPlaying ? '자동 재생 일시정지' : '자동 재생 시작'}
                        title="자동 재생 / 일시정지 (Space)"
                        data-testid="replay-play-btn"
                      >
                        {isPlaying ? <Pause size={15} /> : <Play size={15} />}
                      </button>
                      <button
                        type="button"
                        className="replay-ctrl-btn"
                        disabled={clampedStep >= maxStep}
                        onClick={() => {
                          setIsPlaying(false);
                          setStepIndex((s) => Math.min(maxStep, s + 1));
                        }}
                        aria-label="다음 턴"
                        title="다음 턴 (→)"
                        data-testid="replay-next-btn"
                      >
                        <ChevronRight size={15} />
                      </button>
                      <button
                        type="button"
                        className="replay-ctrl-btn"
                        disabled={clampedStep >= maxStep}
                        onClick={() => {
                          setIsPlaying(false);
                          setStepIndex(maxStep);
                        }}
                        aria-label="마지막 턴으로 이동"
                        title="마지막 턴 (End)"
                      >
                        <SkipForward size={14} />
                      </button>
                      <button
                        type="button"
                        className="replay-speed-btn numeric"
                        onClick={handleCycleSpeed}
                        aria-label={`재생 속도 ${playbackSpeed}배`}
                        title="자동 재생 속도 전환"
                      >
                        {playbackSpeed}x
                      </button>
                    </div>

                    <div className="replay-scrubber-track-wrap">
                      <input
                        ref={scrubberRef}
                        type="range"
                        min={0}
                        max={maxStep}
                        value={clampedStep}
                        onChange={(e) => {
                          setIsPlaying(false);
                          setStepIndex(Number(e.target.value));
                        }}
                        className="replay-scrubber-range"
                        aria-label="턴 위치 슬라이더"
                        data-testid="replay-step-slider"
                      />
                      {maxStep > 0 && turningPointStepSet.size > 0 && (
                        <div className="replay-tp-markers" aria-hidden="true">
                          {Array.from(turningPointStepSet).map((stepNum) => (
                            <span
                              key={stepNum}
                              className="replay-tp-dot"
                              style={{ left: `${(stepNum / maxStep) * 100}%` }}
                            />
                          ))}
                        </div>
                      )}
                    </div>

                    <span className="replay-turn-counter numeric" data-testid="replay-step-counter">
                      {clampedStep === 0 ? '시작' : `${clampedStep} / ${maxStep}턴`}
                    </span>
                  </div>

                  {/* Turn Action & Commentary Banner (updates immediately on step) */}
                  <div className="replay-action-banner" data-testid="replay-action-banner">
                    {frame.isInitial ? (
                      <div className="replay-action-main">
                        <div className="replay-action-headline">
                          <strong>초기 보드 배치 완료</strong>
                          <span className="replay-action-sub">
                            참가 상인 {frame.players.length}명 · 귀족 {frame.board.nobles.length}명 · 다음 버튼(→) 또는 Space로 턴별 진행을 확인하세요.
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="replay-action-layout">
                        <div className="replay-action-main">
                          <div className="replay-action-meta">
                            <span className="replay-actor-name">{currentTurn.actorName}</span>
                            <span aria-hidden="true">·</span>
                            <span>{SEAT_TYPE_LABELS[currentTurn.seatType] || currentTurn.seatType}</span>
                            <span aria-hidden="true">·</span>
                            <span className="numeric">
                              <Clock size={12} style={{ verticalAlign: '-2px', marginRight: 3 }} aria-hidden="true" />
                              소요 {formatDurationMs(currentTurn.thinkingMs)}
                            </span>
                            {currentTurn.pointsGained > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="replay-pv-gain numeric">+{currentTurn.pointsGained} PV</span>
                              </>
                            )}
                          </div>

                          <div className="replay-action-text">
                            <strong>{describeAction(currentTurn.action)}</strong>
                          </div>

                          {currentTurn.rationale && (
                            <p className="replay-rationale-inline">
                              <span className="replay-rationale-prefix">사고 근거:</span> {currentTurn.rationale}
                            </p>
                          )}

                          {Array.isArray(currentTurn.strategicFlags) && currentTurn.strategicFlags.length > 0 && (
                            <div className="replay-flags-inline">
                              {currentTurn.strategicFlags.map((f, idx) => (
                                <span key={f} className={`replay-flag-text is-flag-${f}`}>
                                  {idx > 0 ? ' · ' : ''}
                                  {FLAG_LABELS[f] || f}
                                </span>
                              ))}
                            </div>
                          )}

                          {currentTurn.missedAffordableHighPv && (
                            <div className="replay-missed-note">
                              <AlertTriangle size={13} aria-hidden="true" />
                              <span>
                                당시 구매 가능했던 고득점 카드: {currentTurn.missedAffordableHighPv.level}단계{' '}
                                {currentTurn.missedAffordableHighPv.points}점
                              </span>
                            </div>
                          )}

                          {frame.relevantCommentary && (
                            <div className="replay-commentary-inline">
                              <Radio size={13} aria-hidden="true" />
                              <span>
                                <strong>{frame.relevantCommentary.author || 'AI 중계진'}:</strong>{' '}
                                {frame.relevantCommentary.text}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Visual mini card preview when a card was bought or reserved */}
                        {actionCard && (
                          <div className="replay-action-card-preview" aria-label="이번 턴 획득 카드">
                            <span className="replay-preview-caption">
                              {currentTurn.action.type === 'buy-card' ? '구매 카드' : '킵 카드'}
                            </span>
                            <div className="replay-mini-card-scale">
                              <DevelopmentCard card={actionCard} compact />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Visual Splendor Board + Live Player Roster */}
                  <div className="replay-visual-table-grid">
                    {/* Visual Board Surface: Gem Bank + 3-Tier Cards + Nobles */}
                    <div className="replay-visual-board" data-testid="replay-visual-board">
                      {/* Gem Bank Row */}
                      <div className="replay-bank-strip" aria-label="은행 보석 현황">
                        <span className="replay-zone-label">보석 은행</span>
                        <div className="replay-bank-gems">
                          {REPLAY_ALL_GEM_COLORS.map((color) => {
                            const count = frame.board.gems[color] || 0;
                            const delta = frame.gemDeltas[color] || 0;
                            return (
                              <div
                                key={color}
                                className={`replay-bank-slot ${count === 0 ? 'is-empty' : ''} ${delta !== 0 ? 'is-changed' : ''}`}
                                data-replay-bank={color}
                                title={`${GEM_META[color]?.label || color}: ${count}개`}
                              >
                                <FacetedGemSvg color={color} size={18} />
                                <span className="replay-bank-count numeric">{count}</span>
                                {delta !== 0 && (
                                  <span
                                    className={`replay-delta-num numeric ${delta > 0 ? 'is-plus' : 'is-minus'}`}
                                    data-testid={`replay-bank-delta-${color}`}
                                  >
                                    {delta > 0 ? `+${delta}` : delta}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* 3-Tier Development Card Market */}
                      <div className="replay-market-tiers" aria-label="개발 카드 시장">
                        {[3, 2, 1].map((tier) => {
                          const roman = tier === 3 ? 'III' : tier === 2 ? 'II' : 'I';
                          const cards = frame.board.board[tier] || [];
                          const deckLeft = frame.board.deckCounts[tier] ?? 0;
                          const deckDelta = frame.deckDeltas?.[tier] || 0;
                          return (
                            <div key={tier} className="replay-tier-row" data-replay-tier={tier}>
                              <div
                                className={`replay-deck-tile tier-${tier} ${deckDelta !== 0 ? 'is-changed' : ''}`}
                                title={`${roman}단계 남은 덱 ${deckLeft}장`}
                              >
                                <span className="replay-deck-roman">{roman}</span>
                                <span className="replay-deck-left numeric">{deckLeft}</span>
                                {deckDelta !== 0 && (
                                  <span
                                    className="replay-deck-delta numeric"
                                    data-testid={`replay-deck-delta-${tier}`}
                                  >
                                    {deckDelta > 0 ? `+${deckDelta}` : deckDelta}
                                  </span>
                                )}
                              </div>
                              <div className="replay-tier-cards">
                                {[0, 1, 2, 3].map((slotIdx) => {
                                  const card = cards[slotIdx];
                                  if (!card) {
                                    return (
                                      <div key={`empty-${tier}-${slotIdx}`} className="replay-card-empty">
                                        비어 있음
                                      </div>
                                    );
                                  }
                                  const isNew = frame.newCardIds.has(card.id);
                                  return (
                                    <div
                                      key={card.id}
                                      className={`replay-board-card-slot ${isNew ? 'is-newly-dealt-slot' : ''}`}
                                      data-replay-card-id={card.id}
                                      data-replay-card-new={isNew ? 'true' : 'false'}
                                    >
                                      {isNew && <span className="replay-new-label">신규</span>}
                                      <DevelopmentCard card={card} compact />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Nobles Row */}
                      <div className="replay-nobles-strip" aria-label="남은 귀족 타일">
                        <div className="replay-nobles-head">
                          <span className="replay-zone-label">
                            귀족 타일 ({frame.board.nobles.length})
                          </span>
                          {frame.claimedNobleIds.size > 0 && (
                            <span className="replay-noble-claimed-note">
                              <Crown size={13} aria-hidden="true" />
                              이번 턴 귀족 영입 (+{frame.claimedNobleIds.size * 3} PV)
                            </span>
                          )}
                        </div>
                        <div className="replay-nobles-row">
                          {frame.board.nobles.length === 0 ? (
                            <span className="replay-empty-note">남은 귀족 타일 없음</span>
                          ) : (
                            frame.board.nobles.map((noble, idx) => (
                              <div key={noble.id || idx} className="replay-noble-slot">
                                <NobleTile noble={noble} index={idx} compact />
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right Column: Live Reconstructed Players Panel */}
                    <aside className="replay-players-column" aria-label="플레이어별 상태">
                      <div className="replay-zone-label">상인 현황 ({frame.players.length}명)</div>
                      <div className="replay-players-stack">
                        {frame.players.map((p, idx) => {
                          const isActor = p.id === frame.actorId;
                          const isWinner = frame.isFinal && coWinnerIdSet.has(p.id);
                          return (
                            <div
                              key={p.id}
                              className={`replay-player-panel ${isActor ? 'is-actor' : ''} ${isWinner ? 'is-winner' : ''}`}
                              data-replay-player={p.id}
                              data-replay-actor={isActor ? 'true' : 'false'}
                            >
                              <div className="replay-player-top">
                                <img
                                  src={getPlayerPortrait(p, idx)}
                                  alt={p.name}
                                  className="replay-player-avatar"
                                  referrerPolicy="no-referrer"
                                />
                                <div className="replay-player-meta">
                                  <div className="replay-player-name-line">
                                    <span className="replay-player-name">{p.name}</span>
                                    {isWinner && <Trophy size={13} color="#e2bd6d" aria-hidden="true" />}
                                  </div>
                                  <div className="replay-player-sub numeric">
                                    {SEAT_TYPE_LABELS[p.seatType] || p.seatType} · 카드 {p.cardCount} · 킵 {p.reservedCount} · 보석 {p.totalGems}/10
                                  </div>
                                </div>
                                <div className="replay-player-pv numeric" aria-label={`${p.name} 승점 ${p.points}점`}>
                                  {p.points}
                                </div>
                              </div>

                              {/* Per-color discounts (squares) & held gems (circles) */}
                              <div className="replay-player-econ numeric">
                                {REPLAY_GEM_COLORS.map((color) => {
                                  const disc = p.discounts?.[color] || 0;
                                  const gem = p.gems?.[color] || 0;
                                  const gemDelta = isActor ? frame.actorGemDeltas[color] || 0 : 0;
                                  return (
                                    <div
                                      key={color}
                                      className="replay-econ-col"
                                      title={`${GEM_META[color]?.label}: 할인 ${disc}, 보석 ${gem}`}
                                      aria-label={`${GEM_META[color]?.short} 할인 ${disc} 보석 ${gem}`}
                                    >
                                      <span className={`opp-mini-card cost-${color} ${disc === 0 ? 'is-zero' : ''}`}>
                                        <span className="econ-symbol" aria-hidden="true">{GEM_META[color]?.symbol}</span>
                                        <span>{disc}</span>
                                      </span>
                                      <span className={`opp-mini-chip cost-${color} ${gem === 0 ? 'is-zero' : ''}`}>
                                        {gem}
                                      </span>
                                      {gemDelta !== 0 && (
                                        <span className={`replay-econ-delta ${gemDelta > 0 ? 'is-plus' : 'is-minus'}`}>
                                          {gemDelta > 0 ? `+${gemDelta}` : gemDelta}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}
                                <div className="replay-econ-col" title={`황금 조커: ${p.gems?.gold || 0}`}>
                                  <span className="opp-mini-card is-spacer">★</span>
                                  <span className={`opp-mini-chip cost-gold ${(p.gems?.gold || 0) === 0 ? 'is-zero' : ''}`}>
                                    {p.gems?.gold || 0}
                                  </span>
                                  {isActor && frame.actorGemDeltas.gold !== 0 && (
                                    <span
                                      className={`replay-econ-delta ${frame.actorGemDeltas.gold > 0 ? 'is-plus' : 'is-minus'}`}
                                    >
                                      {frame.actorGemDeltas.gold > 0
                                        ? `+${frame.actorGemDeltas.gold}`
                                        : frame.actorGemDeltas.gold}
                                    </span>
                                  )}
                                </div>
                              </div>
                              {Array.isArray(p.reservedCards) && p.reservedCards.length > 0 && (
                                <div className="replay-player-reserves" aria-label={`${p.name} 킵 카드 목록`}>
                                  <span className="replay-reserve-label">킵:</span>
                                  {p.reservedCards.map((rc) => (
                                    <span
                                      key={rc.id}
                                      className="replay-reserve-pill numeric"
                                      title={`${rc.level}단계 ${GEM_META[rc.color]?.label || rc.color} (${rc.points} PV)`}
                                    >
                                      <FacetedGemSvg color={rc.color} size={11} />
                                      <span>
                                        T{rc.level} · {rc.points}PV
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </aside>
                  </div>
                </div>
              )}

              {activeTab === 'analysis' && activeAnalysis && (
                <div className="replay-analysis-view" data-testid="replay-analysis-view">
                  {/* Player Efficiency Cards */}
                  <div className="replay-stats-grid">
                    {(activeAnalysis.playerStats || []).map((ps) => (
                      <div key={ps.id} className="replay-stat-card">
                        <div className="replay-stat-head">
                          <span className="replay-stat-name">
                            {ps.rank ? `${ps.rank}위 · ` : ''}
                            {ps.name}
                          </span>
                          <span className="replay-stat-pv numeric">{ps.finalPoints} PV</span>
                        </div>
                        <div className="replay-stat-metrics numeric">
                          <span>턴당 {ps.pointsPerTurn} PV</span>
                          <span>평균 {formatDurationMs(ps.avgThinkingMs)}</span>
                          <span>
                            카드 I:{ps.boughtByTier?.[1] ?? 0} / II:{ps.boughtByTier?.[2] ?? 0} / III:{ps.boughtByTier?.[3] ?? 0}
                          </span>
                          <span>킵 전환 {ps.reserveConversionRate}%</span>
                          <span>고득점 미구매 {ps.missedHighPvBuys}회</span>
                          <span>보석 초과 {ps.gemCapOverflows}회</span>
                        </div>
                        <ul className="replay-rec-list">
                          {(ps.recommendations || []).map((rec, idx) => (
                            <li key={idx}>
                              <Sparkles size={12} aria-hidden="true" />
                              <span>{rec}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>

                  {/* Key Turning Points (jump directly to that turn on the Visual Board!) */}
                  {Array.isArray(activeAnalysis.turningPoints) && activeAnalysis.turningPoints.length > 0 && (
                    <div className="replay-turning-points">
                      <h4 className="mcp-section-title">핵심 승부처 (클릭 시 시각 보드의 해당 턴으로 이동)</h4>
                      <div className="replay-tp-list">
                        {activeAnalysis.turningPoints.map((tp, idx) => (
                          <button
                            key={`${tp.turnNumber}-${idx}`}
                            type="button"
                            className="replay-tp-row"
                            onClick={() => {
                              const targetIdx = (activeReplay.turns || []).findIndex(
                                (t) => t.turnNumber === tp.turnNumber
                              );
                              setStepIndex(targetIdx >= 0 ? targetIdx + 1 : 0);
                              setIsPlaying(false);
                              setActiveTab('board');
                            }}
                          >
                            <span className="replay-tp-turn numeric">#{tp.turnNumber}턴</span>
                            <span className="replay-tp-reason">{tp.reason}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
