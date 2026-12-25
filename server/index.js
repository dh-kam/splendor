import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { SplendorGame } from './game.js';
import { executeAutoMove } from './autoMove.js';
import {
  RoomManager,
  LOCAL_ROOM_ID,
  canResetRoom,
  isValidPlayerId,
  sanitizeDisplayText,
  constantTimeTokenEqual,
} from './roomManager.js';
import {
  ReplayStore,
  createMatchRecorder,
  capturePreActionContext,
  recordTurnAction,
  finalizeMatchRecord,
  analyzeMatchReplay,
  isValidMatchId,
} from './replayStore.js';
import { createMcpExpressRouter } from './mcpServer.js';
import {
  AgentRegistry,
  ALLOWED_GEMINI_MODELS,
  PERSONA_PRESETS,
  verifyGeminiConnection,
  decideGeminiMove,
  executeAgentActionItem,
} from './geminiAgent.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper to get local IP address
function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      const isIPv4 = iface.family === 'IPv4' || iface.family === 4;
      if (isIPv4 && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

const LOCAL_IP = getLocalIP();

function buildSocketCorsOrigin({ corsOriginEnv, publicBaseUrl, isProd }) {
  const raw = (corsOriginEnv || '').trim();
  if (raw === '*') return '*';
  if (raw) {
    const allowed = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return allowed.length === 1 ? allowed[0] : allowed;
  }
  if (!isProd) return true;
  if (publicBaseUrl) {
    try {
      return new URL(publicBaseUrl).origin;
    } catch {
      return false;
    }
  }
  // In production with no explicit CORS_ORIGIN / PUBLIC_BASE_URL, allow same-origin only
  return false;
}

export function createSplendorServer({
  port = process.env.PORT || 3000,
  nodeEnv = process.env.NODE_ENV || 'development',
  corsOrigin = process.env.CORS_ORIGIN || '',
  publicBaseUrl = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
  replayDir = process.env.REPLAY_DIR || path.resolve(process.cwd(), 'data/replays'),
  maxRooms = undefined,
  trustProxy = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
  agentRegistry: customAgentRegistry = null,
  geminiClient = null,
  geminiApiKey = undefined,
  geminiTurnDelayMs = 350,
} = {}) {
  const isProd = nodeEnv === 'production';
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) {
    app.set('trust proxy', 1);
  }
  app.use(express.json({ limit: '256kb' }));

  // Baseline HTTP security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: buildSocketCorsOrigin({ corsOriginEnv: corsOrigin, publicBaseUrl, isProd }),
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
  });

  const roomManager = new RoomManager(maxRooms ? { maxRooms } : {});
  const replayStore = new ReplayStore(replayDir);
  const agentRegistry = customAgentRegistry || new AgentRegistry();
  let serverClosing = false;

  const resolveEffectiveGeminiKey = () =>
    geminiApiKey !== undefined ? geminiApiKey : process.env.GEMINI_API_KEY;
  const isGeminiKeyConfigured = () => {
    if (geminiClient) return true;
    const key = resolveEffectiveGeminiKey();
    return typeof key === 'string' && key.trim().length > 0;
  };

  // Kubernetes liveness & readiness probes
  app.get('/healthz', (_req, res) => {
    res.status(200).json({
      ok: true,
      status: 'alive',
      uptimeSec: Math.round(process.uptime()),
    });
  });

  app.get('/readyz', (_req, res) => {
    res.status(200).json({
      ok: true,
      status: 'ready',
      activeRooms: roomManager.rooms.size,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  // Read-only Replay Archive REST API for the Web Replay Viewer (per-IP rate-limited, bounded Map)
  const MAX_RATE_BUCKETS = 10000;
  const apiRateBuckets = new Map();
  app.use('/api', (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    if (!apiRateBuckets.has(ip) && apiRateBuckets.size >= MAX_RATE_BUCKETS) {
      for (const [k, b] of apiRateBuckets.entries()) {
        if (now - b.windowStart >= 60_000 || apiRateBuckets.size >= MAX_RATE_BUCKETS) {
          apiRateBuckets.delete(k);
          if (apiRateBuckets.size < MAX_RATE_BUCKETS) break;
        }
      }
    }
    let bucket = apiRateBuckets.get(ip);
    if (!bucket || now - bucket.windowStart >= 60_000) {
      bucket = { windowStart: now, count: 0 };
      apiRateBuckets.set(ip, bucket);
    }
    bucket.count += 1;
    if (bucket.count > 120) {
      res.status(429).json({ ok: false, error: 'rate-limited' });
      return;
    }
    next();
  });

  app.get('/api/replays', (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const mode = typeof req.query.mode === 'string' && req.query.mode.trim() ? req.query.mode.trim() : null;
    res.status(200).json({
      ok: true,
      replays: replayStore.listMatches({ limit, mode }),
    });
  });

  app.get('/api/replays/:matchId', (req, res) => {
    const { matchId } = req.params;
    if (!isValidMatchId(matchId)) {
      res.status(400).json({ ok: false, error: 'invalid-match-id' });
      return;
    }
    const replay = replayStore.getMatch(matchId);
    if (!replay) {
      res.status(404).json({ ok: false, error: 'replay-not-found' });
      return;
    }
    res.status(200).json({ ok: true, replay });
  });

  app.get('/api/replays/:matchId/analysis', (req, res) => {
    const { matchId } = req.params;
    if (!isValidMatchId(matchId)) {
      res.status(400).json({ ok: false, error: 'invalid-match-id' });
      return;
    }
    const replay = replayStore.getMatch(matchId);
    if (!replay) {
      res.status(404).json({ ok: false, error: 'replay-not-found' });
      return;
    }
    res.status(200).json({ ok: true, analysis: analyzeMatchReplay(replay) });
  });

  // Server-side AI Agent Registry & Live Gemini Connectivity Verification API
  app.get('/api/agents/registry', (_req, res) => {
    res.status(200).json({
      ok: true,
      geminiKeyConfigured: isGeminiKeyConfigured(),
      models: ALLOWED_GEMINI_MODELS,
      personas: Object.values(PERSONA_PRESETS),
      profiles: agentRegistry.listProfiles(),
    });
  });

  app.post('/api/agents/verify', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const profileId = typeof body.profileId === 'string' ? body.profileId.trim() : '';
      const requestedModel = typeof body.model === 'string' ? body.model.trim() : '';
      const profile = profileId ? agentRegistry.getProfile(profileId) : null;

      if (profile && profile.provider !== 'gemini') {
        agentRegistry.markProfileVerification(profile.id, { ok: true, latencyMs: 0 });
        res.status(200).json({
          ok: true,
          result: {
            ok: true,
            model: profile.model,
            latencyMs: 0,
            message: `${profile.name} 동작 준비 완료`,
          },
          profiles: agentRegistry.listProfiles(),
        });
        return;
      }

      const targetModel = profile?.model || requestedModel || 'gemini-4-hydrogen';
      const result = await verifyGeminiConnection({
        model: targetModel,
        apiKey: resolveEffectiveGeminiKey(),
        client: geminiClient,
      });

      agentRegistry.markModelVerification(result.model || targetModel, {
        ok: result.ok,
        latencyMs: result.latencyMs ?? null,
        error: result.ok ? null : result.message,
      });

      res.status(result.ok ? 200 : result.httpStatus || 400).json({
        ok: result.ok,
        result,
        geminiKeyConfigured: isGeminiKeyConfigured(),
        profiles: agentRegistry.listProfiles(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        result: { ok: false, message: err?.message || '연결 검증 중 오류가 발생했습니다.' },
        profiles: agentRegistry.listProfiles(),
      });
    }
  });

  app.post('/api/agents/profiles', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const created = agentRegistry.createCustomGeminiProfile({
      name: body.name,
      model: body.model,
      persona: body.persona,
      customDirective: body.customDirective,
    });
    if (!created.ok) {
      res.status(400).json({ ok: false, error: created.error });
      return;
    }
    res.status(201).json({
      ok: true,
      profile: created.profile,
      profiles: agentRegistry.listProfiles(),
    });
  });

  app.delete('/api/agents/profiles/:profileId', (req, res) => {
    const deleted = agentRegistry.deleteProfile(String(req.params.profileId || ''));
    if (!deleted.ok) {
      res.status(400).json({ ok: false, error: deleted.error });
      return;
    }
    res.status(200).json({
      ok: true,
      profiles: agentRegistry.listProfiles(),
    });
  });

  // Unknown API paths must return JSON 404 rather than SPA index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'not-found' });
  });

  // Helper to get game state masked for a specific player inside a room
  function getMaskedState(room, playerId = null) {
    const game = room.game;
    const state = {
      roomId: room.id,
      roomKind: room.kind,
      roomMode: room.mode || room.kind,
      roomCode: room.roomCode || null,
      hostId: room.hostId || null,
      maxPlayers: room.maxPlayers || 4,
      publicBaseUrl: publicBaseUrl || null,
      status: game.status,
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
      logs: game.logs,
      commentary: (room.commentary || []).slice(-15),
      lastSavedMatchId: room.lastSavedMatchId || null,
      winner: game.winner,
      winners: game.winners || (game.winner ? [game.winner] : []),
      focusMap: game.focusMap || {},
      players: game.players.map((p) => ({
        id: p.id,
        name: p.name,
        gems: { ...p.gems },
        discounts: { ...p.discounts },
        points: p.points,
        nobles: p.nobles,
        requiresGemReturn: p.requiresGemReturn,
        autoMode: Boolean(p.autoMode),
        isAi: p.isAi,
        seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
        agentMeta: p.agentMeta || null,
        aiActive: p.aiActive,
        // Hide reserved card details if this is not the owning player and not sandbox
        reserved:
          playerId === 'sandbox' || p.id === playerId
            ? p.reserved.map((c) => ({ ...c, cost: { ...(c.cost || {}) } }))
            : p.reserved.map((c) => ({ id: 'secret', level: c.level, color: 'secret' })),
        reservedCount: p.reserved.length,
        cardCount: p.cards.length,
      })),
      localIp: LOCAL_IP,
      port,
    };
    return state;
  }

  function persistReplayIfFinished(room) {
    if (!room || room.game.status !== 'finished') return;
    if (!room.matchRecorder || room.matchRecorder.saved) return;
    try {
      finalizeMatchRecord(room.matchRecorder, room);
      replayStore.saveMatch(room.matchRecorder);
      room.matchRecorder.saved = true;
      room.lastSavedMatchId = room.matchRecorder.matchId;
    } catch (err) {
      console.error('Failed to persist replay JSON:', err?.message || err);
    }
  }

  function executeRecordedAction(room, actorId, actionFn, { rationale = null, wasTimeoutAuto = false } = {}) {
    if (!room?.game) return { success: false, reason: 'Room not found' };
    if (!room.matchRecorder && room.game.status === 'playing') {
      room.matchRecorder = createMatchRecorder(room);
    }
    const preCtx = capturePreActionContext(room.game, actorId);
    const res = actionFn();
    if (res && res.success) {
      recordTurnAction(room.matchRecorder, room.game, preCtx, {
        actorId,
        action: res.action,
        rationale,
        wasTimeoutAuto,
        visitedNobles: res.visitedNobles || [],
      });
      persistReplayIfFinished(room);
      broadcastRoomState(room);
    }
    return res;
  }

  function emitCommentaryToRoom(room, entry) {
    if (!room || !entry) return;
    if (room.kind === 'sandbox') {
      io.to(room.id).emit('commentary-event', entry);
      return;
    }
    const tvChannel = room.kind === 'party' ? `party-tv:${room.id}` : 'tv';
    io.to(tvChannel).emit('commentary-event', entry);
    for (const [, session] of room.sessions.entries()) {
      if (session.socketId) {
        io.to(session.socketId).emit('commentary-event', entry);
      }
    }
  }

  function buildHostMcpInfo(room) {
    return {
      roomCode: room.roomCode,
      roomId: room.id,
      agentTurnDurationMs: room.game.agentTurnDurationMs ?? 60000,
      hostToken: room.hostToken,
      commentatorToken: room.commentatorToken,
      seats: room.game.players.map((p, seatIndex) => ({
        seatIndex,
        playerId: p.id,
        name: p.name,
        seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
        connected: p.seatType === 'mcp-agent' ? Boolean(p.agentMeta?.connected) : true,
        agentMeta: p.agentMeta || null,
        token: room.seatTokens.get(p.id) || null,
      })),
    };
  }

  function getRoomSocketCount(roomId) {
    const members = io.sockets.adapter.rooms.get(roomId);
    return members ? members.size : 0;
  }

  function detachSocketFromSandbox(socket) {
    const prevSandboxRoomId = socket.data.sandboxRoomId;
    if (!prevSandboxRoomId) return;
    socket.leave(prevSandboxRoomId);
    socket.data.sandboxRoomId = null;

    const prevRoom = roomManager.getRoom(prevSandboxRoomId);
    if (prevRoom && getRoomSocketCount(prevSandboxRoomId) === 0) {
      roomManager.clearTurnTimers(prevRoom);
    }
  }

  function attachSocketToSandbox(socket, roomId) {
    if (socket.data.sandboxRoomId && socket.data.sandboxRoomId !== roomId) {
      detachSocketFromSandbox(socket);
    }
    socket.leave('tv');
    socket.join(roomId);
    socket.data.sandboxRoomId = roomId;
    socket.data.roomId = roomId;
  }

  function detachSocketFromPartyTv(socket) {
    if (socket.data.partyTvChannel) {
      socket.leave(socket.data.partyTvChannel);
      socket.data.partyTvChannel = null;
    }
  }

  function getActiveRoomForSocket(socket) {
    const roomId = socket.data.roomId;
    if (!roomId) return null;
    const room = roomManager.getRoom(roomId);
    if (room) return room;
    if (roomId === LOCAL_ROOM_ID) return roomManager.getLocalRoom();
    return null;
  }

  /**
   * Resolves the authoritative player identity bound to this socket.
   * Never trusts spoofed `playerId` fields in client payloads and never allows
   * Socket.IO clients to drive built-in AI or MCP Agent seats.
   */
  function resolveAuthenticatedPlayerId(socket, room) {
    if (!room) return null;
    const boundId = socket.data.authenticatedPlayerId;
    if (!boundId) return null;
    const player = room.game.players.find((p) => p.id === boundId);
    if (!player) return null;
    if (player.isAi || player.seatType === 'mcp-agent' || player.seatType === 'gemini-agent') return null;

    if (room.kind === 'sandbox') {
      return socket.data.sandboxRoomId === room.id ? boundId : null;
    }

    const session = room.sessions.get(boundId);
    if (!session || session.socketId !== socket.id) return null;
    return boundId;
  }

  function isAuthenticatedHost(socket, room, providedHostToken = null) {
    if (!room || room.kind !== 'party') return false;
    if (providedHostToken && constantTimeTokenEqual(providedHostToken, room.hostToken)) {
      return true;
    }
    return Boolean(
      room.hostId &&
        socket.data.roomId === room.id &&
        socket.data.authenticatedPlayerId === room.hostId &&
        (room.sessions.get(room.hostId)?.socketId === socket.id || socket.data.hostRoomId === room.id)
    );
  }

  // Re-sync requesting client whenever an action is rejected to self-heal any stale turn state
  function emitActionRejection(socket, room, playerId, reason) {
    socket.emit('error-message', reason);
    const maskTarget = room.kind === 'sandbox' ? 'sandbox' : playerId || null;
    socket.emit('state-update', getMaskedState(room, maskTarget));
  }

  function emitErrorToRoom(room, message) {
    if (!room || !message) return;
    if (room.kind === 'sandbox') {
      io.to(room.id).emit('error-message', message);
      return;
    }
    const tvChannel = room.kind === 'party' ? `party-tv:${room.id}` : 'tv';
    io.to(tvChannel).emit('error-message', message);
    for (const [, session] of room.sessions.entries()) {
      if (session.socketId) {
        io.to(session.socketId).emit('error-message', message);
      }
    }
  }

  function emitTimeoutToRoom(room, payload) {
    if (room.kind === 'sandbox') {
      io.to(room.id).emit('turn-timeout', payload);
      return;
    }
    const tvChannel = room.kind === 'party' ? `party-tv:${room.id}` : 'tv';
    io.to(tvChannel).emit('turn-timeout', payload);
    for (const [, session] of room.sessions.entries()) {
      if (session.socketId) {
        io.to(session.socketId).emit('turn-timeout', payload);
      }
    }
  }

  // Schedule authoritative AI & turn timeout timers exclusively for this room
  function scheduleRoomTimers(room) {
    if (serverClosing) {
      roomManager.clearTurnTimers(room);
      return;
    }
    const game = room.game;
    if (game.status !== 'playing') {
      roomManager.clearTurnTimers(room);
      return;
    }

    // Do not run background timers on an empty sandbox room
    if (room.kind === 'sandbox' && getRoomSocketCount(room.id) === 0) {
      roomManager.clearTurnTimers(room);
      return;
    }

    const currentPlayer = game.getCurrentPlayer();
    if (!currentPlayer) {
      roomManager.clearTurnTimers(room);
      return;
    }

    const expectedGame = game;
    const expectedSeq = game.turnSequence;
    const expectedPlayerId = currentPlayer.id;
    const turnKey = `${expectedSeq}:${expectedPlayerId}:${currentPlayer.requiresGemReturn ? 'ret' : 'act'}`;

    // 1. Schedule built-in heuristic AI OR server-side Gemini AI move (never MCP external agents)
    const isGeminiAi = currentPlayer.seatType === 'gemini-agent';
    const isBuiltinAi = Boolean(
      currentPlayer.isAi && !isGeminiAi && currentPlayer.seatType !== 'mcp-agent'
    );
    if (isGeminiAi) {
      if (room.scheduledGeminiKey !== turnKey && room.failedGeminiKey !== turnKey) {
        roomManager.clearAiTimer(room);
        room.scheduledGeminiKey = turnKey;
        currentPlayer.aiActive = true;
        const profileMeta = currentPlayer.agentMeta || {};
        room.aiTurnTimer = setTimeout(async () => {
          room.aiTurnTimer = null;
          if (
            serverClosing ||
            room.closed ||
            room.game !== expectedGame ||
            room.game.status !== 'playing' ||
            room.game.turnSequence !== expectedSeq ||
            room.game.getCurrentPlayer()?.id !== expectedPlayerId
          ) {
            if (room.scheduledGeminiKey === turnKey) room.scheduledGeminiKey = null;
            return;
          }

          try {
            const decision = await decideGeminiMove({
              game: expectedGame,
              playerId: expectedPlayerId,
              profile: profileMeta,
              apiKey: resolveEffectiveGeminiKey(),
              client: geminiClient,
            });

            if (
              serverClosing ||
              room.closed ||
              room.game !== expectedGame ||
              room.game.status !== 'playing' ||
              room.game.turnSequence !== expectedSeq ||
              room.game.getCurrentPlayer()?.id !== expectedPlayerId
            ) {
              if (room.scheduledGeminiKey === turnKey) room.scheduledGeminiKey = null;
              return;
            }

            if (room.scheduledGeminiKey === turnKey) room.scheduledGeminiKey = null;

            if (!decision.ok) {
              room.failedGeminiKey = turnKey;
              const actor = room.game.getCurrentPlayer();
              const errMsg = `${actor?.name || 'Gemini AI'}: ${decision.message}`;
              room.game.log(errMsg);
              emitErrorToRoom(room, errMsg);
              broadcastRoomState(room);
              return;
            }

            const execRes = executeRecordedAction(
              room,
              expectedPlayerId,
              () => executeAgentActionItem(room.game, expectedPlayerId, decision.actionItem),
              { rationale: decision.rationale, wasTimeoutAuto: false }
            );
            if (!execRes?.success) {
              room.failedGeminiKey = turnKey;
              const errMsg = `Gemini AI 행동 실행 실패: ${execRes?.reason || 'unknown'}`;
              room.game.log(errMsg);
              emitErrorToRoom(room, errMsg);
              broadcastRoomState(room);
            }
          } catch (err) {
            if (room.scheduledGeminiKey === turnKey) room.scheduledGeminiKey = null;
            if (
              !serverClosing &&
              !room.closed &&
              room.game === expectedGame &&
              room.game.status === 'playing' &&
              room.game.turnSequence === expectedSeq
            ) {
              room.failedGeminiKey = turnKey;
              const errMsg = `Gemini AI 호출 오류: ${err?.message || 'unknown'}`;
              room.game.log(errMsg);
              emitErrorToRoom(room, errMsg);
              broadcastRoomState(room);
            }
          }
        }, Math.max(10, Number(geminiTurnDelayMs) || 350));
      }
    } else if (isBuiltinAi) {
      if (room.scheduledAiKey !== turnKey) {
        roomManager.clearAiTimer(room);
        room.scheduledAiKey = turnKey;
        currentPlayer.aiActive = true;
        room.aiTurnTimer = setTimeout(() => {
          room.aiTurnTimer = null;
          room.scheduledAiKey = null;
          if (
            room.game !== expectedGame ||
            room.game.status !== 'playing' ||
            room.game.turnSequence !== expectedSeq ||
            room.game.getCurrentPlayer()?.id !== expectedPlayerId
          ) {
            return;
          }
          if (!room.matchRecorder) room.matchRecorder = createMatchRecorder(room);
          const preCtx = capturePreActionContext(room.game, expectedPlayerId);
          const autoRes = executeAutoMove(room.game, expectedPlayerId, { isTimeout: false });
          if (autoRes?.success) {
            recordTurnAction(room.matchRecorder, room.game, preCtx, {
              actorId: expectedPlayerId,
              action: autoRes.action,
              wasTimeoutAuto: false,
              visitedNobles: autoRes.visitedNobles || [],
            });
            persistReplayIfFinished(room);
          }
          broadcastRoomState(room);
        }, 1500);
      }
    } else {
      roomManager.clearAiTimer(room);
    }

    // 2. Schedule authoritative turn deadline (skipped when paused or unlimited: turnDeadlineAt === null)
    if (game.turnClockPaused || typeof game.turnDeadlineAt !== 'number') {
      roomManager.clearTimeoutTimer(room);
      return;
    }

    const timeoutKey = `${expectedSeq}:${expectedPlayerId}:${game.turnDeadlineAt}`;
    if (room.scheduledTimeoutKey !== timeoutKey) {
      roomManager.clearTimeoutTimer(room);
      room.scheduledTimeoutKey = timeoutKey;
      const remainingMs = Math.max(120, game.turnDeadlineAt - Date.now());
      room.turnTimeoutTimer = setTimeout(() => {
        room.turnTimeoutTimer = null;
        room.scheduledTimeoutKey = null;
        if (
          room.game !== expectedGame ||
          room.game.status !== 'playing' ||
          room.game.turnSequence !== expectedSeq ||
          room.game.getCurrentPlayer()?.id !== expectedPlayerId
        ) {
          return;
        }
        const actor = room.game.getCurrentPlayer();
        if (!room.matchRecorder) room.matchRecorder = createMatchRecorder(room);
        const preCtx = capturePreActionContext(room.game, expectedPlayerId);
        let retPreCtx = null;
        const result = executeAutoMove(room.game, expectedPlayerId, {
          isTimeout: true,
          onPrimaryAction: ({ action, visitedNobles }) => {
            // Captured right after primary move and BEFORE chained auto-return so snapshots are exact
            recordTurnAction(room.matchRecorder, room.game, preCtx, {
              actorId: expectedPlayerId,
              action,
              wasTimeoutAuto: true,
              visitedNobles: visitedNobles || [],
            });
            if (room.game.getCurrentPlayer()?.id === expectedPlayerId && room.game.getCurrentPlayer()?.requiresGemReturn) {
              retPreCtx = capturePreActionContext(room.game, expectedPlayerId);
            }
          },
          onAutoReturn: ({ action }) => {
            recordTurnAction(room.matchRecorder, room.game, retPreCtx || capturePreActionContext(room.game, expectedPlayerId), {
              actorId: expectedPlayerId,
              action,
              wasTimeoutAuto: true,
              visitedNobles: [],
            });
          },
        });
        if (result.success) {
          persistReplayIfFinished(room);
          emitTimeoutToRoom(room, {
            playerId: expectedPlayerId,
            playerName: actor?.name || '',
            turnSequence: expectedSeq,
            action: result.move?.type || 'auto',
            autoModeEnabled: Boolean(result.autoModeEnabled),
            wasAlreadyAuto: Boolean(result.wasAlreadyAuto),
          });
          broadcastRoomState(room);
        }
      }, remainingMs);
    }
  }

  // Broadcast game state ONLY to clients belonging to this room
  function broadcastRoomState(room) {
    room.lastActivityAt = Date.now();
    persistReplayIfFinished(room);

    if (room.kind === 'sandbox') {
      io.to(room.id).emit('state-update', getMaskedState(room, 'sandbox'));
    } else if (room.kind === 'party') {
      io.to(`party-tv:${room.id}`).emit('state-update', getMaskedState(room, null));
      for (const [pId, session] of room.sessions.entries()) {
        if (session.socketId) {
          io.to(session.socketId).emit('state-update', getMaskedState(room, pId));
        }
      }
    } else {
      io.to('tv').emit('state-update', getMaskedState(room, null));
      for (const [pId, session] of room.sessions.entries()) {
        if (session.socketId) {
          io.to(session.socketId).emit('state-update', getMaskedState(room, pId));
        }
      }
    }

    roomManager.notifyTurnWaiters(room);
    scheduleRoomTimers(room);
  }

  // Mount embedded Streamable HTTP MCP Server at /mcp
  const mcpRouter = createMcpExpressRouter({
    roomManager,
    replayStore,
    executeRecordedAction,
    broadcastRoomState,
    emitCommentary: emitCommentaryToRoom,
  });
  app.use('/mcp', mcpRouter);

  // Periodically prune long-idle abandoned sandbox & party rooms
  const pruneInterval = setInterval(() => {
    const activeIds = new Set();
    for (const [roomId, room] of roomManager.rooms.entries()) {
      if (room.kind === 'sandbox' && getRoomSocketCount(roomId) > 0) {
        activeIds.add(roomId);
      } else if (room.kind === 'party') {
        const hasTv = getRoomSocketCount(`party-tv:${roomId}`) > 0;
        const hasPlayers = [...room.sessions.values()].some((s) => Boolean(s.socketId));
        if (hasTv || hasPlayers) {
          activeIds.add(roomId);
        }
      }
    }
    roomManager.pruneStaleSandboxRooms(activeIds);
    const now = Date.now();
    for (const [ip, bucket] of apiRateBuckets.entries()) {
      if (now - bucket.windowStart > 60_000) {
        apiRateBuckets.delete(ip);
      }
    }
  }, 5 * 60 * 1000);
  if (typeof pruneInterval.unref === 'function') pruneInterval.unref();

  /**
   * Safe Socket.IO event wrapper: normalizes payload, enforces per-socket rate limiting,
   * and catches unexpected exceptions so a single malformed packet can never crash the server.
   */
  function safeOn(socket, eventName, handler, { maxPerSec = 25 } = {}) {
    socket.on(eventName, (rawPayload, maybeAck) => {
      const now = Date.now();
      if (!socket.data.rateBuckets) socket.data.rateBuckets = new Map();
      let bucket = socket.data.rateBuckets.get(eventName);
      if (!bucket || now - bucket.windowStart >= 1000) {
        bucket = { windowStart: now, count: 0 };
        socket.data.rateBuckets.set(eventName, bucket);
      }
      bucket.count += 1;
      if (bucket.count > maxPerSec) {
        socket.emit('error-message', '요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.');
        if (typeof maybeAck === 'function') {
          maybeAck({ ok: false, reason: 'rate-limited', message: 'Too many requests' });
        }
        return;
      }

      const payload =
        rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};
      const ack = typeof maybeAck === 'function' ? maybeAck : undefined;
      try {
        handler(payload, ack);
      } catch (err) {
        console.error(`Socket handler error on '${eventName}':`, err?.message || err);
        socket.emit('error-message', '요청을 처리하는 중 오류가 발생했습니다.');
        if (ack) ack({ ok: false, reason: 'internal-error' });
      }
    });
  }

  io.on('connection', (socket) => {
    console.log(`Client connected: ${socket.id}`);

    // Register client as TV / Chromecast display (read-only board view)
    safeOn(socket, 'register-tv', (payload) => {
      detachSocketFromSandbox(socket);
      detachSocketFromPartyTv(socket);
      socket.data.authenticatedPlayerId = null;
      socket.data.hostRoomId = null;

      const rawCode = typeof payload.roomCode === 'string' ? payload.roomCode : null;

      if (rawCode) {
        const partyRoom = roomManager.getPartyRoomByCode(rawCode);
        if (!partyRoom) {
          socket.emit('party-room-missing', { roomCode: rawCode });
          socket.emit('error-message', `방 코드(${rawCode})를 찾을 수 없습니다.`);
          return;
        }
        const tvChannel = `party-tv:${partyRoom.id}`;
        socket.leave('tv');
        socket.join(tvChannel);
        socket.data.partyTvChannel = tvChannel;
        socket.data.roomId = partyRoom.id;
        socket.data.isLocalTv = false;
        socket.emit('state-update', getMaskedState(partyRoom, null));
        console.log(`Party TV/Cast registered: ${socket.id} -> ${partyRoom.id}`);
        return;
      }

      const localRoom = roomManager.getLocalRoom();
      socket.join('tv');
      socket.data.roomId = LOCAL_ROOM_ID;
      socket.data.isLocalTv = true;
      socket.emit('state-update', getMaskedState(localRoom, null));
      console.log(`TV registered: ${socket.id}`);
    });

    // Leave TV / Cast display channels cleanly when returning to title screen
    safeOn(socket, 'leave-tv', () => {
      socket.leave('tv');
      detachSocketFromPartyTv(socket);
      socket.data.isLocalTv = false;
      if (!socket.data.authenticatedPlayerId) {
        socket.data.roomId = null;
        socket.data.hostRoomId = null;
      }
    });

    // Create a room-code party room for Host Phone + Chromecast TV + up to 3 QR guests (max 4 total)
    safeOn(
      socket,
      'create-party-room',
      ({ playerId, name, roomCode }, ack) => {
        if (!isValidPlayerId(playerId)) {
          socket.emit('error-message', '유효한 상인 ID가 필요합니다.');
          if (ack) ack({ ok: false, reason: 'invalid-player-id' });
          return;
        }
        detachSocketFromSandbox(socket);
        detachSocketFromPartyTv(socket);

        const created = roomManager.createPartyRoom({
          hostPlayerId: playerId,
          hostName: name,
          socketId: socket.id,
          roomCode,
        });
        if (!created.ok) {
          socket.emit('error-message', created.message || '파티 방 생성에 실패했습니다.');
          if (ack) ack({ ok: false, reason: created.reason, message: created.message });
          return;
        }

        socket.leave('tv');
        socket.data.roomId = created.room.id;
        socket.data.partyPlayerId = playerId;
        socket.data.authenticatedPlayerId = playerId;
        socket.data.hostRoomId = created.room.id;
        socket.data.isLocalTv = false;
        const payload = {
          ok: true,
          roomCode: created.roomCode,
          roomId: created.room.id,
          maxPlayers: created.room.maxPlayers,
          sessionToken: created.sessionToken,
          hostToken: created.room.hostToken,
        };
        socket.emit('party-room-created', payload);
        if (ack) ack(payload);
        broadcastRoomState(created.room);
        console.log(`Party room created: ${created.room.id} by ${sanitizeDisplayText(name, 24) || playerId}`);
      },
      { maxPerSec: 5 }
    );

    // Create a mixed Human / MCP Agent / Built-in AI match room from the web UI
    safeOn(
      socket,
      'create-agent-room',
      ({ playerId, name, seats, agentTurnDurationMs, autoStart = false, roomCode }, ack) => {
        if (!isValidPlayerId(playerId)) {
          socket.emit('error-message', '유효한 상인 ID가 필요합니다.');
          if (ack) ack({ ok: false, reason: 'invalid-player-id' });
          return;
        }
        detachSocketFromSandbox(socket);
        detachSocketFromPartyTv(socket);

        const created = roomManager.createAgentRoom({
          hostPlayerId: playerId,
          hostName: name,
          seats,
          agentTurnDurationMs,
          socketId: socket.id,
          roomCode,
          agentRegistry,
        });
        if (!created.ok) {
          socket.emit('error-message', created.message || 'MCP 에이전트 방 생성에 실패했습니다.');
          if (ack) ack({ ok: false, reason: created.reason, message: created.message });
          return;
        }

        const room = created.room;
        socket.leave('tv');
        socket.data.roomId = room.id;
        socket.data.partyPlayerId = playerId;
        socket.data.authenticatedPlayerId = playerId;
        socket.data.hostRoomId = room.id;
        socket.data.isLocalTv = false;

        const hostSeated = room.game.players.some((p) => p.id === playerId);
        if (hostSeated) {
          const cleanName = sanitizeDisplayText(name, 24) || '베네치아 상인';
          room.sessions.set(playerId, { name: cleanName, socketId: socket.id });
        } else {
          const tvChannel = `party-tv:${room.id}`;
          socket.join(tvChannel);
          socket.data.partyTvChannel = tvChannel;
        }

        if (autoStart) {
          roomManager.startPartyRoom(room.roomCode, playerId);
        }

        const mcpInfo = {
          ...buildHostMcpInfo(room),
          sessionToken: created.hostSessionToken,
        };
        socket.emit('agent-room-created', mcpInfo);
        if (ack) ack({ ok: true, ...mcpInfo });
        broadcastRoomState(room);
        console.log(`MCP Agent room created: ${room.id} (${room.game.players.length} seats)`);
      },
      { maxPerSec: 5 }
    );

    // Host-only lookup for MCP seat tokens & commentator token (strictly verifies authenticated host socket or hostToken)
    safeOn(socket, 'get-room-mcp-info', ({ roomCode, hostToken }, ack) => {
      const room = roomCode ? roomManager.getPartyRoomByCode(roomCode) : getActiveRoomForSocket(socket);
      if (!room || room.kind !== 'party') {
        if (ack) ack({ ok: false, reason: 'room-not-found' });
        return;
      }
      if (!isAuthenticatedHost(socket, room, hostToken)) {
        socket.emit('error-message', '방장만 MCP 접속 토큰 정보를 조회할 수 있습니다.');
        if (ack) ack({ ok: false, reason: 'not-host' });
        return;
      }
      const mcpInfo = buildHostMcpInfo(room);
      socket.emit('room-mcp-info', mcpInfo);
      if (ack) ack({ ok: true, ...mcpInfo });
    });

    // Join or reconnect to a room-code party room (max 4 players: host + up to 3 guests)
    safeOn(
      socket,
      'join-party-room',
      ({ roomCode, playerId, name, sessionToken }, ack) => {
        if (!roomCode || !isValidPlayerId(playerId)) {
          socket.emit('error-message', '방 코드와 유효한 상인 정보가 필요합니다.');
          if (ack) ack({ ok: false, reason: 'invalid-payload' });
          return;
        }

        detachSocketFromSandbox(socket);
        detachSocketFromPartyTv(socket);

        const joined = roomManager.joinPartyRoom(roomCode, {
          playerId,
          name,
          socketId: socket.id,
          isAi: false,
          sessionToken,
        });

        if (!joined.ok) {
          if (joined.reason === 'room-not-found') {
            socket.emit('party-room-missing', { roomCode });
          }
          socket.emit('error-message', joined.message);
          if (ack) ack({ ok: false, reason: joined.reason, message: joined.message });
          return;
        }

        socket.leave('tv');
        socket.data.roomId = joined.room.id;
        socket.data.partyPlayerId = playerId;
        socket.data.authenticatedPlayerId = playerId;
        socket.data.hostRoomId = joined.room.hostId === playerId ? joined.room.id : null;
        socket.data.isLocalTv = false;
        const ackPayload = {
          ok: true,
          roomCode: joined.room.roomCode,
          reconnected: joined.reconnected,
          sessionToken: joined.sessionToken,
        };
        if (joined.sessionToken) {
          socket.emit('party-session-token', {
            roomCode: joined.room.roomCode,
            playerId,
            sessionToken: joined.sessionToken,
          });
        }
        if (ack) ack(ackPayload);
        broadcastRoomState(joined.room);
        console.log(
          `Party player ${joined.reconnected ? 'reconnected' : 'joined'}: ${sanitizeDisplayText(name, 24) || playerId} -> ${joined.room.id}`
        );
      },
      { maxPerSec: 10 }
    );

    // Host adds an AI merchant to fill an open lobby seat (up to max 4 players)
    safeOn(socket, 'add-party-ai', ({ roomCode, hostToken }) => {
      const room = roomCode ? roomManager.getPartyRoomByCode(roomCode) : getActiveRoomForSocket(socket);
      if (!room || room.kind !== 'party') {
        socket.emit('error-message', '파티 방을 찾을 수 없습니다.');
        return;
      }
      if (!isAuthenticatedHost(socket, room, hostToken)) {
        socket.emit('error-message', '방장만 AI 상인을 추가할 수 있습니다.');
        return;
      }
      const res = roomManager.addAiPlayerToPartyRoom(room.roomCode, room.hostId);
      if (!res.ok) {
        socket.emit('error-message', res.message);
        return;
      }
      broadcastRoomState(res.room);
    });

    // Host starts a party match (2..4 players)
    safeOn(socket, 'start-party-game', ({ roomCode, hostToken }) => {
      const room = roomCode ? roomManager.getPartyRoomByCode(roomCode) : getActiveRoomForSocket(socket);
      if (!room || room.kind !== 'party') {
        socket.emit('error-message', '파티 방을 찾을 수 없습니다.');
        return;
      }
      if (!isAuthenticatedHost(socket, room, hostToken)) {
        socket.emit('error-message', '방장만 게임을 시작할 수 있습니다.');
        return;
      }
      const res = roomManager.startPartyRoom(room.roomCode, room.hostId);
      if (!res.ok) {
        socket.emit('error-message', res.message);
        return;
      }
      broadcastRoomState(res.room);
      console.log(`Party game started: ${res.room.id} (${res.room.game.players.length}p)`);
    });

    safeOn(socket, 'leave-party-room', () => {
      const room = getActiveRoomForSocket(socket);
      const authPlayerId = socket.data.authenticatedPlayerId;
      detachSocketFromPartyTv(socket);
      if (room && room.kind === 'party' && authPlayerId) {
        roomManager.clearDisconnectTimer(room, authPlayerId);
        const session = room.sessions.get(authPlayerId);
        if (session && session.socketId === socket.id) {
          room.sessions.set(authPlayerId, { ...session, socketId: null });
        }
        // If a non-host guest leaves before the game begins, free up their seat immediately
        if (room.game.status === 'lobby' && room.hostId !== authPlayerId) {
          room.game.removePlayer(authPlayerId);
          room.sessions.delete(authPlayerId);
          room.sessionTokens.delete(authPlayerId);
          broadcastRoomState(room);
        } else if (room.game.status === 'lobby' && room.hostId === authPlayerId) {
          // Reclaim abandoned solo/empty lobby rooms immediately when the host leaves so MAX_ROOMS cannot be exhausted
          const hasOtherConnectedHuman = [...room.sessions.entries()].some(
            ([pId, sess]) => pId !== authPlayerId && Boolean(sess.socketId)
          );
          const hasConnectedAgent = room.game.players.some(
            (p) => p.seatType === 'mcp-agent' && Boolean(p.agentMeta?.connected)
          );
          if (!hasOtherConnectedHuman && !hasConnectedAgent) {
            roomManager.closeRoom(room);
          }
        }
      }
      socket.data.roomId = null;
      socket.data.partyPlayerId = null;
      socket.data.authenticatedPlayerId = null;
      socket.data.hostRoomId = null;
    });

    // Re-attach client to its own private sandbox room (never another player's room)
    safeOn(socket, 'register-sandbox', (payload) => {
      const pid = isValidPlayerId(payload.playerId) ? payload.playerId : null;
      const rawRoomId = typeof payload.roomId === 'string' ? payload.roomId : null;
      const resolvedRoomId = roomManager.resolveSandboxRoomId(rawRoomId, pid);
      const room = resolvedRoomId ? roomManager.getRoom(resolvedRoomId) : null;

      if (!room || room.kind !== 'sandbox' || room.game.status === 'lobby') {
        socket.emit('sandbox-session-missing', { roomId: rawRoomId || null });
        return;
      }

      // Verify ownership for BOTH PvE and Spec sandbox rooms so another client can never attach
      if (room.mode === 'pve' && (!pid || !room.game.players.some((p) => p.id === pid && !p.isAi))) {
        socket.emit('sandbox-session-missing', { roomId: rawRoomId || null });
        return;
      }
      if (room.ownerPlayerId && pid !== room.ownerPlayerId) {
        socket.emit('sandbox-session-missing', { roomId: rawRoomId || null });
        return;
      }
      if (!room.ownerPlayerId && room.ownerSocketId && room.ownerSocketId !== socket.id) {
        socket.emit('sandbox-session-missing', { roomId: rawRoomId || null });
        return;
      }

      attachSocketToSandbox(socket, room.id);
      roomManager.clearIdlePauseTimer(room);
      socket.data.authenticatedPlayerId = null;
      if (pid) {
        const existing = room.game.players.find((p) => p.id === pid && !p.isAi);
        if (existing) {
          room.sessions.set(pid, { name: existing.name, socketId: socket.id });
          socket.data.authenticatedPlayerId = pid;
        }
      }
      room.lastActivityAt = Date.now();
      socket.emit('state-update', getMaskedState(room, 'sandbox'));
      scheduleRoomTimers(room);
      console.log(`Sandbox re-attached: ${socket.id} -> ${room.id}`);
    });

    // Pause timers ONLY for this client's sandbox room when returning to title screen
    safeOn(socket, 'leave-sandbox', () => {
      const prevSandboxRoomId = socket.data.sandboxRoomId;
      if (prevSandboxRoomId) {
        roomManager.markLeftToSetup(roomManager.getRoom(prevSandboxRoomId));
      }
      detachSocketFromSandbox(socket);
      socket.data.authenticatedPlayerId = null;
      if (socket.data.roomId && socket.data.roomId !== LOCAL_ROOM_ID) {
        socket.data.roomId = null;
      }
    });

    // Player joins or reconnects in local TV + Mobile room (1 human seat per socket; blocks arbitrary AI stuffing)
    safeOn(
      socket,
      'join-game',
      ({ playerId, name, sessionToken }, ack) => {
        if (!isValidPlayerId(playerId) || typeof name !== 'string' || !name.trim()) {
          socket.emit('error-message', '유효한 상인 ID와 이름이 필요합니다.');
          if (ack) ack({ ok: false, reason: 'invalid-payload' });
          return;
        }

        const cleanName = sanitizeDisplayText(name, 24);
        if (!cleanName) {
          socket.emit('error-message', '유효한 상인 이름을 입력해 주세요.');
          if (ack) ack({ ok: false, reason: 'invalid-name' });
          return;
        }

        detachSocketFromSandbox(socket);
        detachSocketFromPartyTv(socket);
        const localRoom = roomManager.getLocalRoom();
        const game = localRoom.game;

        const existingPlayer = game.players.find((p) => p.id === playerId);

        if (existingPlayer) {
          const existingSession = localRoom.sessions.get(playerId);
          const sameSocket = existingSession?.socketId === socket.id;
          const tokenValid = roomManager.verifySessionToken(localRoom, playerId, sessionToken);
          if (!sameSocket && !tokenValid) {
            socket.emit('error-message', '기존 플레이어 좌석에 재접속할 권한이 없습니다.');
            if (ack) ack({ ok: false, reason: 'unauthorized-reconnect' });
            return;
          }
          roomManager.clearDisconnectTimer(localRoom, playerId);
          localRoom.sessions.set(playerId, { name: existingPlayer.name, socketId: socket.id });
          socket.data.roomId = LOCAL_ROOM_ID;
          socket.data.authenticatedPlayerId = playerId;
          socket.data.isLocalTv = false;
          console.log(`Player reconnected: ${existingPlayer.name} (${playerId})`);
          game.log(`${existingPlayer.name} reconnected.`);
          const tok = localRoom.sessionTokens.get(playerId) || null;
          if (ack) ack({ ok: true, reconnected: true, sessionToken: tok });
        } else {
          if (game.status !== 'lobby') {
            socket.emit('error-message', '이미 진행 중인 게임입니다.');
            socket.emit('state-update', getMaskedState(localRoom, null));
            if (ack) ack({ ok: false, reason: 'already-started' });
            return;
          }
          // Enforce max 1 lobby seat per socket to prevent single-client lobby stuffing
          const prevBoundId = socket.data.authenticatedPlayerId;
          if (prevBoundId && prevBoundId !== playerId && localRoom.sessions.get(prevBoundId)?.socketId === socket.id) {
            game.removePlayer(prevBoundId);
            localRoom.sessions.delete(prevBoundId);
            localRoom.sessionTokens.delete(prevBoundId);
          }
          if (game.players.length >= 4) {
            socket.emit('error-message', '최대 4인까지 참가할 수 있습니다.');
            if (ack) ack({ ok: false, reason: 'room-full' });
            return;
          }

          const success = game.addPlayer(playerId, cleanName, { isAi: false });
          if (success) {
            localRoom.sessions.set(playerId, { name: cleanName, socketId: socket.id });
            const issuedToken = roomManager.issueSessionToken(localRoom, playerId);
            socket.data.roomId = LOCAL_ROOM_ID;
            socket.data.authenticatedPlayerId = playerId;
            socket.data.isLocalTv = false;
            if (issuedToken) {
              socket.emit('local-session-token', { playerId, sessionToken: issuedToken });
            }
            if (ack) ack({ ok: true, reconnected: false, sessionToken: issuedToken });
            console.log(`Player joined: ${cleanName} (${playerId})`);
          } else {
            socket.emit('error-message', '게임 참가에 실패했습니다.');
            if (ack) ack({ ok: false, reason: 'join-failed' });
            return;
          }
        }

        broadcastRoomState(localRoom);
      },
      { maxPerSec: 10 }
    );

    safeOn(socket, 'start-game', () => {
      if (socket.data.roomId !== LOCAL_ROOM_ID) {
        socket.emit('error-message', '로컬 테이블에 참가한 클라이언트만 게임을 시작할 수 있습니다.');
        return;
      }
      const localRoom = roomManager.getLocalRoom();
      const isAuthorized = Boolean(
        socket.data.isLocalTv || resolveAuthenticatedPlayerId(socket, localRoom)
      );
      if (!isAuthorized) {
        socket.emit('error-message', '게임을 시작할 권한이 없습니다.');
        return;
      }
      roomManager.clearTurnTimers(localRoom);
      const success = localRoom.game.start();
      if (success) {
        localRoom.commentary = [];
        localRoom.lastSavedMatchId = null;
        localRoom.matchRecorder = createMatchRecorder(localRoom);
        broadcastRoomState(localRoom);
      } else {
        socket.emit('error-message', '게임을 시작하려면 2~4명의 상인이 필요합니다.');
      }
    });

    // User touched board/chips/badge to exit AUTO mode immediately
    safeOn(socket, 'cancel-auto-mode', (payload, ack) => {
      let room = getActiveRoomForSocket(socket);
      let authPlayerId = resolveAuthenticatedPlayerId(socket, room);

      // Self-heal sandbox socket binding if a transient proxy reconnect occurred before register-sandbox finished
      if ((!room || !authPlayerId) && payload) {
        const pid = isValidPlayerId(payload.playerId) ? payload.playerId : null;
        const rawRoomId = typeof payload.roomId === 'string' ? payload.roomId : null;
        if (pid && rawRoomId) {
          const resolvedRoomId = roomManager.resolveSandboxRoomId(rawRoomId, pid);
          const candidate = resolvedRoomId ? roomManager.getRoom(resolvedRoomId) : null;
          if (
            candidate &&
            candidate.kind === 'sandbox' &&
            candidate.mode === 'pve' &&
            candidate.game.status === 'playing' &&
            (!candidate.ownerPlayerId || candidate.ownerPlayerId === pid) &&
            candidate.game.players.some((p) => p.id === pid && !p.isAi)
          ) {
            attachSocketToSandbox(socket, candidate.id);
            roomManager.clearIdlePauseTimer(candidate);
            const existing = candidate.game.players.find((p) => p.id === pid && !p.isAi);
            if (existing) {
              candidate.sessions.set(pid, { name: existing.name, socketId: socket.id });
              socket.data.authenticatedPlayerId = pid;
            }
            room = candidate;
            authPlayerId = pid;
          }
        }
      }

      if (!room || !authPlayerId) {
        if (ack) ack({ ok: false, changed: false, reason: 'unauthenticated-or-missing-room' });
        return;
      }

      const { changed } = room.game.disableAutoMode(authPlayerId, { extendClock: true });
      if (changed) {
        broadcastRoomState(room);
      } else {
        // Re-sync requesting client so stale autoMode UI clears immediately
        const maskTarget = room.kind === 'sandbox' ? 'sandbox' : authPlayerId;
        socket.emit('state-update', getMaskedState(room, maskTarget));
      }
      if (ack) ack({ ok: true, changed });
    });

    // Pause/resume active human turn clock while solo PvE inspection/exit dialogs are open
    safeOn(socket, 'set-turn-clock-pause', (payload, ack) => {
      let room = getActiveRoomForSocket(socket);
      let authPlayerId = resolveAuthenticatedPlayerId(socket, room);

      if ((!room || !authPlayerId) && payload) {
        const pid = isValidPlayerId(payload.playerId) ? payload.playerId : null;
        const rawRoomId = typeof payload.roomId === 'string' ? payload.roomId : null;
        if (pid && rawRoomId) {
          const resolvedRoomId = roomManager.resolveSandboxRoomId(rawRoomId, pid);
          const candidate = resolvedRoomId ? roomManager.getRoom(resolvedRoomId) : null;
          if (
            candidate &&
            candidate.kind === 'sandbox' &&
            candidate.mode === 'pve' &&
            candidate.game.status === 'playing' &&
            (!candidate.ownerPlayerId || candidate.ownerPlayerId === pid) &&
            candidate.game.players.some((p) => p.id === pid && !p.isAi)
          ) {
            attachSocketToSandbox(socket, candidate.id);
            roomManager.clearIdlePauseTimer(candidate);
            const existing = candidate.game.players.find((p) => p.id === pid && !p.isAi);
            if (existing) {
              candidate.sessions.set(pid, { name: existing.name, socketId: socket.id });
              socket.data.authenticatedPlayerId = pid;
            }
            room = candidate;
            authPlayerId = pid;
          }
        }
      }

      if (!room || !authPlayerId || room.kind !== 'sandbox' || room.mode !== 'pve') {
        if (ack) ack({ ok: false, changed: false, reason: 'not-solo-pve' });
        return;
      }

      const wantPause = Boolean(payload?.paused);
      const res = wantPause
        ? room.game.pauseTurnClock(authPlayerId)
        : room.game.resumeTurnClock(authPlayerId);

      if (res.changed) {
        broadcastRoomState(room);
      }
      if (ack) ack({ ok: true, changed: res.changed, paused: Boolean(room.game.turnClockPaused) });
    });

    safeOn(socket, 'take-gems', ({ colors }) => {
      const room = getActiveRoomForSocket(socket);
      if (!room) {
        socket.emit('sandbox-session-missing', {});
        return;
      }
      const authPlayerId = resolveAuthenticatedPlayerId(socket, room);
      if (!authPlayerId) {
        emitActionRejection(socket, room, null, '플레이어 인증이 필요합니다.');
        return;
      }
      room.game.disableAutoMode(authPlayerId, { extendClock: false });
      const res = executeRecordedAction(room, authPlayerId, () => room.game.takeThreeGems(authPlayerId, colors));
      if (!res.success) {
        emitActionRejection(socket, room, authPlayerId, res.reason);
      }
    });

    safeOn(socket, 'take-two-gems', ({ color }) => {
      const room = getActiveRoomForSocket(socket);
      if (!room) {
        socket.emit('sandbox-session-missing', {});
        return;
      }
      const authPlayerId = resolveAuthenticatedPlayerId(socket, room);
      if (!authPlayerId) {
        emitActionRejection(socket, room, null, '플레이어 인증이 필요합니다.');
        return;
      }
      room.game.disableAutoMode(authPlayerId, { extendClock: false });
      const res = executeRecordedAction(room, authPlayerId, () => room.game.takeTwoGems(authPlayerId, color));
      if (!res.success) {
        emitActionRejection(socket, room, authPlayerId, res.reason);
      }
    });

    safeOn(socket, 'reserve-card', ({ cardId, tier }) => {
      const room = getActiveRoomForSocket(socket);
      if (!room) {
        socket.emit('sandbox-session-missing', {});
        return;
      }
      const authPlayerId = resolveAuthenticatedPlayerId(socket, room);
      if (!authPlayerId) {
        emitActionRejection(socket, room, null, '플레이어 인증이 필요합니다.');
        return;
      }
      room.game.disableAutoMode(authPlayerId, { extendClock: false });
      const res = executeRecordedAction(room, authPlayerId, () =>
        room.game.reserveCard(authPlayerId, cardId, tier)
      );
      if (!res.success) {
        emitActionRejection(socket, room, authPlayerId, res.reason);
      }
    });

    safeOn(socket, 'buy-card', ({ cardId }) => {
      const room = getActiveRoomForSocket(socket);
      if (!room) {
        socket.emit('sandbox-session-missing', {});
        return;
      }
      const authPlayerId = resolveAuthenticatedPlayerId(socket, room);
      if (!authPlayerId) {
        emitActionRejection(socket, room, null, '플레이어 인증이 필요합니다.');
        return;
      }
      room.game.disableAutoMode(authPlayerId, { extendClock: false });
      const res = executeRecordedAction(room, authPlayerId, () => room.game.buyCard(authPlayerId, cardId));
      if (!res.success) {
        emitActionRejection(socket, room, authPlayerId, res.reason);
      }
    });

    safeOn(
      socket,
      'focus-card',
      ({ cardId }) => {
        const room = getActiveRoomForSocket(socket);
        const authPlayerId = resolveAuthenticatedPlayerId(socket, room);
        if (!room || !authPlayerId) return;
        if (room.game.setFocus(authPlayerId, cardId)) {
          broadcastRoomState(room);
        }
      },
      { maxPerSec: 8 }
    );

    safeOn(
      socket,
      'unfocus-card',
      () => {
        const room = getActiveRoomForSocket(socket);
        const authPlayerId = resolveAuthenticatedPlayerId(socket, room);
        if (!room || !authPlayerId) return;
        room.game.clearFocus(authPlayerId);
        broadcastRoomState(room);
      },
      { maxPerSec: 8 }
    );

    safeOn(socket, 'return-gems', ({ gemCounts }) => {
      const room = getActiveRoomForSocket(socket);
      if (!room) {
        socket.emit('sandbox-session-missing', {});
        return;
      }
      const authPlayerId = resolveAuthenticatedPlayerId(socket, room);
      if (!authPlayerId) {
        emitActionRejection(socket, room, null, '플레이어 인증이 필요합니다.');
        return;
      }
      room.game.disableAutoMode(authPlayerId, { extendClock: false });
      const res = executeRecordedAction(room, authPlayerId, () => room.game.returnGems(authPlayerId, gemCounts));
      if (!res.success) {
        emitActionRejection(socket, room, authPlayerId, res.reason);
      }
    });

    // Test-only reset hook: disabled completely in production
    safeOn(socket, 'test-reset-game', ({ confirmed = false }) => {
      if (isProd) {
        socket.emit('error-message', '프로덕션 환경에서는 지원하지 않는 작업입니다.');
        return;
      }
      const room = getActiveRoomForSocket(socket);
      if (!room) return;
      if (room.kind === 'party' && !isAuthenticatedHost(socket, room)) {
        socket.emit('error-message', '방장만 초기화할 수 있습니다.');
        return;
      }
      const guard = canResetRoom(room, {
        trigger: 'explicit-user-restart',
        explicitConfirm: Boolean(confirmed),
      });
      if (!guard.allowed) {
        socket.emit('state-update', getMaskedState(room, room.kind === 'sandbox' ? 'sandbox' : null));
        return;
      }
      roomManager.clearTurnTimers(room);
      roomManager.clearAllDisconnectTimers(room);
      room.game = new SplendorGame();
      room.sessions.clear();
      room.sessionTokens.clear();
      console.log(`Game state reset for room ${room.id}.`);
      broadcastRoomState(room);
    });

    safeOn(
      socket,
      'start-sandbox',
      ({
        roomId: rawRoomId,
        mode = 'pve',
        count = 3,
        playerId: humanId,
        playerName: humanName,
        seatAssignments = null,
        trigger = 'new-match-from-lobby',
        explicitConfirm = false,
      }) => {
        const cleanHumanId = isValidPlayerId(humanId) ? humanId : null;
        if (mode !== 'spec' && !cleanHumanId) {
          socket.emit('error-message', '유효한 상인 ID가 필요합니다.');
          return;
        }
        const resolvedRoomId = roomManager.resolveSandboxRoomId(rawRoomId, cleanHumanId || socket.id);
        if (!resolvedRoomId) {
          socket.emit('error-message', '유효하지 않은 샌드박스 방 ID입니다.');
          return;
        }
        const { room, reset, reason } = roomManager.createOrResetSandboxRoom(resolvedRoomId, {
          mode,
          count,
          playerId: cleanHumanId,
          playerName: humanName,
          socketId: socket.id,
          seatAssignments,
          agentRegistry,
          trigger,
          explicitConfirm: Boolean(explicitConfirm),
        });
        if (!room) {
          const msg =
            reason === 'sandbox-ownership-mismatch'
              ? '다른 플레이어의 샌드박스 방에는 접근할 수 없습니다.'
              : reason === 'server-room-limit'
                ? '현재 활성 방이 너무 많습니다.'
                : '방 생성 실패';
          socket.emit('error-message', msg);
          return;
        }
        attachSocketToSandbox(socket, room.id);
        socket.data.authenticatedPlayerId = room.mode === 'pve' ? cleanHumanId : null;
        socket.data.hostRoomId = null;
        socket.data.isLocalTv = false;
        if (reset) {
          broadcastRoomState(room);
          console.log(`Sandbox match started: ${room.id} (${room.mode}, ${count}p)`);
        } else {
          socket.emit('state-update', getMaskedState(room, 'sandbox'));
          scheduleRoomTimers(room);
        }
      },
      { maxPerSec: 6 }
    );

    safeOn(socket, 'restart-game', ({ trigger = 'end-of-game', explicitConfirm = false, hostToken, roomCode, roomId: rawRoomId, playerId: rawPlayerId }) => {
      let room = roomCode ? roomManager.getPartyRoomByCode(roomCode) : getActiveRoomForSocket(socket);
      if (!room && !roomCode && rawRoomId && isValidPlayerId(rawPlayerId)) {
        const resolvedRoomId = roomManager.resolveSandboxRoomId(rawRoomId, rawPlayerId);
        const candidate = resolvedRoomId ? roomManager.getRoom(resolvedRoomId) : null;
        if (
          candidate &&
          candidate.kind === 'sandbox' &&
          (!candidate.ownerPlayerId || candidate.ownerPlayerId === rawPlayerId)
        ) {
          attachSocketToSandbox(socket, candidate.id);
          roomManager.clearIdlePauseTimer(candidate);
          const existing = candidate.game.players.find((p) => p.id === rawPlayerId && !p.isAi);
          if (existing) {
            candidate.sessions.set(rawPlayerId, { name: existing.name, socketId: socket.id });
            socket.data.authenticatedPlayerId = rawPlayerId;
          }
          room = candidate;
        }
      }
      if (!room) {
        socket.emit('sandbox-session-missing', {});
        return;
      }

      // Enforce room-kind authorization so spectators / guests cannot forcibly reset a match
      let authorized = false;
      if (room.kind === 'sandbox') {
        authorized = socket.data.sandboxRoomId === room.id;
      } else if (room.kind === 'party') {
        authorized = isAuthenticatedHost(socket, room, hostToken);
      } else if (room.kind === 'local') {
        authorized = Boolean(socket.data.isLocalTv || resolveAuthenticatedPlayerId(socket, room));
      }

      if (!authorized) {
        emitActionRejection(socket, room, resolveAuthenticatedPlayerId(socket, room), '대전을 재시작할 권한이 없습니다.');
        return;
      }

      const { reset } = roomManager.restartRoom(room, {
        trigger,
        explicitConfirm: Boolean(explicitConfirm),
      });
      if (reset) {
        broadcastRoomState(room);
      } else {
        emitActionRejection(
          socket,
          room,
          resolveAuthenticatedPlayerId(socket, room),
          '진행 중인 대전을 임의로 초기화할 수 없습니다.'
        );
      }
    });

    socket.on('disconnect', () => {
      if (serverClosing) return;
      console.log(`Client disconnected: ${socket.id}`);

      const roomId = socket.data.roomId;
      const room = roomManager.getRoom(roomId);
      if (!room) return;

      if (room.kind === 'sandbox') {
        for (const [playerId, session] of room.sessions.entries()) {
          if (session.socketId === socket.id) {
            room.sessions.set(playerId, { ...session, socketId: null });
            break;
          }
        }
        roomManager.clearIdlePauseTimer(room);
        room.idlePauseTimer = setTimeout(() => {
          room.idlePauseTimer = null;
          if (getRoomSocketCount(room.id) === 0) {
            roomManager.clearTurnTimers(room);
          }
        }, 15000);
        return;
      }

      // Party & legacy local TV + Mobile room disconnect handling (clean ALL sessions bound to this socket)
      let loggedPlayingDisconnect = false;
      for (const [playerId, session] of room.sessions.entries()) {
        if (session.socketId !== socket.id) continue;
        room.sessions.set(playerId, { ...session, socketId: null });

        if (room.kind === 'party') {
          if (room.game.status === 'lobby' && room.hostId !== playerId) {
            roomManager.clearDisconnectTimer(room, playerId);
            const timer = setTimeout(() => {
              room.disconnectTimers.delete(playerId);
              const currentSession = room.sessions.get(playerId);
              if (!room.closed && currentSession && !currentSession.socketId && room.game.status === 'lobby') {
                room.game.removePlayer(playerId);
                room.sessions.delete(playerId);
                room.sessionTokens.delete(playerId);
                broadcastRoomState(room);
              }
            }, 45000);
            room.disconnectTimers.set(playerId, timer);
          } else if (room.game.status === 'playing') {
            room.game.log(`${session.name} disconnected.`);
            loggedPlayingDisconnect = true;
          }
          continue;
        }

        if (room.game.status === 'lobby') {
          roomManager.clearDisconnectTimer(room, playerId);
          const timer = setTimeout(() => {
            room.disconnectTimers.delete(playerId);
            const currentSession = room.sessions.get(playerId);
            // Guard against match starting during the 10-second disconnect grace window
            if (!room.closed && currentSession && !currentSession.socketId && room.game.status === 'lobby') {
              room.game.removePlayer(playerId);
              room.sessions.delete(playerId);
              room.sessionTokens.delete(playerId);
              broadcastRoomState(room);
            }
          }, 10000);
          room.disconnectTimers.set(playerId, timer);
        } else {
          room.game.log(`${session.name} disconnected.`);
          loggedPlayingDisconnect = true;
        }
      }
      if (loggedPlayingDisconnect) {
        broadcastRoomState(room);
      }
    });
  });

  async function mountStaticFrontend() {
    if (!isProd) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          cors: true,
          allowedHosts: true,
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      app.use(express.static(path.join(__dirname, '../dist')));
      app.get(/.*/, (_req, res) => {
        res.sendFile(path.join(__dirname, '../dist/index.html'));
      });
    }
  }

  function close() {
    serverClosing = true;
    clearInterval(pruneInterval);
    mcpRouter.close?.();
    const clearAll = () => {
      for (const room of [...roomManager.rooms.values()]) {
        roomManager.clearTurnTimers(room);
        roomManager.clearIdlePauseTimer(room);
        roomManager.clearAllDisconnectTimers(room);
      }
    };
    clearAll();
    return new Promise((resolve) => {
      io.close(() => {
        clearAll();
        httpServer.closeAllConnections?.();
        if (httpServer.listening) {
          httpServer.close(() => resolve());
        } else {
          resolve();
        }
      });
    });
  }

  return {
    app,
    httpServer,
    io,
    roomManager,
    replayStore,
    agentRegistry,
    mountStaticFrontend,
    close,
  };
}

async function startServer() {
  const port = process.env.PORT || 3000;
  const isProd = process.env.NODE_ENV === 'production';
  const instance = createSplendorServer({ port });
  await instance.mountStaticFrontend();

  instance.httpServer.listen(port, '0.0.0.0', () => {
    console.log(`=============================================`);
    console.log(`Splendor Server is running (${isProd ? 'production' : 'development'})!`);
    console.log(`TV View: http://localhost:${port}`);
    console.log(`Mobile View: http://${LOCAL_IP}:${port}`);
    console.log(`MCP Endpoint: http://localhost:${port}/mcp`);
    console.log(`=============================================`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startServer();
}
