import { useState, useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { GEM_COLORS, preloadTabletopPortraits } from './utils/gemMeta';
import {
  unlockAudio,
  playCardSelect,
  playChipPick,
  playChipCollect,
  playChipReturn,
  playCardBuy,
  playCardReserve,
  playCountdownTick,
} from './utils/soundFx';
import { safeStorageGet, safeStorageSet } from './utils/safeStorage';
import { buildVictoryDemoState } from './utils/victoryTally';
import {
  shouldAcceptStateUpdate,
  shouldPreserveChipSelection,
} from './utils/stateGuard';
import { EMPTY_RETURN_SELECTION, canAffordCard } from './utils/cardEconomy';
import {
  getStoredSessionToken,
  saveStoredSessionToken,
  getStoredHostToken,
  saveStoredHostToken,
  getInitialRoute,
  getOrCreatePlayerId,
  getOrCreateSandboxRoomId,
} from './utils/clientSession';
import {
  normalizeClientRoomCode,
  resolveServerOrigin,
  resolvePublicShareOrigin,
  buildPartyJoinUrl,
  buildCastReceiverUrl,
  getAndroidBridge,
  initCastReceiverListener,
} from './utils/castBridge';
import {
  shouldUseLocalGameTransport,
  createLocalGameSocket,
} from './utils/localGameTransport';
import { useAudioSettings } from './hooks/useAudioSettings';
import { useTabletopFx } from './hooks/useTabletopFx';
import { SetupView } from './views/SetupView';
import { TvLobbyView } from './views/TvLobbyView';
import { MobileControllerView } from './views/MobileControllerView';
import { TabletopView } from './views/TabletopView';

const SERVER_ORIGIN = resolveServerOrigin();
const USE_LOCAL_TRANSPORT = shouldUseLocalGameTransport();
const socket = USE_LOCAL_TRANSPORT
  ? createLocalGameSocket()
  : SERVER_ORIGIN && typeof window !== 'undefined' && SERVER_ORIGIN !== window.location.origin
    ? io(SERVER_ORIGIN, { transports: ['websocket', 'polling'] })
    : io({ transports: ['websocket', 'polling'] });

function recordLocalSfx(ref, kind) {
  ref.current = { kind, at: Date.now() };
}

export default function App() {
  const initialRoute = getInitialRoute();
  const [viewMode, setViewMode] = useState(initialRoute.viewMode);
  const [setupTab, setSetupTab] = useState('pve'); // 'pve' | 'spec' | 'mcp' | 'local'
  const [setupCount, setSetupCount] = useState(3); // 3 | 4
  const [playerName, setPlayerName] = useState(
    () => safeStorageGet('local', 'splendor_player_name') || '베네치아 상인'
  );
  const [playerId] = useState(() => getOrCreatePlayerId());
  const [sandboxRoomId] = useState(() => getOrCreateSandboxRoomId());
  const [sandboxMode, setSandboxMode] = useState('pve'); // 'pve' | 'spec'

  const [gameState, setGameState] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);

  const audio = useAudioSettings();
  const fx = useTabletopFx();
  const { muted, mutedRef, setMuted, showSoundPanel, setShowSoundPanel, handleToggleBgm } = audio;
  const { triggerBankClickSparkle, triggerDiffEffects, clearOpponentWhisper } = fx;

  // Tabletop interactive state
  const [selectedGems, setSelectedGems] = useState([]);
  const [inspectCard, setInspectCard] = useState(null); // { card, fromReserved }
  const [showChronicle, setShowChronicle] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [inspectedPlayerId, setInspectedPlayerId] = useState(null);
  const [returnSelection, setReturnSelection] = useState(() => ({ ...EMPTY_RETURN_SELECTION }));

  // Mobile controller & Party/Chromecast state
  const [mobileTab, setMobileTab] = useState('gems');
  const [partyRoomCode, setPartyRoomCode] = useState(initialRoute.roomCode);
  const [joinRoomInput, setJoinRoomInput] = useState(initialRoute.roomCode);
  const [showPartyQrModal, setShowPartyQrModal] = useState(false);
  const [isCastReceiver] = useState(initialRoute.isCastReceiver);
  const [castConnected, setCastConnected] = useState(() => getAndroidBridge().isCastConnected());

  // MCP AI Agent Match, Gemini AI Registry & Replay Archive state
  const [showReplayModal, setShowReplayModal] = useState(false);
  const [replayInitialMatchId, setReplayInitialMatchId] = useState(null);
  const [showAgentSettings, setShowAgentSettings] = useState(false);
  const [agentRegistry, setAgentRegistry] = useState({
    geminiKeyConfigured: false,
    models: [],
    personas: [],
    profiles: [
      {
        id: 'builtin-guild',
        name: '르네상스 길드 AI',
        provider: 'builtin',
        seatType: 'builtin-ai',
        model: 'heuristic-v2',
        persona: 'balanced',
        builtIn: true,
        verified: true,
      },
    ],
  });
  const [seatProfileMap, setSeatProfileMap] = useState({});
  const [showMcpDrawer, setShowMcpDrawer] = useState(false);
  const [mcpRoomInfo, setMcpRoomInfo] = useState(null);
  const [agentTimeoutMs, setAgentTimeoutMs] = useState(60000);
  const [agentSeats, setAgentSeats] = useState([
    { seatType: 'human', name: '' },
    { seatType: 'mcp-agent', name: '에이전트 알파' },
    { seatType: 'builtin-ai', name: '로렌초 (AI)' },
  ]);

  // Turn countdown clock state
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [serverClockOffset, setServerClockOffset] = useState(0);

  const autostartRanRef = useRef(false);
  const skipNextRegisterSandboxRef = useRef(false);
  const pendingExplicitResetRef = useRef(false);
  const startingSandboxRef = useRef(false);
  const pendingSandboxStartPayloadRef = useRef(null);
  const lastSandboxLaunchAtRef = useRef(0);
  const autoCancelCooldownRef = useRef(false);
  const autoCancelCooldownTimerRef = useRef(null);
  const pendingAutoCancelRef = useRef(false);
  const inFlightPauseRef = useRef(null);
  const prevNotifiedRoomRef = useRef('');
  const toastTimerRef = useRef(null);
  const prevStateRef = useRef(null);
  const playerIdRef = useRef(playerId);
  const sandboxRoomIdRef = useRef(sandboxRoomId);
  const partyRoomCodeRef = useRef(partyRoomCode);
  const playerNameRef = useRef(playerName);
  const viewModeRef = useRef(viewMode);
  const actionPendingRef = useRef(false);
  const actionPendingTimerRef = useRef(null);
  const lastLocalSfxRef = useRef({ kind: '', at: 0 });
  const lastTickedSecondRef = useRef(null);

  const clearPendingAction = () => {
    actionPendingRef.current = false;
    if (actionPendingTimerRef.current) {
      clearTimeout(actionPendingTimerRef.current);
      actionPendingTimerRef.current = null;
    }
  };

  const beginPendingAction = () => {
    actionPendingRef.current = true;
    if (actionPendingTimerRef.current) clearTimeout(actionPendingTimerRef.current);
    actionPendingTimerRef.current = setTimeout(() => {
      actionPendingRef.current = false;
      actionPendingTimerRef.current = null;
    }, 1500);
  };

  const showToast = (msg) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 3200);
  };

  useEffect(() => {
    preloadTabletopPortraits();
  }, []);

  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    partyRoomCodeRef.current = partyRoomCode;
  }, [partyRoomCode]);

  useEffect(() => {
    playerNameRef.current = playerName;
  }, [playerName]);

  const androidBridge = getAndroidBridge();
  const activeRoomCode = gameState?.roomCode || partyRoomCode || '';
  const canControlActiveRoom =
    !activeRoomCode ||
    gameState?.roomId === 'victory_demo' ||
    Boolean(gameState?.hostId && gameState.hostId === playerId) ||
    Boolean(mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode));
  const shareOrigin = resolvePublicShareOrigin({
    serverPublicBaseUrl: gameState?.publicBaseUrl,
    serverOrigin: SERVER_ORIGIN,
  });
  const partyJoinUrl = buildPartyJoinUrl(shareOrigin, activeRoomCode);
  const castTvUrl = buildCastReceiverUrl(shareOrigin, activeRoomCode);

  // Listen for native Android Cast connection updates
  useEffect(() => {
    const prevCallback = window.__SPLENDOR_ON_CAST_STATE__;
    window.__SPLENDOR_ON_CAST_STATE__ = (connected) => {
      setCastConnected(Boolean(connected));
      if (typeof prevCallback === 'function') prevCallback(connected);
    };
    return () => {
      if (prevCallback) window.__SPLENDOR_ON_CAST_STATE__ = prevCallback;
      else delete window.__SPLENDOR_ON_CAST_STATE__;
    };
  }, []);

  // Notify Android WebView host whenever the active party room changes (including clearing on leave)
  useEffect(() => {
    if (prevNotifiedRoomRef.current === activeRoomCode) return;
    prevNotifiedRoomRef.current = activeRoomCode;
    getAndroidBridge().notifyRoomChanged(activeRoomCode, activeRoomCode ? castTvUrl : '');
  }, [activeRoomCode, castTvUrl]);

  // Google Cast CAF Receiver listener: switches TV view immediately when Android sends ATTACH_ROOM
  useEffect(() => {
    if (viewMode !== 'tv' && !isCastReceiver) return undefined;
    return initCastReceiverListener(
      (incomingCode) => {
        const normalized = normalizeClientRoomCode(incomingCode);
        if (!normalized) return;
        pendingExplicitResetRef.current = true;
        partyRoomCodeRef.current = normalized;
        setPartyRoomCode(normalized);
        setJoinRoomInput(normalized);
        setViewMode('tv');
      },
      { loadSdk: isCastReceiver }
    );
  }, [viewMode, isCastReceiver]);

  // Load server-side AI Agent Registry & verification state on mount
  useEffect(() => {
    if (USE_LOCAL_TRANSPORT) return undefined;
    let cancelled = false;
    const base = SERVER_ORIGIN ? SERVER_ORIGIN.replace(/\/+$/, '') : '';
    fetch(`${base}/api/agents/registry`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.profiles)) {
          setAgentRegistry(data);
        }
      })
      .catch(() => {
        // Keep built-in AI fallback if registry endpoint is temporarily unreachable
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Socket subscriptions + live state-diff tabletop FX trigger
  useEffect(() => {
    const onStateUpdate = (state) => {
      const prev = prevStateRef.current;
      const expectedRoomId =
        viewModeRef.current === 'sandbox'
          ? `sandbox:${sandboxRoomIdRef.current}`
          : partyRoomCodeRef.current &&
              (viewModeRef.current === 'tv' ||
                viewModeRef.current === 'player' ||
                viewModeRef.current === 'agent')
            ? `party:${partyRoomCodeRef.current}`
            : null;
      const guard = shouldAcceptStateUpdate(prev, state, {
        expectedRoomId,
        allowExplicitReset: pendingExplicitResetRef.current,
      });
      if (!guard.accept) return;

      // Only release pending action lock when authoritative turn/epoch/status actually advanced
      if (
        !prev ||
        prev.turnSequence !== state.turnSequence ||
        prev.matchEpoch !== state.matchEpoch ||
        prev.status !== state.status
      ) {
        clearPendingAction();
      }

      pendingExplicitResetRef.current = false;
      startingSandboxRef.current = false;
      pendingSandboxStartPayloadRef.current = null;

      if (state.roomCode && state.roomCode !== partyRoomCodeRef.current) {
        partyRoomCodeRef.current = state.roomCode;
        setPartyRoomCode(state.roomCode);
        setJoinRoomInput(state.roomCode);
      }

      if (typeof state.serverNow === 'number') {
        setServerClockOffset(state.serverNow - Date.now());
      }
      setClockNow(Date.now());

      const myNextState = state.players?.find((p) => p.id === playerIdRef.current);
      if (!myNextState?.autoMode) {
        autoCancelCooldownRef.current = false;
        pendingAutoCancelRef.current = false;
      }

      prevStateRef.current = state;

      const nextCurrent = state.players?.[state.currentPlayerIndex];
      const turnSeqChanged = Boolean(prev && prev.turnSequence !== state.turnSequence);
      const preserveChipPick = shouldPreserveChipSelection(prev, state, playerIdRef.current);

      if (!preserveChipPick) {
        setSelectedGems((curr) => (curr.length > 0 ? [] : curr));
      }
      if (turnSeqChanged || !nextCurrent?.requiresGemReturn || nextCurrent.id !== playerIdRef.current) {
        setReturnSelection({ ...EMPTY_RETURN_SELECTION });
      }
      if (turnSeqChanged && (!nextCurrent || nextCurrent.id !== playerIdRef.current)) {
        setInspectCard(null);
      }

      triggerDiffEffects(prev, state, {
        myId: playerIdRef.current,
        isMuted: mutedRef.current,
        recentLocalSfx: lastLocalSfxRef.current,
      });

      setGameState(state);
    };

    const onErrorMessage = (msg) => {
      clearPendingAction();
      showToast(msg);
    };

    const onTurnTimeout = ({ playerId: timedOutId, autoModeEnabled, wasAlreadyAuto }) => {
      clearPendingAction();
      if (timedOutId === playerIdRef.current) {
        setSelectedGems([]);
        setReturnSelection({ ...EMPTY_RETURN_SELECTION });
        setInspectCard(null);
        if (wasAlreadyAuto) {
          showToast('AUTO 모드: 10초 경과로 자동 선택이 진행되었습니다.');
        } else if (autoModeEnabled) {
          showToast('30초 시간 초과로 AUTO 모드로 전환되었습니다. (다음 차례 10초 후 자동 선택 · 터치 시 해제)');
        } else {
          showToast('30초 시간 초과로 자동 선택이 진행되었습니다.');
        }
      }
    };

    const onSandboxSessionMissing = () => {
      clearPendingAction();
      if (
        viewModeRef.current === 'selector' ||
        startingSandboxRef.current ||
        prevStateRef.current?.roomId === 'victory_demo'
      ) {
        return;
      }
      setSelectedGems([]);
      setReturnSelection({ ...EMPTY_RETURN_SELECTION });
      setInspectCard(null);
      setShowMcpDrawer(false);
      setMcpRoomInfo(null);
      setShowPartyQrModal(false);
      partyRoomCodeRef.current = '';
      setPartyRoomCode('');
      setGameState(null);
      prevStateRef.current = null;
      viewModeRef.current = 'selector';
      setViewMode('selector');
      showToast('대전 세션이 만료되었거나 서버가 새로고침되었습니다. 새 대전을 시작해 주세요.');
    };

    const onPartyRoomCreated = ({ roomCode: createdCode, sessionToken, hostToken }) => {
      const normalized = normalizeClientRoomCode(createdCode);
      if (!normalized) return;
      if (sessionToken) saveStoredSessionToken(`party_${normalized}`, sessionToken);
      if (hostToken) saveStoredHostToken(normalized, hostToken);
      partyRoomCodeRef.current = normalized;
      setPartyRoomCode(normalized);
      setJoinRoomInput(normalized);
      setShowPartyQrModal(true);
    };

    const onPartySessionToken = ({ roomCode: tokenCode, sessionToken } = {}) => {
      const normalized = normalizeClientRoomCode(tokenCode);
      if (normalized && sessionToken) {
        saveStoredSessionToken(`party_${normalized}`, sessionToken);
      }
    };

    const onLocalSessionToken = ({ sessionToken } = {}) => {
      if (sessionToken) saveStoredSessionToken('local', sessionToken);
    };

    const onSandboxSessionToken = ({ roomId: tokRoomId, sessionToken } = {}) => {
      if (!sessionToken) return;
      const scopeId =
        typeof tokRoomId === 'string' && tokRoomId.startsWith('sandbox:')
          ? tokRoomId.slice('sandbox:'.length)
          : sandboxRoomIdRef.current;
      saveStoredSessionToken(`sandbox_${scopeId}`, sessionToken);
    };

    const onPartyRoomMissing = ({ roomCode: missingCode } = {}) => {
      clearPendingAction();
      showToast(
        missingCode
          ? `파티 방(${missingCode})을 찾을 수 없거나 만료되었습니다.`
          : '파티 방을 찾을 수 없거나 만료되었습니다.'
      );
    };

    const onConnect = () => {
      clearPendingAction();
      inFlightPauseRef.current = null;
      const mode = viewModeRef.current;
      const activePartyCode = partyRoomCodeRef.current;
      if (mode === 'tv') {
        if (activePartyCode) {
          socket.emit('register-tv', {
            roomCode: activePartyCode,
            hostToken: getStoredHostToken(activePartyCode) || undefined,
          });
        } else if (!isCastReceiver) {
          socket.emit('register-tv', {});
        }
      } else if (mode === 'sandbox') {
        if (prevStateRef.current?.roomId === 'victory_demo') return;
        if (startingSandboxRef.current && pendingSandboxStartPayloadRef.current) {
          socket.emit('start-sandbox', {
            ...pendingSandboxStartPayloadRef.current,
            sessionToken: getStoredSessionToken(`sandbox_${sandboxRoomIdRef.current}`),
          });
        } else {
          const sandboxToken = getStoredSessionToken(`sandbox_${sandboxRoomIdRef.current}`);
          socket.emit('register-sandbox', {
            playerId: playerIdRef.current,
            roomId: sandboxRoomIdRef.current,
            sessionToken: sandboxToken,
          });
          if (pendingAutoCancelRef.current) {
            socket.emit('cancel-auto-mode', {
              playerId: playerIdRef.current,
              roomId: sandboxRoomIdRef.current,
              sessionToken: sandboxToken,
            });
          }
        }
      } else if (mode === 'agent' && activePartyCode) {
        const prevPlayers = prevStateRef.current?.players || [];
        const wasJoined = prevPlayers.some(
          (p) => p.id === playerIdRef.current && !p.isAi && p.seatType !== 'mcp-agent'
        );
        if (wasJoined) {
          const clean = (playerNameRef.current || '').trim() || '베네치아 상인';
          socket.emit(
            'join-party-room',
            {
              roomCode: activePartyCode,
              playerId: playerIdRef.current,
              name: clean,
              sessionToken: getStoredSessionToken(`party_${activePartyCode}`),
            },
            (ack) => {
              if (ack?.ok && pendingAutoCancelRef.current) {
                socket.emit('cancel-auto-mode', { playerId: playerIdRef.current });
              }
            }
          );
        } else {
          socket.emit('register-tv', {
            roomCode: activePartyCode,
            hostToken: getStoredHostToken(activePartyCode) || undefined,
          });
        }
      } else if (mode === 'player') {
        const prevPlayers = prevStateRef.current?.players || [];
        const wasJoined = prevPlayers.some((p) => p.id === playerIdRef.current);
        if (wasJoined) {
          const clean = (playerNameRef.current || '').trim() || '베네치아 상인';
          if (activePartyCode) {
            socket.emit(
              'join-party-room',
              {
                roomCode: activePartyCode,
                playerId: playerIdRef.current,
                name: clean,
                sessionToken: getStoredSessionToken(`party_${activePartyCode}`),
              },
              (ack) => {
                if (ack?.ok && pendingAutoCancelRef.current) {
                  socket.emit('cancel-auto-mode', { playerId: playerIdRef.current });
                }
              }
            );
          } else {
            socket.emit('join-game', {
              playerId: playerIdRef.current,
              name: clean,
              isAi: false,
              sessionToken: getStoredSessionToken('local'),
            });
          }
        }
      }
    };

    const onAgentRoomCreated = (info) => {
      if (!info?.roomCode) return;
      const normalized = normalizeClientRoomCode(info.roomCode);
      if (normalized) {
        if (info.sessionToken) saveStoredSessionToken(`party_${normalized}`, info.sessionToken);
        if (info.hostToken) saveStoredHostToken(normalized, info.hostToken);
        partyRoomCodeRef.current = normalized;
        setPartyRoomCode(normalized);
        setJoinRoomInput(normalized);
      }
      setMcpRoomInfo(info);
      setShowMcpDrawer(true);
    };

    const onRoomMcpInfo = (info) => {
      if (!info?.roomCode) return;
      setMcpRoomInfo(info);
    };

    const onCommentaryEvent = (entry) => {
      if (!entry?.id) return;
      setGameState((prev) => {
        if (!prev) return prev;
        const list = Array.isArray(prev.commentary) ? prev.commentary : [];
        if (list.some((c) => c.id === entry.id)) return prev;
        return { ...prev, commentary: [...list.slice(-14), entry] };
      });
    };

    socket.on('state-update', onStateUpdate);
    socket.on('error-message', onErrorMessage);
    socket.on('turn-timeout', onTurnTimeout);
    socket.on('sandbox-session-missing', onSandboxSessionMissing);
    socket.on('party-room-created', onPartyRoomCreated);
    socket.on('party-session-token', onPartySessionToken);
    socket.on('local-session-token', onLocalSessionToken);
    socket.on('sandbox-session-token', onSandboxSessionToken);
    socket.on('party-room-missing', onPartyRoomMissing);
    socket.on('agent-room-created', onAgentRoomCreated);
    socket.on('room-mcp-info', onRoomMcpInfo);
    socket.on('commentary-event', onCommentaryEvent);
    socket.on('connect', onConnect);

    return () => {
      socket.off('state-update', onStateUpdate);
      socket.off('error-message', onErrorMessage);
      socket.off('turn-timeout', onTurnTimeout);
      socket.off('sandbox-session-missing', onSandboxSessionMissing);
      socket.off('party-room-created', onPartyRoomCreated);
      socket.off('party-session-token', onPartySessionToken);
      socket.off('local-session-token', onLocalSessionToken);
      socket.off('sandbox-session-token', onSandboxSessionToken);
      socket.off('party-room-missing', onPartyRoomMissing);
      socket.off('agent-room-created', onAgentRoomCreated);
      socket.off('room-mcp-info', onRoomMcpInfo);
      socket.off('commentary-event', onCommentaryEvent);
      socket.off('connect', onConnect);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (actionPendingTimerRef.current) clearTimeout(actionPendingTimerRef.current);
      if (autoCancelCooldownTimerRef.current) clearTimeout(autoCancelCooldownTimerRef.current);
    };
  }, [isCastReceiver, mutedRef, triggerDiffEffects]);

  // Reset page scroll when switching from scrollable setup screen into fixed tabletop view
  useEffect(() => {
    if (viewMode === 'sandbox' || viewMode === 'agent' || viewMode === 'tv') {
      window.scrollTo(0, 0);
    }
  }, [viewMode]);

  // Register room when viewMode changes
  useEffect(() => {
    if (viewMode === 'tv') {
      if (partyRoomCode) {
        socket.emit('register-tv', {
          roomCode: partyRoomCode,
          hostToken: getStoredHostToken(partyRoomCode) || undefined,
        });
      } else if (!isCastReceiver) {
        // Chromecast Receiver (`?cast=1`) without a roomCode waits cleanly for ATTACH_ROOM
        // instead of attaching to the global shared `local-table`.
        socket.emit('register-tv', {});
      }
    } else if (viewMode === 'sandbox') {
      if (skipNextRegisterSandboxRef.current || initialRoute.autostart || initialRoute.victoryDemo) {
        skipNextRegisterSandboxRef.current = false;
        return;
      }
      socket.emit('register-sandbox', {
        playerId,
        roomId: sandboxRoomId,
        sessionToken: getStoredSessionToken(`sandbox_${sandboxRoomId}`),
      });
    }
  }, [viewMode, partyRoomCode, isCastReceiver, playerId, sandboxRoomId, initialRoute.autostart, initialRoute.victoryDemo]);

  // Launch sandbox match cleanly in this tab's own isolated room
  const launchSandboxGame = (mode = setupTab === 'spec' ? 'spec' : 'pve', count = setupCount) => {
    const now = Date.now();
    if (now - lastSandboxLaunchAtRef.current < 400) return;
    lastSandboxLaunchAtRef.current = now;
    unlockAudio();

    const cleanName = playerName.trim() || '베네치아 상인';
    safeStorageSet('local', 'splendor_player_name', cleanName);
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    startingSandboxRef.current = true;
    autoCancelCooldownRef.current = false;
    pendingAutoCancelRef.current = false;
    setSandboxMode(mode);
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    clearOpponentWhisper();
    setConfirmRestart(false);
    setConfirmExit(false);
    setInspectedPlayerId(null);
    setShowSoundPanel(false);

    const seatAssignments = [];
    for (let i = 0; i < count; i += 1) {
      if (mode === 'pve' && i === 0) {
        seatAssignments.push(null);
        continue;
      }
      const chosenId = seatProfileMap[`${mode}:${i}`] || 'builtin-guild';
      const chosenProfile = (agentRegistry?.profiles || []).find(
        (p) => p.id === chosenId && p.verified
      );
      if (chosenProfile && chosenProfile.provider === 'gemini') {
        seatAssignments.push({
          seatType: 'gemini-agent',
          profileId: chosenProfile.id,
          name: chosenProfile.name,
        });
      } else {
        seatAssignments.push({ seatType: 'builtin-ai' });
      }
    }

    const payload = {
      roomId: sandboxRoomId,
      mode,
      count,
      playerId,
      playerName: cleanName,
      sessionToken: getStoredSessionToken(`sandbox_${sandboxRoomId}`),
      seatAssignments,
      trigger: 'new-match-from-lobby',
    };
    pendingSandboxStartPayloadRef.current = payload;
    skipNextRegisterSandboxRef.current = true;
    viewModeRef.current = 'sandbox';
    setViewMode('sandbox');
    if (USE_LOCAL_TRANSPORT || socket.connected) {
      socket.emit('start-sandbox', payload, (ack) => {
        if (ack && ack.ok === false) {
          startingSandboxRef.current = false;
          pendingSandboxStartPayloadRef.current = null;
          viewModeRef.current = 'selector';
          setViewMode('selector');
        }
      });
    } else {
      socket.connect();
    }
  };

  // Party Room + Chromecast helpers
  const STATIC_REMOTE_MSG =
    '정적(GitHub Pages) 모드에서는 실시간 파티·TV·MCP 멀티를 사용할 수 없습니다. Node.js 서버 실행 또는 ?server=<HTTPS_URL>을 연결해 주세요.';

  const handleCreatePartyRoom = () => {
    if (USE_LOCAL_TRANSPORT) {
      showToast(STATIC_REMOTE_MSG);
      return;
    }
    const cleanName = playerName.trim() || '베네치아 상인';
    safeStorageSet('local', 'splendor_player_name', cleanName);
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setJoinRoomInput('');
    setGameState(null);
    prevStateRef.current = null;
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    setViewMode('player');
    socket.emit('create-party-room', { playerId, name: cleanName }, (ack) => {
      if (ack && ack.ok === false) {
        viewModeRef.current = 'selector';
        setViewMode('selector');
      }
    });
  };

  const handleJoinPartyRoom = (rawCode = joinRoomInput) => {
    if (USE_LOCAL_TRANSPORT) {
      showToast(STATIC_REMOTE_MSG);
      return;
    }
    const cleanName = playerName.trim() || '베네치아 상인';
    const normalized = normalizeClientRoomCode(rawCode);
    safeStorageSet('local', 'splendor_player_name', cleanName);
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    if (normalized) {
      partyRoomCodeRef.current = normalized;
      setPartyRoomCode(normalized);
      setJoinRoomInput(normalized);
      setGameState(null);
      prevStateRef.current = null;
      setViewMode('player');
      socket.emit(
        'join-party-room',
        {
          roomCode: normalized,
          playerId,
          name: cleanName,
          sessionToken: getStoredSessionToken(`party_${normalized}`),
        },
        (ack) => {
          if (ack && ack.ok === false && ack.reason === 'static-mode') {
            viewModeRef.current = 'selector';
            setViewMode('selector');
          }
        }
      );
      return;
    }
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setViewMode('player');
    socket.emit(
      'join-game',
      {
        playerId,
        name: cleanName,
        isAi: false,
        sessionToken: getStoredSessionToken('local'),
      },
      (ack) => {
        if (ack && ack.ok === false && ack.reason === 'static-mode') {
          viewModeRef.current = 'selector';
          setViewMode('selector');
        }
      }
    );
  };

  const handleOpenTvForRoom = (rawCode = joinRoomInput) => {
    if (USE_LOCAL_TRANSPORT) {
      showToast(STATIC_REMOTE_MSG);
      return;
    }
    const normalized = normalizeClientRoomCode(rawCode);
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    partyRoomCodeRef.current = normalized;
    setPartyRoomCode(normalized);
    setJoinRoomInput(normalized);
    setGameState(null);
    prevStateRef.current = null;
    setViewMode('tv');
  };

  const handleAddPartyAi = () => {
    if (!activeRoomCode) return;
    socket.emit('add-party-ai', {
      roomCode: activeRoomCode,
      hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
    });
  };

  const handleStartPartyGame = () => {
    if (activeRoomCode) {
      socket.emit('start-party-game', {
        roomCode: activeRoomCode,
        hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
      });
    } else {
      socket.emit('start-game');
    }
  };

  const handleCastCurrentRoom = () => {
    if (!activeRoomCode) {
      if (androidBridge.openCastPicker()) {
        showToast('Chromecast 기기 선택 창을 열었습니다.');
      }
      return;
    }
    if (!castConnected) {
      if (androidBridge.openCastPicker()) {
        showToast('Chromecast 기기 선택 창을 열었습니다.');
        return;
      }
    }
    const sent = androidBridge.castRoom(activeRoomCode, castTvUrl);
    if (sent) {
      showToast('Chromecast TV로 현재 파티 보드를 전송했습니다.');
    } else if (androidBridge.openCastPicker()) {
      showToast('Chromecast 기기 선택 창을 열었습니다.');
    }
  };

  const handleResetLocalTable = () => {
    pendingExplicitResetRef.current = true;
    socket.emit('reset-local-table', { explicitConfirm: true }, (ack) => {
      if (ack?.ok) {
        showToast('로컬 테이블을 빈 대기실로 초기화했습니다.');
      }
    });
  };

  const handleLeaveParty = () => {
    clearPendingAction();
    if (activeRoomCode) {
      socket.emit('leave-party-room', {
        playerId,
        hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
      });
    } else if (viewModeRef.current === 'player') {
      socket.emit('leave-party-room', { playerId });
    }
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setJoinRoomInput('');
    setShowPartyQrModal(false);
    setShowMcpDrawer(false);
    setMcpRoomInfo(null);
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    setConfirmRestart(false);
    setConfirmExit(false);
    setGameState(null);
    prevStateRef.current = null;
    setViewMode('selector');
  };

  const handleAssignSeatProfile = (seatIdx, nextProfileId) => {
    const modeKey = setupTab === 'spec' ? 'spec' : 'pve';
    setSeatProfileMap((prev) => ({ ...prev, [`${modeKey}:${seatIdx}`]: nextProfileId }));
  };

  // Mixed Human · Gemini AI · MCP AI Agent · Built-in AI Room Creation
  const handleUpdateAgentSeat = (idx, patch) => {
    const verifiedGeminiList = (agentRegistry?.profiles || []).filter(
      (p) => p.provider === 'gemini' && p.verified
    );
    setAgentSeats((prev) =>
      prev.map((seat, i) => {
        if (i !== idx) return seat;
        const nextType = patch.seatType ?? seat.seatType;
        let nextName = patch.name !== undefined ? patch.name : seat.name;
        let nextProfileId = patch.profileId !== undefined ? patch.profileId : seat.profileId;
        if (patch.seatType && patch.seatType !== seat.seatType) {
          if (nextType === 'human') {
            nextName = '';
            nextProfileId = undefined;
          } else if (nextType === 'mcp-agent') {
            nextName = `에이전트 ${idx + 1}`;
            nextProfileId = undefined;
          } else if (nextType === 'gemini-agent') {
            const firstVerified = verifiedGeminiList[0];
            nextProfileId = firstVerified?.id;
            nextName = firstVerified?.name || `Gemini 상인 ${idx + 1}`;
          } else if (nextType === 'builtin-ai') {
            const aiPool = ['로렌초 (AI)', '베아트리체 (AI)', '코시모 (AI)', '이사벨라 (AI)'];
            nextName = aiPool[idx % aiPool.length];
            nextProfileId = undefined;
          }
        }
        return { ...seat, ...patch, seatType: nextType, name: nextName, profileId: nextProfileId };
      })
    );
  };

  const handleAddAgentSeat = () => {
    setAgentSeats((prev) => {
      if (prev.length >= 4) return prev;
      return [...prev, { seatType: 'mcp-agent', name: `에이전트 ${prev.length + 1}` }];
    });
  };

  const handleRemoveAgentSeat = (idx) => {
    setAgentSeats((prev) => (prev.length <= 2 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const handleCreateAgentRoom = () => {
    if (USE_LOCAL_TRANSPORT) {
      showToast(STATIC_REMOTE_MSG);
      return;
    }
    const cleanName = playerName.trim() || '베네치아 상인';
    safeStorageSet('local', 'splendor_player_name', cleanName);
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setJoinRoomInput('');
    setMcpRoomInfo(null);
    setGameState(null);
    prevStateRef.current = null;
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);

    let assignedHostHuman = false;
    const preparedSeats = agentSeats.map((s, idx) => {
      if (s.seatType === 'human' && !assignedHostHuman) {
        assignedHostHuman = true;
        return { seatType: 'human', name: (s.name || '').trim() || cleanName, playerId };
      }
      if (s.seatType === 'gemini-agent') {
        return {
          seatType: 'gemini-agent',
          profileId: s.profileId,
          name: (s.name || '').trim() || `Gemini 상인 ${idx + 1}`,
        };
      }
      return {
        seatType: s.seatType,
        name: (s.name || '').trim() || (s.seatType === 'mcp-agent' ? `에이전트 ${idx + 1}` : `상인 ${idx + 1}`),
      };
    });

    setViewMode('agent');
    socket.emit(
      'create-agent-room',
      {
        playerId,
        name: cleanName,
        seats: preparedSeats,
        agentTurnDurationMs: agentTimeoutMs,
        autoStart: false,
      },
      (ack) => {
        if (ack && ack.ok === false) {
          viewModeRef.current = 'selector';
          setViewMode('selector');
        }
      }
    );
  };

  const handleOpenMcpDrawer = () => {
    if (!activeRoomCode) {
      showToast('MCP 접속 정보는 에이전트 대전 방에서만 확인할 수 있습니다.');
      return;
    }
    const hostTok = mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined;
    if (gameState?.hostId === playerId || hostTok) {
      socket.emit(
        'get-room-mcp-info',
        { roomCode: activeRoomCode, hostToken: hostTok },
        (ack) => {
          if (ack?.ok) {
            setMcpRoomInfo(ack);
            setShowMcpDrawer(true);
          } else {
            showToast('MCP 접속 정보를 불러올 수 없습니다. 방장 권한을 확인해 주세요.');
          }
        }
      );
      if (mcpRoomInfo) setShowMcpDrawer(true);
    } else {
      showToast('방장만 MCP 접속 토큰 정보를 조회할 수 있습니다.');
    }
  };

  const handleOpenReplayArchive = (matchId = null) => {
    setReplayInitialMatchId(matchId);
    setShowReplayModal(true);
  };

  // Support ?autostart=1 directly for verification & instant play
  useEffect(() => {
    if (initialRoute.autostart && !autostartRanRef.current) {
      autostartRanRef.current = true;
      pendingExplicitResetRef.current = true;
      startingSandboxRef.current = true;
      socket.emit('start-sandbox', {
        roomId: sandboxRoomId,
        mode: 'pve',
        count: 3,
        playerId,
        playerName: playerName.trim() || '베네치아 상인',
        sessionToken: getStoredSessionToken(`sandbox_${sandboxRoomId}`),
        trigger: 'new-match-from-lobby',
      });
    }
  }, [initialRoute.autostart, playerId, playerName, sandboxRoomId]);

  // Support ?victoryDemo=1 for direct victory ceremony verification
  useEffect(() => {
    if (initialRoute.victoryDemo && !autostartRanRef.current) {
      autostartRanRef.current = true;
      const demoState = buildVictoryDemoState(playerId, playerName);
      prevStateRef.current = demoState;
      setGameState(demoState);
    }
  }, [initialRoute.victoryDemo, playerId, playerName]);

  // Sync document.body.dataset.state for crisp state observability
  useEffect(() => {
    if (viewMode === 'selector') {
      document.body.dataset.state = 'title';
    } else if (gameState?.status === 'finished') {
      document.body.dataset.state = 'gameover';
    } else if (gameState?.status === 'playing') {
      document.body.dataset.state = 'playing';
    } else {
      document.body.dataset.state = 'lobby';
    }
  }, [viewMode, gameState?.status]);

  // Global keyboard shortcuts (single stable listener)
  const keydownHandlerRef = useRef(null);
  useEffect(() => {
    keydownHandlerRef.current = (e) => {
      const tag = e.target?.tagName;

      // Always allow Escape to dismiss open dialogs/popovers even when an input inside them has focus
      if (e.key === 'Escape') {
        if (inspectCard) {
          setInspectCard(null);
          if (viewModeRef.current === 'player') socket.emit('unfocus-card');
        }
        if (showSoundPanel) setShowSoundPanel(false);
        if (showChronicle) setShowChronicle(false);
        if (showAgentSettings) setShowAgentSettings(false);
        if (showMcpDrawer) setShowMcpDrawer(false);
        if (showPartyQrModal) setShowPartyQrModal(false);
        if (confirmRestart) setConfirmRestart(false);
        if (confirmExit) setConfirmExit(false);
        return;
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.key === 'm' || e.key === 'M') {
        setMuted((prev) => !prev);
        return;
      }
      if (e.key === 'b' || e.key === 'B') {
        handleToggleBgm();
        return;
      }
      if (
        viewMode === 'selector' &&
        setupTab !== 'local' &&
        setupTab !== 'mcp' &&
        !showReplayModal &&
        !showAgentSettings &&
        !showSoundPanel &&
        !showPartyQrModal &&
        !showMcpDrawer &&
        tag !== 'BUTTON' &&
        tag !== 'SELECT'
      ) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          launchSandboxGame(setupTab === 'spec' ? 'spec' : 'pve', setupCount);
        }
      }
    };
  });

  useEffect(() => {
    const onKeyDown = (e) => keydownHandlerRef.current?.(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Identify active player and bottom-dock merchant
  const players = gameState?.players || [];
  const currentPlayer = players[gameState?.currentPlayerIndex] || null;
  const humanPlayer = players.find((p) => p.id === playerId) || null;
  const isHumanTurn =
    gameState?.status === 'playing' &&
    Boolean(humanPlayer) &&
    currentPlayer?.id === humanPlayer.id &&
    !humanPlayer.isAi &&
    !humanPlayer.requiresGemReturn;

  const dockMerchant =
    ((viewMode === 'sandbox' && sandboxMode === 'pve' && humanPlayer) ||
      (viewMode === 'agent' && humanPlayer)) ||
    players.find((p) => p.id === inspectedPlayerId) ||
    currentPlayer ||
    players[0] ||
    null;

  const leftOpponents = players.filter((p) => p.id !== dockMerchant?.id);

  // Authoritative turn countdown with solo modal pause support
  const turnDurationMs = gameState?.turnDurationMs || 30000;
  const isTurnClockPaused = Boolean(
    gameState?.status === 'playing' &&
      gameState?.turnClockPaused &&
      typeof gameState?.turnPausedRemainingMs === 'number'
  );
  const isTurnClockActive =
    gameState?.status === 'playing' &&
    (isTurnClockPaused || typeof gameState?.turnDeadlineAt === 'number');
  const effectiveNow = clockNow + serverClockOffset;
  const turnRemainingMs = isTurnClockActive
    ? isTurnClockPaused
      ? Math.max(0, Math.min(turnDurationMs, gameState.turnPausedRemainingMs))
      : Math.max(0, Math.min(turnDurationMs, gameState.turnDeadlineAt - effectiveNow))
    : null;
  const turnRemainingSec =
    turnRemainingMs !== null
      ? Math.max(0, Math.min(Math.ceil(turnDurationMs / 1000), Math.ceil(turnRemainingMs / 1000)))
      : null;
  const turnProgress =
    turnRemainingMs !== null ? Math.max(0, Math.min(1, turnRemainingMs / turnDurationMs)) : 1;
  const mustReturnGems = Boolean(humanPlayer && humanPlayer.requiresGemReturn);
  const isHumanActiveClock =
    gameState?.status === 'playing' &&
    Boolean(humanPlayer) &&
    currentPlayer?.id === humanPlayer.id &&
    !humanPlayer.isAi;
  const needsExitConfirm =
    viewMode === 'sandbox' &&
    gameState?.status === 'playing' &&
    gameState?.roomId !== 'victory_demo';
  const showExitConfirm = Boolean(confirmExit && needsExitConfirm);
  const showRestartConfirm = Boolean(confirmRestart && canControlActiveRoom);
  const isSoloPvePlaying =
    viewMode === 'sandbox' &&
    sandboxMode === 'pve' &&
    gameState?.status === 'playing' &&
    gameState?.roomId !== 'victory_demo';
  const shouldPauseTurnClock = Boolean(
    isSoloPvePlaying &&
      isHumanActiveClock &&
      (inspectCard || showExitConfirm || showRestartConfirm || showSoundPanel || mustReturnGems)
  );
  const isTurnUrgent =
    !isTurnClockPaused &&
    !shouldPauseTurnClock &&
    turnRemainingSec !== null &&
    turnRemainingSec <= 10 &&
    turnRemainingSec > 0;

  // 1-Hz state ticker (150ms boundary poll) for authoritative 30-second turn countdown
  useEffect(() => {
    if (
      gameState?.status !== 'playing' ||
      isTurnClockPaused ||
      shouldPauseTurnClock ||
      !gameState?.turnDeadlineAt
    ) {
      return undefined;
    }
    const deadline = gameState.turnDeadlineAt;
    const duration = gameState.turnDurationMs || 30000;
    const startedAt = typeof gameState.turnStartedAt === 'number' ? gameState.turnStartedAt : null;
    const computeKey = (now) => {
      const effectiveNowLocal = now + serverClockOffset;
      const inTransition = startedAt !== null && effectiveNowLocal < startedAt;
      const remaining = Math.max(0, Math.min(duration, deadline - effectiveNowLocal));
      return `${inTransition ? 1 : 0}:${Math.ceil(remaining / 1000)}`;
    };
    let lastKey = computeKey(Date.now());
    const id = setInterval(() => {
      const now = Date.now();
      const nextKey = computeKey(now);
      if (nextKey !== lastKey) {
        lastKey = nextKey;
        setClockNow(now);
      }
    }, 150);
    return () => clearInterval(id);
  }, [
    gameState?.status,
    isTurnClockPaused,
    shouldPauseTurnClock,
    gameState?.turnDeadlineAt,
    gameState?.turnDurationMs,
    gameState?.turnStartedAt,
    gameState?.turnSequence,
    serverClockOffset,
  ]);

  // Pause/resume server-authoritative turn timer while solo modals/dialogs are open (race-safe)
  useEffect(() => {
    if (!isSoloPvePlaying || !humanPlayer) {
      inFlightPauseRef.current = null;
      return;
    }
    const seq = gameState?.turnSequence ?? 0;
    const epoch = gameState?.matchEpoch ?? 1;
    const serverPaused = Boolean(gameState?.turnClockPaused);
    const desiredPaused = shouldPauseTurnClock;

    if (desiredPaused === serverPaused) {
      if (
        inFlightPauseRef.current &&
        inFlightPauseRef.current.seq === seq &&
        inFlightPauseRef.current.epoch === epoch &&
        inFlightPauseRef.current.paused === serverPaused
      ) {
        inFlightPauseRef.current = null;
      }
      return;
    }

    if (
      inFlightPauseRef.current &&
      inFlightPauseRef.current.seq === seq &&
      inFlightPauseRef.current.epoch === epoch &&
      inFlightPauseRef.current.paused === desiredPaused
    ) {
      return;
    }

    const marker = { seq, epoch, paused: desiredPaused };
    inFlightPauseRef.current = marker;

    socket.emit(
      'set-turn-clock-pause',
      {
        paused: desiredPaused,
        playerId: humanPlayer.id,
        roomId: sandboxRoomIdRef.current,
        sessionToken: getStoredSessionToken(`sandbox_${sandboxRoomIdRef.current}`),
      },
      () => {
        if (inFlightPauseRef.current === marker) {
          inFlightPauseRef.current = null;
        }
      }
    );
  }, [
    isSoloPvePlaying,
    humanPlayer,
    gameState?.matchEpoch,
    gameState?.turnSequence,
    gameState?.turnClockPaused,
    shouldPauseTurnClock,
  ]);

  // Countdown tick cue during 10..1 on the human player's turn
  useEffect(() => {
    if (
      !isHumanActiveClock ||
      isTurnClockPaused ||
      shouldPauseTurnClock ||
      !isTurnUrgent ||
      turnRemainingSec === null
    ) {
      lastTickedSecondRef.current = null;
      return;
    }
    const tickKey = `${gameState?.turnSequence ?? 0}:${turnRemainingSec}`;
    if (lastTickedSecondRef.current !== tickKey) {
      lastTickedSecondRef.current = tickKey;
      playCountdownTick(mutedRef.current, turnRemainingSec);
    }
  }, [
    isHumanActiveClock,
    isTurnClockPaused,
    shouldPauseTurnClock,
    isTurnUrgent,
    turnRemainingSec,
    gameState?.turnSequence,
    mutedRef,
  ]);

  const handleCancelAutoMode = ({ silent = false } = {}) => {
    if (!humanPlayer || humanPlayer.isAi || !humanPlayer.autoMode) return;
    if (autoCancelCooldownRef.current) return;
    autoCancelCooldownRef.current = true;
    if (autoCancelCooldownTimerRef.current) clearTimeout(autoCancelCooldownTimerRef.current);
    autoCancelCooldownTimerRef.current = setTimeout(() => {
      autoCancelCooldownRef.current = false;
      autoCancelCooldownTimerRef.current = null;
    }, 220);
    pendingAutoCancelRef.current = true;

    const targetPlayerId = humanPlayer.id;
    const cancelPayload = {
      playerId: targetPlayerId,
      roomId: viewModeRef.current === 'sandbox' ? sandboxRoomIdRef.current : undefined,
      sessionToken:
        viewModeRef.current === 'sandbox'
          ? getStoredSessionToken(`sandbox_${sandboxRoomIdRef.current}`)
          : undefined,
    };

    // Always compute optimistic timestamp from live Date.now() so a paused/stale clockNow never sets a past deadline
    const freshNow = Date.now();
    setClockNow(freshNow);
    const optimisticNowMs = freshNow + serverClockOffset;
    setGameState((prev) => {
      if (!prev || !Array.isArray(prev.players)) return prev;
      const idx = prev.players.findIndex((p) => p.id === targetPlayerId);
      if (idx === -1 || !prev.players[idx].autoMode) return prev;
      const nextPlayers = prev.players.map((p, i) =>
        i === idx ? { ...p, autoMode: false } : p
      );
      const isMyActiveTurn = prev.status === 'playing' && prev.currentPlayerIndex === idx;
      return {
        ...prev,
        players: nextPlayers,
        ...(isMyActiveTurn
          ? prev.turnClockPaused
            ? {
                turnDurationMs: 30000,
                turnStartedAt: optimisticNowMs,
                turnPausedRemainingMs: 30000,
                turnDeadlineAt: null,
              }
            : {
                turnDurationMs: 30000,
                turnStartedAt: optimisticNowMs,
                turnDeadlineAt: optimisticNowMs + 30000,
              }
          : {}),
      };
    });

    socket.emit('cancel-auto-mode', cancelPayload, (ack) => {
      if (ack?.ok) {
        pendingAutoCancelRef.current = false;
        return;
      }
      if (viewModeRef.current === 'sandbox') {
        socket.emit('register-sandbox', {
          playerId: playerIdRef.current,
          roomId: sandboxRoomIdRef.current,
          sessionToken: getStoredSessionToken(`sandbox_${sandboxRoomIdRef.current}`),
        });
        setTimeout(() => {
          if (pendingAutoCancelRef.current) {
            socket.emit('cancel-auto-mode', cancelPayload);
          }
        }, 120);
      } else if (partyRoomCodeRef.current) {
        const code = partyRoomCodeRef.current;
        socket.emit(
          'join-party-room',
          {
            roomCode: code,
            playerId: playerIdRef.current,
            name: (playerNameRef.current || '').trim() || '베네치아 상인',
            sessionToken: getStoredSessionToken(`party_${code}`),
          },
          (joinAck) => {
            if (joinAck?.ok && pendingAutoCancelRef.current) {
              socket.emit('cancel-auto-mode', cancelPayload);
            }
          }
        );
      }
    });

    if (!silent) {
      showToast('AUTO 모드가 해제되었습니다. 수동 조작으로 전환합니다.');
    }
  };

  const handleInspectCard = (card, fromReserved = false) => {
    if (!card || card.id === 'secret') return;
    handleCancelAutoMode();
    playCardSelect(muted, card.level || card.tier || 1);
    setInspectCard({ card, fromReserved });
    if (viewModeRef.current === 'player' && !fromReserved && card.id) {
      socket.emit('focus-card', { playerId, cardId: card.id });
    }
  };

  const handleCloseInspectCard = () => {
    setInspectCard(null);
    if (viewModeRef.current === 'player') {
      socket.emit('unfocus-card', { playerId });
    }
  };

  // Gem selection logic
  const availableDistinctGems = GEM_COLORS.filter((c) => (gameState?.gems?.[c] || 0) > 0).length;
  const requiredDistinctGems = Math.min(3, availableDistinctGems);

  const handleToggleGemPick = (color) => {
    if (!isHumanTurn) return;
    handleCancelAutoMode();
    if (color === 'gold') {
      showToast('황금 조커 토큰은 카드를 킵(예약)할 때 자동으로 1개 획득합니다.');
      return;
    }
    const bankCount = gameState?.gems?.[color] || 0;
    if (bankCount <= 0) return;

    const alreadyPicked = selectedGems.filter((c) => c === color).length;
    const uniqueCount = new Set(selectedGems).size;

    if (alreadyPicked === 0 && selectedGems.length >= 3 && uniqueCount === 3) {
      showToast('이미 3개 색상을 선택했습니다. "보석 가져오기"를 누르거나 선택한 칩을 눌러 해제하세요.');
      return;
    }

    if (alreadyPicked === 1 && selectedGems.length === 1 && bankCount < 4) {
      showToast('같은 색 2개는 은행에 4개 이상 남았을 때만 가져올 수 있습니다.');
    }

    const willDeselect =
      alreadyPicked === 2 ||
      (alreadyPicked === 1 && !(selectedGems.length === 1 && bankCount >= 4));
    playChipPick(muted, color, willDeselect ? -1 : selectedGems.length);
    triggerBankClickSparkle(color);

    setSelectedGems((prev) => {
      const sameColorCount = prev.filter((c) => c === color).length;
      const uniqueColors = new Set(prev);
      if (sameColorCount === 2) return prev.filter((c) => c !== color);
      if (sameColorCount === 1) {
        if (prev.length === 1 && bankCount >= 4) return [color, color];
        return prev.filter((c) => c !== color);
      }
      if (prev.length === 2 && uniqueColors.size === 1) return [color];
      if (prev.length >= 3) return prev;
      return [...prev, color];
    });
  };

  const removePickedGemAt = (idx) => {
    playChipPick(muted, selectedGems[idx] || 'white', -1);
    setSelectedGems((prev) => prev.filter((_, i) => i !== idx));
  };

  const canSubmitGemPick = (() => {
    if (!isHumanTurn || selectedGems.length === 0) return false;
    if (selectedGems.length === 2 && selectedGems[0] === selectedGems[1]) {
      return (gameState?.gems?.[selectedGems[0]] || 0) >= 4;
    }
    const unique = new Set(selectedGems);
    if (unique.size !== selectedGems.length) return false;
    if (selectedGems.some((c) => (gameState?.gems?.[c] || 0) <= 0)) return false;
    return requiredDistinctGems > 0 && selectedGems.length === requiredDistinctGems;
  })();

  const gemSelectionHint = (() => {
    if (selectedGems.length === 0) return '';
    if (canSubmitGemPick) {
      return selectedGems.length === 2 && selectedGems[0] === selectedGems[1]
        ? '같은 색 2개 채집'
        : `서로 다른 색 ${selectedGems.length}/${requiredDistinctGems}`;
    }
    if (selectedGems.length === 1) {
      const canTakeSameTwo = (gameState?.gems?.[selectedGems[0]] || 0) >= 4;
      if (requiredDistinctGems >= 3) {
        return canTakeSameTwo
          ? '서로 다른 보석 3개 또는 같은 보석 2개를 선택하세요'
          : '서로 다른 보석을 2개 더 선택하세요';
      }
      return canTakeSameTwo
        ? '다른 보석 1개 또는 같은 보석 1개를 더 선택하세요'
        : '다른 보석을 1개 더 선택하세요';
    }
    if (selectedGems.length === 2) {
      if (selectedGems[0] === selectedGems[1]) {
        return '같은 색 2개는 은행에 4개 이상 남았을 때만 가능합니다';
      }
      return '다른 색 보석을 1개 더 선택하세요';
    }
    return '서로 다른 보석 3개 또는 같은 보석 2개를 선택하세요';
  })();

  const canPassTurn = (() => {
    if (!isHumanTurn || !humanPlayer || !gameState) return false;
    if (availableDistinctGems > 0) return false;
    const reservedCount = humanPlayer.reserved?.length || 0;
    const hasBoardOrDeck = [1, 2, 3].some(
      (t) => (gameState.board?.[t]?.length || 0) > 0 || (gameState.deckCounts?.[t] || 0) > 0
    );
    if (reservedCount < 3 && hasBoardOrDeck) return false;
    const anyAffordableReserved = (humanPlayer.reserved || []).some((c) => canAffordCard(humanPlayer, c));
    if (anyAffordableReserved) return false;
    const anyAffordableBoard = [1, 2, 3].some((t) =>
      (gameState.board?.[t] || []).some((c) => canAffordCard(humanPlayer, c))
    );
    return !anyAffordableBoard;
  })();

  const expectedTurnGuard = {
    expectedTurnSequence: gameState?.turnSequence,
    expectedMatchEpoch: gameState?.matchEpoch,
  };

  const handleConfirmGems = () => {
    if (!humanPlayer || !canSubmitGemPick || actionPendingRef.current) return;
    handleCancelAutoMode({ silent: true });
    beginPendingAction();
    recordLocalSfx(lastLocalSfxRef, 'chipCollect');
    playChipCollect(muted, selectedGems);
    if (selectedGems.length === 2 && selectedGems[0] === selectedGems[1]) {
      socket.emit('take-two-gems', {
        playerId: humanPlayer.id,
        color: selectedGems[0],
        ...expectedTurnGuard,
      });
    } else {
      socket.emit('take-gems', {
        playerId: humanPlayer.id,
        colors: selectedGems,
        ...expectedTurnGuard,
      });
    }
    setSelectedGems([]);
  };

  const handleBuyCard = (card) => {
    if (!humanPlayer || !isHumanTurn || actionPendingRef.current) return;
    handleCancelAutoMode({ silent: true });
    beginPendingAction();
    recordLocalSfx(lastLocalSfxRef, 'cardBuy');
    playCardBuy(muted);
    socket.emit('buy-card', {
      playerId: humanPlayer.id,
      cardId: card.id,
      ...expectedTurnGuard,
    });
    handleCloseInspectCard();
    setSelectedGems([]);
  };

  const handleReserveCard = (card, tier = null) => {
    if (!humanPlayer || !isHumanTurn || actionPendingRef.current) return;
    handleCancelAutoMode({ silent: true });
    if ((humanPlayer.reserved?.length || 0) >= 3) {
      showToast('킵 슬롯(최대 3장)이 모두 가득 찼습니다.');
      return;
    }
    beginPendingAction();
    recordLocalSfx(lastLocalSfxRef, 'cardReserve');
    playCardReserve(muted);
    socket.emit('reserve-card', {
      playerId: humanPlayer.id,
      cardId: card ? card.id : null,
      tier: card ? null : tier,
      ...expectedTurnGuard,
    });
    handleCloseInspectCard();
    setSelectedGems([]);
  };

  const handlePassTurn = () => {
    if (!humanPlayer || !canPassTurn || actionPendingRef.current) return;
    handleCancelAutoMode({ silent: true });
    beginPendingAction();
    socket.emit('pass-turn', {
      playerId: humanPlayer.id,
      ...expectedTurnGuard,
    });
    setSelectedGems([]);
  };

  // Excess gem return logic
  const humanGemTotal = humanPlayer
    ? Object.values(humanPlayer.gems || {}).reduce((a, b) => a + b, 0)
    : 0;
  const excessToReturn = Math.max(0, humanGemTotal - 10);
  const selectedReturnTotal = Object.values(returnSelection).reduce((a, b) => a + b, 0);

  const adjustReturnColor = (color, delta) => {
    if (!humanPlayer) return;
    handleCancelAutoMode();
    playChipPick(muted, color, delta < 0 ? -1 : 0);
    setReturnSelection((prev) => {
      const current = prev[color] || 0;
      const held = humanPlayer.gems?.[color] || 0;
      const totalNow = Object.values(prev).reduce((a, b) => a + b, 0);
      if (delta > 0 && (current >= held || totalNow >= excessToReturn)) return prev;
      if (delta < 0 && current <= 0) return prev;
      return { ...prev, [color]: current + delta };
    });
  };

  const handleSubmitGemReturn = () => {
    if (!humanPlayer || selectedReturnTotal !== excessToReturn || actionPendingRef.current) return;
    handleCancelAutoMode({ silent: true });
    beginPendingAction();
    const returnedColors = Object.entries(returnSelection)
      .filter(([, cnt]) => cnt > 0)
      .map(([c]) => c);
    recordLocalSfx(lastLocalSfxRef, 'chipReturn');
    playChipReturn(muted, returnedColors, 0.95);
    socket.emit('return-gems', {
      playerId: humanPlayer.id,
      gemCounts: returnSelection,
      ...expectedTurnGuard,
    });
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
  };

  // Tabletop restart / exit handlers
  const handleExplicitRestart = () => {
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    autoCancelCooldownRef.current = false;
    pendingAutoCancelRef.current = false;
    setConfirmRestart(false);
    setConfirmExit(false);
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    socket.emit('restart-game', {
      trigger: 'explicit-user-restart',
      explicitConfirm: true,
      roomCode: activeRoomCode || undefined,
      roomId: viewMode === 'sandbox' ? sandboxRoomIdRef.current : undefined,
      sessionToken:
        viewMode === 'sandbox'
          ? getStoredSessionToken(`sandbox_${sandboxRoomIdRef.current}`)
          : undefined,
      playerId,
      hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
    });
  };

  const handleEndOfGameRestart = () => {
    if (gameState?.roomId === 'victory_demo') {
      launchSandboxGame('pve', 3);
      return;
    }
    pendingExplicitResetRef.current = true;
    autoCancelCooldownRef.current = false;
    pendingAutoCancelRef.current = false;
    socket.emit('restart-game', {
      trigger: 'end-of-game',
      explicitConfirm: true,
      roomCode: activeRoomCode || undefined,
      roomId: viewMode === 'sandbox' ? sandboxRoomIdRef.current : undefined,
      sessionToken:
        viewMode === 'sandbox'
          ? getStoredSessionToken(`sandbox_${sandboxRoomIdRef.current}`)
          : undefined,
      playerId,
      hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
    });
  };

  const handleReturnHomeFromTabletop = () => {
    clearPendingAction();
    autoCancelCooldownRef.current = false;
    pendingAutoCancelRef.current = false;
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    clearOpponentWhisper();
    setShowChronicle(false);
    setShowSoundPanel(false);
    setConfirmRestart(false);
    setConfirmExit(false);
    setShowMcpDrawer(false);
    setMcpRoomInfo(null);
    if (viewMode === 'sandbox') {
      socket.emit('leave-sandbox');
    } else if (viewMode === 'tv') {
      socket.emit('leave-tv');
    } else if (viewMode === 'agent' || partyRoomCodeRef.current) {
      socket.emit('leave-party-room', {
        hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
      });
    }
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    startingSandboxRef.current = false;
    pendingSandboxStartPayloadRef.current = null;
    prevStateRef.current = null;
    setGameState(null);
    viewModeRef.current = 'selector';
    setViewMode('selector');
  };

  const handleReturnHomeFromVictory = () => {
    if (gameState?.roomId !== 'victory_demo') {
      if (viewMode === 'tv') {
        socket.emit('leave-tv');
      } else if (viewMode === 'agent') {
        socket.emit('leave-party-room', {
          hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
        });
      } else {
        socket.emit('leave-sandbox');
      }
    }
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setMcpRoomInfo(null);
    setShowMcpDrawer(false);
    prevStateRef.current = null;
    setGameState(null);
    setViewMode('selector');
  };

  const handleLeaveTvToSelector = () => {
    socket.emit('leave-tv');
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setGameState(null);
    prevStateRef.current = null;
    setViewMode('selector');
  };

  // =========================================================================
  // VIEW 1: SETUP / TITLE SCREEN
  // =========================================================================
  if (viewMode === 'selector') {
    return (
      <SetupView
        toastMsg={toastMsg}
        audio={audio}
        setupTab={setupTab}
        setSetupTab={setSetupTab}
        setupCount={setupCount}
        setSetupCount={setSetupCount}
        playerName={playerName}
        setPlayerName={setPlayerName}
        joinRoomInput={joinRoomInput}
        setJoinRoomInput={setJoinRoomInput}
        agentRegistry={agentRegistry}
        onRegistryUpdated={setAgentRegistry}
        seatProfileMap={seatProfileMap}
        onAssignSeatProfile={handleAssignSeatProfile}
        showAgentSettings={showAgentSettings}
        setShowAgentSettings={setShowAgentSettings}
        agentSeats={agentSeats}
        agentTimeoutMs={agentTimeoutMs}
        setAgentTimeoutMs={setAgentTimeoutMs}
        onUpdateAgentSeat={handleUpdateAgentSeat}
        onAddAgentSeat={handleAddAgentSeat}
        onRemoveAgentSeat={handleRemoveAgentSeat}
        onCreateAgentRoom={handleCreateAgentRoom}
        onCreatePartyRoom={handleCreatePartyRoom}
        onJoinPartyRoom={handleJoinPartyRoom}
        onOpenTvForRoom={handleOpenTvForRoom}
        onLaunchSandboxGame={launchSandboxGame}
        onOpenReplayArchive={handleOpenReplayArchive}
        showReplayModal={showReplayModal}
        replayInitialMatchId={replayInitialMatchId}
        onCloseReplayModal={() => setShowReplayModal(false)}
        serverOrigin={SERVER_ORIGIN}
        staticMode={USE_LOCAL_TRANSPORT}
      />
    );
  }

  // =========================================================================
  // VIEW 2: TV / CHROMECAST LOBBY
  // =========================================================================
  if (viewMode === 'tv' && (!gameState || gameState.status === 'lobby')) {
    return (
      <TvLobbyView
        toastMsg={toastMsg}
        audio={audio}
        isCastReceiver={isCastReceiver}
        activeRoomCode={activeRoomCode}
        partyJoinUrl={partyJoinUrl}
        gameState={gameState}
        players={players}
        playerId={playerId}
        onStartPartyGame={handleStartPartyGame}
        onLeaveTvToSelector={handleLeaveTvToSelector}
        onResetLocalTable={!activeRoomCode ? handleResetLocalTable : undefined}
      />
    );
  }

  // =========================================================================
  // VIEW 3: MOBILE HANDHELD CONTROLLER
  // =========================================================================
  if (viewMode === 'player') {
    return (
      <MobileControllerView
        toastMsg={toastMsg}
        audio={audio}
        gameState={gameState}
        players={players}
        currentPlayer={currentPlayer}
        playerId={playerId}
        playerName={playerName}
        setPlayerName={setPlayerName}
        partyRoomCode={partyRoomCode}
        activeRoomCode={activeRoomCode}
        joinRoomInput={joinRoomInput}
        setJoinRoomInput={setJoinRoomInput}
        mobileTab={mobileTab}
        setMobileTab={setMobileTab}
        selectedGems={selectedGems}
        setSelectedGems={setSelectedGems}
        canSubmitGemPick={canSubmitGemPick}
        gemSelectionHint={gemSelectionHint}
        canPassTurn={canPassTurn}
        inspectCard={inspectCard}
        setInspectCard={setInspectCard}
        onCloseInspectCard={handleCloseInspectCard}
        mustReturnGems={mustReturnGems}
        returnSelection={returnSelection}
        selectedReturnTotal={selectedReturnTotal}
        excessToReturn={excessToReturn}
        turnRemainingSec={turnRemainingSec}
        showPartyQrModal={showPartyQrModal}
        setShowPartyQrModal={setShowPartyQrModal}
        partyJoinUrl={partyJoinUrl}
        castTvUrl={castTvUrl}
        hasAndroidBridge={androidBridge.available}
        castConnected={castConnected}
        canControlActiveRoom={canControlActiveRoom}
        showReplayModal={showReplayModal}
        replayInitialMatchId={replayInitialMatchId}
        serverOrigin={SERVER_ORIGIN}
        staticMode={USE_LOCAL_TRANSPORT}
        onCreatePartyRoom={handleCreatePartyRoom}
        onJoinPartyRoom={handleJoinPartyRoom}
        onAddPartyAi={handleAddPartyAi}
        onStartPartyGame={handleStartPartyGame}
        onCastCurrentRoom={handleCastCurrentRoom}
        onLeaveParty={handleLeaveParty}
        onCancelAutoMode={handleCancelAutoMode}
        onToggleGemPick={handleToggleGemPick}
        onConfirmGems={handleConfirmGems}
        onBuyCard={handleBuyCard}
        onReserveCard={handleReserveCard}
        onPassTurn={handlePassTurn}
        onInspectCard={handleInspectCard}
        onAdjustReturnColor={adjustReturnColor}
        onSubmitGemReturn={handleSubmitGemReturn}
        onRestartEndOfGame={handleEndOfGameRestart}
        onOpenReplayArchive={handleOpenReplayArchive}
        onCloseReplayModal={() => setShowReplayModal(false)}
      />
    );
  }

  // =========================================================================
  // VIEW 4: FULL-BLEED DIRECT-PLAY SPLENDOR TABLETOP
  // =========================================================================
  return (
    <TabletopView
      viewMode={viewMode}
      sandboxMode={sandboxMode}
      isCastReceiver={isCastReceiver}
      activeRoomCode={activeRoomCode}
      shareOrigin={shareOrigin}
      serverOrigin={SERVER_ORIGIN}
      staticMode={USE_LOCAL_TRANSPORT}
      toastMsg={toastMsg}
      audio={audio}
      fx={fx}
      gameState={gameState}
      players={players}
      currentPlayer={currentPlayer}
      humanPlayer={humanPlayer}
      dockMerchant={dockMerchant}
      leftOpponents={leftOpponents}
      playerId={playerId}
      isHumanTurn={isHumanTurn}
      isHumanActiveClock={isHumanActiveClock}
      isTurnClockPaused={isTurnClockPaused}
      isTurnUrgent={isTurnUrgent}
      turnRemainingSec={turnRemainingSec}
      turnProgress={turnProgress}
      selectedGems={selectedGems}
      setSelectedGems={setSelectedGems}
      canSubmitGemPick={canSubmitGemPick}
      gemSelectionHint={gemSelectionHint}
      canPassTurn={canPassTurn}
      inspectCard={inspectCard}
      setInspectCard={setInspectCard}
      inspectedPlayerId={inspectedPlayerId}
      setInspectedPlayerId={setInspectedPlayerId}
      mustReturnGems={mustReturnGems}
      returnSelection={returnSelection}
      selectedReturnTotal={selectedReturnTotal}
      excessToReturn={excessToReturn}
      showChronicle={showChronicle}
      setShowChronicle={setShowChronicle}
      confirmRestart={confirmRestart}
      setConfirmRestart={setConfirmRestart}
      confirmExit={confirmExit}
      setConfirmExit={setConfirmExit}
      needsExitConfirm={needsExitConfirm}
      canControlActiveRoom={canControlActiveRoom}
      mcpRoomInfo={mcpRoomInfo}
      showMcpDrawer={showMcpDrawer}
      setShowMcpDrawer={setShowMcpDrawer}
      showReplayModal={showReplayModal}
      replayInitialMatchId={replayInitialMatchId}
      onOpenMcpDrawer={handleOpenMcpDrawer}
      onStartPartyGame={handleStartPartyGame}
      onInspectCard={handleInspectCard}
      onToggleGemPick={handleToggleGemPick}
      onRemovePickedGemAt={removePickedGemAt}
      onConfirmGems={handleConfirmGems}
      onBuyCard={handleBuyCard}
      onReserveCard={handleReserveCard}
      onPassTurn={handlePassTurn}
      onCancelAutoMode={handleCancelAutoMode}
      onAdjustReturnColor={adjustReturnColor}
      onSubmitGemReturn={handleSubmitGemReturn}
      onExplicitRestart={handleExplicitRestart}
      onEndOfGameRestart={handleEndOfGameRestart}
      onResetLocalTable={viewMode === 'tv' && !activeRoomCode ? handleResetLocalTable : undefined}
      onReturnHomeFromTabletop={handleReturnHomeFromTabletop}
      onReturnHomeFromVictory={handleReturnHomeFromVictory}
      onOpenReplayArchive={handleOpenReplayArchive}
      onCloseReplayModal={() => setShowReplayModal(false)}
    />
  );
}
