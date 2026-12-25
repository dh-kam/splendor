// Browser-local Splendor sandbox transport for static deployments (e.g. GitHub Pages)
// Runs the exact same SplendorGame + executeAutoMove engine client-side when no
// Socket.IO backend is configured, while seamlessly yielding to real Socket.IO
// whenever a backend origin is present.

import { SplendorGame } from '../../server/game.js';
import { executeAutoMove } from '../../server/autoMove.js';
import { safeStorageGet, safeStorageSet } from './safeStorage.js';
import { sanitizeHttpOrigin, resolveServerOrigin } from './castBridge.js';

const BROWSER_REPLAYS_KEY = 'splendor_local_replays_v1';
const MAX_BROWSER_REPLAYS = 10;
const ALL_GEMS = ['white', 'blue', 'green', 'red', 'black', 'gold'];

function countGems(gems = {}) {
  return ALL_GEMS.reduce((sum, c) => sum + (Number(gems[c]) || 0), 0);
}

function capturePlayerSnap(p) {
  return {
    id: p.id,
    name: p.name,
    seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
    agentMeta: p.agentMeta || null,
    points: p.points,
    gems: { ...p.gems },
    totalGems: countGems(p.gems),
    discounts: { ...p.discounts },
    cardCount: p.cards.length,
    reservedCount: p.reserved.length,
    reservedIds: p.reserved.map((c) => c.id),
    nobleIds: p.nobles.map((n) => n.id),
  };
}

function captureBoardSnap(game) {
  return {
    gems: { ...game.gems },
    nobles: game.nobles.map((n) => ({ id: n.id, points: n.points, cost: { ...n.cost } })),
    board: {
      1: (game.board[1] || []).map((c) => ({ id: c.id, level: c.level, color: c.color, points: c.points, cost: { ...c.cost } })),
      2: (game.board[2] || []).map((c) => ({ id: c.id, level: c.level, color: c.color, points: c.points, cost: { ...c.cost } })),
      3: (game.board[3] || []).map((c) => ({ id: c.id, level: c.level, color: c.color, points: c.points, cost: { ...c.cost } })),
    },
    deckCounts: {
      1: game.decks[1]?.length || 0,
      2: game.decks[2]?.length || 0,
      3: game.decks[3]?.length || 0,
    },
  };
}

