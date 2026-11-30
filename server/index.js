import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { SplendorGame } from './game.js';
import { executeAutoMove } from './autoMove.js';
import { RoomManager, LOCAL_ROOM_ID, canResetRoom } from './roomManager.js';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: CORS_ORIGIN,
    methods: ['GET', 'POST']
  },
  transports: ['websocket', 'polling']
});

const PORT = process.env.PORT || 3000;
const roomManager = new RoomManager();
const replayStore = new ReplayStore();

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

// Read-only Replay Archive REST API for the Web Replay Viewer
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

// Helper to get local IP address
function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      // family can be 'IPv4' or 4 depending on node version
      const isIPv4 = iface.family === 'IPv4' || iface.family === 4;
      if (isIPv4 && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

const LOCAL_IP = getLocalIP();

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
    publicBaseUrl: PUBLIC_BASE_URL || null,
    status: game.status,
    currentPlayerIndex: game.currentPlayerIndex,
    turnSequence: game.turnSequence,
    turnDurationMs: game.turnDurationMs,
    agentTurnDurationMs: game.agentTurnDurationMs ?? 60000,
    turnStartedAt: game.turnStartedAt,
    turnDeadlineAt: game.turnDeadlineAt,
    serverNow: Date.now(),
    nobles: game.nobles,
    board: game.board,
    deckCounts: {
      1: game.decks[1]?.length || 0,
      2: game.decks[2]?.length || 0,
      3: game.decks[3]?.length || 0
    },
    gems: game.gems,
    logs: game.logs,
    commentary: (room.commentary || []).slice(-15),
    lastSavedMatchId: room.lastSavedMatchId || null,
    winner: game.winner,
    focusMap: game.focusMap || {},
    players: game.players.map(p => ({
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
      reserved: (playerId === 'sandbox' || p.id === playerId)
        ? p.reserved
        : p.reserved.map(c => ({ id: 'secret', level: c.level, color: 'secret' })),
      reservedCount: p.reserved.length,
      cardCount: p.cards.length
    })),
    localIp: LOCAL_IP,
    port: PORT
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
  const roomId = socket.data.roomId || LOCAL_ROOM_ID;
  const room = roomManager.getRoom(roomId);
  if (room) return room;
  if (roomId === LOCAL_ROOM_ID) return roomManager.getLocalRoom();
  return null;
}

