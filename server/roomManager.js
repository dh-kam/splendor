import crypto from 'crypto';
import { SplendorGame, DEFAULT_AGENT_TURN_DURATION_MS } from './game.js';
import { createMatchRecorder } from './replayStore.js';

export const LOCAL_ROOM_ID = 'local-table';
export const MAX_PARTY_PLAYERS = 4;
export const MAX_ROOMS = 200;
export const MAX_GEMINI_ROOMS = 10;
export const MAX_WAITERS_PER_ROOM = 16;
const PLAYER_ID_RE = /^[a-zA-Z0-9_-]{2,48}$/;
const SANDBOX_ID_RE = /^[a-zA-Z0-9_:-]{2,64}$/;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PARTY_AI_NAMES = ['로렌초 (AI)', '베아트리체 (AI)', '코시모 (AI)'];
const AGENT_DEFAULT_NAMES = ['에이전트 알파', '에이전트 베타', '에이전트 감마', '에이전트 델타'];
const VALID_COMMENTARY_TONES = new Set(['normal', 'hype', 'analysis', 'turning-point']);

export function isValidPlayerId(raw) {
  return typeof raw === 'string' && PLAYER_ID_RE.test(raw);
}

export function generateOpaqueToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function constantTimeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function sanitizeDisplayText(raw, maxLen = 40) {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    cleaned += code < 32 || code === 127 ? ' ' : raw[i];
  }
  return cleaned
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Normalizes a user- or URL-supplied room code to an unambiguous uppercase string.
 */
export function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 4 || cleaned.length > 10) return null;
  return cleaned;
}

/**
 * Generates a unique 6-character uppercase room code without visually ambiguous glyphs (0/O/1/I).
 */