export function listBrowserReplays() {
  try {
    const raw = safeStorageGet('local', BROWSER_REPLAYS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveBrowserReplay(replay) {
  if (!replay?.matchId) return;
  const list = listBrowserReplays().filter((r) => r?.matchId !== replay.matchId);
  list.unshift(replay);
  const trimmed = list.slice(0, MAX_BROWSER_REPLAYS);
  try {
    safeStorageSet('local', BROWSER_REPLAYS_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Decides whether the frontend should use the browser-local Splendor sandbox engine
 * instead of connecting to a remote Socket.IO server.
 */
export function shouldUseLocalGameTransport({
  staticEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_STATIC_MODE || '' : '',
  serverUrlEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SERVER_URL || '' : '',
  bridgeServerUrl = typeof window !== 'undefined' ? window.SplendorAndroid?.getServerUrl?.() || '' : '',
  search = typeof window !== 'undefined' ? window.location.search : '',
  hostname = typeof window !== 'undefined' ? window.location.hostname : '',
  windowOrigin = typeof window !== 'undefined' ? window.location.origin : '',
  allowedServerOrigins = typeof import.meta !== 'undefined'
    ? import.meta.env?.VITE_ALLOWED_SERVER_ORIGINS || ''
    : '',
} = {}) {
  // Explicit server override always wins -> connect to real Socket.IO server
  if (sanitizeHttpOrigin(bridgeServerUrl)) return false;
  if (sanitizeHttpOrigin(serverUrlEnv)) return false;

  const isStatic =
    String(staticEnv) === '1' ||
    String(staticEnv).toLowerCase() === 'true' ||
    (typeof hostname === 'string' && hostname.toLowerCase().endsWith('.github.io'));

  if (!isStatic) return false;

  // Only leave static local mode for ?server= when resolveServerOrigin will actually accept that backend origin
  const effectiveWindowOrigin =
    sanitizeHttpOrigin(windowOrigin) || (hostname ? `https://${hostname}` : '');
  const resolved = resolveServerOrigin({
    search,
    envServerUrl: serverUrlEnv,
    bridgeServerUrl,
    windowOrigin: effectiveWindowOrigin,
    allowedServerOrigins,
    staticEnv: isStatic ? '1' : '',
  });
  if (resolved && resolved !== effectiveWindowOrigin) {
    return false;
  }

  return true;
}

const REMOTE_ONLY_NOTICE =
  'GitHub Pages 정적 배포 모드에서는 솔로 대전·AI 관전·기보 복기를 바로 즐길 수 있습니다. 실시간 파티 멀티·TV·MCP 대전은 Node.js 서버 실행 또는 ?server=<URL> 연결이 필요합니다.';

/**
 * Drop-in local EventEmitter implementing the subset of Socket.IO client API used by App.jsx
 * for zero-backend Solo PvE and AI Spectator gameplay.
 */
export function createLocalGameSocket({ aiDelayMs = 1350 } = {}) {
  const listeners = new Map();
  let room = null;
  let aiTimer = null;
  let timeoutTimer = null;
  let scheduledAiKey = null;
  let scheduledTimeoutKey = null;

  const dispatch = (eventName, ...args) => {
    const set = listeners.get(eventName);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch {
        // Isolate listener errors
      }
    }
  };

  const clearTimers = () => {
    if (aiTimer) {
      clearTimeout(aiTimer);
      aiTimer = null;
    }
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    scheduledAiKey = null;
    scheduledTimeoutKey = null;
  };

  const buildMaskedState = () => {
    if (!room?.game) return null;
    const game = room.game;
    return {
      roomId: room.id,
      roomKind: 'sandbox',
      roomMode: room.mode,
      roomCode: null,
      hostId: null,
      maxPlayers: 4,
      publicBaseUrl: null,
      status: game.status,
      matchEpoch: game.matchEpoch || room.matchEpoch || 1,
      currentPlayerIndex: game.currentPlayerIndex,
      turnSequence: game.turnSequence,
      turnDurationMs: game.turnDurationMs,
      agentTurnDurationMs: game.agentTurnDurationMs ?? 60000,
      turnStartedAt: game.turnStartedAt,
      turnDeadlineAt: game.turnDeadlineAt,
      turnClockPaused: Boolean(game.turnClockPaused),
      turnPausedRemainingMs:
        game.turnClockPaused && typeof game.turnPausedRemainingMs === 'number'
          ? game.turnPausedRemainingMs
          : null,
      serverNow: Date.now(),
      nobles: game.nobles.map((n) => ({ ...n, cost: { ...(n.cost || {}) } })),
      board: {
        1: (game.board[1] || []).map((c) => ({ ...c, cost: { ...(c.cost || {}) } })),
        2: (game.board[2] || []).map((c) => ({ ...c, cost: { ...(c.cost || {}) } })),
        3: (game.board[3] || []).map((c) => ({ ...c, cost: { ...(c.cost || {}) } })),
      },
      deckCounts: {
        1: game.decks[1]?.length || 0,
        2: game.decks[2]?.length || 0,
        3: game.decks[3]?.length || 0,
      },
      gems: { ...game.gems },
      logs: [...game.logs],
      commentary: [],
      lastSavedMatchId: room.lastSavedMatchId || null,
      winner: game.winner,
      winners: game.winners || (game.winner ? [game.winner] : []),
      focusMap: { ...(game.focusMap || {}) },
      players: game.players.map((p) => ({
        id: p.id,
        name: p.name,
        gems: { ...p.gems },
        discounts: { ...p.discounts },
        points: p.points,
        nobles: [...p.nobles],
        requiresGemReturn: p.requiresGemReturn,
        autoMode: Boolean(p.autoMode),
        isAi: p.isAi,
        seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
        agentMeta: p.agentMeta || null,
        aiActive: p.aiActive,
        reserved:
          room.mode === 'spec' || !p.isAi
            ? p.reserved.map((c) => ({ ...c, cost: { ...(c.cost || {}) } }))
            : p.reserved.map((c) => ({ id: 'secret', level: c.level, color: 'secret' })),
        reservedCount: p.reserved.length,
        cardCount: p.cards.length,
      })),
      localIp: 'browser-local',
      port: 0,
    };
  };

  const initRecorder = (targetRoom) => {
    const game = targetRoom.game;
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const matchId = `spl_local_${stamp}_${Math.random().toString(36).slice(2, 6)}`;
    targetRoom.recorder = {
      schemaVersion: 1,
      matchId,
      roomId: targetRoom.id,
      roomCode: null,
      roomKind: 'sandbox',
      mode: targetRoom.mode,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      initialPlayers: game.players.map((p, seatIndex) => ({
        seatIndex,
        id: p.id,
        name: p.name,
        seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
        isAi: Boolean(p.isAi),
        agentMeta: null,
      })),
      initialBoard: captureBoardSnap(game),
      turns: [],
      commentary: [],
      finalStandings: [],
      winner: null,
      winners: [],
      saved: false,
    };
  };

  const recordStep = (actorId, preActor, seqBefore, startedAtBefore, action, visitedNobles = [], wasTimeoutAuto = false) => {
    if (!room?.recorder || !room?.game) return;
    const game = room.game;
    const actor = game.players.find((p) => p.id === actorId);
    if (!actor) return;
    const rec = room.recorder;
    const postActor = capturePlayerSnap(actor);
    const pointsGained = postActor.points - (preActor?.points ?? postActor.points);
    const primaryBefore = rec.turns.filter((t) => t.action?.type !== 'return-gems').length;
    const effIdx = action?.type === 'return-gems' ? Math.max(0, primaryBefore - 1) : primaryBefore;
    const roundNumber = Math.floor(effIdx / Math.max(1, game.players.length)) + 1;
    const flags = [];
    if (wasTimeoutAuto) flags.push('timeout-auto');
    if (actor.requiresGemReturn || action?.type === 'return-gems') flags.push('gem-cap-overflow');
    if (visitedNobles.length > 0) flags.push('noble-visit');
    if (action?.type === 'buy-card' && (action.card?.points || 0) >= 3) flags.push('high-pv-buy');
    if (action?.type === 'buy-card' && action.fromReserved) flags.push('reserve-converted');
    if ((preActor?.points ?? 0) < 15 && postActor.points >= 15) flags.push('final-round-trigger');

    rec.turns.push({
      turnNumber: rec.turns.length + 1,
      roundNumber,
      turnSequence: seqBefore,
      timestamp: new Date().toISOString(),
      actorId: actor.id,
      actorName: actor.name,
      seatType: actor.seatType || (actor.isAi ? 'builtin-ai' : 'human'),
      agentMeta: null,
      turnDurationMs: game.turnDurationMs,
      thinkingMs: Math.max(0, Date.now() - (startedAtBefore || Date.now())),
      wasTimeoutAuto: Boolean(wasTimeoutAuto),
      action: { ...action },
      rationale: null,
      pointsGained,
      visitedNobles: visitedNobles.map((n) => ({ id: n.id, points: n.points })),
      strategicFlags: flags,
      preActor,
      postActor,
      postBoard: captureBoardSnap(game),
      standingsSnapshot: game.players.map((p) => ({
        id: p.id,
        name: p.name,
        points: p.points,
        cardCount: p.cards.length,
        totalGems: countGems(p.gems),
      })),
    });
  };

  const persistIfFinished = () => {
    if (!room?.game || room.game.status !== 'finished') return;
    if (!room.recorder || room.recorder.saved) return;
    const game = room.game;
    const rec = room.recorder;
    rec.finishedAt = new Date().toISOString();
    const sorted = [...game.players].sort((a, b) => b.points - a.points || a.cards.length - b.cards.length);
    rec.finalStandings = sorted.map((p, idx) => ({
      rank: idx + 1,
      id: p.id,
      name: p.name,
      seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
      points: p.points,
      cardCount: p.cards.length,
      nobleCount: p.nobles.length,
      discounts: { ...p.discounts },
      unconvertedReserves: p.reserved.length,
    }));
    rec.winner = game.winner
      ? { id: game.winner.id, name: game.winner.name, points: game.winner.points, cardCount: game.winner.cards.length }
      : rec.finalStandings[0] || null;
    rec.winners = (game.winners?.length ? game.winners : game.winner ? [game.winner] : []).map((w) => ({
      id: w.id,
      name: w.name,
      points: w.points,
      cardCount: w.cards.length,
    }));
    rec.saved = true;
    room.lastSavedMatchId = rec.matchId;
    saveBrowserReplay(rec);
  };

  const broadcastAndSchedule = () => {
    if (!room?.game) return;
    persistIfFinished();
    const state = buildMaskedState();
    dispatch('state-update', state);
    scheduleTimers();
  };

  const scheduleTimers = () => {
    if (!room?.game || room.game.status !== 'playing') {
      clearTimers();
      return;
    }
    const game = room.game;
    const current = game.getCurrentPlayer();
    if (!current) {
      clearTimers();
      return;
    }

    const expectedGame = game;
    const expectedSeq = game.turnSequence;
    const expectedId = current.id;
    const aiKey = `${expectedSeq}:${expectedId}:${current.requiresGemReturn ? 'ret' : 'act'}`;

    if (current.isAi) {
      if (scheduledAiKey !== aiKey) {
        if (aiTimer) clearTimeout(aiTimer);
        scheduledAiKey = aiKey;
        aiTimer = setTimeout(() => {
          aiTimer = null;
          scheduledAiKey = null;
          if (
            !room ||
            room.game !== expectedGame ||
            room.game.status !== 'playing' ||
            room.game.turnSequence !== expectedSeq ||
            room.game.getCurrentPlayer()?.id !== expectedId
          ) {
            return;
          }
          const preActor = capturePlayerSnap(room.game.getCurrentPlayer());
          const startedBefore = room.game.turnStartedAt;
          const res = executeAutoMove(room.game, expectedId, { isTimeout: false });
          if (res?.success) {
            recordStep(expectedId, preActor, expectedSeq, startedBefore, res.action, res.visitedNobles || [], false);
          }
          broadcastAndSchedule();
        }, aiDelayMs);
      }
    } else if (aiTimer) {
      clearTimeout(aiTimer);
      aiTimer = null;
      scheduledAiKey = null;
    }

    if (game.turnClockPaused || typeof game.turnDeadlineAt !== 'number') {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      timeoutTimer = null;
      scheduledTimeoutKey = null;
      return;
    }

    const toKey = `${expectedSeq}:${expectedId}:${game.turnDeadlineAt}`;
    if (scheduledTimeoutKey !== toKey) {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      scheduledTimeoutKey = toKey;
      const remainingMs = Math.max(120, game.turnDeadlineAt - Date.now());
      timeoutTimer = setTimeout(() => {
        timeoutTimer = null;
        scheduledTimeoutKey = null;
        if (
          !room ||
          room.game !== expectedGame ||
          room.game.status !== 'playing' ||
          room.game.turnSequence !== expectedSeq ||
          room.game.getCurrentPlayer()?.id !== expectedId
        ) {
          return;
        }
        const actor = room.game.getCurrentPlayer();
        const preActor = capturePlayerSnap(actor);
        const startedBefore = room.game.turnStartedAt;
        let retPreActor = null;
        let retSeqBefore = null;
        const result = executeAutoMove(room.game, expectedId, {
          isTimeout: true,
          onPrimaryAction: ({ action, visitedNobles }) => {
            recordStep(expectedId, preActor, expectedSeq, startedBefore, action, visitedNobles || [], true);
            if (room.game.getCurrentPlayer()?.id === expectedId && room.game.getCurrentPlayer()?.requiresGemReturn) {
              retPreActor = capturePlayerSnap(room.game.getCurrentPlayer());
              retSeqBefore = room.game.turnSequence;
            }
          },
          onAutoReturn: ({ action }) => {
            recordStep(
              expectedId,
              retPreActor || preActor,
              retSeqBefore ?? expectedSeq + 1,
              Date.now(),
              action,
              [],
              true
            );
          },
        });
        if (result.success) {
          dispatch('turn-timeout', {
            playerId: expectedId,
            playerName: actor?.name || '',
            turnSequence: expectedSeq,
            action: result.move?.type || 'auto',
            autoModeEnabled: Boolean(result.autoModeEnabled),
            wasAlreadyAuto: Boolean(result.wasAlreadyAuto),
          });
          broadcastAndSchedule();
        }
      }, remainingMs);
    }
  };

  const runHumanAction = (playerId, payload, actionFn) => {
    if (!room?.game) {
      dispatch('sandbox-session-missing', {});
      return;
    }
    const actor = room.game.players.find((p) => p.id === playerId && !p.isAi);
    if (!actor) {
      dispatch('error-message', '플레이어 인증이 필요합니다.');
      return;
    }
    if (
      typeof payload?.expectedMatchEpoch === 'number' &&
      (room.game.matchEpoch || room.matchEpoch || 1) !== payload.expectedMatchEpoch
    ) {
      dispatch('state-update', buildMaskedState());
      return;
    }
    if (
      typeof payload?.expectedTurnSequence === 'number' &&
      room.game.turnSequence !== payload.expectedTurnSequence
    ) {
      dispatch('state-update', buildMaskedState());
      return;
    }
    const preActor = capturePlayerSnap(actor);
    const seqBefore = room.game.turnSequence;
    const startedBefore = room.game.turnStartedAt;
    const res = actionFn();
    if (!res.success) {
      dispatch('error-message', res.reason || '유효하지 않은 행동입니다.');
      dispatch('state-update', buildMaskedState());
      return;
    }
    room.game.disableAutoMode(playerId, { extendClock: false });
    recordStep(playerId, preActor, seqBefore, startedBefore, res.action, res.visitedNobles || [], false);
    broadcastAndSchedule();
  };

  const canResetLocalRoom = (trigger = 'unknown', explicitConfirm = false) => {
    if (!room?.game) return true;
    const st = room.game.status;
    if (st === 'lobby' || st === 'finished') return true;
    if (trigger === 'new-match-from-lobby' && room.leftToSetup) return true;
    if (trigger === 'explicit-user-restart' && explicitConfirm === true) return true;
    return false;
  };

  const createSandbox = ({
    roomId,
    mode = 'pve',
    count = 3,
    playerId,
    playerName = '',
    trigger = 'new-match-from-lobby',
    explicitConfirm = false,
  }) => {
    if (room && !canResetLocalRoom(trigger, Boolean(explicitConfirm))) {
      dispatch('state-update', buildMaskedState());
      scheduleTimers();
      return;
    }
    clearTimers();
    const cleanRoomId =
      typeof roomId === 'string' && roomId.startsWith('sandbox:')
        ? roomId
        : `sandbox:${roomId || 'local'}`;
    const nextEpoch = (room?.matchEpoch || 0) + 1;
    const game = new SplendorGame();
    game.matchEpoch = nextEpoch;
    const resolvedMode = mode === 'spec' ? 'spec' : 'pve';
    const totalPlayers = count === 4 ? 4 : 3;

    if (resolvedMode === 'pve' && playerId) {
      const cleanName = String(playerName || '').trim().slice(0, 24) || '베네치아 상인';
      game.addPlayer(playerId, cleanName, { isAi: false, seatType: 'human' });
      const aiNames = ['로렌초 (AI)', '베아트리체 (AI)', '코시모 (AI)'];
      for (let i = 0; i < totalPlayers - 1; i += 1) {
        game.addPlayer(`sandbox_ai${i + 1}`, aiNames[i], { isAi: true, seatType: 'builtin-ai' });
      }
    } else {
      const aiNames = ['로렌초 (AI)', '베아트리체 (AI)', '코시모 (AI)', '이사벨라 (AI)'];
      for (let i = 0; i < totalPlayers; i += 1) {
        game.addPlayer(`sandbox_ai${i + 1}`, aiNames[i], { isAi: true, seatType: 'builtin-ai' });
      }
    }

    game.start();
    room = {
      id: cleanRoomId,
      mode: resolvedMode,
      matchEpoch: nextEpoch,
      leftToSetup: false,
      game,
      lastSavedMatchId: null,
      recorder: null,
    };
    initRecorder(room);
    broadcastAndSchedule();
  };

  const restartSandbox = ({ trigger = 'end-of-game', explicitConfirm = false } = {}) => {
    if (!room?.game) {
      dispatch('sandbox-session-missing', {});
      return;
    }
    if (!canResetLocalRoom(trigger, Boolean(explicitConfirm))) {
      dispatch('error-message', '진행 중인 대전을 임의로 초기화할 수 없습니다.');
      dispatch('state-update', buildMaskedState());
      return;
    }
    clearTimers();
    const prevPlayers = [...room.game.players];
    room.matchEpoch = (room.matchEpoch || 1) + 1;
    const nextGame = new SplendorGame();
    nextGame.matchEpoch = room.matchEpoch;
    for (const p of prevPlayers) {
      nextGame.addPlayer(p.id, p.name, {
        isAi: Boolean(p.isAi),
        seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
      });
    }
    nextGame.start();
    nextGame.log('새 게임이 시작되었습니다.');
    room.game = nextGame;
    room.leftToSetup = false;
    room.lastSavedMatchId = null;
    initRecorder(room);
    broadcastAndSchedule();
  };

  return {
    isLocalTransport: true,
    connected: true,
    connect() {},
    on(eventName, fn) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(fn);
    },
    off(eventName, fn) {
      listeners.get(eventName)?.delete(fn);
    },
    emit(eventName, rawPayload = {}, ack) {
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
      switch (eventName) {
        case 'start-sandbox':
          createSandbox(payload);
          if (typeof ack === 'function') {
            ack({ ok: true, roomId: room?.id || null, sessionToken: null });
          }
          break;
        case 'register-sandbox':
          if (room?.game && room.game.status !== 'lobby') {
            broadcastAndSchedule();
          } else {
            dispatch('sandbox-session-missing', { roomId: payload.roomId || null });
          }
          break;
        case 'leave-sandbox':
          if (room) room.leftToSetup = true;
          clearTimers();
          break;
        case 'restart-game':
          restartSandbox(payload);
          break;
        case 'cancel-auto-mode':
          if (room?.game && payload.playerId) {
            const { changed } = room.game.disableAutoMode(payload.playerId, { extendClock: true });
            if (changed) broadcastAndSchedule();
            else dispatch('state-update', buildMaskedState());
            if (typeof ack === 'function') ack({ ok: true, changed });
          } else if (typeof ack === 'function') {
            ack({ ok: false });
          }
          break;
        case 'set-turn-clock-pause':
          if (room?.game && room.mode === 'pve' && payload.playerId) {
            const res = payload.paused
              ? room.game.pauseTurnClock(payload.playerId)
              : room.game.resumeTurnClock(payload.playerId);
            if (res?.changed) broadcastAndSchedule();
            if (typeof ack === 'function') {
              ack({ ok: true, changed: Boolean(res?.changed), paused: Boolean(room.game.turnClockPaused) });
            }
          } else if (typeof ack === 'function') {
            ack({ ok: false });
          }
          break;
        case 'take-gems':
          runHumanAction(payload.playerId, payload, () => room.game.takeThreeGems(payload.playerId, payload.colors));
          break;
        case 'take-two-gems':
          runHumanAction(payload.playerId, payload, () => room.game.takeTwoGems(payload.playerId, payload.color));
          break;
        case 'buy-card':
          runHumanAction(payload.playerId, payload, () => room.game.buyCard(payload.playerId, payload.cardId));
          break;
        case 'reserve-card':
          runHumanAction(payload.playerId, payload, () =>
            room.game.reserveCard(payload.playerId, payload.cardId, payload.tier)
          );
          break;
        case 'pass-turn':
          runHumanAction(payload.playerId, payload, () => room.game.passTurn(payload.playerId));
          break;
        case 'return-gems':
          runHumanAction(payload.playerId, payload, () => room.game.returnGems(payload.playerId, payload.gemCounts));
          break;
        case 'focus-card':
          if (room?.game && room.game.setFocus(payload.playerId, payload.cardId)) {
            dispatch('state-update', buildMaskedState());
          }
          break;
        case 'unfocus-card':
          if (room?.game) {
            room.game.clearFocus(payload.playerId);
            dispatch('state-update', buildMaskedState());
          }
          break;
        case 'create-party-room':
        case 'join-party-room':
        case 'create-agent-room':
        case 'join-game':
        case 'register-tv':
          dispatch('error-message', REMOTE_ONLY_NOTICE);
          if (typeof ack === 'function') {
            ack({ ok: false, reason: 'static-mode', message: REMOTE_ONLY_NOTICE });
          }
          break;
        case 'leave-tv':
        case 'leave-party-room':
          clearTimers();
          break;
        default:
          break;
      }
    },
    destroy() {
      clearTimers();
      listeners.clear();
    },
  };
}