// Re-sync requesting client whenever an action is rejected to self-heal any stale turn state
function emitActionRejection(socket, room, playerId, reason) {
  socket.emit('error-message', reason);
  const maskTarget = room.kind === 'sandbox' ? 'sandbox' : (playerId || null);
  socket.emit('state-update', getMaskedState(room, maskTarget));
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

// Schedule authoritative AI & 30s turn timeout timers exclusively for this room
function scheduleRoomTimers(room) {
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

  // 1. Schedule built-in heuristic AI move ONLY for builtin-ai seats (never MCP external agents)
  const isBuiltinAi = Boolean(currentPlayer.isAi && currentPlayer.seatType !== 'mcp-agent');
  if (isBuiltinAi) {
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

  // 2. Schedule authoritative turn deadline (skipped when unlimited: turnDeadlineAt === null)
  if (typeof game.turnDeadlineAt !== 'number') {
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
      const result = executeAutoMove(room.game, expectedPlayerId, { isTimeout: true });
      if (result.success) {
        recordTurnAction(room.matchRecorder, room.game, preCtx, {
          actorId: expectedPlayerId,
          action: result.action,
          wasTimeoutAuto: true,
          visitedNobles: result.visitedNobles || [],
        });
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
    // Party / Agent room: TV/Chromecast & spectating hosts receive board view; each seated socket receives its private reserved cards
    io.to(`party-tv:${room.id}`).emit('state-update', getMaskedState(room, null));
    for (const [pId, session] of room.sessions.entries()) {
      if (session.socketId) {
        io.to(session.socketId).emit('state-update', getMaskedState(room, pId));
      }
    }
  } else {
    // Legacy shared local TV + Mobile multiplayer room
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
setInterval(() => {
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
}, 5 * 60 * 1000).unref();

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);

  // Register client as TV / Chromecast display (supports both room-code party rooms & legacy local table)
  socket.on('register-tv', (payload = {}) => {
    detachSocketFromSandbox(socket);
    detachSocketFromPartyTv(socket);
    const rawCode = payload && typeof payload === 'object' ? payload.roomCode : null;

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
      socket.emit('state-update', getMaskedState(partyRoom, null));
      console.log(`Party TV/Cast registered: ${socket.id} -> ${partyRoom.id}`);
      return;
    }

    const localRoom = roomManager.getLocalRoom();
    socket.join('tv');
    socket.data.roomId = LOCAL_ROOM_ID;
    socket.emit('state-update', getMaskedState(localRoom, null));
    console.log(`TV registered: ${socket.id}`);
  });

  // Create a room-code party room for Host Phone + Chromecast TV + up to 3 QR guests (max 4 total)
  socket.on('create-party-room', ({ playerId, name, roomCode } = {}, ack) => {
    if (!playerId) return;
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
      if (typeof ack === 'function') ack({ ok: false, message: created.message });
      return;
    }

    socket.leave('tv');
    socket.data.roomId = created.room.id;
    socket.data.partyPlayerId = playerId;
    socket.join(`player-${playerId}`);
    const payload = {
      ok: true,
      roomCode: created.roomCode,
      roomId: created.room.id,
      maxPlayers: created.room.maxPlayers,
    };
    socket.emit('party-room-created', payload);
    if (typeof ack === 'function') ack(payload);
    broadcastRoomState(created.room);
    console.log(`Party room created: ${created.room.id} by ${name || playerId}`);
  });

  // Create a mixed Human / MCP Agent / Built-in AI match room from the web UI
  socket.on('create-agent-room', ({ playerId, name, seats, agentTurnDurationMs, autoStart = false } = {}, ack) => {
    if (!playerId) return;
    detachSocketFromSandbox(socket);
    detachSocketFromPartyTv(socket);

    const created = roomManager.createAgentRoom({
      hostPlayerId: playerId,
      hostName: name,
      seats,
      agentTurnDurationMs,
      socketId: socket.id,
    });
    if (!created.ok) {
      socket.emit('error-message', created.message || 'MCP 에이전트 방 생성에 실패했습니다.');
      if (typeof ack === 'function') ack({ ok: false, message: created.message });
      return;
    }

    const room = created.room;
    socket.leave('tv');
    socket.data.roomId = room.id;
    socket.data.partyPlayerId = playerId;

    const hostSeated = room.game.players.some((p) => p.id === playerId);
    if (hostSeated) {
      room.sessions.set(playerId, { name: (name || '').trim() || '베네치아 상인', socketId: socket.id });
      socket.join(`player-${playerId}`);
    } else {
      const tvChannel = `party-tv:${room.id}`;
      socket.join(tvChannel);
      socket.data.partyTvChannel = tvChannel;
    }

    if (autoStart) {
      roomManager.startPartyRoom(room.roomCode, playerId);
    }

    const mcpInfo = buildHostMcpInfo(room);
    socket.emit('agent-room-created', mcpInfo);
    if (typeof ack === 'function') ack({ ok: true, ...mcpInfo });
    broadcastRoomState(room);
    console.log(`MCP Agent room created: ${room.id} (${room.game.players.length} seats)`);
  });

  // Host-only lookup for MCP seat tokens & commentator token (never leaks tokens to guests/spectators)
  socket.on('get-room-mcp-info', ({ roomCode, playerId } = {}, ack) => {
    const room = roomCode ? roomManager.getPartyRoomByCode(roomCode) : getActiveRoomForSocket(socket);
    if (!room || room.kind !== 'party') {
      if (typeof ack === 'function') ack({ ok: false, reason: 'room-not-found' });
      return;
    }
    if (!room.hostId || !playerId || room.hostId !== playerId) {
      socket.emit('error-message', '방장만 MCP 접속 토큰 정보를 조회할 수 있습니다.');
      if (typeof ack === 'function') ack({ ok: false, reason: 'not-host' });
      return;
    }
    const mcpInfo = buildHostMcpInfo(room);
    socket.emit('room-mcp-info', mcpInfo);
    if (typeof ack === 'function') ack({ ok: true, ...mcpInfo });
  });

  // Join or reconnect to a room-code party room (max 4 players: host + up to 3 guests)
  socket.on('join-party-room', ({ roomCode, playerId, name } = {}, ack) => {
    if (!roomCode || !playerId) {
      socket.emit('error-message', '방 코드와 상인 정보가 필요합니다.');
      if (typeof ack === 'function') ack({ ok: false, reason: 'invalid-payload' });
      return;
    }

    detachSocketFromSandbox(socket);
    detachSocketFromPartyTv(socket);

    const joined = roomManager.joinPartyRoom(roomCode, {
      playerId,
      name,
      socketId: socket.id,
      isAi: false,
    });

    if (!joined.ok) {
      if (joined.reason === 'room-not-found') {
        socket.emit('party-room-missing', { roomCode });
      }
      socket.emit('error-message', joined.message);
      if (typeof ack === 'function') ack({ ok: false, reason: joined.reason, message: joined.message });
      return;
    }

    socket.leave('tv');
    socket.data.roomId = joined.room.id;
    socket.data.partyPlayerId = playerId;
    socket.join(`player-${playerId}`);
    if (typeof ack === 'function') {
      ack({ ok: true, roomCode: joined.room.roomCode, reconnected: joined.reconnected });
    }
    broadcastRoomState(joined.room);
    console.log(`Party player ${joined.reconnected ? 'reconnected' : 'joined'}: ${name || playerId} -> ${joined.room.id}`);
  });

  // Host adds an AI merchant to fill an open lobby seat (up to max 4 players)
  socket.on('add-party-ai', ({ roomCode, playerId } = {}) => {
    const room = roomCode ? roomManager.getPartyRoomByCode(roomCode) : getActiveRoomForSocket(socket);
    if (!room || room.kind !== 'party') {
      socket.emit('error-message', '파티 방을 찾을 수 없습니다.');
      return;
    }
    const res = roomManager.addAiPlayerToPartyRoom(room.roomCode, playerId);
    if (!res.ok) {
      socket.emit('error-message', res.message);
      return;
    }
    broadcastRoomState(res.room);
  });

  // Host starts a party match (2..4 players)
  socket.on('start-party-game', ({ roomCode, playerId } = {}) => {
    const room = roomCode ? roomManager.getPartyRoomByCode(roomCode) : getActiveRoomForSocket(socket);
    if (!room || room.kind !== 'party') {
      socket.emit('error-message', '파티 방을 찾을 수 없습니다.');
      return;
    }
    const res = roomManager.startPartyRoom(room.roomCode, playerId);
    if (!res.ok) {
      socket.emit('error-message', res.message);
      return;
    }
    broadcastRoomState(res.room);
    console.log(`Party game started: ${res.room.id} (${res.room.game.players.length}p)`);
  });

  socket.on('leave-party-room', ({ playerId } = {}) => {
    const room = getActiveRoomForSocket(socket);
    detachSocketFromPartyTv(socket);
    if (room && room.kind === 'party' && playerId) {
      const session = room.sessions.get(playerId);
      if (session && session.socketId === socket.id) {
        room.sessions.set(playerId, { ...session, socketId: null });
      }
      // If a non-host guest leaves before the game begins, free up their seat immediately
      if (room.game.status === 'lobby' && room.hostId !== playerId) {
        room.game.removePlayer(playerId);
        room.sessions.delete(playerId);
        broadcastRoomState(room);
      }
    }
    socket.data.roomId = null;
    socket.data.partyPlayerId = null;
  });

  // Re-attach client to its own private sandbox room (never another player's room)
  socket.on('register-sandbox', (payload) => {
    const pid = payload && typeof payload === 'object' ? payload.playerId : null;
    const rawRoomId = payload && typeof payload === 'object' ? payload.roomId : null;
    const resolvedRoomId = roomManager.resolveSandboxRoomId(rawRoomId, pid);
    const room = resolvedRoomId ? roomManager.getRoom(resolvedRoomId) : null;

    if (!room || room.kind !== 'sandbox' || room.game.status === 'lobby') {
      socket.emit('sandbox-session-missing', { roomId: rawRoomId || null });
      return;
    }

    // Verify ownership for PvE rooms so a client can never attach to a mismatched playerId
    if (room.mode === 'pve' && pid && !room.game.players.some((p) => p.id === pid)) {
      socket.emit('sandbox-session-missing', { roomId: rawRoomId || null });
      return;
    }

    attachSocketToSandbox(socket, room.id);
    roomManager.clearIdlePauseTimer(room);
    if (pid) {
      const existing = room.game.players.find((p) => p.id === pid);
      if (existing) {
        room.sessions.set(pid, { name: existing.name, socketId: socket.id });
      }
    }
    room.lastActivityAt = Date.now();
    socket.emit('state-update', getMaskedState(room, 'sandbox'));
    scheduleRoomTimers(room);
    console.log(`Sandbox re-attached: ${socket.id} -> ${room.id}`);
  });

  // Pause timers ONLY for this client's sandbox room when returning to title screen
  socket.on('leave-sandbox', () => {
    const prevSandboxRoomId = socket.data.sandboxRoomId;
    if (prevSandboxRoomId) {
      roomManager.markLeftToSetup(roomManager.getRoom(prevSandboxRoomId));
    }
    detachSocketFromSandbox(socket);
    if (socket.data.roomId && socket.data.roomId !== LOCAL_ROOM_ID) {
      socket.data.roomId = null;
    }
  });

  // Player joins or reconnects in local TV + Mobile room
  socket.on('join-game', ({ playerId, name, isAi }) => {
    if (!playerId || !name) return;

    detachSocketFromSandbox(socket);
    const localRoom = roomManager.getLocalRoom();
    const game = localRoom.game;
    socket.data.roomId = LOCAL_ROOM_ID;

    const existingPlayer = game.players.find((p) => p.id === playerId);

    if (existingPlayer) {
      localRoom.sessions.set(playerId, { name, socketId: socket.id });
      socket.join(`player-${playerId}`);
      console.log(`Player reconnected: ${name} (${playerId})`);
      game.log(`${name} reconnected.`);
    } else {
      if (game.status !== 'lobby') {
        socket.emit('error-message', '이미 진행 중인 게임입니다.');
        socket.emit('state-update', getMaskedState(localRoom, playerId));
        return;
      }
      if (game.players.length >= 4) {
        socket.emit('error-message', '최대 4인까지 참가할 수 있습니다.');
        return;
      }

      const success = game.addPlayer(playerId, name);
      if (success) {
        const added = game.players.find((p) => p.id === playerId);
        if (added) added.isAi = !!isAi;

        localRoom.sessions.set(playerId, { name, socketId: socket.id });
        socket.join(`player-${playerId}`);
        console.log(`Player joined: ${name} (${playerId}) ${isAi ? '[AI]' : ''}`);
      } else {
        socket.emit('error-message', '게임 참가에 실패했습니다.');
        return;
      }
    }

    broadcastRoomState(localRoom);
  });

  socket.on('start-game', () => {
    const localRoom = roomManager.getLocalRoom();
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
  socket.on('cancel-auto-mode', ({ playerId } = {}) => {
    const room = getActiveRoomForSocket(socket);
    if (!room || !playerId) return;
    const { changed } = room.game.disableAutoMode(playerId, { extendClock: true });
    if (changed) {
      broadcastRoomState(room);
    }
  });

  socket.on('take-gems', ({ playerId, colors }) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) {
      socket.emit('sandbox-session-missing', {});
      return;
    }
    room.game.disableAutoMode(playerId, { extendClock: false });
    const res = executeRecordedAction(room, playerId, () => room.game.takeThreeGems(playerId, colors));
    if (!res.success) {
      emitActionRejection(socket, room, playerId, res.reason);
    }
  });

  socket.on('take-two-gems', ({ playerId, color }) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) {
      socket.emit('sandbox-session-missing', {});
      return;
    }
    room.game.disableAutoMode(playerId, { extendClock: false });
    const res = executeRecordedAction(room, playerId, () => room.game.takeTwoGems(playerId, color));
    if (!res.success) {
      emitActionRejection(socket, room, playerId, res.reason);
    }
  });

  socket.on('reserve-card', ({ playerId, cardId, tier }) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) {
      socket.emit('sandbox-session-missing', {});
      return;
    }
    room.game.disableAutoMode(playerId, { extendClock: false });
    const res = executeRecordedAction(room, playerId, () => room.game.reserveCard(playerId, cardId, tier));
    if (!res.success) {
      emitActionRejection(socket, room, playerId, res.reason);
    }
  });

  socket.on('buy-card', ({ playerId, cardId }) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) {
      socket.emit('sandbox-session-missing', {});
      return;
    }
    room.game.disableAutoMode(playerId, { extendClock: false });
    const res = executeRecordedAction(room, playerId, () => room.game.buyCard(playerId, cardId));
    if (!res.success) {
      emitActionRejection(socket, room, playerId, res.reason);
    }
  });

  socket.on('focus-card', ({ playerId, cardId }) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) return;
    room.game.setFocus(playerId, cardId);
    broadcastRoomState(room);
  });

  socket.on('unfocus-card', ({ playerId }) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) return;
    room.game.clearFocus(playerId);
    broadcastRoomState(room);
  });

  socket.on('return-gems', ({ playerId, gemCounts }) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) {
      socket.emit('sandbox-session-missing', {});
      return;
    }
    room.game.disableAutoMode(playerId, { extendClock: false });
    const res = executeRecordedAction(room, playerId, () => room.game.returnGems(playerId, gemCounts));
    if (!res.success) {
      emitActionRejection(socket, room, playerId, res.reason);
    }
  });

  socket.on('test-reset-game', ({ confirmed = false } = {}) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) return;
    const guard = canResetRoom(room, {
      trigger: 'explicit-user-restart',
      explicitConfirm: Boolean(confirmed),
    });
    if (!guard.allowed) {
      socket.emit('state-update', getMaskedState(room, room.kind === 'sandbox' ? 'sandbox' : null));
      return;
    }
    roomManager.clearTurnTimers(room);
    room.game = new SplendorGame();
    room.sessions.clear();
    console.log(`Game state reset for room ${room.id}.`);
    broadcastRoomState(room);
  });

  socket.on(
    'start-sandbox',
    ({
      roomId: rawRoomId,
      mode = 'pve',
      count = 3,
      playerId: humanId,
      playerName: humanName,
      trigger = 'new-match-from-lobby',
      explicitConfirm = false,
    } = {}) => {
      const resolvedRoomId = roomManager.resolveSandboxRoomId(rawRoomId, humanId || socket.id);
      const { room, reset } = roomManager.createOrResetSandboxRoom(resolvedRoomId, {
        mode,
        count,
        playerId: humanId,
        playerName: humanName,
        socketId: socket.id,
        trigger,
        explicitConfirm: Boolean(explicitConfirm),
      });
      attachSocketToSandbox(socket, room.id);
      if (reset) {
        broadcastRoomState(room);
        console.log(`Sandbox match started: ${room.id} (${room.mode}, ${count}p)`);
      } else {
        // Active match preserved — resync client without resetting board or chips
        socket.emit('state-update', getMaskedState(room, 'sandbox'));
        scheduleRoomTimers(room);
      }
    }
  );

  socket.on('restart-game', ({ trigger = 'end-of-game', explicitConfirm = false } = {}) => {
    const room = getActiveRoomForSocket(socket);
    if (!room) {
      socket.emit('sandbox-session-missing', {});
      return;
    }
    const { reset } = roomManager.restartRoom(room, {
      trigger,
      explicitConfirm: Boolean(explicitConfirm),
    });
    if (reset) {
      broadcastRoomState(room);
    } else {
      emitActionRejection(socket, room, null, '진행 중인 대전을 임의로 초기화할 수 없습니다.');
    }
  });

  socket.on('disconnect', () => {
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
      // Pause timers gracefully if no sockets remain after 15s (keeps state intact for quick reconnects)
      roomManager.clearIdlePauseTimer(room);
      room.idlePauseTimer = setTimeout(() => {
        room.idlePauseTimer = null;
        if (getRoomSocketCount(room.id) === 0) {
          roomManager.clearTurnTimers(room);
        }
      }, 15000);
      return;
    }

    // Party & legacy local TV + Mobile room disconnect handling
    for (const [playerId, session] of room.sessions.entries()) {
      if (session.socketId === socket.id) {
        room.sessions.set(playerId, { ...session, socketId: null });

        if (room.kind === 'party') {
          if (room.game.status === 'lobby' && room.hostId !== playerId) {
            setTimeout(() => {
              const currentSession = room.sessions.get(playerId);
              if (currentSession && !currentSession.socketId && room.game.status === 'lobby') {
                room.game.removePlayer(playerId);
                room.sessions.delete(playerId);
                broadcastRoomState(room);
              }
            }, 45000);
          } else if (room.game.status === 'playing') {
            room.game.log(`${session.name} disconnected.`);
            broadcastRoomState(room);
          }
          break;
        }

        if (room.game.status === 'lobby') {
          setTimeout(() => {
            const currentSession = room.sessions.get(playerId);
            if (currentSession && !currentSession.socketId) {
              room.game.removePlayer(playerId);
              room.sessions.delete(playerId);
              broadcastRoomState(room);
            }
          }, 10000);
        } else {
          room.game.log(`${session.name} disconnected.`);
          broadcastRoomState(room);
        }
        break;
      }
    }
  });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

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
    app.get(/.*/, (req, res) => {
      res.sendFile(path.join(__dirname, '../dist/index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`=============================================`);
    console.log(`Splendor Server is running (${isProd ? 'production' : 'development'})!`);
    console.log(`TV View: http://localhost:${PORT}`);
    console.log(`Mobile View: http://${LOCAL_IP}:${PORT}`);
    console.log(`MCP Endpoint: http://localhost:${PORT}/mcp`);
    console.log(`=============================================`);
  });
}

startServer();
