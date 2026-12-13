import { useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import { QRCodeSVG } from 'qrcode.react';
import {
  Volume2,
  VolumeX,
  Music,
  SlidersHorizontal,
  ScrollText,
  RotateCcw,
  Home,
  X,
  Plus,
  Compass,
  Tv,
  Smartphone,
  Bookmark,
  ShoppingBag,
  QrCode,
  Cast,
  Users,
  Sparkles,
  Play,
  Bot,
  BookOpen,
  Cpu,
  User,
  Clock,
  Radio,
  Trash2,
  ShieldCheck,
} from 'lucide-react';
import {
  SplendorEmblem,
  FacetedGemSvg,
  PokerChipStack3D,
  SteamDeckStack3D,
  DevelopmentCard,
  NobleTile,
  OpponentPortraitPlaque,
  GemChip,
} from './components/SplendorVisuals';
import {
  GEM_META,
  GEM_COLORS,
  STEAM_TOKEN_ORDER,
  PORTRAITS,
  pub,
  getPlayerPortrait,
  preloadTabletopPortraits,
} from './utils/gemMeta';
import {
  initAudioUnlock,
  unlockAudio,
  isBgmPlaying,
  subscribeAudioState,
  setSoundTheme,
  setMasterVolume,
  setBgmEnabled,
  setBgmVolume,
  playCardSelect,
  playChipPick,
  playChipCollect,
  playChipReturn,
  playCardBuy,
  playCardReserve,
  playCardDeal,
  playTurnTransition,
  playNobleFanfare,
  playVictoryFanfare,
  playThemePreview,
  playCountdownTick,
} from './utils/soundFx';
import { safeStorageGet, safeStorageSet } from './utils/safeStorage';
import { getSoundTheme, clampVolume, resolveBgmToggleAction } from './utils/soundThemes';
import { diffGameStates } from './utils/gameEffects';
import {
  VelvetAmbience,
  TabletopEffectsLayer,
  TurnCountdownSlamOverlay,
  TurnTransitionCrest,
  PortraitTurnBanner,
} from './components/TabletopEffects';
import { SoundThemePopover } from './components/SoundThemePopover';
import { TurnGlowBorder } from './components/TurnGlowBorder';
import { SetupPortraitCard } from './components/SetupPortraitCard';
import { SetupRenaissanceBackdrop } from './components/SetupRenaissanceBackdrop';
import { VictoryModal } from './components/VictoryModal';
import { PartyQrModal } from './components/PartyQrModal';
import { CommentaryTicker } from './components/CommentaryTicker';
import { McpConnectDrawer } from './components/McpConnectDrawer';
import { ReplayModal } from './components/ReplayModal';
import { AgentSettingsModal } from './components/AgentSettingsModal';
import { ExcessGemReturnModal } from './components/ExcessGemReturnModal';
import { buildVictoryDemoState } from './utils/victoryTally';
import {
  shouldAcceptStateUpdate,
  shouldPreserveChipSelection,
} from './utils/stateGuard';
import {
  EMPTY_RETURN_SELECTION,
  canAffordCard,
  getCardPaymentBreakdown,
  resolveLiveInspectCard,
} from './utils/cardEconomy';
import {
  escapeAttrValue,
  getCenterRect,
  getStoredSessionToken,
  saveStoredSessionToken,
  getStoredHostToken,
  saveStoredHostToken,
  getInitialRoute,
  getOrCreatePlayerId,
  getOrCreateSandboxRoomId,
} from './utils/clientSession';
import {
  MAX_PARTY_PLAYERS,
  sanitizeRoomCodeInput,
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

export default function App() {
  const initialRoute = getInitialRoute();
  const [viewMode, setViewMode] = useState(initialRoute.viewMode);
  const [setupTab, setSetupTab] = useState('pve'); // 'pve' | 'spec' | 'local'
  const [setupCount, setSetupCount] = useState(3); // 3 | 4
  const [spotlightSeatIdx, setSpotlightSeatIdx] = useState(null);
  const spotlightRestTimerRef = useRef(null);
  const lastSpotlightSeatRef = useRef(-1);
  const [playerName, setPlayerName] = useState(
    () => safeStorageGet('local', 'splendor_player_name') || '베네치아 상인'
  );
  const [playerId] = useState(() => getOrCreatePlayerId());
  const [sandboxRoomId] = useState(() => getOrCreateSandboxRoomId());
  const [sandboxMode, setSandboxMode] = useState('pve'); // 'pve' | 'spec'

  const [gameState, setGameState] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [muted, setMuted] = useState(() => safeStorageGet('local', 'splendor_sound_muted') === '1');
  const [bgmEnabled, setBgmEnabledState] = useState(
    () => safeStorageGet('local', 'splendor_bgm_enabled') !== '0'
  );
  const [bgmPlaying, setBgmPlaying] = useState(() => isBgmPlaying());
  const [bgmVolume, setBgmVolumeState] = useState(() =>
    clampVolume(safeStorageGet('local', 'splendor_bgm_volume') ?? 0.52)
  );
  const [soundTheme, setSoundThemeState] = useState(() =>
    getSoundTheme(safeStorageGet('local', 'splendor_sound_theme')).id
  );
  const [soundVolume, setSoundVolumeState] = useState(() =>
    clampVolume(safeStorageGet('local', 'splendor_sound_volume') ?? 0.78)
  );
  const [showSoundPanel, setShowSoundPanel] = useState(false);
  const [soundPanelPlacement, setSoundPanelPlacement] = useState('corner'); // 'corner' | 'dock'

  // Tabletop interactive state
  const [selectedGems, setSelectedGems] = useState([]);
  const [inspectCard, setInspectCard] = useState(null); // { card, fromReserved }
  const [showChronicle, setShowChronicle] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [inspectedPlayerId, setInspectedPlayerId] = useState(null);

  // Excess gem return state
  const [returnSelection, setReturnSelection] = useState(() => ({ ...EMPTY_RETURN_SELECTION }));

  // Mobile controller & Party/Chromecast state
  const [mobileTab, setMobileTab] = useState('gems');
  const [partyRoomCode, setPartyRoomCode] = useState(initialRoute.roomCode);
  const [joinRoomInput, setJoinRoomInput] = useState(initialRoute.roomCode);
  const [showPartyQrModal, setShowPartyQrModal] = useState(false);
  const [isCastReceiver] = useState(initialRoute.isCastReceiver);
  const [castConnected, setCastConnected] = useState(() => getAndroidBridge().isCastConnected());

  // MCP AI Agent Match, Gemini AI Registry, Live Commentary & Replay Archive state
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
  const [seatProfileMap, setSeatProfileMap] = useState({}); // { "pve:1": "gemini-balanced", ... }
  const [showMcpDrawer, setShowMcpDrawer] = useState(false);
  const [mcpRoomInfo, setMcpRoomInfo] = useState(null);
  const [agentTimeoutMs, setAgentTimeoutMs] = useState(60000);
  const [agentSeats, setAgentSeats] = useState([
    { seatType: 'human', name: '' },
    { seatType: 'mcp-agent', name: '에이전트 알파' },
    { seatType: 'builtin-ai', name: '로렌초 (AI)' },
  ]);

  // Dynamic tabletop FX state
  const [flyingChips, setFlyingChips] = useState([]);
  const [flyingCards, setFlyingCards] = useState([]);
  const [sparkles, setSparkles] = useState([]);
  const [scorePops, setScorePops] = useState([]);
  const [newlyDealtIds, setNewlyDealtIds] = useState([]);
  const [opponentWhisper, setOpponentWhisper] = useState(null);
  const [scorePulseIds, setScorePulseIds] = useState([]);
  const [fxBanner, setFxBanner] = useState(null);
  const [turnTransition, setTurnTransition] = useState(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [serverClockOffset, setServerClockOffset] = useState(0);

  const autostartRanRef = useRef(false);
  const skipNextRegisterSandboxRef = useRef(false);
  const pendingExplicitResetRef = useRef(false);
  const startingSandboxRef = useRef(false);
  const pendingSandboxStartPayloadRef = useRef(null);
  const lastSandboxLaunchAtRef = useRef(0);
  const startButtonPointerRef = useRef(null);
  const autoCancelCooldownRef = useRef(false);
  const autoCancelCooldownTimerRef = useRef(null);
  const pendingAutoCancelRef = useRef(false);
  const lastPauseEmitRef = useRef(null);
  const toastTimerRef = useRef(null);
  const prevStateRef = useRef(null);
  const mutedRef = useRef(muted);
  const playerIdRef = useRef(playerId);
  const sandboxRoomIdRef = useRef(sandboxRoomId);
  const partyRoomCodeRef = useRef(partyRoomCode);
  const playerNameRef = useRef(playerName);
  const viewModeRef = useRef(viewMode);
  const actionPendingRef = useRef(false);
  const actionPendingTimerRef = useRef(null);
  const lastLocalSfxRef = useRef({ kind: '', at: 0 });
  const lastTickedSecondRef = useRef(null);
  const fxSeqRef = useRef(0);
  const fxTimersRef = useRef(new Set());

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

  useEffect(() => {
    mutedRef.current = muted;
    safeStorageSet('local', 'splendor_sound_muted', muted ? '1' : '0');
  }, [muted]);

  useEffect(() => {
    setBgmEnabled(bgmEnabled);
    safeStorageSet('local', 'splendor_bgm_enabled', bgmEnabled ? '1' : '0');
  }, [bgmEnabled]);

  useEffect(() => {
    setBgmVolume(bgmVolume);
    safeStorageSet('local', 'splendor_bgm_volume', String(bgmVolume));
  }, [bgmVolume]);

  useEffect(() => {
    setSoundTheme(soundTheme);
    safeStorageSet('local', 'splendor_sound_theme', soundTheme);
  }, [soundTheme]);

  useEffect(() => {
    setMasterVolume(soundVolume);
    safeStorageSet('local', 'splendor_sound_volume', String(soundVolume));
  }, [soundVolume]);

  useEffect(() => {
    initAudioUnlock();
    preloadTabletopPortraits();
    return subscribeAudioState((snap) => {
      setBgmPlaying(Boolean(snap.bgmPlaying));
    });
  }, []);

  const handleToggleBgm = () => {
    const decision = resolveBgmToggleAction({
      bgmEnabled,
      isBgmRunning: isBgmPlaying(),
    });
    // Execute audio unlock & state change synchronously inside the DOM user gesture
    // (never inside a React setState updater, which StrictMode invokes twice / asynchronously).
    if (decision.nextEnabled) {
      unlockAudio();
      setBgmEnabled(true, { fromUserGesture: true });
      if (!bgmEnabled) {
        setBgmEnabledState(true);
      }
    } else {
      setBgmEnabled(false, { fromUserGesture: true });
      setBgmEnabledState(false);
    }
  };

  const handleBgmVolumeChange = (nextVol) => {
    const clamped = clampVolume(nextVol);
    setBgmVolumeState(clamped);
    setBgmVolume(clamped);
    if (clamped > 0) {
      unlockAudio();
      if (!bgmEnabled) {
        setBgmEnabledState(true);
        setBgmEnabled(true, { fromUserGesture: true });
      } else if (!isBgmPlaying()) {
        setBgmEnabled(true, { fromUserGesture: true });
      }
    } else if (clamped <= 0.001 && bgmEnabled) {
      setBgmEnabledState(false);
      setBgmEnabled(false, { fromUserGesture: true });
    }
  };

  const handleSelectSoundTheme = (nextThemeId) => {
    const resolved = setSoundTheme(nextThemeId);
    setSoundThemeState(resolved);
    if (!muted) {
      playThemePreview(resolved, false);
    }
  };

  const handleVolumeChange = (nextVol) => {
    const clamped = clampVolume(nextVol);
    setSoundVolumeState(clamped);
    setMasterVolume(clamped);
    if (clamped > 0 && muted) {
      setMuted(false);
    }
  };

  const scheduleFxCleanup = (fn, ms) => {
    const t = setTimeout(() => {
      fxTimersRef.current.delete(t);
      fn();
    }, ms);
    fxTimersRef.current.add(t);
  };

  const showToast = (msg) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 3200);
  };

  // Socket subscriptions + live state-diff tabletop FX trigger
  useEffect(() => {
    const nextId = () => {
      fxSeqRef.current += 1;
      return `fx_${fxSeqRef.current}`;
    };

    const resolvePlayerTarget = (pid, gemColor = null, forReserved = false) => {
      const safePid = escapeAttrValue(pid);
      let dockEl;
      try {
        dockEl = document.querySelector(`[data-dock-merchant="${safePid}"]`);
      } catch {
        dockEl = null;
      }
      if (dockEl) {
        if (forReserved) {
          const res = getCenterRect('[data-dock-reserved="true"]');
          if (res) return res;
        }
        if (gemColor === 'gold') {
          const g = getCenterRect('[data-dock-gold="true"]');
          if (g) return g;
        } else if (gemColor) {
          const c = getCenterRect(`[data-dock-color="${escapeAttrValue(gemColor)}"]`);
          if (c) return c;
        }
        const r = dockEl.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: r };
      }
      return getCenterRect(`[data-player-plaque="${safePid}"]`);
    };

    const spawnSparkleAt = (x, y, color = 'gold', delayMs = 0, scale = 1) => {
      const spId = nextId();
      const emit = () => {
        setSparkles((prev) => [...prev, { id: spId, x, y, color, scale }]);
        scheduleFxCleanup(() => {
          setSparkles((prev) => prev.filter((s) => s.id !== spId));
        }, 1050);
      };
      if (delayMs > 0) {
        scheduleFxCleanup(emit, delayMs);
      } else {
        emit();
      }
    };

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

      // Preserve active chip selection during our own active turn (e.g. while canceling AUTO mode);
      // drop stale selections whenever turnSequence advances or turn moves away from us.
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

      if (prev && prev.status === 'playing' && state.status !== 'lobby') {
        const fx = diffGameStates(prev, state);
        const isMuted = mutedRef.current;
        const myId = playerIdRef.current;

        // 1. Flying 3D poker chips: Bank -> Player (longer silky parabolic arc + gem starlight)
        const nowMs = Date.now();
        const recentLocal = lastLocalSfxRef.current;
        const newChips = [];
        fx.takenGems.forEach(({ playerId: pid, colors }) => {
          const playedLocally =
            pid === myId && recentLocal.kind === 'chipCollect' && nowMs - recentLocal.at < 800;
          if (!playedLocally && colors.length > 0) {
            playChipCollect(isMuted, colors, pid === myId ? 0.95 : 0.72);
          }
          colors.forEach((color, idx) => {
            const from = getCenterRect(`[data-gem-bank="${escapeAttrValue(color)}"]`);
            const to = resolvePlayerTarget(pid, color, false);
            if (from && to) {
              const id = nextId();
              const delayMs = idx * 115;
              newChips.push({
                id,
                color,
                fromX: from.x,
                fromY: from.y,
                toX: to.x,
                toY: to.y,
                arcY: -86 - (idx % 2) * 32,
                delayMs,
              });
              spawnSparkleAt(from.x, from.y, color, delayMs, 0.72);
              spawnSparkleAt(to.x, to.y, color, delayMs + 760, 1.05);
            }
          });
        });

        // 2. Spent / returned chips flying back: Player -> Bank (card purchase payment or >10 return)
        fx.returnedGems.forEach(({ playerId: pid, colors }) => {
          const playedLocally =
            pid === myId && recentLocal.kind === 'chipReturn' && nowMs - recentLocal.at < 800;
          if (!playedLocally && colors.length > 0) {
            scheduleFxCleanup(
              () => playChipReturn(isMuted, colors, pid === myId ? 0.92 : 0.7),
              60
            );
          }
          colors.slice(0, 5).forEach((color, idx) => {
            const from = resolvePlayerTarget(pid, color, false);
            const to = getCenterRect(`[data-gem-bank="${escapeAttrValue(color)}"]`);
            if (from && to) {
              const delayMs = idx * 75;
              newChips.push({
                id: nextId(),
                color,
                fromX: from.x,
                fromY: from.y,
                toX: to.x,
                toY: to.y,
                arcY: -64,
                delayMs,
              });
              spawnSparkleAt(to.x, to.y, color, delayMs + 760, 0.85);
            }
          });
        });

        if (newChips.length > 0) {
          const ids = new Set(newChips.map((c) => c.id));
          setFlyingChips((curr) => [...curr, ...newChips]);
          scheduleFxCleanup(() => {
            setFlyingChips((curr) => curr.filter((c) => !ids.has(c.id)));
          }, 1350);
        }

        // 3. Flying card clone when bought or reserved from board (smooth 0.92s glide + double starlight)
        const newCards = [];
        const removedOrigins = [];
        fx.boardRemovals.forEach(({ card, actorId, action }) => {
          const from = getCenterRect(`[data-card-id="${escapeAttrValue(card.id)}"]`);
          const to = actorId
            ? resolvePlayerTarget(actorId, card.color, action === 'reserve')
            : null;
          if (from && to) {
            const id = nextId();
            newCards.push({
              id,
              card,
              action,
              fromX: from.rect.left,
              fromY: from.rect.top,
              width: from.rect.width,
              height: from.rect.height,
              toX: to.x - from.rect.width / 2,
              toY: to.y - from.rect.height / 2,
            });
            removedOrigins.push({ x: from.x, y: from.y, color: card.color });
            // Origin shimmer burst + lush destination magic burst
            spawnSparkleAt(from.x, from.y, action === 'reserve' ? 'gold' : card.color, 0, 1.0);
            spawnSparkleAt(to.x, to.y, action === 'reserve' ? 'gold' : card.color, 740, 1.25);

            const expectedKind = action === 'reserve' ? 'cardReserve' : 'cardBuy';
            const playedLocally =
              actorId === myId && recentLocal.kind === expectedKind && nowMs - recentLocal.at < 800;
            if (!playedLocally) {
              const vol = actorId === myId ? 0.95 : 0.72;
              if (action === 'reserve') playCardReserve(isMuted, vol);
              else playCardBuy(isMuted, vol);
            }
          }
        });

        if (newCards.length > 0) {
          const ids = new Set(newCards.map((c) => c.id));
          setFlyingCards((curr) => [...curr, ...newCards]);
          scheduleFxCleanup(() => {
            setFlyingCards((curr) => curr.filter((c) => !ids.has(c.id)));
          }, 1080);
        }

        // 4. Newly dealt replacement cards perform long smooth 1.18s 3D card flip from deck
        if (fx.dealtCardIds.length > 0) {
          const dealtSet = new Set(fx.dealtCardIds);
          fx.dealtCardIds.forEach((_, idx) => {
            scheduleFxCleanup(() => playCardDeal(isMuted, 0.92), 180 + idx * 140);
          });
          setNewlyDealtIds((curr) => [...new Set([...curr, ...fx.dealtCardIds])]);
          // Soft champagne starlight burst right as the flipped card lands face-up
          removedOrigins.forEach((orig) => {
            spawnSparkleAt(orig.x, orig.y, 'gold', 960, 0.92);
          });
          scheduleFxCleanup(() => {
            setNewlyDealtIds((curr) => curr.filter((id) => !dealtSet.has(id)));
          }, 1360);
        }

        // 5. Floating golden prestige +N popups & score medal bounce
        if (fx.scoreGains.length > 0) {
          const pops = [];
          const pulsed = [];
          fx.scoreGains.forEach(({ playerId: pid, delta }) => {
            pulsed.push(pid);
            const safePid = escapeAttrValue(pid);
            const medalPos =
              getCenterRect(`[data-dock-merchant="${safePid}"] .prestige-medal`) ||
              getCenterRect(`[data-player-plaque="${safePid}"] .prestige-medal`);
            if (medalPos) {
              pops.push({ id: nextId(), x: medalPos.x, y: medalPos.y - 14, delta });
              spawnSparkleAt(medalPos.x, medalPos.y, 'gold', 60, 1.3);
            }
          });
          if (pops.length > 0) {
            const popIds = new Set(pops.map((p) => p.id));
            setScorePops((curr) => [...curr, ...pops]);
            scheduleFxCleanup(() => {
              setScorePops((curr) => curr.filter((p) => !popIds.has(p.id)));
            }, 1850);
          }
          if (pulsed.length > 0) {
            const pulsedSet = new Set(pulsed);
            setScorePulseIds((curr) => [...new Set([...curr, ...pulsed])]);
            scheduleFxCleanup(() => {
              setScorePulseIds((curr) => curr.filter((id) => !pulsedSet.has(id)));
            }, 1150);
          }
        }

        // 6. Noble Visit Royal Fanfare & Banner + Twin Golden Starbursts
        const hasNobleVisit = fx.nobleVisits.length > 0;
        if (hasNobleVisit) {
          const visit = fx.nobleVisits[0];
          playNobleFanfare(isMuted);
          const bId = nextId();
          const cleanName = (visit.playerName || '').replace(' (AI)', '');
          setFxBanner({
            id: bId,
            kind: 'noble',
            text: `귀족 방문 · ${cleanName} (+${visit.noble.points} 승점)`,
          });
          spawnSparkleAt(window.innerWidth * 0.42, 68, 'gold', 120, 1.35);
          spawnSparkleAt(window.innerWidth * 0.58, 68, 'gold', 260, 1.35);
          scheduleFxCleanup(() => {
            setFxBanner((curr) => (curr?.id === bId ? null : curr));
          }, 2850);
        }

        // 7. Turn-Conclusion Gilded Transition Flourish (signals handoff to the next player)
        if (fx.turnChangedTo) {
          const {
            playerId: toId,
            playerName: rawToName,
            isAi: toIsAi,
            fromPlayerId: fromId,
            fromPlayerName: rawFromName,
          } = fx.turnChangedTo;
          const isSelfTurn = !toIsAi && toId === myId;
          const cleanFrom = (rawFromName || '').replace(' (AI)', '').trim();
          const cleanTo = (rawToName || '').replace(' (AI)', '').trim();
          const tId = nextId();

          setTurnTransition({
            id: tId,
            fromId,
            toId,
            fromName: cleanFrom,
            toName: cleanTo,
            isSelf: isSelfTurn,
            hideCrest: hasNobleVisit,
          });
          playTurnTransition(isMuted, { isSelf: isSelfTurn, subtle: hasNobleVisit });
          scheduleFxCleanup(() => {
            setTurnTransition((curr) => (curr?.id === tId ? null : curr));
          }, 900);

          if (isSelfTurn) {
            const portraitPos = getCenterRect(`[data-dock-merchant="${escapeAttrValue(myId)}"] .dock-avatar-frame`);
            if (portraitPos) {
              spawnSparkleAt(portraitPos.x + 68, portraitPos.rect.top - 28, 'gold', 120, 0.92);
            }
          } else {
            const nextPlaquePos = getCenterRect(`[data-player-plaque="${escapeAttrValue(toId)}"] .opponent-avatar-frame`);
            if (nextPlaquePos) {
              spawnSparkleAt(nextPlaquePos.x, nextPlaquePos.y, 'gold', 150, 0.78);
            }
          }
        }

        // 8. Opponent action whisper banner (rendered in dedicated in-flow notice lane)
        if (fx.actorWhisper && fx.actorWhisper.playerId !== myId) {
          const { playerId: pid, text } = fx.actorWhisper;
          const actorObj =
            state.players?.find((p) => p.id === pid) ||
            prev?.players?.find((p) => p.id === pid);
          const cleanActorName = (actorObj?.name || '').replace(' (AI)', '').trim();
          const wId = nextId();
          setOpponentWhisper({
            id: wId,
            playerId: pid,
            playerName: cleanActorName,
            text,
          });
          scheduleFxCleanup(() => {
            setOpponentWhisper((curr) => (curr?.id === wId ? null : curr));
          }, 2600);
        }
        // 9. Victory Notification Fanfare when match transitions to finished
        if (state.status === 'finished') {
          const isHumanWinner = Boolean(state.winner && state.winner.id === myId);
          scheduleFxCleanup(() => playVictoryFanfare(isMuted, isHumanWinner), 240);
        }
      }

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
      if (sessionToken) {
        saveStoredSessionToken(`party_${normalized}`, sessionToken);
      }
      if (hostToken) {
        saveStoredHostToken(normalized, hostToken);
      }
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
      if (sessionToken) {
        saveStoredSessionToken('local', sessionToken);
      }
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
        if (startingSandboxRef.current && pendingSandboxStartPayloadRef.current) {
          socket.emit('start-sandbox', pendingSandboxStartPayloadRef.current);
        } else {
          socket.emit('register-sandbox', {
            playerId: playerIdRef.current,
            roomId: sandboxRoomIdRef.current,
          });
          if (pendingAutoCancelRef.current) {
            socket.emit('cancel-auto-mode', {
              playerId: playerIdRef.current,
              roomId: sandboxRoomIdRef.current,
            });
          }
        }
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
        if (info.sessionToken) {
          saveStoredSessionToken(`party_${normalized}`, info.sessionToken);
        }
        if (info.hostToken) {
          saveStoredHostToken(normalized, info.hostToken);
        }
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

    const timers = fxTimersRef.current;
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
      if (spotlightRestTimerRef.current) clearTimeout(spotlightRestTimerRef.current);
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  // Title-screen portrait spotlight scheduler: starts static, highlights one card at a time
  useEffect(() => {
    if (spotlightRestTimerRef.current) {
      clearTimeout(spotlightRestTimerRef.current);
      spotlightRestTimerRef.current = null;
    }
    if (viewMode !== 'selector' || setupTab === 'local' || setupTab === 'mcp') {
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
  }, [viewMode, setupTab, setupCount, spotlightSeatIdx]);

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
  }, []);

  // Reset page scroll when switching from scrollable setup screen into fixed tabletop view
  useEffect(() => {
    if (viewMode === 'sandbox' || viewMode === 'agent' || viewMode === 'tv') {
      window.scrollTo(0, 0);
    }
  }, [viewMode]);

  // Register room when viewMode changes (skip redundant register when launchSandboxGame/autostart/victoryDemo runs)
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

  // Launch sandbox match cleanly in this tab's own isolated room
  const launchSandboxGame = (mode = setupTab === 'spec' ? 'spec' : 'pve', count = setupCount) => {
    const now = Date.now();
    if (now - lastSandboxLaunchAtRef.current < 400) {
      return;
    }
    lastSandboxLaunchAtRef.current = now;
    startButtonPointerRef.current = null;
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
    setOpponentWhisper(null);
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
        seatAssignments.push({
          seatType: 'builtin-ai',
        });
      }
    }

    const payload = {
      roomId: sandboxRoomId,
      mode,
      count,
      playerId,
      playerName: cleanName,
      seatAssignments,
      trigger: 'new-match-from-lobby',
    };
    pendingSandboxStartPayloadRef.current = payload;
    skipNextRegisterSandboxRef.current = true;
    viewModeRef.current = 'sandbox';
    setViewMode('sandbox');
    if (USE_LOCAL_TRANSPORT || socket.connected) {
      socket.emit('start-sandbox', payload);
    } else {
      socket.connect();
    }
  };

  // Party Room (Host + up to 3 QR Guests = max 4 players) + Chromecast helpers
  const handleCreatePartyRoom = () => {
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
    setConfirmRestart(false);
    setConfirmExit(false);
    setGameState(null);
    prevStateRef.current = null;
    setViewMode('selector');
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

  // Global keyboard shortcuts: keep handler in a ref updated via effect so the window listener
  // binds ONCE instead of detaching/re-attaching on every 150ms countdown clock render.
  const keydownHandlerRef = useRef(null);
  useEffect(() => {
    keydownHandlerRef.current = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.key === 'Escape') {
        if (showSoundPanel) setShowSoundPanel(false);
        if (showChronicle) setShowChronicle(false);
        if (showAgentSettings) setShowAgentSettings(false);
        if (confirmRestart) setConfirmRestart(false);
        if (confirmExit) setConfirmExit(false);
        return;
      }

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

  // Authoritative 30-second turn countdown (skew-corrected against serverNow; holds full until turn transition ends)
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

  // Pause/resume server-authoritative turn timer while solo modals/dialogs (including excess gem return) are open
  useEffect(() => {
    if (!isSoloPvePlaying || !humanPlayer) {
      lastPauseEmitRef.current = null;
      return;
    }
    const seq = gameState?.turnSequence ?? 0;
    const serverPaused = Boolean(gameState?.turnClockPaused);
    const desiredPaused = shouldPauseTurnClock;

    if (desiredPaused === serverPaused) {
      lastPauseEmitRef.current = `${seq}:${desiredPaused ? 1 : 0}`;
      return;
    }

    const emitKey = `${seq}:${desiredPaused ? 1 : 0}`;
    if (lastPauseEmitRef.current === emitKey) {
      return;
    }
    lastPauseEmitRef.current = emitKey;

    socket.emit(
      'set-turn-clock-pause',
      {
        paused: desiredPaused,
        playerId: humanPlayer.id,
        roomId: sandboxRoomIdRef.current,
      },
      (ack) => {
        if (!ack?.ok && lastPauseEmitRef.current === emitKey) {
          lastPauseEmitRef.current = null;
        }
      }
    );
  }, [
    isSoloPvePlaying,
    humanPlayer,
    gameState?.turnSequence,
    gameState?.turnClockPaused,
    shouldPauseTurnClock,
  ]);

  // Trigger tense Renaissance timpani/clock cue once per second during 10..1 on the human player's turn
  useEffect(() => {
    if (!isHumanActiveClock || isTurnClockPaused || shouldPauseTurnClock || !isTurnUrgent || turnRemainingSec === null) {
      lastTickedSecondRef.current = null;
      return;
    }
    const tickKey = `${gameState?.turnSequence ?? 0}:${turnRemainingSec}`;
    if (lastTickedSecondRef.current !== tickKey) {
      lastTickedSecondRef.current = tickKey;
      playCountdownTick(mutedRef.current, turnRemainingSec);
    }
  }, [isHumanActiveClock, isTurnClockPaused, shouldPauseTurnClock, isTurnUrgent, turnRemainingSec, gameState?.turnSequence]);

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
    };

    // Optimistically exit AUTO mode in local UI immediately so clicks feel instant and never stall
    const optimisticNowMs = clockNow + serverClockOffset;
    setGameState((prev) => {
      if (!prev || !Array.isArray(prev.players)) return prev;
      const idx = prev.players.findIndex((p) => p.id === targetPlayerId);
      if (idx === -1 || !prev.players[idx].autoMode) return prev;
      const nextPlayers = prev.players.map((p, i) =>
        i === idx ? { ...p, autoMode: false } : p
      );
      const isMyActiveTurn =
        prev.status === 'playing' && prev.currentPlayerIndex === idx;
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
      // If socket briefly lost room binding in Preview proxy, re-register sandbox and retry once
      if (viewModeRef.current === 'sandbox') {
        socket.emit('register-sandbox', {
          playerId: playerIdRef.current,
          roomId: sandboxRoomIdRef.current,
        });
        setTimeout(() => {
          if (pendingAutoCancelRef.current) {
            socket.emit('cancel-auto-mode', cancelPayload);
          }
        }, 120);
      }
    });

    if (!silent) {
      showToast('AUTO 모드가 해제되었습니다. 수동 조작으로 전환합니다.');
    }
  };

  // Card selection inspection with subtle tier-scaled Renaissance audio cue
  const handleInspectCard = (card, fromReserved = false) => {
    if (!card || card.id === 'secret') return;
    handleCancelAutoMode();
    playCardSelect(muted, card.level || card.tier || 1);
    setInspectCard({ card, fromReserved });
  };

  // Gem selection logic (functional update + clear feedback on rule constraints)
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

    // Already picked 3 distinct colors and tapping a 4th color: explain clearly instead of silent no-op
    if (alreadyPicked === 0 && selectedGems.length >= 3 && uniqueCount === 3) {
      showToast('이미 3개 색상을 선택했습니다. "보석 가져오기"를 누르거나 선택한 칩을 눌러 해제하세요.');
      return;
    }

    // Tapping a single already-selected color when bank < 4: explain why taking 2 of same color is unavailable
    if (alreadyPicked === 1 && selectedGems.length === 1 && bankCount < 4) {
      showToast('같은 색 2개는 은행에 4개 이상 남았을 때만 가져올 수 있습니다.');
    }

    const willDeselect =
      alreadyPicked === 2 ||
      (alreadyPicked === 1 && !(selectedGems.length === 1 && bankCount >= 4));
    playChipPick(muted, color, willDeselect ? -1 : selectedGems.length);

    // Immediate gem-matched magic starlight burst right on the clicked poker chip stack
    const bankPos = getCenterRect(`[data-gem-bank="${escapeAttrValue(color)}"]`);
    if (bankPos) {
      fxSeqRef.current += 1;
      const spId = `fx_click_${fxSeqRef.current}`;
      setSparkles((prev) => [
        ...prev,
        { id: spId, x: bankPos.x + 12, y: bankPos.y - 4, color, scale: 0.82 },
      ]);
      scheduleFxCleanup(() => {
        setSparkles((prev) => prev.filter((s) => s.id !== spId));
      }, 950);
    }

    setSelectedGems((prev) => {
      const sameColorCount = prev.filter((c) => c === color).length;
      const uniqueColors = new Set(prev);

      // If already picked 2 of this color -> clear it
      if (sameColorCount === 2) {
        return prev.filter((c) => c !== color);
      }

      // If picked 1 of this color as the ONLY pick, and bank >= 4 -> upgrade to 2 of same color!
      if (sameColorCount === 1) {
        if (prev.length === 1 && bankCount >= 4) {
          return [color, color];
        }
        // Otherwise deselect this color
        return prev.filter((c) => c !== color);
      }

      // Currently 0 of this color picked:
      // If we already have a pair (e.g., [blue, blue]), switch to picking this new color
      if (prev.length === 2 && uniqueColors.size === 1) {
        return [color];
      }

      // Already 3 different colors picked -> keep current selection
      if (prev.length >= 3) {
        return prev;
      }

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
    setReturnSelection({ white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 });
  };

  // =========================================================================
  // VIEW 1: STEAM-STYLE SETUP / TITLE SCREEN
  // =========================================================================
  if (viewMode === 'selector') {
    const nobleRuleCount = setupCount === 4 ? 5 : 4;
    const gemRuleCount = setupCount === 4 ? 7 : 5;

    const seatConfigs = setupTab === 'spec' ? SETUP_SPEC_SEATS : SETUP_PVE_SEATS;
    const assignableSandboxProfiles = (agentRegistry?.profiles || []).filter(
      (p) => p.verified && (p.provider === 'builtin' || p.provider === 'gemini')
    );
    const verifiedGeminiProfiles = assignableSandboxProfiles.filter((p) => p.provider === 'gemini');
    const hasVerifiedGemini = verifiedGeminiProfiles.length > 0;

    const handleAssignSeatProfile = (seatIdx, nextProfileId) => {
      const modeKey = setupTab === 'spec' ? 'spec' : 'pve';
      setSeatProfileMap((prev) => ({ ...prev, [`${modeKey}:${seatIdx}`]: nextProfileId }));
    };

    const activeThemeMeta = getSoundTheme(soundTheme);

    return (
      <main className="setup-stage">
        <SetupRenaissanceBackdrop />
        <VelvetAmbience variant="setup" />
        {toastMsg && <div className="steam-toast" role="alert">{toastMsg}</div>}

        <div className="setup-sound-corner-group">
          <button
            type="button"
            className={`setup-sound-corner-btn ${hasVerifiedGemini ? 'is-active' : ''}`}
            onClick={() => setShowAgentSettings(true)}
            data-testid="open-agent-settings-btn"
            aria-label="AI 에이전트 연결 및 동작 검증 설정 열기"
            title="Gemini API · MCP 에이전트 연결 검증 및 프로필 관리"
          >
            <ShieldCheck size={15} />
            <span>AI 설정{hasVerifiedGemini ? ` (${verifiedGeminiProfiles.length})` : ''}</span>
          </button>

          <button
            type="button"
            className="setup-sound-corner-btn"
            onClick={() => handleOpenReplayArchive(null)}
            data-testid="open-replay-archive-btn"
            aria-label="경기 기보 및 전략 복기 열기"
            title="저장된 경기 기보 · AI 전략 복기"
          >
            <BookOpen size={15} />
            <span>기보 · 복기</span>
          </button>

          <button
            type="button"
            className={`setup-sound-corner-btn is-bgm ${bgmEnabled ? 'is-active' : ''}`}
            onClick={handleToggleBgm}
            data-bgm-toggle="true"
            aria-pressed={bgmEnabled && bgmPlaying}
            aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
            title={
              bgmEnabled
                ? bgmPlaying
                  ? '배경음악 끄기 (B)'
                  : '클릭하여 배경음악 재생 시작 (B)'
                : '배경음악 켜기 (B)'
            }
          >
            <Music size={15} />
            <span>{bgmEnabled ? (bgmPlaying ? 'BGM ON' : 'BGM 재생') : 'BGM OFF'}</span>
          </button>

          <button
            type="button"
            className={`setup-sound-corner-btn ${showSoundPanel ? 'is-active' : ''}`}
            onClick={() => {
              setSoundPanelPlacement('corner');
              setShowSoundPanel((v) => !v);
            }}
            data-sound-settings="true"
            aria-label="르네상스 음향 테마 및 효과음 설정"
            aria-expanded={showSoundPanel}
          >
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            <span>{muted ? '효과음 꺼짐' : activeThemeMeta.name}</span>
          </button>
        </div>

        {showSoundPanel && (
          <SoundThemePopover
            soundTheme={soundTheme}
            onSelectTheme={handleSelectSoundTheme}
            bgmEnabled={bgmEnabled}
            onToggleBgm={handleToggleBgm}
            bgmVolume={bgmVolume}
            onBgmVolumeChange={handleBgmVolumeChange}
            muted={muted}
            onToggleMute={() => setMuted((m) => !m)}
            volume={soundVolume}
            onVolumeChange={handleVolumeChange}
            onClose={() => setShowSoundPanel(false)}
            placement="corner"
          />
        )}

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
                onClick={handleCreatePartyRoom}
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
                  onClick={() => handleJoinPartyRoom(joinRoomInput)}
                >
                  <Smartphone size={17} />
                  {joinRoomInput ? '코드로 참가' : '모바일 참가'}
                </button>
                <button
                  type="button"
                  className="btn-gilded-secondary"
                  onClick={() => handleOpenTvForRoom(joinRoomInput)}
                >
                  <Tv size={17} />
                  TV 보드 열기
                </button>
              </div>
            </div>
          </section>
        ) : setupTab === 'mcp' ? (
          <section className="mcp-setup-grid" aria-label="MCP AI 에이전트 혼합 대국 설정" data-testid="mcp-setup-panel">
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
                            disabled={disabledGemini}
                            title={disabledGemini ? '상단 [AI 설정]에서 Gemini 동작 검증 후 선택 가능' : label}
                            onClick={() => handleUpdateAgentSeat(idx, { seatType: id })}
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
                          handleUpdateAgentSeat(idx, {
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
                          handleUpdateAgentSeat(idx, { name: e.target.value });
                        }}
                        placeholder={seat.seatType === 'human' ? '플레이어 이름' : '에이전트 이름'}
                        aria-label={`${idx + 1}번 좌석 이름`}
                      />
                    )}
                    {agentSeats.length > 2 && (
                      <button
                        type="button"
                        className="mcp-seat-remove-btn"
                        onClick={() => handleRemoveAgentSeat(idx)}
                        aria-label={`${idx + 1}번 좌석 제거`}
                        title="좌석 제거"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {agentSeats.length < 4 && (
                <button
                  type="button"
                  className="btn-gilded-secondary"
                  style={{ padding: '9px 14px', fontSize: '0.88rem' }}
                  onClick={handleAddAgentSeat}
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
                onClick={handleCreateAgentRoom}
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
                  assignedProfileId={seatProfileMap[`${setupTab === 'spec' ? 'spec' : 'pve'}:${idx}`] || 'builtin-guild'}
                  verifiedProfiles={assignableSandboxProfiles}
                  hasVerifiedGemini={hasVerifiedGemini}
                  onAssignProfile={handleAssignSeatProfile}
                  onOpenAgentSettings={() => setShowAgentSettings(true)}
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
                  assignedProfileId={seatProfileMap[`${setupTab === 'spec' ? 'spec' : 'pve'}:3`] || 'builtin-guild'}
                  verifiedProfiles={assignableSandboxProfiles}
                  hasVerifiedGemini={hasVerifiedGemini}
                  onAssignProfile={handleAssignSeatProfile}
                  onOpenAgentSettings={() => setShowAgentSettings(true)}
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
                    launchSandboxGame(setupTab === 'spec' ? 'spec' : 'pve', setupCount);
                  }
                }}
                onClick={() => launchSandboxGame(setupTab === 'spec' ? 'spec' : 'pve', setupCount)}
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
            apiOrigin={SERVER_ORIGIN}
            initialMatchId={replayInitialMatchId}
            staticMode={USE_LOCAL_TRANSPORT}
            onClose={() => setShowReplayModal(false)}
          />
        )}

        {showAgentSettings && (
          <AgentSettingsModal
            apiOrigin={SERVER_ORIGIN}
            registry={agentRegistry}
            onRegistryUpdated={setAgentRegistry}
            onClose={() => setShowAgentSettings(false)}
          />
        )}
      </main>
    );
  }

  // =========================================================================
  // VIEW 2: TV / CHROMECAST LOBBY (waiting for phones to join)
  // =========================================================================
  if (viewMode === 'tv' && (!gameState || gameState.status === 'lobby')) {
    const mobileUrl = partyJoinUrl;
    const maxSeats = gameState?.maxPlayers || MAX_PARTY_PLAYERS;

    return (
      <main className="tv-lobby-shell" data-cast-receiver={isCastReceiver ? 'true' : 'false'}>
        {toastMsg && <div className="steam-toast" role="alert">{toastMsg}</div>}
        {!isCastReceiver && (
          <div className="setup-sound-corner-group" data-testid="top-audio-bar">
            <button
              type="button"
              className={`setup-sound-corner-btn is-bgm ${bgmEnabled ? 'is-active' : ''}`}
              onClick={handleToggleBgm}
              data-bgm-toggle="true"
              aria-pressed={bgmEnabled && bgmPlaying}
              aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
            >
              <Music size={15} />
              <span>{bgmEnabled ? (bgmPlaying ? 'BGM ON' : 'BGM 재생') : 'BGM OFF'}</span>
            </button>
            <button
              type="button"
              className={`setup-sound-corner-btn ${!muted ? 'is-active' : ''}`}
              onClick={() => setMuted((m) => !m)}
              data-sfx-toggle="true"
              aria-pressed={!muted}
              aria-label={muted ? '효과음 켜기' : '효과음 끄기'}
            >
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
              <span>{muted ? '효과음 OFF' : '효과음 ON'}</span>
            </button>
            <button
              type="button"
              className={`setup-sound-corner-btn ${showSoundPanel ? 'is-active' : ''}`}
              onClick={() => {
                setSoundPanelPlacement('corner');
                setShowSoundPanel((v) => !v);
              }}
              data-sound-settings="true"
              aria-label="르네상스 음향 테마 및 음량 설정"
              aria-expanded={showSoundPanel}
            >
              <SlidersHorizontal size={14} />
              <span>{getSoundTheme(soundTheme).name}</span>
            </button>
          </div>
        )}
        {!isCastReceiver && showSoundPanel && (
          <SoundThemePopover
            soundTheme={soundTheme}
            onSelectTheme={handleSelectSoundTheme}
            bgmEnabled={bgmEnabled}
            onToggleBgm={handleToggleBgm}
            bgmVolume={bgmVolume}
            onBgmVolumeChange={handleBgmVolumeChange}
            muted={muted}
            onToggleMute={() => setMuted((m) => !m)}
            volume={soundVolume}
            onVolumeChange={handleVolumeChange}
            onClose={() => setShowSoundPanel(false)}
            placement="corner"
          />
        )}
        <SplendorEmblem />
        <div className="tv-lobby-grid">
          <div className="tv-panel" style={{ alignItems: 'center', textAlign: 'center' }}>
            <h2 className="setup-rule-title" style={{ fontSize: '1.25rem' }}>
              {activeRoomCode ? `파티 방 · ${activeRoomCode}` : '모바일 참가 QR'}
            </h2>
            <div className="qr-frame">
              <QRCodeSVG value={mobileUrl} size={188} level="M" />
            </div>
            <p style={{ fontSize: '0.8rem', color: 'var(--ink-secondary)', margin: 0 }}>
              스마트폰 카메라로 스캔해 최대 {maxSeats}명까지 함께 참가하세요.
            </p>
            <p style={{ fontSize: '0.74rem', color: 'var(--ink-muted)', wordBreak: 'break-all', margin: 0 }}>
              {mobileUrl}
            </p>
          </div>

          <div className="tv-panel" style={{ justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                <h2 className="setup-rule-title" style={{ fontSize: '1.25rem', margin: 0 }}>
                  참가 대기 상인 ({players.length} / {maxSeats})
                </h2>
                {isCastReceiver && (
                  <span className="tv-cast-pill">
                    <Cast size={13} /> Chromecast TV
                  </span>
                )}
              </div>
              {players.length === 0 ? (
                <p style={{ color: 'var(--ink-muted)', fontSize: '0.92rem' }}>
                  {activeRoomCode
                    ? `방 코드 ${activeRoomCode}에 연결 중입니다. 호스트 휴대폰에서 친구를 초대해 주세요.`
                    : '호스트 휴대폰에서 파티 방을 만들거나 QR 코드를 스캔해 입장하세요.'}
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {players.map((p, idx) => (
                    <div key={p.id} className="victory-row">
                      <span style={{ fontWeight: 700 }}>
                        {idx + 1}. {p.name}
                        {gameState?.hostId === p.id ? ' (방장)' : ''}
                      </span>
                      <span style={{ fontSize: '0.8rem', color: 'var(--gold-primary)' }}>
                        {p.isAi ? 'AI 상인' : '준비 완료'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {isCastReceiver ? (
              <p className="tv-cast-wait-note">
                방장 스마트폰에서 <strong>게임 시작</strong>을 누르면 이 TV 화면이 바로 게임 보드로 전환됩니다.
              </p>
            ) : (
              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  className="btn-gilded-primary"
                  disabled={players.length < 2 || Boolean(activeRoomCode && gameState?.hostId !== playerId)}
                  onClick={handleStartPartyGame}
                >
                  {activeRoomCode && gameState?.hostId !== playerId
                    ? `방장 시작 대기 (${players.length}/${maxSeats})`
                    : `게임 시작 (${players.length}인)`}
                </button>
                <button
                  type="button"
                  className="btn-gilded-secondary"
                  onClick={() => {
                    socket.emit('leave-tv');
                    partyRoomCodeRef.current = '';
                    setPartyRoomCode('');
                    setGameState(null);
                    prevStateRef.current = null;
                    setViewMode('selector');
                  }}
                >
                  돌아가기
                </button>
              </div>
            )}
          </div>
        </div>
      </main>
    );
  }

  // =========================================================================
  // VIEW 3: MOBILE HANDHELD CONTROLLER (?view=player&room=CODE)
  // =========================================================================
  if (viewMode === 'player') {
    const joinedMe = players.find((p) => p.id === playerId);
    const isPartyHost = Boolean(gameState?.hostId && gameState.hostId === playerId);
    const maxSeats = gameState?.maxPlayers || MAX_PARTY_PLAYERS;
    const remainingSeats = Math.max(0, maxSeats - players.length);
    const mobileIsMyTurn =
      gameState?.status === 'playing' &&
      Boolean(joinedMe) &&
      currentPlayer?.id === joinedMe.id &&
      !joinedMe.requiresGemReturn;
    const liveMobileInspectCard =
      inspectCard && joinedMe
        ? resolveLiveInspectCard(gameState, joinedMe, inspectCard)
        : null;

    if (!joinedMe) {
      const targetCode = normalizeClientRoomCode(joinRoomInput || partyRoomCode);
      return (
        <main className="mobile-shell" style={{ justifyContent: 'center' }}>
          {toastMsg && <div className="steam-toast" role="alert">{toastMsg}</div>}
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
              onClick={() => handleJoinPartyRoom(joinRoomInput || partyRoomCode)}
            >
              {targetCode ? '파티 방 참가하기' : '테이블 참가하기'}
            </button>
            {!targetCode && (
              <button
                type="button"
                className="btn-gilded-secondary"
                onClick={handleCreatePartyRoom}
              >
                <QrCode size={16} />
                새 파티 방 만들기 (호스트)
              </button>
            )}
            <button
              type="button"
              className="btn-gilded-secondary"
              onClick={handleLeaveParty}
            >
              메인 화면으로
            </button>
          </div>
        </main>
      );
    }

    return (
      <main className="mobile-shell">
        {toastMsg && <div className="steam-toast" role="alert">{toastMsg}</div>}
        <div className="mobile-top-audio-strip" data-testid="top-audio-bar" aria-label="배경음악 및 효과음 설정">
          <button
            type="button"
            className={`tabletop-audio-pill ${bgmEnabled ? 'is-active' : 'is-off'}`}
            onClick={handleToggleBgm}
            data-bgm-toggle="true"
            aria-pressed={bgmEnabled && bgmPlaying}
            aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
          >
            <Music size={13} />
            <span>{bgmEnabled ? (bgmPlaying ? 'BGM ON' : 'BGM 재생') : 'BGM OFF'}</span>
          </button>
          <button
            type="button"
            className={`tabletop-audio-pill ${!muted ? 'is-active' : 'is-off'}`}
            onClick={() => setMuted((m) => !m)}
            data-sfx-toggle="true"
            aria-pressed={!muted}
            aria-label={muted ? '효과음 켜기' : '효과음 끄기'}
          >
            {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
            <span>{muted ? '효과음 OFF' : '효과음 ON'}</span>
          </button>
          <button
            type="button"
            className={`tabletop-audio-pill ${showSoundPanel ? 'is-active' : ''}`}
            onClick={() => {
              setSoundPanelPlacement('corner');
              setShowSoundPanel((v) => !v);
            }}
            data-sound-settings="true"
            aria-label="르네상스 음향 테마 및 음량 설정"
            aria-expanded={showSoundPanel}
          >
            <SlidersHorizontal size={13} />
            <span>{getSoundTheme(soundTheme).name}</span>
          </button>
        </div>
        {showSoundPanel && (
          <SoundThemePopover
            soundTheme={soundTheme}
            onSelectTheme={handleSelectSoundTheme}
            bgmEnabled={bgmEnabled}
            onToggleBgm={handleToggleBgm}
            bgmVolume={bgmVolume}
            onBgmVolumeChange={handleBgmVolumeChange}
            muted={muted}
            onToggleMute={() => setMuted((m) => !m)}
            volume={soundVolume}
            onVolumeChange={handleVolumeChange}
            onClose={() => setShowSoundPanel(false)}
            placement="corner"
          />
        )}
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
                  onClick={() => handleCancelAutoMode()}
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
            {androidBridge.available && (
              <button
                type="button"
                className={`mobile-cast-icon-btn ${castConnected ? 'is-connected' : ''}`}
                onClick={handleCastCurrentRoom}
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
                    onClick={handleAddPartyAi}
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
                  onClick={handleStartPartyGame}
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
              onClick={handleLeaveParty}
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
                        onClick={() => handleToggleGemPick(color)}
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
                      onClick={handleConfirmGems}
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
                          onClick={mobileIsMyTurn ? () => setInspectCard({ card, fromReserved: false }) : undefined}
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
                        onClick={mobileIsMyTurn ? () => setInspectCard({ card, fromReserved: true }) : undefined}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* Reuse Card Action Modal on Mobile */}
        {inspectCard && joinedMe && liveMobileInspectCard && (
          <CardActionModal
            card={liveMobileInspectCard}
            fromReserved={inspectCard.fromReserved}
            player={joinedMe}
            canAct={mobileIsMyTurn}
            onBuy={() => handleBuyCard(liveMobileInspectCard)}
            onReserve={() => handleReserveCard(liveMobileInspectCard)}
            onClose={() => setInspectCard(null)}
          />
        )}

        {/* Excess Gem Return Modal (>10 tokens) on Mobile */}
        {mustReturnGems && joinedMe && (
          <ExcessGemReturnModal
            player={joinedMe}
            returnSelection={returnSelection}
            selectedReturnTotal={selectedReturnTotal}
            excessToReturn={excessToReturn}
            onAdjustColor={adjustReturnColor}
            onSubmit={handleSubmitGemReturn}
          />
        )}

        {/* Party Invite QR & Chromecast Modal */}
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
            hasAndroidBridge={androidBridge.available}
            castConnected={castConnected}
            onCastToTv={handleCastCurrentRoom}
            onAddAi={handleAddPartyAi}
            onStartGame={handleStartPartyGame}
            onClose={() => setShowPartyQrModal(false)}
          />
        )}

        {/* Mobile Victory Ceremony Overlay */}
        {gameState?.status === 'finished' && (
          <VictoryModal
            key={`mob-${gameState.roomId || 'match'}-${gameState.winner?.id || 'win'}-${gameState.turnSequence || 0}`}
            winner={gameState.winner}
            winners={gameState.winners || []}
            players={players}
            myId={playerId}
            muted={muted}
            lastSavedMatchId={gameState.lastSavedMatchId}
            onOpenReplay={(mid) => handleOpenReplayArchive(mid)}
            onRestart={
              canControlActiveRoom
                ? () => {
                    pendingExplicitResetRef.current = true;
                    autoCancelCooldownRef.current = false;
                    pendingAutoCancelRef.current = false;
                    socket.emit('restart-game', {
                      trigger: 'end-of-game',
                      explicitConfirm: true,
                      roomCode: activeRoomCode || undefined,
                      hostToken: getStoredHostToken(activeRoomCode) || undefined,
                    });
                  }
                : undefined
            }
            onReturnHome={handleLeaveParty}
          />
        )}

        {showReplayModal && (
          <ReplayModal
            apiOrigin={SERVER_ORIGIN}
            initialMatchId={replayInitialMatchId}
            staticMode={USE_LOCAL_TRANSPORT}
            onClose={() => setShowReplayModal(false)}
          />
        )}
      </main>
    );
  }

  // =========================================================================
  // VIEW 4: FULL-BLEED DIRECT-PLAY STEAM SPLENDOR TABLETOP (sandbox / tv)
  // =========================================================================
  if (!gameState) {
    return (
      <main className="setup-stage">
        <SplendorEmblem />
        <p style={{ color: 'var(--ink-secondary)' }}>르네상스 보석 테이블을 준비하는 중...</p>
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
  const tabletopModalPlayer = humanPlayer || dockMerchant;
  const liveTabletopInspectCard = inspectCard
    ? resolveLiveInspectCard(gameState, tabletopModalPlayer, inspectCard)
    : null;

  const executeExplicitRestart = () => {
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
      playerId,
      hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
    });
  };

  const executeReturnToSetup = () => {
    clearPendingAction();
    autoCancelCooldownRef.current = false;
    pendingAutoCancelRef.current = false;
    setSelectedGems([]);
    setReturnSelection({ ...EMPTY_RETURN_SELECTION });
    setInspectCard(null);
    setOpponentWhisper(null);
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
      socket.emit('leave-party-room');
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

  return (
    <div
      className={`steam-tabletop ${isCastReceiver ? 'is-cast-receiver' : ''} ${interactiveBoard && selectedGems.length > 0 ? 'has-gem-pick' : ''}`}
      data-cast-receiver={isCastReceiver ? 'true' : 'false'}
    >
      <VelvetAmbience />
      <TabletopEffectsLayer
        flyingChips={flyingChips}
        flyingCards={flyingCards}
        sparkles={sparkles}
        scorePops={scorePops}
        banner={fxBanner}
        turnTransition={turnTransition}
        showTurnCrest={false}
      />

      {/* Live Omniscient AI Broadcast Commentary Ribbon (only renders when commentary exists) */}
      <CommentaryTicker commentary={gameState.commentary || []} />

      {/* Agent Room Lobby Floating Control Strip (before host clicks Start) */}
      {viewMode === 'agent' && gameState.status === 'lobby' && (
        <div className="agent-lobby-strip" data-testid="agent-lobby-strip">
          <span>
            <Bot size={14} aria-hidden="true" /> MCP 방 <strong className="numeric">{activeRoomCode}</strong> 대기 중
          </span>
          <button
            type="button"
            className="mcp-copy-btn is-sm"
            onClick={handleOpenMcpDrawer}
          >
            연결 토큰 보기
          </button>
          <button
            type="button"
            className="floating-confirm-btn"
            style={{ padding: '5px 12px', fontSize: '0.8rem' }}
            onClick={handleStartPartyGame}
          >
            <Play size={13} aria-hidden="true" /> 대전 시작
          </button>
        </div>
      )}

      {/* TOP IN-GAME AUDIO & ROOM STATUS BAR (always accessible during gameplay) */}
      {!isCastReceiver ? (
        <header className="tabletop-top-bar" aria-label="게임 상단 음향 메뉴" data-testid="top-audio-bar">
          <div className="tabletop-top-bar-left">
            {viewMode === 'tv' && activeRoomCode && (
              <div className="tv-room-code-badge is-inline" data-testid="tv-room-code-badge">
                <span>방 {activeRoomCode}</span>
              </div>
            )}
          </div>
          <div className="tabletop-top-audio-group">
            <button
              type="button"
              className={`tabletop-audio-pill ${bgmEnabled ? 'is-active' : 'is-off'}`}
              onClick={handleToggleBgm}
              data-bgm-toggle="true"
              aria-pressed={bgmEnabled && bgmPlaying}
              aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
              title={
                bgmEnabled
                  ? bgmPlaying
                    ? '배경음악 끄기 (B)'
                    : '클릭하여 배경음악 재생 시작 (B)'
                  : '배경음악 켜기 (B)'
              }
            >
              <Music size={14} aria-hidden="true" />
              <span>{bgmEnabled ? (bgmPlaying ? 'BGM ON' : 'BGM 재생') : 'BGM OFF'}</span>
            </button>

            <button
              type="button"
              className={`tabletop-audio-pill ${!muted ? 'is-active' : 'is-off'}`}
              onClick={() => setMuted((m) => !m)}
              data-sfx-toggle="true"
              aria-pressed={!muted}
              aria-label={muted ? '효과음 켜기' : '효과음 끄기'}
              title={muted ? '효과음 켜기 (M)' : '효과음 끄기 (M)'}
            >
              {muted ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
              <span>{muted ? '효과음 OFF' : '효과음 ON'}</span>
            </button>

            <button
              type="button"
              className={`tabletop-audio-pill ${showSoundPanel ? 'is-active' : ''}`}
              onClick={() => {
                setSoundPanelPlacement('corner');
                setShowSoundPanel((v) => !v);
                setShowChronicle(false);
              }}
              data-sound-settings="true"
              aria-label="르네상스 음향 테마 및 음량 설정"
              aria-expanded={showSoundPanel}
              title={`음향 테마 · 음량 설정 (${getSoundTheme(soundTheme).name})`}
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>{getSoundTheme(soundTheme).name}</span>
            </button>
          </div>
        </header>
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
                scorePulse={scorePulseIds.includes(opp.id)}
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

        {/* DEDICATED IN-FLOW NOTICE LANE (Top lane above playmat row on wide screens; between Nobles & Cards on portrait/narrow) */}
        <div className="tabletop-notice-lane" data-notice-lane="true">
          {turnTransition && !turnTransition.hideCrest && (
            <TurnTransitionCrest transition={turnTransition} />
          )}
          {opponentWhisper && (
            <div
              key={opponentWhisper.id}
              className="opponent-action-whisper is-in-lane"
              role="status"
              aria-live="polite"
              data-opponent-whisper="true"
            >
              {opponentWhisper.playerName && (
                <>
                  <span className="opponent-whisper-actor">{opponentWhisper.playerName}</span>
                  <span className="opponent-whisper-sep" aria-hidden="true">·</span>
                </>
              )}
              <span className="opponent-whisper-text">{opponentWhisper.text}</span>
            </div>
          )}
          {isHumanActiveClock && isTurnUrgent && (
            <TurnCountdownSlamOverlay
              secondsLeft={turnRemainingSec}
              lifted={selectedGems.length > 0}
              autoMode={Boolean(humanPlayer?.autoMode)}
              onCancelAutoMode={
                humanPlayer && !humanPlayer.isAi && humanPlayer.autoMode
                  ? () => handleCancelAutoMode()
                  : null
              }
            />
          )}
          {toastMsg && <div className="steam-toast" role="alert">{toastMsg}</div>}
        </div>

        {/* 2. CENTER: 3x5 DEVELOPMENT CARD MARKET ON OPEN VELVET */}
        <section className="steam-market-zone" aria-label="개발 카드 시장">
          {[3, 2, 1].map((tier) => (
            <div key={tier} className="steam-tier-row" data-tier={tier}>
              <SteamDeckStack3D
                tier={tier}
                count={gameState.deckCounts?.[tier] ?? 0}
                interactive={interactiveBoard}
                disabled={!interactiveBoard || (humanPlayer?.reserved?.length || 0) >= 3}
                onClick={() => handleReserveCard(null, tier)}
              />
              {(gameState.board?.[tier] || []).map((card) => {
                const isFocused = Object.values(gameState.focusMap || {}).includes(card.id);
                const affordable = interactiveBoard && canAffordCard(humanPlayer, card);
                const isNew = newlyDealtIds.includes(card.id);
                return (
                  <DevelopmentCard
                    key={card.id}
                    card={card}
                    affordable={affordable}
                    isFocused={isFocused}
                    isNew={isNew}
                    interactive={canInspectTabletop}
                    onClick={
                      canInspectTabletop
                        ? () => handleInspectCard(card, false)
                        : undefined
                    }
                  />
                );
              })}
            </div>
          ))}
        </section>

        {/* 3. RIGHT-CENTER: VERTICAL 3D STACKED POKER CHIP COLUMN (Steam Order) */}
        <section className="steam-chip-bank-col" aria-label="보석 은행 토큰">
          {STEAM_TOKEN_ORDER.map((color) => {
            const count = gameState.gems?.[color] || 0;
            const picked = selectedGems.filter((c) => c === color).length;
            return (
              <PokerChipStack3D
                key={color}
                color={color}
                count={count}
                selectedCount={picked}
                interactive={interactiveBoard}
                disabled={!interactiveBoard}
                onClick={() => handleToggleGemPick(color)}
                onAutoCancel={
                  humanPlayer && !humanPlayer.isAi && humanPlayer.autoMode
                    ? () => handleCancelAutoMode()
                    : null
                }
              />
            );
          })}
        </section>

        {/* 4. FAR-RIGHT: VERTICAL SQUARE NOBLE TILES */}
        <aside className="steam-nobles-col" aria-label="귀족 타일">
          {(gameState.nobles || []).map((noble, idx) => (
            <NobleTile key={noble.id} noble={noble} index={idx} />
          ))}
        </aside>
      </main>

      {/* FLOATING GEM SELECTION CONFIRM BAR (only visible when picking chips) */}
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
                  onClick={() => removePickedGemAt(idx)}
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
                onClick={handleConfirmGems}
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

      {/* CHRONICLE LOG POPOVER (cleanly toggled from bottom dock) */}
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

      {/* SOUND THEME POPOVER (toggled from top bar or bottom dock) */}
      {showSoundPanel && (
        <SoundThemePopover
          soundTheme={soundTheme}
          onSelectTheme={handleSelectSoundTheme}
          bgmEnabled={bgmEnabled}
          onToggleBgm={handleToggleBgm}
          bgmVolume={bgmVolume}
          onBgmVolumeChange={handleBgmVolumeChange}
          muted={muted}
          onToggleMute={() => setMuted((m) => !m)}
          volume={soundVolume}
          onVolumeChange={handleVolumeChange}
          onClose={() => setShowSoundPanel(false)}
          placement={soundPanelPlacement}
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
                  onClick={
                    dockMerchant.id === humanPlayer?.id
                      ? () => handleCancelAutoMode()
                      : undefined
                  }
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
                  className={`prestige-medal is-sm ${scorePulseIds.includes(dockMerchant.id) ? 'is-score-pop' : ''}`}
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
                    onClick={
                      dockMerchant.id === humanPlayer?.id
                        ? () => handleCancelAutoMode()
                        : undefined
                    }
                    disabled={dockMerchant.id !== humanPlayer?.id}
                    title="AUTO 모드 활성화 (10초 후 자동 선택 · 클릭하거나 보석/카드 선택 시 해제)"
                    aria-label="AUTO 모드 활성화 중, 클릭하여 자동 모드 해제"
                  >
                    <span className="auto-mode-dot" aria-hidden="true" />
                    <span>AUTO</span>
                  </button>
                )}
              </div>
              {!dockMerchant.isAi && dockMerchant.autoMode && dockMerchant.id === humanPlayer?.id && gameState.status !== 'finished' ? (
                <button
                  type="button"
                  className={`dock-turn-status is-auto is-auto-trigger ${interactiveBoard ? 'is-turn' : ''}`}
                  onClick={() => handleCancelAutoMode()}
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
                      <span className="dock-turn-status-compact">
                        {`AUTO 대기 · 터치 해제`}
                      </span>
                    </>
                  )}
                </button>
              ) : (
                <span className={`dock-turn-status ${interactiveBoard ? 'is-turn' : ''} ${!dockMerchant.isAi && dockMerchant.autoMode ? 'is-auto' : ''}`}>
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
                >
                  <div className={`dock-bonus-card cost-${color} ${disc === 0 ? 'is-zero' : ''} numeric`}>
                    {disc}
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
                    ? () => handleInspectCard(rCard, true)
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
            className={`dock-icon-btn ${bgmEnabled ? 'is-active' : 'is-bgm-off'}`}
            onClick={handleToggleBgm}
            data-bgm-toggle="true"
            aria-pressed={bgmEnabled && bgmPlaying}
            title={
              bgmEnabled
                ? bgmPlaying
                  ? '배경음악 끄기 (B)'
                  : '클릭하여 배경음악 재생 시작 (B)'
                : '배경음악 켜기 (B)'
            }
            aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
          >
            <Music size={18} />
          </button>

          <button
            type="button"
            className={`dock-icon-btn ${muted ? '' : 'is-active'}`}
            onClick={() => setMuted((m) => !m)}
            data-sfx-toggle="true"
            aria-pressed={!muted}
            title={muted ? '효과음 켜기 (M)' : '효과음 끄기 (M)'}
            aria-label={muted ? '효과음 켜기' : '효과음 끄기'}
          >
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>

          <button
            type="button"
            className={`dock-icon-btn ${showSoundPanel ? 'is-active' : ''}`}
            onClick={() => {
              setSoundPanelPlacement('dock');
              setShowSoundPanel((v) => !v);
              setShowChronicle(false);
            }}
            data-sound-settings="true"
            title={`음향 설정 · 테마 (${getSoundTheme(soundTheme).name})`}
            aria-label="르네상스 음향 테마 및 음량 설정"
            aria-expanded={showSoundPanel}
          >
            <SlidersHorizontal size={17} />
          </button>

          <button
            type="button"
            className={`dock-icon-btn ${showChronicle ? 'is-active' : ''}`}
            onClick={() => {
              setShowChronicle((v) => !v);
              setShowSoundPanel(false);
            }}
            title="길드 연대기 (기록)"
            aria-label="길드 기록 열기"
          >
            <ScrollText size={18} />
          </button>

          {(viewMode === 'agent' || mcpRoomInfo) && (
            <button
              type="button"
              className={`dock-icon-btn ${showMcpDrawer ? 'is-active' : ''}`}
              onClick={handleOpenMcpDrawer}
              data-testid="dock-mcp-btn"
              title="MCP AI 에이전트 · 중계 연결 토큰"
              aria-label="MCP 연결 정보 열기"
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
                    setShowSoundPanel(false);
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
                    setShowSoundPanel(false);
                    setShowChronicle(false);
                    setConfirmExit((prev) => !prev);
                    return;
                  }
                  executeReturnToSetup();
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

      {/* RESTART / EXIT CONFIRMATION OVERLAY MODAL (never shifts board or dock layout) */}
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
          <div className="steam-modal-card dock-confirm-modal">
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
                onClick={showRestartConfirm ? executeExplicitRestart : executeReturnToSetup}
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
      {inspectCard && liveTabletopInspectCard && (
        <CardActionModal
          card={liveTabletopInspectCard}
          fromReserved={inspectCard.fromReserved}
          player={tabletopModalPlayer}
          canAct={interactiveBoard}
          onBuy={() => handleBuyCard(liveTabletopInspectCard)}
          onReserve={() => handleReserveCard(liveTabletopInspectCard)}
          onClose={() => setInspectCard(null)}
        />
      )}

      {/* EXCESS GEM RETURN MODAL (>10 TOKENS) */}
      {mustReturnGems && humanPlayer && (
        <ExcessGemReturnModal
          player={humanPlayer}
          returnSelection={returnSelection}
          selectedReturnTotal={selectedReturnTotal}
          excessToReturn={excessToReturn}
          onAdjustColor={adjustReturnColor}
          onSubmit={handleSubmitGemReturn}
        />
      )}

      {/* ELABORATE VICTORY CEREMONY OVERLAY */}
      {gameState.status === 'finished' && (
        <VictoryModal
          key={`${gameState.roomId || 'match'}-${gameState.winner?.id || 'win'}-${gameState.turnSequence || 0}`}
          winner={gameState.winner}
          winners={gameState.winners || []}
          players={players}
          myId={playerId}
          muted={muted}
          lastSavedMatchId={gameState.lastSavedMatchId}
          onOpenReplay={(mid) => handleOpenReplayArchive(mid)}
          onRestart={
            canControlActiveRoom
              ? () => {
                  if (gameState.roomId === 'victory_demo') {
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
                    playerId,
                    hostToken: mcpRoomInfo?.hostToken || getStoredHostToken(activeRoomCode) || undefined,
                  });
                }
              : undefined
          }
          onReturnHome={() => {
            if (gameState.roomId !== 'victory_demo') {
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
          }}
        />
      )}

      {/* MCP AI AGENT & COMMENTATOR CONNECTION DRAWER */}
      {showMcpDrawer && mcpRoomInfo && (
        <McpConnectDrawer
          mcpInfo={mcpRoomInfo}
          players={players}
          shareOrigin={shareOrigin}
          gameStatus={gameState.status}
          onStartMatch={handleStartPartyGame}
          onClose={() => setShowMcpDrawer(false)}
        />
      )}

      {/* MATCH REPLAY & STRATEGIC ANALYSIS MODAL */}
      {showReplayModal && (
        <ReplayModal
          apiOrigin={SERVER_ORIGIN}
          initialMatchId={replayInitialMatchId}
          staticMode={USE_LOCAL_TRANSPORT}
          onClose={() => setShowReplayModal(false)}
        />
      )}
    </div>
  );
}

function CardActionModal({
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
      <div className="steam-modal-card card-action-modal">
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
            <div className="modal-cost-heading">
              필요 보석 (할인 적용)
            </div>
            {items.map((item) => (
              <div key={item.color} className="modal-cost-line">
                <span className="modal-cost-label">
                  <FacetedGemSvg color={item.color} size={16} />
                  <span>{GEM_META[item.color]?.short}</span>
                </span>
                <span className={`modal-cost-val numeric ${item.shortfall === 0 ? 'modal-cost-ok' : 'modal-cost-short'}`}>
                  보유 {item.held} / 필요 {item.net}
                  {item.discount > 0 ? ` (-${item.discount})` : ''}
                </span>
              </div>
            ))}
            {goldNeeded > 0 && (
              <div className="modal-cost-line">
                <span className="modal-cost-label is-gold">필요 황금 조커</span>
                <span className={`modal-cost-val numeric ${affordable ? 'modal-cost-ok' : 'modal-cost-short'}`}>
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
            <span className="modal-btn-label">{affordable ? '구매하기' : '보석 부족'}</span>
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
              <span className="modal-btn-label">{canReserveMore ? '킵하기 (+황금 1)' : '킵 슬롯 가득 참'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