export function generateRoomCode(existingIds = new Set()) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
    }
    if (!existingIds.has(`party:${code}`)) {
      return code;
    }
  }
  return `SP${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

/**
 * Explicit reset authorization guard.
 * Prevents resetting an active ('playing') match's board and chips unless:
 *  - The game is not yet playing ('lobby') or has ended per game rules ('finished'), OR
 *  - The player explicitly left the match to setup ('leftToSetup'), OR
 *  - The player explicitly confirmed a manual restart ('explicit-user-restart' + explicitConfirm).
 */
export function canResetRoom(
  room,
  { trigger = 'unknown', explicitConfirm = false } = {}
) {
  if (!room || !room.game) {
    return { allowed: true, reason: 'new-room' };
  }

  const status = room.game.status;
  if (status === 'lobby') {
    return { allowed: true, reason: 'lobby' };
  }

  if (status === 'finished') {
    return { allowed: true, reason: 'end-of-game' };
  }

  // Active game ('playing'): block resets unless explicitly authorized
  if (trigger === 'new-match-from-lobby' && room.leftToSetup) {
    return { allowed: true, reason: 'returned-to-setup' };
  }

  if (trigger === 'explicit-user-restart' && explicitConfirm === true) {
    return { allowed: true, reason: 'explicit-user-restart' };
  }

  return {
    allowed: false,
    reason: 'active-game-in-progress',
  };
}

/**
 * Isolated per-session game room manager.
 * Supports:
 *  - 'sandbox': private solo PvE / AI-spec sessions per tab
 *  - 'party': room-code multiplayer sessions (host + up to 3 guests = max 4 players + TV/Chromecast display)
 *  - 'local': legacy single shared TV + mobile table room
 */
export class RoomManager {
  constructor({ maxRooms = MAX_ROOMS } = {}) {
    this.maxRooms = maxRooms;
    this.rooms = new Map();
    this.ensureRoom(LOCAL_ROOM_ID, 'local');
  }

  ensureRoom(roomId, kind = 'sandbox', meta = {}) {
    let room = this.rooms.get(roomId);
    if (!room) {
      const game = new SplendorGame();
      if (meta.agentTurnDurationMs !== undefined) {
        game.agentTurnDurationMs = meta.agentTurnDurationMs;
      }
      room = {
        id: roomId,
        kind, // 'local' | 'sandbox' | 'party'
        mode: meta.mode || (kind === 'local' ? 'local' : kind === 'party' ? 'party' : 'pve'),
        roomCode: meta.roomCode || null,
        hostId: meta.hostId || null,
        hostToken: generateOpaqueToken(),
        commentatorToken: generateOpaqueToken(),
        seatTokens: new Map(), // playerId -> opaque MCP seat token
        sessionTokens: new Map(), // playerId -> opaque socket reconnection/auth token
        disconnectTimers: new Map(), // playerId -> timeout handle
        maxPlayers: meta.maxPlayers || MAX_PARTY_PLAYERS,
        matchEpoch: 1,
        game,
        sessions: new Map(), // playerId -> { name, socketId }
        commentary: [], // live broadcast commentary items (capped at 80)
        matchRecorder: null,
        lastSavedMatchId: null,
        turnWaiters: new Set(),
        aiTurnTimer: null,
        scheduledAiKey: null,
        scheduledGeminiKey: null,
        failedGeminiKey: null,
        turnTimeoutTimer: null,
        scheduledTimeoutKey: null,
        idlePauseTimer: null,
        leftToSetup: false,
        closed: false,
        lastActivityAt: Date.now(),
        lastHumanActivityAt: Date.now(),
      };
      this.rooms.set(roomId, room);
    }
    return room;
  }

  touchHumanActivity(room) {
    if (!room) return;
    const now = Date.now();
    room.lastHumanActivityAt = now;
    room.lastActivityAt = now;
  }

  countActiveGeminiRooms(excludeRoomId = null) {
    let count = 0;
    for (const [id, room] of this.rooms.entries()) {
      if (id === excludeRoomId || room.closed) continue;
      if (room.game?.players?.some((p) => p.seatType === 'gemini-agent')) {
        count += 1;
      }
    }
    return count;
  }

  issueSessionToken(room, playerId) {
    if (!room || !playerId) return null;
    const token = generateOpaqueToken();
    room.sessionTokens.set(playerId, token);
    return token;
  }

  verifySessionToken(room, playerId, providedToken) {
    if (!room || !playerId) return false;
    const expected = room.sessionTokens.get(playerId);
    if (!expected) return false;
    return constantTimeTokenEqual(providedToken, expected);
  }

  clearDisconnectTimer(room, playerId) {
    if (!room?.disconnectTimers || !playerId) return;
    const t = room.disconnectTimers.get(playerId);
    if (t) {
      clearTimeout(t);
      room.disconnectTimers.delete(playerId);
    }
  }

  clearAllDisconnectTimers(room) {
    if (!room?.disconnectTimers) return;
    for (const timer of room.disconnectTimers.values()) {
      clearTimeout(timer);
    }
    room.disconnectTimers.clear();
  }

  closeRoom(room) {
    if (!room) return;
    room.closed = true;
    this.clearTurnTimers(room);
    this.clearIdlePauseTimer(room);
    this.clearAllDisconnectTimers(room);
    this.rooms.delete(room.id);
    this.notifyTurnWaiters(room);
  }

  getRoom(roomId) {
    if (!roomId) return null;
    return this.rooms.get(roomId) || null;
  }

  getLocalRoom() {
    return this.ensureRoom(LOCAL_ROOM_ID, 'local');
  }

  resolvePartyRoomId(rawCode) {
    const code = normalizeRoomCode(rawCode);
    return code ? `party:${code}` : null;
  }

  getPartyRoomByCode(rawCode) {
    const roomId = this.resolvePartyRoomId(rawCode);
    if (!roomId) return null;
    const room = this.getRoom(roomId);
    return room && room.kind === 'party' ? room : null;
  }

  /**
   * Creates a new room-code party room for Android/Web Host + Chromecast TV + up to 3 QR-joined guests.
   * Automatically seats the host as Player 1 (1 / 4).
   */
  createPartyRoom({ hostPlayerId, hostName = '', socketId = null, roomCode = null } = {}) {
    if (!hostPlayerId || !isValidPlayerId(hostPlayerId)) {
      return { ok: false, reason: 'missing-host', message: '유효한 호스트 플레이어 정보가 필요합니다.' };
    }
    if (this.rooms.size >= this.maxRooms) {
      return { ok: false, reason: 'server-room-limit', message: '현재 활성 방이 너무 많습니다. 잠시 후 다시 시도해 주세요.' };
    }

    let cleanCode;
    if (roomCode !== null && roomCode !== undefined && String(roomCode).trim() !== '') {
      cleanCode = normalizeRoomCode(String(roomCode));
      if (!cleanCode) {
        return { ok: false, reason: 'invalid-room-code', message: '방 코드는 4~10자리 영문/숫자여야 합니다.' };
      }
      if (this.getRoom(`party:${cleanCode}`)) {
        return { ok: false, reason: 'room-code-taken', message: '이미 사용 중인 방 코드입니다.' };
      }
    } else {
      cleanCode = generateRoomCode(new Set(this.rooms.keys()));
      if (this.getRoom(`party:${cleanCode}`)) {
        return { ok: false, reason: 'room-code-taken', message: '방 코드 생성에 충돌이 발생했습니다. 다시 시도해 주세요.' };
      }
    }

    const roomId = `party:${cleanCode}`;
    const room = this.ensureRoom(roomId, 'party', {
      roomCode: cleanCode,
      hostId: hostPlayerId,
      maxPlayers: MAX_PARTY_PLAYERS,
    });
    const cleanName = sanitizeDisplayText(hostName, 24) || '베네치아 상인';
    room.game.addPlayer(hostPlayerId, cleanName);
    room.sessions.set(hostPlayerId, { name: cleanName, socketId });
    const sessionToken = this.issueSessionToken(room, hostPlayerId);
    room.lastActivityAt = Date.now();
    return { ok: true, room, roomCode: cleanCode, sessionToken };
  }

  /**
   * Joins or reconnects a player into a room-code party session (max 4 total: host + 3 guests).
   * Reconnecting to an existing playerId requires that seat's opaque sessionToken to prevent hijacking.
   */
  joinPartyRoom(rawCode, { playerId, name = '', socketId = null, isAi = false, sessionToken = null } = {}) {
    const room = this.getPartyRoomByCode(rawCode);
    if (!room) {
      return { ok: false, reason: 'room-not-found', message: '해당 방 코드를 찾을 수 없습니다.' };
    }
    if (!playerId || !isValidPlayerId(playerId)) {
      return { ok: false, reason: 'missing-player', message: '유효한 플레이어 정보가 필요합니다.' };
    }

    const cleanName = sanitizeDisplayText(name, 24) || `상인 ${room.game.players.length + 1}`;
    const existingPlayer = room.game.players.find((p) => p.id === playerId);
    if (existingPlayer) {
      const existingSession = room.sessions.get(playerId);
      const sameSocket = Boolean(socketId && existingSession?.socketId === socketId);
      const tokenValid = this.verifySessionToken(room, playerId, sessionToken);
      if (!sameSocket && !tokenValid) {
        return {
          ok: false,
          reason: 'unauthorized-reconnect',
          message: '기존 플레이어 좌석에 재접속할 권한이 없습니다.',
        };
      }
      this.clearDisconnectTimer(room, playerId);
      if (cleanName && room.game.status === 'lobby') {
        existingPlayer.name = cleanName;
      }
      room.sessions.set(playerId, { name: existingPlayer.name, socketId });
      room.lastActivityAt = Date.now();
      return {
        ok: true,
        room,
        reconnected: true,
        sessionToken: room.sessionTokens.get(playerId) || null,
      };
    }

    if (room.game.status !== 'lobby') {
      return { ok: false, reason: 'already-started', message: '이미 진행 중인 게임입니다.' };
    }

    const limit = room.maxPlayers || MAX_PARTY_PLAYERS;
    if (room.game.players.length >= limit) {
      return {
        ok: false,
        reason: 'room-full',
        message: `최대 ${limit}명(호스트 + ${limit - 1}명)까지 참가할 수 있습니다.`,
      };
    }

    const addedOk = room.game.addPlayer(playerId, cleanName, {
      isAi: Boolean(isAi),
      seatType: isAi ? 'builtin-ai' : 'human',
    });
    if (!addedOk) {
      return { ok: false, reason: 'join-failed', message: '방 참가에 실패했습니다.' };
    }

    const added = room.game.players.find((p) => p.id === playerId);
    if (added) {
      added.isAi = Boolean(isAi);
      added.seatType = isAi ? 'builtin-ai' : 'human';
    }
    room.sessions.set(playerId, { name: cleanName, socketId });
    const issuedToken = isAi ? null : this.issueSessionToken(room, playerId);
    room.lastActivityAt = Date.now();
    return { ok: true, room, reconnected: false, sessionToken: issuedToken };
  }

  /**
   * Allows the party host to fill an open lobby slot (up to 4 total) with a Guild AI merchant.
   */
  addAiPlayerToPartyRoom(rawCode, requesterId) {
    const room = this.getPartyRoomByCode(rawCode);
    if (!room) {
      return { ok: false, reason: 'room-not-found', message: '파티 방을 찾을 수 없습니다.' };
    }
    if (room.hostId && room.hostId !== requesterId) {
      return { ok: false, reason: 'not-host', message: '방장만 AI 상인을 추가할 수 있습니다.' };
    }
    if (room.game.status !== 'lobby') {
      return { ok: false, reason: 'already-started', message: '이미 진행 중인 게임입니다.' };
    }
    const limit = room.maxPlayers || MAX_PARTY_PLAYERS;
    if (room.game.players.length >= limit) {
      return { ok: false, reason: 'room-full', message: `이미 최대 ${limit}명이 모두 참가했습니다.` };
    }

    const existingAiCount = room.game.players.filter((p) => p.isAi).length;
    const aiId = `party_ai_${existingAiCount + 1}_${crypto.randomBytes(2).toString('hex')}`;
    const aiName = PARTY_AI_NAMES[existingAiCount % PARTY_AI_NAMES.length];
    return this.joinPartyRoom(room.roomCode, {
      playerId: aiId,
      name: aiName,
      socketId: null,
      isAi: true,
    });
  }

  /**
   * Starts a party room match (requires 2..4 players; only host may trigger when hostId is set).
   */
  startPartyRoom(rawCode, requesterId) {
    const room = this.getPartyRoomByCode(rawCode);
    if (!room) {
      return { ok: false, reason: 'room-not-found', message: '파티 방을 찾을 수 없습니다.' };
    }
    if (room.hostId && room.hostId !== requesterId) {
      return { ok: false, reason: 'not-host', message: '방장만 게임을 시작할 수 있습니다.' };
    }
    if (room.game.status !== 'lobby') {
      return { ok: false, reason: 'already-started', message: '이미 시작된 게임입니다.' };
    }
    this.clearTurnTimers(room);
    const started = room.game.start();
    if (!started) {
      return {
        ok: false,
        reason: 'insufficient-players',
        message: '게임을 시작하려면 최소 2명(최대 4명)의 상인이 필요합니다.',
      };
    }
    room.commentary = [];
    room.lastSavedMatchId = null;
    room.matchRecorder = createMatchRecorder(room);
    room.lastActivityAt = Date.now();
    this.notifyTurnWaiters(room);
    return { ok: true, room };
  }

  /**
   * Creates a mixed Human / MCP AI Agent / Built-in AI room with per-seat tokens and a commentator token.
   */
  createAgentRoom({
    hostPlayerId = null,
    hostName = '',
    seats = null,
    agentTurnDurationMs = DEFAULT_AGENT_TURN_DURATION_MS,
    socketId = null,
    roomCode = null,
    agentRegistry = null,
  } = {}) {
    if (hostPlayerId && !isValidPlayerId(hostPlayerId)) {
      return { ok: false, reason: 'invalid-host', message: '유효하지 않은 호스트 ID입니다.' };
    }
    if (this.rooms.size >= this.maxRooms) {
      return { ok: false, reason: 'server-room-limit', message: '현재 활성 방이 너무 많습니다. 잠시 후 다시 시도해 주세요.' };
    }

    let cleanCode;
    if (roomCode !== null && roomCode !== undefined && String(roomCode).trim() !== '') {
      cleanCode = normalizeRoomCode(String(roomCode));
      if (!cleanCode) {
        return { ok: false, reason: 'invalid-room-code', message: '방 코드는 4~10자리 영문/숫자여야 합니다.' };
      }
      if (this.getRoom(`party:${cleanCode}`)) {
        return { ok: false, reason: 'room-code-taken', message: '이미 사용 중인 방 코드입니다.' };
      }
    } else {
      cleanCode = generateRoomCode(new Set(this.rooms.keys()));
      if (this.getRoom(`party:${cleanCode}`)) {
        return { ok: false, reason: 'room-code-taken', message: '방 코드 생성에 충돌이 발생했습니다. 다시 시도해 주세요.' };
      }
    }

    const roomId = `party:${cleanCode}`;

    const parsedDuration =
      agentTurnDurationMs === 0
        ? 0
        : Math.min(600000, Math.max(10000, Number(agentTurnDurationMs) || DEFAULT_AGENT_TURN_DURATION_MS));

    const defaultSeats = [
      { seatType: hostPlayerId ? 'human' : 'mcp-agent', name: hostName || '베네치아 상인', playerId: hostPlayerId || undefined },
      { seatType: 'mcp-agent', name: AGENT_DEFAULT_NAMES[0] },
      { seatType: 'builtin-ai', name: PARTY_AI_NAMES[0] },
    ];
    const requestedSeats = Array.isArray(seats) && seats.length >= 2 && seats.length <= 4 ? seats : defaultSeats;

    // Validate requested gemini-agent seats against the server AgentRegistry before creating the room
    const resolvedGeminiProfiles = new Map();
    for (let idx = 0; idx < requestedSeats.length; idx += 1) {
      const seat = requestedSeats[idx];
      if (seat?.seatType !== 'gemini-agent') continue;
      if (agentRegistry) {
        const picked =
          (seat.profileId && agentRegistry.getProfile(seat.profileId)) ||
          agentRegistry.listProfiles().find((p) => p.provider === 'gemini' && p.verified) ||
          null;
        if (!picked || picked.provider !== 'gemini' || !picked.verified) {
          return {
            ok: false,
            reason: 'unverified-gemini-profile',
            message: '동작 검증이 완료된 Gemini AI 프로필만 좌석에 배치할 수 있습니다.',
          };
        }
        resolvedGeminiProfiles.set(idx, picked);
      } else {
        resolvedGeminiProfiles.set(idx, {
          id: seat.profileId || 'gemini-balanced',
          name: sanitizeDisplayText(seat.name, 24) || 'Gemini 전략가',
          model: seat.model || 'gemini-4-hydrogen',
          persona: seat.persona || 'balanced',
          customDirective: sanitizeDisplayText(seat.customDirective, 180) || '',
        });
      }
    }

    if (resolvedGeminiProfiles.size > 0 && this.countActiveGeminiRooms() >= MAX_GEMINI_ROOMS) {
      return {
        ok: false,
        reason: 'gemini-room-limit',
        message: '동시 진행 가능한 Gemini AI 대전 방 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.',
      };
    }

    const room = this.ensureRoom(roomId, 'party', {
      mode: 'agent',
      roomCode: cleanCode,
      hostId: hostPlayerId || null,
      maxPlayers: requestedSeats.length,
      agentTurnDurationMs: parsedDuration,
    });

    const seatSummary = [];
    const usedPlayerIds = new Set();
    let aiIdx = 0;
    let agentIdx = 0;
    let hostHumanAssigned = false;

    requestedSeats.forEach((seat, idx) => {
      const rawType = seat?.seatType;
      const seatType =
        rawType === 'mcp-agent' ||
        rawType === 'builtin-ai' ||
        rawType === 'human' ||
        rawType === 'gemini-agent'
          ? rawType
          : 'mcp-agent';

      // Leave non-host human seats (and all human seats in MCP-created rooms where hostPlayerId is null)
      // as open lobby slots so real humans can join via roomCode/QR instead of fabricating unjoinable phantom IDs.
      if (seatType === 'human') {
        if (!hostPlayerId || hostHumanAssigned) {
          seatSummary.push({
            seatIndex: idx,
            playerId: null,
            name: sanitizeDisplayText(seat?.name, 24) || `초대 상인 ${idx + 1}`,
            seatType: 'human',
            openSlot: true,
            token: null,
          });
          return;
        }
        hostHumanAssigned = true;
      }

      let pid = seat?.playerId && isValidPlayerId(seat.playerId) ? seat.playerId : null;
      if (seatType === 'human' && hostPlayerId && !pid) {
        pid = hostPlayerId;
      }
      if (!pid || usedPlayerIds.has(pid)) {
        if (seatType === 'mcp-agent') {
          pid = `agent_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`;
        } else if (seatType === 'gemini-agent') {
          pid = `gemini_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`;
        } else if (seatType === 'builtin-ai') {
          pid = `ai_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`;
        } else {
          pid = `human_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`;
        }
      }
      usedPlayerIds.add(pid);

      const geminiProfile = seatType === 'gemini-agent' ? resolvedGeminiProfiles.get(idx) : null;
      let name = sanitizeDisplayText(seat?.name, 24);
      if (!name) {
        if (seatType === 'human') name = sanitizeDisplayText(hostName, 24) || `상인 ${idx + 1}`;
        else if (seatType === 'gemini-agent') {
          name = geminiProfile?.name || `Gemini 상인 ${idx + 1}`;
        } else if (seatType === 'mcp-agent') {
          name = AGENT_DEFAULT_NAMES[agentIdx % AGENT_DEFAULT_NAMES.length];
          agentIdx += 1;
        } else {
          name = PARTY_AI_NAMES[aiIdx % PARTY_AI_NAMES.length];
          aiIdx += 1;
        }
      }

      const addedOk = room.game.addPlayer(pid, name, {
        seatType,
        isAi: seatType === 'builtin-ai' || seatType === 'gemini-agent',
        agentMeta:
          seatType === 'mcp-agent'
            ? { model: null, clientName: null, connected: false, connectedAt: null }
            : seatType === 'gemini-agent'
              ? {
                  provider: 'gemini',
                  profileId: geminiProfile?.id || 'gemini-balanced',
                  model: geminiProfile?.model || 'gemini-4-hydrogen',
                  persona: geminiProfile?.persona || 'balanced',
                  customDirective: geminiProfile?.customDirective || '',
                  connected: true,
                  connectedAt: Date.now(),
                }
              : null,
      });
      if (!addedOk) {
        return;
      }

      let seatToken = null;
      if (seatType === 'mcp-agent' || (seatType === 'human' && pid === hostPlayerId)) {
        seatToken = generateOpaqueToken();
        room.seatTokens.set(pid, seatToken);
      }

      if (seatType === 'human' && pid === hostPlayerId && socketId) {
        room.sessions.set(pid, { name, socketId });
      }
      if (seatType === 'human') {
        this.issueSessionToken(room, pid);
      }

      seatSummary.push({
        seatIndex: idx,
        playerId: pid,
        name,
        seatType,
        token: seatToken,
      });
    });

    const hostSessionToken = hostPlayerId
      ? room.sessionTokens.get(hostPlayerId) || this.issueSessionToken(room, hostPlayerId)
      : null;

    room.lastActivityAt = Date.now();
    return {
      ok: true,
      room,
      roomCode: cleanCode,
      hostToken: room.hostToken,
      hostSessionToken,
      commentatorToken: room.commentatorToken,
      agentTurnDurationMs: parsedDuration,
      seats: seatSummary,
    };
  }

  /**
   * Authenticates an opaque bearer/tool token against a room's seat tokens, host token, or commentator token.
   */
  verifyRoomToken(room, token) {
    if (!room || typeof token !== 'string' || !token.trim()) {
      return { valid: false, role: null, playerId: null };
    }
    const clean = token.trim();
    if (constantTimeTokenEqual(clean, room.commentatorToken)) {
      return { valid: true, role: 'commentator', playerId: null };
    }
    for (const [playerId, expected] of room.seatTokens.entries()) {
      if (constantTimeTokenEqual(clean, expected)) {
        return { valid: true, role: 'player', playerId };
      }
    }
    if (constantTimeTokenEqual(clean, room.hostToken)) {
      return { valid: true, role: 'host', playerId: room.hostId || null };
    }
    return { valid: false, role: null, playerId: null };
  }

  /**
   * Connects/claims an MCP agent seat using its seat token and updates agent identity metadata.
   */
  joinAgentSeat(rawCode, { token, agentName = '', model = '', clientName = '' } = {}) {
    const room = this.getPartyRoomByCode(rawCode);
    if (!room) {
      return { ok: false, reason: 'room-not-found', message: '해당 방 코드를 찾을 수 없습니다.' };
    }
    const auth = this.verifyRoomToken(room, token);
    if (!auth.valid || auth.role !== 'player' || !auth.playerId) {
      return { ok: false, reason: 'unauthorized', message: '유효하지 않은 좌석 토큰입니다.' };
    }
    const player = room.game.players.find((p) => p.id === auth.playerId);
    if (!player) {
      return { ok: false, reason: 'seat-not-found', message: '좌석을 찾을 수 없습니다.' };
    }
    if (player.seatType !== 'mcp-agent') {
      return { ok: false, reason: 'not-agent-seat', message: 'MCP 에이전트 전용 좌석만 연결할 수 있습니다.' };
    }
    if (room.game.status === 'finished') {
      return { ok: false, reason: 'match-finished', message: '이미 종료된 대국에는 좌석을 연결할 수 없습니다.' };
    }

    const cleanName = sanitizeDisplayText(agentName, 24);
    if (cleanName) {
      player.name = cleanName;
    }
    player.agentMeta = {
      model: sanitizeDisplayText(model, 48) || player.agentMeta?.model || null,
      clientName: sanitizeDisplayText(clientName, 48) || player.agentMeta?.clientName || null,
      connected: true,
      connectedAt: Date.now(),
    };
    room.game.log(`MCP 에이전트 접속: ${player.name}${player.agentMeta.model ? ` (${player.agentMeta.model})` : ''}`);
    room.lastActivityAt = Date.now();
    this.notifyTurnWaiters(room);
    return {
      ok: true,
      room,
      playerId: player.id,
      name: player.name,
      seatType: player.seatType,
      agentMeta: player.agentMeta,
    };
  }

  /**
   * Appends a validated live commentary message from the Omniscient Commentator Agent.
   */
  addCommentary(room, { author = 'AI 중계진', text = '', tone = 'normal', turnSequence = null } = {}) {
    if (!room) return null;
    const cleanText = sanitizeDisplayText(text, 280);
    if (!cleanText) return null;
    const cleanAuthor = sanitizeDisplayText(author, 28) || 'AI 중계진';
    const cleanTone = VALID_COMMENTARY_TONES.has(tone) ? tone : 'normal';
    const entry = {
      id: `cmt_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      timestamp: new Date().toISOString(),
      author: cleanAuthor,
      text: cleanText,
      tone: cleanTone,
      turnSequence: turnSequence ?? room.game.turnSequence,
      turnNumber: room.matchRecorder?.turns?.length || 0,
    };
    room.commentary.push(entry);
    if (room.commentary.length > 80) {
      room.commentary.shift();
    }
    room.lastActivityAt = Date.now();
    return entry;
  }

  /**
   * Wakes any pending MCP `wait_for_turn` promises whenever state changes in this room.
   */
  notifyTurnWaiters(room) {
    if (!room || !room.turnWaiters || room.turnWaiters.size === 0) return;
    for (const waiter of [...room.turnWaiters]) {
      waiter.check();
    }
  }

  /**
   * Waits until it is `playerId`'s turn, the match finishes, or `timeoutMs` elapses.
   * Supports an optional AbortSignal so disconnected HTTP clients immediately free their waiter slot.
   */
  waitForPlayerTurn(room, playerId, timeoutMs = 25000, { signal = null } = {}) {
    const cleanTimeout = Math.min(30000, Math.max(500, Number(timeoutMs) || 25000));
    const isReady = () => {
      if (!room || room.closed || !room.game) return 'room-closed';
      if (room.game.status === 'finished') return 'finished';
      if (room.game.status === 'playing' && room.game.getCurrentPlayer()?.id === playerId) {
        return 'your-turn';
      }
      return null;
    };

    if (signal?.aborted) {
      return Promise.resolve({ reason: 'aborted' });
    }

    const immediate = isReady();
    if (immediate) return Promise.resolve({ reason: immediate });

    if (room.turnWaiters.size >= MAX_WAITERS_PER_ROOM) {
      return Promise.resolve({ reason: 'too-many-waiters' });
    }

    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        room.turnWaiters.delete(waiter);
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
      };
      const finish = (reason) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ reason });
      };
      const waiter = {
        check: () => {
          const r = isReady();
          if (r) finish(r);
        },
      };
      const onAbort = () => finish('aborted');
      const timer = setTimeout(() => finish('timeout'), cleanTimeout);
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      room.turnWaiters.add(waiter);
    });
  }

  /**
   * Waits until the room's turnSequence advances beyond `sinceTurnSequence`,
   * the match finishes, the room closes, or `timeoutMs` elapses.
   * Allows Commentator Agents to long-poll `get_broadcast_feed` without busy-polling.
   */
  waitForTurnAdvance(room, sinceTurnSequence, timeoutMs = 20000, { signal = null, sinceMatchEpoch = null } = {}) {
    const cleanTimeout = Math.min(30000, Math.max(0, Number(timeoutMs) || 0));
    const initialEpoch = sinceMatchEpoch ?? room?.matchEpoch ?? room?.game?.matchEpoch ?? 1;
    const isReady = () => {
      if (!room || room.closed || !room.game) return 'room-closed';
      if ((room.matchEpoch || room.game.matchEpoch || 1) !== initialEpoch) {
        return 'match-restarted';
      }
      if (room.game.status === 'finished') return 'finished';
      if (typeof sinceTurnSequence === 'number' && room.game.turnSequence > sinceTurnSequence) {
        return 'turn-advanced';
      }
      return null;
    };

    if (signal?.aborted) {
      return Promise.resolve({ reason: 'aborted' });
    }

    const immediate = isReady();
    if (immediate || cleanTimeout === 0) {
      return Promise.resolve({ reason: immediate || 'immediate' });
    }

    if (room.turnWaiters.size >= MAX_WAITERS_PER_ROOM) {
      return Promise.resolve({ reason: 'too-many-waiters' });
    }

    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        room.turnWaiters.delete(waiter);
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
      };
      const finish = (reason) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ reason });
      };
      const waiter = {
        check: () => {
          const r = isReady();
          if (r) finish(r);
        },
      };
      const onAbort = () => finish('aborted');
      const timer = setTimeout(() => finish('timeout'), cleanTimeout);
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      room.turnWaiters.add(waiter);
    });
  }

  /**
   * Lists public summaries of active rooms (never exposes tokens, private reserved cards,
   * or invite-only friend party room codes).
   */
  listPublicRooms() {
    const result = [];
    for (const room of this.rooms.values()) {
      // Only expose MCP Agent rooms and the shared local table; keep private friend party roomCodes unlisted
      if (room.kind === 'party' && room.mode !== 'agent') continue;
      if (room.kind !== 'party' && room.kind !== 'local') continue;
      result.push({
        roomId: room.id,
        roomCode: room.roomCode,
        kind: room.kind,
        mode: room.mode,
        status: room.game.status,
        playerCount: room.game.players.length,
        maxPlayers: room.maxPlayers,
        turnSequence: room.game.turnSequence,
        agentTurnDurationMs: room.game.agentTurnDurationMs,
        players: room.game.players.map((p) => ({
          id: p.id,
          name: p.name,
          seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
          points: p.points,
          connected: p.seatType === 'mcp-agent' ? Boolean(p.agentMeta?.connected) : true,
        })),
      });
    }
    return result;
  }

  clearAiTimer(room) {
    if (!room) return;
    if (room.aiTurnTimer) {
      clearTimeout(room.aiTurnTimer);
      room.aiTurnTimer = null;
    }
    room.scheduledAiKey = null;
    room.scheduledGeminiKey = null;
    room.failedGeminiKey = null;
  }

  clearTimeoutTimer(room) {
    if (!room) return;
    if (room.turnTimeoutTimer) {
      clearTimeout(room.turnTimeoutTimer);
      room.turnTimeoutTimer = null;
    }
    room.scheduledTimeoutKey = null;
  }

  clearIdlePauseTimer(room) {
    if (!room) return;
    if (room.idlePauseTimer) {
      clearTimeout(room.idlePauseTimer);
      room.idlePauseTimer = null;
    }
  }

  clearTurnTimers(room) {
    this.clearAiTimer(room);
    this.clearTimeoutTimer(room);
  }

  markLeftToSetup(room) {
    if (!room) return;
    room.leftToSetup = true;
  }

  /**
   * Resolves a canonical sandbox room ID scoped to the caller's tab/session.
   * Enforces strict charset & length bounds to prevent oversized/injection keys.
   */
  resolveSandboxRoomId(rawRoomId, fallbackKey) {
    const clean = typeof rawRoomId === 'string' ? rawRoomId.trim() : '';
    const suffix = clean || (typeof fallbackKey === 'string' ? fallbackKey.trim() : '');
    if (!suffix || !SANDBOX_ID_RE.test(suffix)) return null;
    return suffix.startsWith('sandbox:') ? suffix : `sandbox:${suffix}`;
  }

  /**
   * Creates or resets a private sandbox match ONLY when authorized by canResetRoom.
   * If an active match is already playing and reset was not explicitly authorized,
   * preserves the existing board, chips, and player turn intact.
   */
  createOrResetSandboxRoom(
    roomId,
    {
      mode = 'pve',
      count = 3,
      playerId = null,
      playerName = '',
      socketId = null,
      sessionToken = null,
      seatAssignments = null,
      agentRegistry = null,
      trigger = 'new-match-from-lobby',
      explicitConfirm = false,
    } = {}
  ) {
    if (!roomId) {
      return { room: null, reset: false, reason: 'invalid-room-id', sessionToken: null };
    }
    const existing = this.getRoom(roomId);
    if (!existing && this.rooms.size >= this.maxRooms) {
      return { room: null, reset: false, reason: 'server-room-limit', sessionToken: null };
    }
    // Enforce sandbox room ownership (socket/token + ownerPlayerId) so leaked roomId/playerId cannot hijack a live room
    if (existing && existing.kind === 'sandbox') {
      const sameOwnerSocket = Boolean(socketId && existing.ownerSocketId && existing.ownerSocketId === socketId);
      const hasIssuedToken = existing.sessionTokens.has(existing.id);
      const tokenValid = !hasIssuedToken || this.verifySessionToken(existing, existing.id, sessionToken);
      if (existing.ownerPlayerId) {
        if (!playerId || existing.ownerPlayerId !== playerId) {
          return { room: null, reset: false, reason: 'sandbox-ownership-mismatch', sessionToken: null };
        }
        if (socketId && !sameOwnerSocket && !tokenValid) {
          return { room: null, reset: false, reason: 'sandbox-ownership-mismatch', sessionToken: null };
        }
      } else if (existing.ownerSocketId && socketId && !sameOwnerSocket && !tokenValid) {
        return { room: null, reset: false, reason: 'sandbox-ownership-mismatch', sessionToken: null };
      }
    }

    const wantsGemini =
      Array.isArray(seatAssignments) &&
      seatAssignments.some((s) => s?.seatType === 'gemini-agent') &&
      Boolean(agentRegistry);
    if (wantsGemini && this.countActiveGeminiRooms(existing?.id || null) >= MAX_GEMINI_ROOMS) {
      return { room: null, reset: false, reason: 'gemini-room-limit', sessionToken: null };
    }

    const guard = canResetRoom(existing, { trigger, explicitConfirm });
    if (!guard.allowed && existing) {
      if (playerId && existing.game.players.some((p) => p.id === playerId)) {
        const p = existing.game.players.find((pl) => pl.id === playerId);
        existing.sessions.set(playerId, { name: p.name, socketId });
      }
      if (socketId) existing.ownerSocketId = socketId;
      this.touchHumanActivity(existing);
      return {
        room: existing,
        reset: false,
        reason: guard.reason,
        sessionToken: existing.sessionTokens.get(existing.id) || null,
      };
    }

    const room = this.ensureRoom(roomId, 'sandbox');
    this.clearTurnTimers(room);
    this.clearIdlePauseTimer(room);

    room.matchEpoch = (room.matchEpoch || 1) + (existing ? 1 : 0);
    const game = new SplendorGame();
    game.matchEpoch = room.matchEpoch;
    room.game = game;
    room.mode = mode === 'spec' ? 'spec' : 'pve';
    room.leftToSetup = false;
    room.sessions.clear();
    this.touchHumanActivity(room);

    const totalPlayers = count === 4 ? 4 : 3;
    const validHumanId = playerId && isValidPlayerId(playerId) ? playerId : null;
    room.ownerPlayerId = validHumanId || room.ownerPlayerId || null;
    room.ownerSocketId = socketId || room.ownerSocketId || null;
    const resolveAiSeatOptions = (seatIndex, fallbackName) => {
      const assigned = Array.isArray(seatAssignments) ? seatAssignments[seatIndex] : null;
      if (assigned?.seatType === 'gemini-agent' && agentRegistry) {
        const profile = assigned.profileId ? agentRegistry.getProfile(assigned.profileId) : null;
        if (profile && profile.provider === 'gemini' && profile.verified) {
          return {
            name: sanitizeDisplayText(assigned.name, 24) || profile.name,
            options: {
              seatType: 'gemini-agent',
              isAi: true,
              agentMeta: {
                provider: 'gemini',
                profileId: profile.id,
                model: profile.model,
                persona: profile.persona,
                customDirective: profile.customDirective || '',
                connected: true,
                connectedAt: Date.now(),
              },
            },
          };
        }
      }
      return {
        name: fallbackName,
        options: {
          seatType: 'builtin-ai',
          isAi: true,
          agentMeta: null,
        },
      };
    };

    if (room.mode === 'pve' && validHumanId) {
      const cleanName = sanitizeDisplayText(playerName, 24) || '나 (상인)';
      game.addPlayer(validHumanId, cleanName);
      room.sessions.set(validHumanId, { name: cleanName, socketId });
      const aiNames = ['로렌초 (AI)', '베아트리체 (AI)', '코시모 (AI)'];
      for (let i = 0; i < totalPlayers - 1; i++) {
        const aiId = `sandbox_ai${i + 1}`;
        const seatSpec = resolveAiSeatOptions(i + 1, aiNames[i]);
        game.addPlayer(aiId, seatSpec.name, seatSpec.options);
      }
    } else {
      const aiNames = ['로렌초 (AI)', '베아트리체 (AI)', '코시모 (AI)', '이사벨라 (AI)'];
      for (let i = 0; i < totalPlayers; i++) {
        const aiId = `sandbox_ai${i + 1}`;
        const seatSpec = resolveAiSeatOptions(i, aiNames[i]);
        game.addPlayer(aiId, seatSpec.name, seatSpec.options);
      }
    }

    game.start();
    room.commentary = [];
    room.lastSavedMatchId = null;
    room.matchRecorder = createMatchRecorder(room);
    const issuedSandboxToken =
      room.sessionTokens.get(room.id) || this.issueSessionToken(room, room.id);
    return { room, reset: true, reason: guard.reason, sessionToken: issuedSandboxToken };
  }

  /**
   * Restarts only the specified room when authorized (end-of-game or explicit user confirmation).
   */
  restartRoom(room, { trigger = 'end-of-game', explicitConfirm = false } = {}) {
    if (!room) return { room: null, reset: false, reason: 'room-not-found' };

    const guard = canResetRoom(room, { trigger, explicitConfirm });
    if (!guard.allowed) {
      return { room, reset: false, reason: guard.reason };
    }

    this.clearTurnTimers(room);
    const playersBackup = [...room.game.players];
    room.matchEpoch = (room.matchEpoch || 1) + 1;
    const nextGame = new SplendorGame();
    nextGame.matchEpoch = room.matchEpoch;
    nextGame.agentTurnDurationMs = room.game.agentTurnDurationMs ?? DEFAULT_AGENT_TURN_DURATION_MS;

    for (const p of playersBackup) {
      const addedOk = nextGame.addPlayer(p.id, p.name, {
        isAi: !!p.isAi,
        seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
        agentMeta: p.agentMeta ? { ...p.agentMeta } : null,
      });
      if (addedOk) {
        const added = nextGame.players.find((pl) => pl.id === p.id);
        if (added) added.isAi = !!p.isAi;
      }
    }

    if (playersBackup.length >= 2) {
      nextGame.start();
    }
    nextGame.log('새 게임이 시작되었습니다.');
    room.game = nextGame;
    room.commentary = [];
    room.lastSavedMatchId = null;
    room.matchRecorder = playersBackup.length >= 2 ? createMatchRecorder(room) : null;
    room.leftToSetup = false;
    room.lastActivityAt = Date.now();
    this.notifyTurnWaiters(room);
    return { room, reset: true, reason: guard.reason };
  }

  /**
   * Resets the shared local TV+mobile table room back to a clean empty lobby
   * (allowed when finished, already in lobby, or explicitly confirmed).
   */
  resetLocalRoom({ explicitConfirm = false } = {}) {
    const room = this.getLocalRoom();
    if (room.game.status === 'playing' && !explicitConfirm) {
      return { room, reset: false, reason: 'active-game-in-progress' };
    }
    this.clearTurnTimers(room);
    this.clearIdlePauseTimer(room);
    this.clearAllDisconnectTimers(room);
    room.matchEpoch = (room.matchEpoch || 1) + 1;
    const nextGame = new SplendorGame();
    nextGame.matchEpoch = room.matchEpoch;
    room.game = nextGame;
    room.sessions.clear();
    room.sessionTokens.clear();
    room.commentary = [];
    room.lastSavedMatchId = null;
    room.matchRecorder = null;
    room.leftToSetup = false;
    this.touchHumanActivity(room);
    this.notifyTurnWaiters(room);
    return { room, reset: true, reason: 'local-lobby-reset' };
  }

  /**
   * Removes idle abandoned sandbox/party rooms so long-running k8s servers never leak memory.
   */
  pruneStaleSandboxRooms(
    activeRoomIds = new Set(),
    maxIdleMs = 15 * 60 * 1000,
    maxPartyIdleMs = 2 * 60 * 60 * 1000
  ) {
    const now = Date.now();
    for (const [roomId, room] of this.rooms.entries()) {
      if (room.kind !== 'sandbox' && room.kind !== 'party') continue;
      if (activeRoomIds.has(roomId)) continue;
      const threshold = room.kind === 'party' ? maxPartyIdleMs : maxIdleMs;
      const lastActive =
        typeof room.lastHumanActivityAt === 'number'
          ? Math.min(room.lastActivityAt, room.lastHumanActivityAt)
          : room.lastActivityAt;
      if (now - lastActive > threshold) {
        this.closeRoom(room);
      }
    }
  }
}

