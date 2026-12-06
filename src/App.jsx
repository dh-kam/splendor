import { useState, useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { GEM_COLORS } from './utils/gemMeta';
import {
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
import {
  normalizeClientRoomCode,
  resolveServerOrigin,
  resolvePublicShareOrigin,
  buildPartyJoinUrl,
  buildCastReceiverUrl,
  getAndroidBridge,
  initCastReceiverListener,
} from './utils/castBridge';
import { EMPTY_RETURN_SELECTION } from './utils/cardEconomy';
import {
  getInitialRoute,
  getOrCreatePlayerId,
  getOrCreateSandboxRoomId,
  getStoredSessionToken,
  saveStoredSessionToken,
  getStoredHostToken,
  saveStoredHostToken,
} from './utils/clientSession';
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
  const { muted, mutedRef, toggleMute, handleToggleBgm, showSoundPanel, setShowSoundPanel } = audio;
  const { triggerDiffEffects, triggerBankClickSparkle } = fx;

  // Tabletop interactive state
  const [selectedGems, setSelectedGems] = useState([]);
  const [inspectCard, setInspectCard] = useState(null); // { card, fromReserved }
  const [showChronicle, setShowChronicle] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [inspectedPlayerId, setInspectedPlayerId] = useState(null);
  const [returnSelection, setReturnSelection] = useState(() => ({ ...EMPTY_RETURN_SELECTION }));

  // Mobile controller & Party/Chromecast state
  const [mobileTab, setMobileTab] = useState('gems');
  const [partyRoomCode, setPartyRoomCode] = useState(initialRoute.roomCode);
  const [joinRoomInput, setJoinRoomInput] = useState(initialRoute.roomCode);
  const [showPartyQrModal, setShowPartyQrModal] = useState(false);
  const [isCastReceiver] = useState(initialRoute.isCastReceiver);
  const [castConnected, setCastConnected] = useState(() => getAndroidBridge().isCastConnected());

  // MCP AI Agent Match & Replay Archive state
  const [showReplayModal, setShowReplayModal] = useState(false);
  const [replayInitialMatchId, setReplayInitialMatchId] = useState(null);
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
  const autoCancelSentRef = useRef(false);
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
    clearPendingAction();
    actionPendingRef.current = true;
    actionPendingTimerRef.current = setTimeout(() => {
      actionPendingRef.current = false;
      actionPendingTimerRef.current = null;
    }, 3500);
  };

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

  // Notify Android WebView host whenever the active party room changes so Chromecast can auto-sync
  useEffect(() => {
    if (!activeRoomCode) return;
    getAndroidBridge().notifyRoomChanged(activeRoomCode, castTvUrl);
  }, [activeRoomCode, castTvUrl]);

  // Google Cast CAF Receiver listener: switches TV view immediately when Android sends ATTACH_ROOM
  useEffect(() => {
    if (viewMode !== 'tv' && !isCastReceiver) return undefined;
    return initCastReceiverListener((incomingCode) => {
      const normalized = normalizeClientRoomCode(incomingCode);
      if (!normalized) return;
      pendingExplicitResetRef.current = true;
      partyRoomCodeRef.current = normalized;
      setPartyRoomCode(normalized);
      setJoinRoomInput(normalized);
      setViewMode('tv');
      socket.emit('register-tv', { roomCode: normalized });
    });
  }, [viewMode, isCastReceiver]);

  const showToast = (msg) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 3200);
  };

  // Socket subscriptions + live state-diff tabletop FX trigger
  useEffect(() => {
    const onStateUpdate = (state) => {
      clearPendingAction();

      const prev = prevStateRef.current;
      const expectedRoomId =
        viewModeRef.current === 'sandbox'
          ? `sandbox:${sandboxRoomIdRef.current}`
          : partyRoomCodeRef.current &&
              (viewModeRef.current === 'tv' || viewModeRef.current === 'player' || viewModeRef.current === 'agent')
            ? `party:${partyRoomCodeRef.current}`
            : null;
      const guard = shouldAcceptStateUpdate(prev, state, {
        expectedRoomId,
        allowExplicitReset: pendingExplicitResetRef.current,
      });
      if (!guard.accept) {
        return;
      }

      pendingExplicitResetRef.current = false;
      startingSandboxRef.current = false;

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
        autoCancelSentRef.current = false;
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
        viewModeRef.current !== 'sandbox' ||
        startingSandboxRef.current ||
        prevStateRef.current?.roomId === 'victory_demo'
      ) {
        return;
      }
      setSelectedGems([]);
      setReturnSelection({ ...EMPTY_RETURN_SELECTION });
      setInspectCard(null);
      setGameState(null);
      prevStateRef.current = null;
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
      const mode = viewModeRef.current;
      const activePartyCode = partyRoomCodeRef.current;
      if (mode === 'tv') {
        socket.emit('register-tv', activePartyCode ? { roomCode: activePartyCode } : {});
      } else if (mode === 'sandbox') {
        if (prevStateRef.current?.roomId === 'victory_demo') return;
        socket.emit('register-sandbox', {
          playerId: playerIdRef.current,
          roomId: sandboxRoomIdRef.current,
        });
      } else if (mode === 'agent' && activePartyCode) {
        const prevPlayers = prevStateRef.current?.players || [];
        const wasJoined = prevPlayers.some((p) => p.id === playerIdRef.current && !p.isAi && p.seatType !== 'mcp-agent');
        if (wasJoined) {
          const clean = (playerNameRef.current || '').trim() || '베네치아 상인';
          socket.emit('join-party-room', {
            roomCode: activePartyCode,
            playerId: playerIdRef.current,
            name: clean,
            sessionToken: getStoredSessionToken(`party_${activePartyCode}`),
          });
        } else {
          socket.emit('register-tv', { roomCode: activePartyCode });
        }
      } else if (mode === 'player') {
        const prevPlayers = prevStateRef.current?.players || [];
        const wasJoined = prevPlayers.some((p) => p.id === playerIdRef.current);
        if (wasJoined) {
          const clean = (playerNameRef.current || '').trim() || '베네치아 상인';
          if (activePartyCode) {
            socket.emit('join-party-room', {
              roomCode: activePartyCode,
              playerId: playerIdRef.current,
              name: clean,
              sessionToken: getStoredSessionToken(`party_${activePartyCode}`),
            });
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
      socket.off('party-room-missing', onPartyRoomMissing);
      socket.off('agent-room-created', onAgentRoomCreated);
      socket.off('room-mcp-info', onRoomMcpInfo);
      socket.off('commentary-event', onCommentaryEvent);
      socket.off('connect', onConnect);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (actionPendingTimerRef.current) clearTimeout(actionPendingTimerRef.current);
    };
  }, [mutedRef, triggerDiffEffects]);

  // Register room when viewMode changes
  useEffect(() => {
    if (viewMode === 'tv') {
      socket.emit('register-tv', partyRoomCode ? { roomCode: partyRoomCode } : {});
    } else if (viewMode === 'sandbox') {
      if (skipNextRegisterSandboxRef.current || initialRoute.autostart || initialRoute.victoryDemo) {
        skipNextRegisterSandboxRef.current = false;
        return;
      }
      socket.emit('register-sandbox', { playerId, roomId: sandboxRoomId });
    }
  }, [viewMode, partyRoomCode, playerId, sandboxRoomId, initialRoute.autostart, initialRoute.victoryDemo]);

  // 1-Hz state ticker (200ms boundary poll) for authoritative turn countdown
  useEffect(() => {
    if (gameState?.status !== 'playing' || !gameState?.turnDeadlineAt) return undefined;
    const deadline = gameState.turnDeadlineAt;
    const computeSec = (now) =>
      Math.ceil(Math.max(0, deadline - (now + serverClockOffset)) / 1000);
    let lastSec = computeSec(Date.now());
    const id = setInterval(() => {
      const now = Date.now();
      const nextSec = computeSec(now);
      if (nextSec !== lastSec) {
        lastSec = nextSec;
        setClockNow(now);
      }
    }, 200);
    return () => clearInterval(id);
  }, [gameState?.status, gameState?.turnDeadlineAt, gameState?.turnSequence, serverClockOffset]);

  // Launch sandbox match cleanly in this tab's own isolated room
  const launchSandboxGame = (mode = setupTab === 'spec' ? 'spec' : 'pve', count = setupCount) => {
    const cleanName = playerName.trim() || '베네치아 상인';
    safeStorageSet('local', 'splendor_player_name', cleanName);
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    startingSandboxRef.current = true;
    autoCancelSentRef.current = false;
    setSandboxMode(mode);
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    setConfirmRestart(false);
    setInspectedPlayerId(null);
    setShowSoundPanel(false);
    skipNextRegisterSandboxRef.current = true;
    setViewMode('sandbox');
    socket.emit('start-sandbox', {
      roomId: sandboxRoomId,
      mode,
      count,
      playerId,
      playerName: cleanName,
      trigger: 'new-match-from-lobby',
    });
  };

  // Party Room & Chromecast helpers
  const handleCreatePartyRoom = () => {
    if (USE_LOCAL_TRANSPORT) {
      socket.emit('create-party-room', { playerId, name: playerName });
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
    socket.emit('create-party-room', { playerId, name: cleanName });
  };

  const handleJoinPartyRoom = (rawCode = joinRoomInput) => {
    if (USE_LOCAL_TRANSPORT) {
      socket.emit('join-party-room', { roomCode: rawCode, playerId, name: playerName });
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
      socket.emit('join-party-room', {
        roomCode: normalized,
        playerId,
        name: cleanName,
        sessionToken: getStoredSessionToken(`party_${normalized}`),
      });
      return;
    }
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setViewMode('player');
    socket.emit('join-game', {
      playerId,
      name: cleanName,
      isAi: false,
      sessionToken: getStoredSessionToken('local'),
    });
  };

  const handleOpenTvForRoom = (rawCode = joinRoomInput) => {
    if (USE_LOCAL_TRANSPORT) {
      socket.emit('register-tv', { roomCode: rawCode });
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
      androidBridge.openCastPicker();
      return;
    }
    const sent = androidBridge.castRoom(activeRoomCode, castTvUrl);
    if (sent) {
      showToast('Chromecast TV로 현재 파티 보드를 전송했습니다.');
    } else if (androidBridge.openCastPicker()) {
      showToast('Chromecast 기기 선택 창을 열었습니다.');
    }
  };

  const handleLeaveParty = () => {
    clearPendingAction();
    if (activeRoomCode) {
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
    setGameState(null);
    prevStateRef.current = null;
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

  // Mixed Human · MCP AI Agent · Built-in AI Room Creation
  const handleUpdateAgentSeat = (idx, patch) => {
    setAgentSeats((prev) =>
      prev.map((seat, i) => {
        if (i !== idx) return seat;
        const nextType = patch.seatType ?? seat.seatType;
        let nextName = patch.name !== undefined ? patch.name : seat.name;
        if (patch.seatType && patch.seatType !== seat.seatType) {
          if (nextType === 'human') nextName = '';
          else if (nextType === 'mcp-agent') nextName = `에이전트 ${idx + 1}`;
          else if (nextType === 'builtin-ai') {
            const aiPool = ['로렌초 (AI)', '베아트리체 (AI)', '코시모 (AI)', '이사벨라 (AI)'];
            nextName = aiPool[idx % aiPool.length];
          }
        }
        return { ...seat, ...patch, seatType: nextType, name: nextName };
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
      socket.emit('create-agent-room', { playerId, name: playerName });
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
        return {
          seatType: 'human',
          name: (s.name || '').trim() || cleanName,
          playerId,
        };
      }
      return {
        seatType: s.seatType,
        name: (s.name || '').trim() || (s.seatType === 'mcp-agent' ? `에이전트 ${idx + 1}` : `상인 ${idx + 1}`),
      };
    });

    setViewMode('agent');
    socket.emit('create-agent-room', {
      playerId,
      name: cleanName,
      seats: preparedSeats,
      agentTurnDurationMs: agentTimeoutMs,
      autoStart: false,
    });
  };

  const handleOpenMcpDrawer = () => {
    if (activeRoomCode && gameState?.hostId === playerId) {
      socket.emit('get-room-mcp-info', {
        roomCode: activeRoomCode,
        hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
      });
    }
    setShowMcpDrawer(true);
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

  // Global keyboard shortcuts (bound once via ref)
  const keydownHandlerRef = useRef(null);
  useEffect(() => {
    keydownHandlerRef.current = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.key === 'Escape') {
        if (showSoundPanel) setShowSoundPanel(false);
        if (showChronicle) setShowChronicle(false);
        return;
      }

      if (e.key === 'm' || e.key === 'M') {
        toggleMute();
        return;
      }

      if (e.key === 'b' || e.key === 'B') {
        handleToggleBgm();
        return;
      }

      if (viewMode === 'selector' && setupTab !== 'local' && setupTab !== 'mcp' && !showReplayModal && tag !== 'BUTTON') {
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

  // Derived active turn & player state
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

  // Authoritative turn countdown (skew-corrected against serverNow)
  const turnDurationMs = gameState?.turnDurationMs || 30000;
  const isTurnClockActive =
    gameState?.status === 'playing' && typeof gameState?.turnDeadlineAt === 'number';
  const turnRemainingMs = isTurnClockActive
    ? Math.max(0, gameState.turnDeadlineAt - (clockNow + serverClockOffset))
    : null;
  const turnRemainingSec =
    turnRemainingMs !== null
      ? Math.max(0, Math.min(Math.ceil(turnDurationMs / 1000), Math.ceil(turnRemainingMs / 1000)))
      : null;
  const turnProgress =
    turnRemainingMs !== null ? Math.max(0, Math.min(1, turnRemainingMs / turnDurationMs)) : 1;
  const isTurnUrgent = turnRemainingSec !== null && turnRemainingSec <= 10 && turnRemainingSec > 0;
  const isHumanActiveClock =
    gameState?.status === 'playing' &&
    Boolean(humanPlayer) &&
    currentPlayer?.id === humanPlayer.id &&
    !humanPlayer.isAi;

  // Countdown tick SFX during 10..1 on the human player's turn
  useEffect(() => {
    if (!isHumanActiveClock || !isTurnUrgent || turnRemainingSec === null) {
      lastTickedSecondRef.current = null;
      return;
    }
    const tickKey = `${gameState?.turnSequence ?? 0}:${turnRemainingSec}`;
    if (lastTickedSecondRef.current !== tickKey) {
      lastTickedSecondRef.current = tickKey;
      playCountdownTick(mutedRef.current, turnRemainingSec);
    }
  }, [isHumanActiveClock, isTurnUrgent, turnRemainingSec, gameState?.turnSequence, mutedRef]);

  const handleCancelAutoMode = ({ silent = false } = {}) => {
    if (!humanPlayer || humanPlayer.isAi || !humanPlayer.autoMode) return;
    if (autoCancelSentRef.current) return;
    autoCancelSentRef.current = true;
    socket.emit('cancel-auto-mode', { playerId: humanPlayer.id });
    if (!silent) {
      showToast('AUTO 모드가 해제되었습니다. 수동 조작으로 전환합니다.');
    }
  };

  const handleInspectCard = (card, fromReserved = false) => {
    if (!card || card.id === 'secret') return;
    handleCancelAutoMode();
    playCardSelect(muted, card.level || card.tier || 1);
    setInspectCard({ card, fromReserved });
  };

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

  const handleConfirmGems = () => {
    if (!humanPlayer || !canSubmitGemPick || actionPendingRef.current) return;
    handleCancelAutoMode({ silent: true });
    beginPendingAction();
    recordLocalSfx(lastLocalSfxRef, 'chipCollect');
    playChipCollect(muted, selectedGems);
    if (selectedGems.length === 2 && selectedGems[0] === selectedGems[1]) {
      socket.emit('take-two-gems', { playerId: humanPlayer.id, color: selectedGems[0] });
    } else {
      socket.emit('take-gems', { playerId: humanPlayer.id, colors: selectedGems });
    }
    setSelectedGems([]);
  };

  const handleBuyCard = (card) => {
    if (!humanPlayer || !isHumanTurn || actionPendingRef.current) return;
    handleCancelAutoMode({ silent: true });
    beginPendingAction();
    recordLocalSfx(lastLocalSfxRef, 'cardBuy');
    playCardBuy(muted);
    socket.emit('buy-card', { playerId: humanPlayer.id, cardId: card.id });
    setInspectCard(null);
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
    });
    setInspectCard(null);
    setSelectedGems([]);
  };

  // Excess gem return logic
  const mustReturnGems = Boolean(humanPlayer && humanPlayer.requiresGemReturn);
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
    });
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
  };

  const handleExplicitRestart = () => {
    clearPendingAction();
    pendingExplicitResetRef.current = true;
    autoCancelSentRef.current = false;
    setConfirmRestart(false);
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    socket.emit('restart-game', {
      trigger: 'explicit-user-restart',
      explicitConfirm: true,
      roomCode: activeRoomCode || undefined,
      hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
    });
  };

  const handleEndOfGameRestart = () => {
    if (gameState?.roomId === 'victory_demo') {
      launchSandboxGame('pve', 3);
      return;
    }
    pendingExplicitResetRef.current = true;
    autoCancelSentRef.current = false;
    socket.emit('restart-game', {
      trigger: 'end-of-game',
      explicitConfirm: true,
      roomCode: activeRoomCode || undefined,
      hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
    });
  };

  const handleReturnHomeFromTabletop = () => {
    setSelectedGems([]);
    setInspectCard(null);
    setShowChronicle(false);
    setConfirmRestart(false);
    setShowMcpDrawer(false);
    setMcpRoomInfo(null);
    if (viewMode === 'sandbox') {
      socket.emit('leave-sandbox');
    } else if (viewMode === 'tv') {
      socket.emit('leave-tv');
    } else if (viewMode === 'agent' || partyRoomCodeRef.current) {
      socket.emit('leave-party-room');
    }
    partyRoomCodeRef.current = '';
    setPartyRoomCode('');
    setViewMode('selector');
  };

  const handleReturnHomeFromVictory = () => {
    if (gameState?.roomId !== 'victory_demo') {
      if (viewMode === 'tv') {
        socket.emit('leave-tv');
      } else if (viewMode === 'agent') {
        socket.emit('leave-party-room');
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

  // VIEW 1: TITLE / SETUP SCREEN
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

  // VIEW 2: TV / CHROMECAST LOBBY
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
      />
    );
  }

  // VIEW 3: MOBILE HANDHELD CONTROLLER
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
        inspectCard={inspectCard}
        setInspectCard={setInspectCard}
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
        onAdjustReturnColor={adjustReturnColor}
        onSubmitGemReturn={handleSubmitGemReturn}
        onRestartEndOfGame={handleEndOfGameRestart}
        onOpenReplayArchive={handleOpenReplayArchive}
        onCloseReplayModal={() => setShowReplayModal(false)}
      />
    );
  }

  // VIEW 4: FULL-BLEED DIRECT-PLAY RENAISSANCE TABLETOP (sandbox / tv / agent)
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
      isTurnUrgent={isTurnUrgent}
      turnRemainingSec={turnRemainingSec}
      turnProgress={turnProgress}
      selectedGems={selectedGems}
      setSelectedGems={setSelectedGems}
      requiredDistinctGems={requiredDistinctGems}
      canSubmitGemPick={canSubmitGemPick}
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
      onCancelAutoMode={handleCancelAutoMode}
      onAdjustReturnColor={adjustReturnColor}
      onSubmitGemReturn={handleSubmitGemReturn}
      onExplicitRestart={handleExplicitRestart}
      onEndOfGameRestart={handleEndOfGameRestart}
      onReturnHomeFromTabletop={handleReturnHomeFromTabletop}
      onReturnHomeFromVictory={handleReturnHomeFromVictory}
      onOpenReplayArchive={handleOpenReplayArchive}
      onCloseReplayModal={() => setShowReplayModal(false)}
    />
  );
}
