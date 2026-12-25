// Embedded Splendor MCP Server (Streamable HTTP at /mcp)
// Exposes Splendor rules/strategy/commentary/replay skills as MCP Resources,
// live gameplay & omniscient broadcast tools with per-seat/commentator token auth,
// and persistent local JSON replay archives + strategic analysis.

import express from 'express';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import {
  RULES_AND_STRATEGY_SKILL,
  COMMENTATOR_SKILL,
  REPLAY_REVIEW_SKILL,
} from './skillsContent.js';
import {
  computeLegalActions,
  buildRoleScopedState,
  buildBroadcastHighlights,
} from './legalActions.js';
import { analyzeMatchReplay, isValidMatchId, sanitizeReplayForPublic, sanitizeReplaySummary } from './replayStore.js';
import { normalizeRoomCode, constantTimeTokenEqual } from './roomManager.js';

const requestContextStorage = new AsyncLocalStorage();
const GEM_COLOR_ENUM = z.enum(['white', 'blue', 'green', 'red', 'black']);
const SESSION_TTL_MS = 30 * 60 * 1000;
const IDLE_EVICT_MS = 60 * 1000;
export const MAX_MCP_SESSIONS = 100;
export const MAX_MCP_SESSIONS_PER_IP = 16;
export const DEFAULT_MCP_RATE_LIMIT_PER_MIN = 240;

function getRequestAbortSignal() {
  return requestContextStorage.getStore()?.abortSignal || null;
}

function mergeAbortSignals(...signals) {
  const active = signals.filter(Boolean);
  if (active.length === 0) return { signal: null, cleanup: () => {} };
  if (active.length === 1) return { signal: active[0], cleanup: () => {} };
  const controller = new AbortController();
  const listeners = [];
  const abortNow = (reason) => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  for (const s of active) {
    if (s.aborted) {
      abortNow(s.reason);
      break;
    }
    const handler = () => abortNow(s.reason);
    s.addEventListener('abort', handler, { once: true });
    listeners.push([s, handler]);
  }
  const cleanup = () => {
    for (const [s, h] of listeners) {
      s.removeEventListener('abort', h);
    }
  };
  return { signal: controller.signal, cleanup };
}

/**
 * Masks opponent hidden reserved card IDs, reserved-source missed buys, and live rationales
 * on timeline turns for non-omniscient viewers to prevent mid-match cheating/eavesdropping.
 */
export function sanitizeTimelineTurnForViewer(turn, { isOmniscient, viewerPlayerId, isMatchFinished }) {
  if (!turn || isOmniscient) return turn;
  const isOwnTurn = Boolean(viewerPlayerId && turn.actorId === viewerPlayerId);
  if (isOwnTurn) return turn;

  const maskSnapshot = (snap) => {
    if (!snap || typeof snap !== 'object') return snap;
    return {
      ...snap,
      reservedIds: Array.isArray(snap.reservedIds) ? snap.reservedIds.map(() => 'secret') : [],
    };
  };

  let sanitizedAction = turn.action;
  if (turn.action?.type === 'reserve-card' && turn.action.fromDeck) {
    sanitizedAction = {
      ...turn.action,
      cardId: 'secret',
      card: { id: 'secret', level: turn.action.card?.level, color: 'secret' },
    };
  }

  const isReservedMissed = turn.missedAffordableHighPv?.source === 'reserved';
  const sanitizedMissed = isReservedMissed ? null : turn.missedAffordableHighPv;
  const sanitizedFlags =
    isReservedMissed && Array.isArray(turn.strategicFlags)
      ? turn.strategicFlags.filter((f) => f !== 'missed-high-pv-buy')
      : turn.strategicFlags;

  return {
    ...turn,
    action: sanitizedAction,
    rationale: isMatchFinished ? turn.rationale : null,
    missedAffordableHighPv: sanitizedMissed,
    strategicFlags: sanitizedFlags,
    preActor: maskSnapshot(turn.preActor),
    postActor: maskSnapshot(turn.postActor),
  };
}

function extractBearerToken(req) {
  const auth = req?.headers?.authorization;
  if (typeof auth !== 'string') return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function resolveEffectiveToken(explicitToken) {
  if (typeof explicitToken === 'string' && explicitToken.trim()) {
    return explicitToken.trim();
  }
  const ctx = requestContextStorage.getStore();
  return ctx?.bearerToken || null;
}

function jsonText(obj) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(obj, null, 2),
      },
    ],
  };
}

function toolError(code, message, extra = {}) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: false, error: code, message, ...extra }, null, 2),
      },
    ],
  };
}

/**
 * Validates Origin header against same-host, loopback (non-prod or loopback host),
 * PUBLIC_BASE_URL, or MCP_ALLOWED_ORIGINS allowlist to prevent DNS rebinding / CSWSH on /mcp.
 */
export function isAllowedMcpOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return { allowed: true, echoOrigin: null };

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return { allowed: false, echoOrigin: null };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, echoOrigin: null };
  }

  // Only trust X-Forwarded-Host when Express trust proxy is enabled; take rightmost proxy-appended entry.
  const trustProxyEnabled = Boolean(req.app?.get?.('trust proxy'));
  const rawHost = trustProxyEnabled
    ? req.headers['x-forwarded-host'] || req.headers.host || ''
    : req.headers.host || '';
  const hostParts = String(rawHost)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const serverHost = (hostParts.length > 0 ? hostParts[hostParts.length - 1] : '').toLowerCase();
  if (serverHost && parsed.host.toLowerCase() === serverHost) {
    return { allowed: true, echoOrigin: origin };
  }

  // Allow loopback origins only when the server itself is running locally or in non-production mode
  const serverHostname = serverHost.replace(/:\d+$/, '');
  const isServerLoopback =
    serverHostname === 'localhost' || serverHostname === '127.0.0.1' || serverHostname === '[::1]';
  const isOriginLoopback =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  if (isOriginLoopback && (process.env.NODE_ENV !== 'production' || isServerLoopback)) {
    return { allowed: true, echoOrigin: origin };
  }

  const publicBase = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (publicBase) {
    try {
      if (new URL(publicBase).origin === parsed.origin) {
        return { allowed: true, echoOrigin: origin };
      }
    } catch {
      // ignore invalid PUBLIC_BASE_URL
    }
  }

  const envAllow = (process.env.MCP_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (envAllow.includes(origin)) {
    return { allowed: true, echoOrigin: origin };
  }

  return { allowed: false, echoOrigin: null };
}

/**
 * Builds a configured McpServer instance wired to the live RoomManager, ReplayStore,
 * and authoritative room action dispatcher.
 */
export function createSplendorMcpServer({
  roomManager,
  replayStore,
  executeRecordedAction,
  broadcastRoomState,
  emitCommentary,
  onWaiterAttached = null,
}) {
  const server = new McpServer({
    name: 'splendor-renaissance-mcp',
    version: '1.0.0',
  });

  // =========================================================================
  // 1. MCP RESOURCES (Skills + Live Game State + Persistent Replays)
  // =========================================================================

  server.registerResource(
    'skill-rules-and-strategy',
    'splendor://skills/rules-and-strategy',
    {
      title: 'Splendor Official Rules & AI Strategy Playbook',
      description: 'Complete Splendor rules, legal turn actions, 10-gem limit, tie-breakers, and high-level AI strategy guide.',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: RULES_AND_STRATEGY_SKILL }],
    })
  );

  server.registerResource(
    'skill-commentator-guide',
    'splendor://skills/commentator-guide',
    {
      title: 'Omniscient Broadcast Commentator Guide',
      description: 'Play-by-play narration guide for Commentator AI Agents using omniscient reserved-card tension and live highlights.',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: COMMENTATOR_SKILL }],
    })
  );

  server.registerResource(
    'skill-replay-review-guide',
    'splendor://skills/replay-review-guide',
    {
      title: 'Post-Game Replay Review & Self-Improvement Guide',
      description: 'How AI Agents inspect saved JSON match replays and strategic analyses to improve future Splendor decisions.',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: REPLAY_REVIEW_SKILL }],
    })
  );

  server.registerResource(
    'live-rooms-list',
    'splendor://rooms',
    {
      title: 'Active Splendor Rooms',
      description: 'Public list of active party and agent match rooms.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify({ rooms: roomManager.listPublicRooms() }, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'room-state-template',
    new ResourceTemplate('splendor://rooms/{roomCode}/state', { list: undefined }),
    {
      title: 'Live Room Game State',
      description: 'Current board, bank gems, players, remaining turn clock, and role-scoped reserved cards.',
      mimeType: 'application/json',
    },
    async (uri, { roomCode }) => {
      const room = roomManager.getPartyRoomByCode(String(roomCode));
      if (!room) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify({ error: 'room-not-found', roomCode }, null, 2),
            },
          ],
        };
      }
      const token = resolveEffectiveToken(null);
      const auth = roomManager.verifyRoomToken(room, token);
      if (room.mode !== 'agent' && !auth.valid) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(
                { error: 'unauthorized', message: 'Valid room token is required to read a private party room.' },
                null,
                2
              ),
            },
          ],
        };
      }
      const role = auth.valid
        ? auth.role === 'commentator'
          ? 'commentator'
          : auth.role === 'player'
            ? 'player'
            : 'public'
        : 'public';
      const state = buildRoleScopedState(room, { role, viewerPlayerId: auth.playerId });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(state, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'room-timeline-template',
    new ResourceTemplate('splendor://rooms/{roomCode}/timeline', { list: undefined }),
    {
      title: 'Live Match Timeline & Commentary',
      description: 'Turn-by-turn actions recorded so far in a live room plus broadcast commentary.',
      mimeType: 'application/json',
    },
    async (uri, { roomCode }) => {
      const room = roomManager.getPartyRoomByCode(String(roomCode));
      if (!room) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify({ error: 'room-not-found', roomCode }, null, 2),
            },
          ],
        };
      }
      const token = resolveEffectiveToken(null);
      const auth = roomManager.verifyRoomToken(room, token);
      // Private friend party rooms ALWAYS require a valid room token (even after finished).
      if (room.mode !== 'agent' && !auth.valid) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(
                { error: 'unauthorized', message: 'Valid room token is required to read a private party room timeline.' },
                null,
                2
              ),
            },
          ],
        };
      }
      if (!auth.valid && room.game.status !== 'finished') {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(
                { error: 'unauthorized', message: 'Valid room token is required to read live match timeline.' },
                null,
                2
              ),
            },
          ],
        };
      }
      const isOmniscient = auth.valid && auth.role === 'commentator';
      const isMatchFinished = room.game.status === 'finished';
      let turns = (room.matchRecorder?.turns || []).map((t) =>
        sanitizeTimelineTurnForViewer(t, {
          isOmniscient,
          viewerPlayerId: auth.playerId,
          isMatchFinished,
        })
      );
      // For unauthenticated public reads of finished agent rooms, scrub persistent playerIds & customDirective
      if (!auth.valid && isMatchFinished && room.matchRecorder) {
        const publicReplay = sanitizeReplayForPublic({
          ...room.matchRecorder,
          turns,
        });
        turns = publicReplay?.turns || [];
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                roomCode: room.roomCode,
                status: room.game.status,
                turnCount: turns.length,
                turns,
                commentary: room.commentary || [],
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerResource(
    'replays-index',
    'splendor://replays',
    {
      title: 'Saved Match Replays Archive',
      description: 'List of completed Splendor matches saved as local JSON files for post-game review.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const list = await replayStore.listMatchesAsync({ limit: 50 });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              { replays: list.map(sanitizeReplaySummary) },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerResource(
    'replay-detail-template',
    new ResourceTemplate('splendor://replays/{matchId}', { list: undefined }),
    {
      title: 'Full Match Replay JSON (기보)',
      description: 'Complete turn-by-turn match log, board snapshots, thinking times, and agent rationales.',
      mimeType: 'application/json',
    },
    async (uri, { matchId }) => {
      const id = String(matchId);
      const rawReplay = isValidMatchId(id) ? await replayStore.getMatchAsync(id) : null;
      const replay = rawReplay ? sanitizeReplayForPublic(rawReplay) : null;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(replay || { error: 'replay-not-found', matchId: id }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'replay-analysis-template',
    new ResourceTemplate('splendor://replays/{matchId}/analysis', { list: undefined }),
    {
      title: 'Strategic Replay Analysis Report',
      description: 'Automated post-game metrics: efficiency, missed high-PV buys, gem overflows, turning points, and recommendations.',
      mimeType: 'application/json',
    },
    async (uri, { matchId }) => {
      const id = String(matchId);
      const rawReplay = isValidMatchId(id) ? await replayStore.getMatchAsync(id) : null;
      const analysis = rawReplay
        ? analyzeMatchReplay(sanitizeReplayForPublic(rawReplay))
        : { error: 'replay-not-found', matchId: id };
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(analysis, null, 2),
          },
        ],
      };
    }
  );

  // =========================================================================
  // 2. MCP TOOLS — ROOM & SEAT MANAGEMENT
  // =========================================================================

  server.registerTool(
    'list_rooms',
    {
      description: 'List active Splendor party and MCP agent rooms with player rosters and match status.',
      inputSchema: {},
    },
    async () => jsonText({ ok: true, rooms: roomManager.listPublicRooms() })
  );

  server.registerTool(
    'create_agent_room',
    {
      description:
        'Create a new mixed Splendor match room supporting Human, MCP AI Agent, and Built-in AI seats. Returns roomCode, per-seat tokens, hostToken, and omniscient commentatorToken.',
      inputSchema: {
        seats: z
          .array(
            z.object({
              seatType: z.enum(['human', 'mcp-agent', 'builtin-ai']),
              name: z.string().max(24).optional(),
            })
          )
          .min(2)
          .max(4)
          .optional()
          .describe('2 to 4 seats mixing human, mcp-agent, and builtin-ai.'),
        agentTurnDurationMs: z
          .number()
          .int()
          .min(0)
          .max(600000)
          .optional()
          .describe('MCP agent turn timeout in ms (e.g. 30000, 60000, 90000, or 0 for unlimited). Default 60000.'),
        roomCode: z.string().max(10).optional().describe('Optional custom 4-10 char room code.'),
        adminToken: z
          .string()
          .min(8)
          .max(128)
          .optional()
          .describe('Optional admin token when MCP_CREATE_ROOM_TOKEN is configured on the server.'),
      },
    },
    async ({ seats, agentTurnDurationMs, roomCode, adminToken }) => {
      const requiredAdminToken = (process.env.MCP_CREATE_ROOM_TOKEN || '').trim();
      if (requiredAdminToken) {
        const provided = resolveEffectiveToken(adminToken);
        if (!provided || !constantTimeTokenEqual(provided, requiredAdminToken)) {
          return toolError('unauthorized', 'Valid admin token is required to create MCP agent rooms.');
        }
      } else if (process.env.NODE_ENV === 'production') {
        return toolError(
          'unauthorized',
          'MCP_CREATE_ROOM_TOKEN must be configured in production to create rooms via /mcp.'
        );
      }
      const created = roomManager.createAgentRoom({
        seats,
        agentTurnDurationMs,
        roomCode,
      });
      if (!created.ok) {
        return toolError(created.reason || 'create-failed', created.message || 'Failed to create room');
      }
      broadcastRoomState(created.room);
      return jsonText({
        ok: true,
        roomCode: created.roomCode,
        roomId: created.room.id,
        agentTurnDurationMs: created.agentTurnDurationMs,
        hostToken: created.hostToken,
        commentatorToken: created.commentatorToken,
        seats: created.seats,
        note: 'Share each seat token only with its assigned AI Agent. Share commentatorToken only with the Broadcast Commentator Agent.',
      });
    }
  );

  server.registerTool(
    'join_seat',
    {
      description: 'Connect an external MCP AI Agent to its assigned seat using its seat token.',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional().describe('Seat token (or supply via Authorization: Bearer header).'),
        agentName: z.string().max(24).optional().describe('Display name for this AI Agent on the game tabletop.'),
        model: z.string().max(48).optional().describe('Model identifier (e.g. gemini-2.5-pro, claude-sonnet-4).'),
        clientName: z.string().max(48).optional().describe('MCP client/framework name.'),
      },
    },
    async ({ roomCode, token, agentName, model, clientName }) => {
      const effToken = resolveEffectiveToken(token);
      if (!effToken) return toolError('missing-token', 'Seat token is required.');
      const res = roomManager.joinAgentSeat(roomCode, {
        token: effToken,
        agentName,
        model,
        clientName,
      });
      if (!res.ok) {
        return toolError(res.reason, res.message);
      }
      broadcastRoomState(res.room);
      return jsonText({
        ok: true,
        roomCode: res.room.roomCode,
        playerId: res.playerId,
        name: res.name,
        seatType: res.seatType,
        agentMeta: res.agentMeta,
        status: res.room.game.status,
      });
    }
  );

  server.registerTool(
    'start_match',
    {
      description: 'Start a lobby match in an agent/party room (requires hostToken or any valid seat token in the room).',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
      },
    },
    async ({ roomCode, token }) => {
      const room = roomManager.getPartyRoomByCode(roomCode);
      if (!room) return toolError('room-not-found', 'Room not found.');
      const effToken = resolveEffectiveToken(token);
      const auth = roomManager.verifyRoomToken(room, effToken);
      const allowSeatStart = !room.hostId && auth.role === 'player';
      if (!auth.valid || (auth.role !== 'host' && !allowSeatStart)) {
        return toolError(
          'unauthorized',
          room.hostId
            ? 'Host token is required to start a host-managed match.'
            : 'Host token or valid seat token is required to start the match.'
        );
      }
      const res = roomManager.startPartyRoom(room.roomCode, room.hostId);
      if (!res.ok) {
        return toolError(res.reason, res.message);
      }
      broadcastRoomState(res.room);
      return jsonText({
        ok: true,
        roomCode: res.room.roomCode,
        status: res.room.game.status,
        turnSequence: res.room.game.turnSequence,
        activePlayerId: res.room.game.getCurrentPlayer()?.id || null,
        activePlayerName: res.room.game.getCurrentPlayer()?.name || null,
      });
    }
  );

  // =========================================================================
  // 3. MCP TOOLS — OBSERVATION & TURN SYNCHRONIZATION
  // =========================================================================

  server.registerTool(
    'get_game_state',
    {
      description:
        'Retrieve full current game state (cards on board, per-player cards/gems/discounts/points/reserved cards, remaining turn time, active turn). Automatically scopes visibility based on token role (player vs omniscient commentator vs public).',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
      },
    },
    async ({ roomCode, token }) => {
      const room = roomManager.getPartyRoomByCode(roomCode);
      if (!room) return toolError('room-not-found', 'Room not found.');
      const effToken = resolveEffectiveToken(token);
      const auth = roomManager.verifyRoomToken(room, effToken);
      if (room.mode !== 'agent' && !auth.valid) {
        return toolError('unauthorized', 'Valid room token is required to inspect a private party room.');
      }
      const role = auth.valid
        ? auth.role === 'commentator'
          ? 'commentator'
          : auth.role === 'player'
            ? 'player'
            : 'public'
        : 'public';
      const state = buildRoleScopedState(room, { role, viewerPlayerId: auth.playerId });
      return jsonText({ ok: true, state });
    }
  );

  server.registerTool(
    'get_legal_actions',
    {
      description:
        'Compute exact currently legal actions for your seated player (affordable board/reserved cards, valid 3-gem & 2-gem takes, reservable cards/decks, or required excess gem return counts).',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
      },
    },
    async ({ roomCode, token }) => {
      const room = roomManager.getPartyRoomByCode(roomCode);
      if (!room) return toolError('room-not-found', 'Room not found.');
      const effToken = resolveEffectiveToken(token);
      const auth = roomManager.verifyRoomToken(room, effToken);
      if (!auth.valid || auth.role !== 'player' || !auth.playerId) {
        return toolError('unauthorized', 'Valid seat token is required for get_legal_actions.');
      }
      const legalActions = computeLegalActions(room.game, auth.playerId);
      return jsonText({ ok: true, playerId: auth.playerId, legalActions });
    }
  );

  server.registerTool(
    'wait_for_turn',
    {
      description:
        'Wait until it becomes your player seat’s active turn (or the match finishes), then immediately return the updated role-scoped state and legal actions.',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        timeoutMs: z.number().int().min(500).max(30000).optional().default(20000),
      },
    },
    async ({ roomCode, token, timeoutMs }, extra) => {
      const room = roomManager.getPartyRoomByCode(roomCode);
      if (!room) return toolError('room-not-found', 'Room not found.');
      const effToken = resolveEffectiveToken(token);
      const auth = roomManager.verifyRoomToken(room, effToken);
      if (!auth.valid || auth.role !== 'player' || !auth.playerId) {
        return toolError('unauthorized', 'Valid seat token is required for wait_for_turn.');
      }
      const merged = mergeAbortSignals(getRequestAbortSignal(), extra?.signal);
      try {
        const waitPromise = roomManager.waitForPlayerTurn(room, auth.playerId, timeoutMs, {
          signal: merged.signal,
        });
        // Wake headless Gemini/AI turns if this MCP agent is now actively waiting on the room
        if (typeof onWaiterAttached === 'function') {
          onWaiterAttached(room);
        }
        const waitRes = await waitPromise;
        const state = buildRoleScopedState(room, { role: 'player', viewerPlayerId: auth.playerId });
        return jsonText({ ok: true, wakeReason: waitRes.reason, state });
      } finally {
        merged.cleanup();
      }
    }
  );

  // =========================================================================
  // 4. MCP TOOLS — AUTHORITATIVE GAMEPLAY ACTIONS (SEAT TOKEN PROTECTED)
  // =========================================================================

  function validateGameplayActor(roomCode, token, expectedTurnSequence) {
    const cleanCode = normalizeRoomCode(roomCode);
    const room = cleanCode ? roomManager.getPartyRoomByCode(cleanCode) : null;
    if (!room) {
      return { error: toolError('room-not-found', 'Room not found.') };
    }
    const effToken = resolveEffectiveToken(token);
    const auth = roomManager.verifyRoomToken(room, effToken);
    if (!auth.valid || auth.role !== 'player' || !auth.playerId) {
      return {
        error: toolError(
          'unauthorized',
          'Valid player seat token is required. Commentator tokens cannot mutate gameplay.'
        ),
      };
    }
    if (
      typeof expectedTurnSequence === 'number' &&
      room.game.turnSequence !== expectedTurnSequence
    ) {
      return {
        error: toolError('stale-turn-sequence', 'Game state advanced since your last read.', {
          expectedTurnSequence,
          currentTurnSequence: room.game.turnSequence,
          activePlayerId: room.game.getCurrentPlayer()?.id || null,
        }),
      };
    }
    return { room, playerId: auth.playerId };
  }

  server.registerTool(
    'take_three_gems',
    {
      description: 'Take 1 gem each of up to 3 different non-gold colors from the bank.',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        colors: z.array(GEM_COLOR_ENUM).min(1).max(3),
        expectedTurnSequence: z.number().int().optional(),
        rationale: z.string().max(400).optional().describe('Brief strategic reasoning saved to the post-game replay.'),
      },
    },
    async ({ roomCode, token, colors, expectedTurnSequence, rationale }) => {
      const check = validateGameplayActor(roomCode, token, expectedTurnSequence);
      if (check.error) return check.error;
      const res = executeRecordedAction(check.room, check.playerId, () => check.room.game.takeThreeGems(check.playerId, colors), {
        rationale,
      });
      if (!res.success) {
        return toolError('invalid-action', res.reason || 'Action rejected');
      }
      const nextState = buildRoleScopedState(check.room, { role: 'player', viewerPlayerId: check.playerId });
      return jsonText({ ok: true, action: res.action, state: nextState });
    }
  );

  server.registerTool(
    'take_two_gems',
    {
      description: 'Take 2 gems of the same non-gold color (requires at least 4 of that color in the bank).',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        color: GEM_COLOR_ENUM,
        expectedTurnSequence: z.number().int().optional(),
        rationale: z.string().max(400).optional(),
      },
    },
    async ({ roomCode, token, color, expectedTurnSequence, rationale }) => {
      const check = validateGameplayActor(roomCode, token, expectedTurnSequence);
      if (check.error) return check.error;
      const res = executeRecordedAction(check.room, check.playerId, () => check.room.game.takeTwoGems(check.playerId, color), {
        rationale,
      });
      if (!res.success) {
        return toolError('invalid-action', res.reason || 'Action rejected');
      }
      const nextState = buildRoleScopedState(check.room, { role: 'player', viewerPlayerId: check.playerId });
      return jsonText({ ok: true, action: res.action, state: nextState });
    }
  );

  server.registerTool(
    'buy_card',
    {
      description: 'Purchase an affordable development card from the board or your own reserved hand.',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        cardId: z.string().min(1).max(32),
        expectedTurnSequence: z.number().int().optional(),
        rationale: z.string().max(400).optional(),
      },
    },
    async ({ roomCode, token, cardId, expectedTurnSequence, rationale }) => {
      const check = validateGameplayActor(roomCode, token, expectedTurnSequence);
      if (check.error) return check.error;
      const res = executeRecordedAction(check.room, check.playerId, () => check.room.game.buyCard(check.playerId, cardId), {
        rationale,
      });
      if (!res.success) {
        return toolError('invalid-action', res.reason || 'Action rejected');
      }
      const nextState = buildRoleScopedState(check.room, { role: 'player', viewerPlayerId: check.playerId });
      return jsonText({ ok: true, action: res.action, visitedNobles: res.visitedNobles || [], state: nextState });
    }
  );

  server.registerTool(
    'reserve_card',
    {
      description: 'Reserve a face-up board card (by cardId) or draw blindly from a tier deck (by tier: 1|2|3), receiving +1 gold wildcard if available.',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        cardId: z.string().min(1).max(32).optional(),
        tier: z.number().int().min(1).max(3).optional(),
        expectedTurnSequence: z.number().int().optional(),
        rationale: z.string().max(400).optional(),
      },
    },
    async ({ roomCode, token, cardId, tier, expectedTurnSequence, rationale }) => {
      if (!cardId && !tier) {
        return toolError('invalid-params', 'Provide either cardId (board card) or tier (1, 2, or 3 deck).');
      }
      const check = validateGameplayActor(roomCode, token, expectedTurnSequence);
      if (check.error) return check.error;
      const res = executeRecordedAction(
        check.room,
        check.playerId,
        () => check.room.game.reserveCard(check.playerId, cardId || null, tier || null),
        { rationale }
      );
      if (!res.success) {
        return toolError('invalid-action', res.reason || 'Action rejected');
      }
      const nextState = buildRoleScopedState(check.room, { role: 'player', viewerPlayerId: check.playerId });
      return jsonText({ ok: true, action: res.action, state: nextState });
    }
  );

  server.registerTool(
    'return_excess_gems',
    {
      description: 'Return excess gems back to the bank when holding more than 10 gems (phase === "return-gems").',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        gemCounts: z.object({
          white: z.number().int().min(0).max(10).optional().default(0),
          blue: z.number().int().min(0).max(10).optional().default(0),
          green: z.number().int().min(0).max(10).optional().default(0),
          red: z.number().int().min(0).max(10).optional().default(0),
          black: z.number().int().min(0).max(10).optional().default(0),
          gold: z.number().int().min(0).max(10).optional().default(0),
        }),
        expectedTurnSequence: z.number().int().optional(),
        rationale: z.string().max(400).optional(),
      },
    },
    async ({ roomCode, token, gemCounts, expectedTurnSequence, rationale }) => {
      const check = validateGameplayActor(roomCode, token, expectedTurnSequence);
      if (check.error) return check.error;
      const res = executeRecordedAction(
        check.room,
        check.playerId,
        () => check.room.game.returnGems(check.playerId, gemCounts),
        { rationale }
      );
      if (!res.success) {
        return toolError('invalid-action', res.reason || 'Action rejected');
      }
      const nextState = buildRoleScopedState(check.room, { role: 'player', viewerPlayerId: check.playerId });
      return jsonText({ ok: true, action: res.action, state: nextState });
    }
  );

  server.registerTool(
    'pass_turn',
    {
      description:
        'Pass your turn ONLY when zero other legal actions exist (empty non-gold bank, 3 reserved cards, and no affordable cards; legalActions.canPass === true).',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        expectedTurnSequence: z.number().int().optional(),
        rationale: z.string().max(400).optional(),
      },
    },
    async ({ roomCode, token, expectedTurnSequence, rationale }) => {
      const check = validateGameplayActor(roomCode, token, expectedTurnSequence);
      if (check.error) return check.error;
      const res = executeRecordedAction(
        check.room,
        check.playerId,
        () => check.room.game.passTurn(check.playerId),
        { rationale }
      );
      if (!res.success) {
        return toolError('invalid-action', res.reason || 'Action rejected');
      }
      const nextState = buildRoleScopedState(check.room, { role: 'player', viewerPlayerId: check.playerId });
      return jsonText({ ok: true, action: res.action, visitedNobles: res.visitedNobles || [], state: nextState });
    }
  );

  server.registerTool(
    'set_focus_card',
    {
      description: 'Highlight a card on the live tabletop / Chromecast TV screen to show which card your AI Agent is contemplating (pass null or omit cardId to clear).',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        cardId: z.string().max(32).nullable().optional(),
      },
    },
    async ({ roomCode, token, cardId }) => {
      const check = validateGameplayActor(roomCode, token, undefined);
      if (check.error) return check.error;
      const cleanCardId = typeof cardId === 'string' ? cardId.trim() : '';
      let changed;
      if (cleanCardId) {
        changed = check.room.game.setFocus(check.playerId, cleanCardId);
      } else {
        changed = Boolean(check.room.game.focusMap?.[check.playerId]);
        check.room.game.clearFocus(check.playerId);
      }
      if (changed) {
        broadcastRoomState(check.room);
      }
      return jsonText({ ok: true, playerId: check.playerId, focusedCardId: cleanCardId || null });
    }
  );

  // =========================================================================
  // 5. MCP TOOLS — OMNISCIENT BROADCAST COMMENTATOR
  // =========================================================================

  server.registerTool(
    'get_broadcast_feed',
    {
      description:
        'Omniscient broadcast feed for the Commentator AI Agent. Reveals ALL players’ hidden reserved cards, remaining turn clock, recent turn deltas, and automated strategic highlights. Optionally pass sinceTurnSequence + waitMs to long-poll cleanly until the next turn completes.',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional().describe('Commentator token (or Authorization: Bearer).'),
        sinceTurnSequence: z.number().int().min(0).optional(),
        waitMs: z
          .number()
          .int()
          .min(0)
          .max(30000)
          .optional()
          .default(0)
          .describe('Optional long-poll wait in ms (requires sinceTurnSequence) to wake on the next turn without busy-polling.'),
      },
    },
    async ({ roomCode, token, sinceTurnSequence, waitMs }, extra) => {
      const room = roomManager.getPartyRoomByCode(roomCode);
      if (!room) return toolError('room-not-found', 'Room not found.');
      const effToken = resolveEffectiveToken(token);
      const auth = roomManager.verifyRoomToken(room, effToken);
      if (!auth.valid || auth.role !== 'commentator') {
        return toolError('unauthorized', 'Valid commentatorToken is required for omniscient broadcast access.');
      }
      let wakeReason = 'immediate';
      if (typeof sinceTurnSequence === 'number' && waitMs > 0) {
        const merged = mergeAbortSignals(getRequestAbortSignal(), extra?.signal);
        try {
          const waitPromise = roomManager.waitForTurnAdvance(room, sinceTurnSequence, waitMs, {
            signal: merged.signal,
          });
          if (typeof onWaiterAttached === 'function') {
            onWaiterAttached(room);
          }
          const waitRes = await waitPromise;
          wakeReason = waitRes.reason;
        } finally {
          merged.cleanup();
        }
      }
      const state = buildRoleScopedState(room, { role: 'commentator' });
      const allTurns = room.matchRecorder?.turns || [];
      // Recorded turns store `turnSequenceBefore` (e.g., turn 1 recorded as seq=1 before game advances to seq=2),
      // so sequential polling with `sinceTurnSequence = prevState.turnSequence` must match `>= sinceTurnSequence`.
      const deltaTurns =
        wakeReason === 'match-restarted'
          ? allTurns.slice(-10)
          : typeof sinceTurnSequence === 'number'
            ? allTurns.filter((t) => t.turnSequence >= sinceTurnSequence)
            : allTurns.slice(-10);
      return jsonText({
        ok: true,
        wakeReason,
        state,
        highlights: buildBroadcastHighlights(room.game),
        deltaTurns,
        commentaryHistory: room.commentary || [],
      });
    }
  );

  server.registerTool(
    'post_commentary',
    {
      description:
        'Push a live broadcast commentary line to the game tabletop & Chromecast TV Commentary Ribbon (requires commentatorToken).',
      inputSchema: {
        roomCode: z.string().min(4).max(10),
        token: z.string().min(8).max(128).optional(),
        text: z.string().min(1).max(280).describe('Concise 1-2 sentence broadcast commentary line.'),
        tone: z.enum(['normal', 'hype', 'analysis', 'turning-point']).optional().default('normal'),
        author: z.string().max(28).optional().default('AI 중계진'),
      },
    },
    async ({ roomCode, token, text, tone, author }) => {
      const room = roomManager.getPartyRoomByCode(roomCode);
      if (!room) return toolError('room-not-found', 'Room not found.');
      const effToken = resolveEffectiveToken(token);
      const auth = roomManager.verifyRoomToken(room, effToken);
      if (!auth.valid || auth.role !== 'commentator') {
        return toolError('unauthorized', 'Valid commentatorToken is required to post live commentary.');
      }
      const entry = roomManager.addCommentary(room, { author, text, tone });
      if (!entry) {
        return toolError('invalid-commentary', 'Commentary text must be non-empty.');
      }
      if (typeof emitCommentary === 'function') {
        emitCommentary(room, entry);
      }
      broadcastRoomState(room);
      return jsonText({ ok: true, entry });
    }
  );

  // =========================================================================
  // 6. MCP TOOLS — MATCH REPLAYS & STRATEGIC ANALYSIS (기보 / 복기)
  // =========================================================================

  server.registerTool(
    'list_replays',
    {
      description: 'List completed Splendor matches persisted in the local JSON replay archive.',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().default(20),
        mode: z.string().max(20).optional(),
      },
    },
    async ({ limit, mode }) => {
      const replays = (await replayStore.listMatchesAsync({ limit, mode })).map(sanitizeReplaySummary);
      return jsonText({ ok: true, count: replays.length, replays });
    }
  );

  server.registerTool(
    'get_match_replay',
    {
      description: 'Retrieve structured turn-by-turn replay data (기보) for a completed match, optionally sliced by turn range.',
      inputSchema: {
        matchId: z.string().min(4).max(64),
        fromTurn: z.number().int().min(1).optional(),
        toTurn: z.number().int().min(1).optional(),
      },
    },
    async ({ matchId, fromTurn, toTurn }) => {
      if (!isValidMatchId(matchId)) {
        return toolError('invalid-match-id', 'Match ID format is invalid.');
      }
      const rawReplay = await replayStore.getMatchAsync(matchId);
      if (!rawReplay) {
        return toolError('replay-not-found', `Replay '${matchId}' not found.`);
      }
      const replay = sanitizeReplayForPublic(rawReplay);
      let turns = replay.turns || [];
      if (fromTurn !== undefined || toTurn !== undefined) {
        const start = fromTurn || 1;
        const end = toTurn || turns.length;
        turns = turns.filter((t) => t.turnNumber >= start && t.turnNumber <= end);
      }
      return jsonText({
        ok: true,
        replay: {
          ...replay,
          totalTurnCount: (replay.turns || []).length,
          turns,
        },
      });
    }
  );

  server.registerTool(
    'analyze_match_replay',
    {
      description:
        'Run automated strategic analysis on a completed match replay: per-player PV/turn efficiency, missed affordable high-PV buys, gem cap overflows, reserve conversion rate, turning points, and tailored strategy recommendations.',
      inputSchema: {
        matchId: z.string().min(4).max(64),
      },
    },
    async ({ matchId }) => {
      if (!isValidMatchId(matchId)) {
        return toolError('invalid-match-id', 'Match ID format is invalid.');
      }
      const rawReplay = await replayStore.getMatchAsync(matchId);
      if (!rawReplay) {
        return toolError('replay-not-found', `Replay '${matchId}' not found.`);
      }
      const analysis = analyzeMatchReplay(sanitizeReplayForPublic(rawReplay));
      return jsonText({ ok: true, analysis });
    }
  );

  // =========================================================================
  // 7. MCP PROMPTS
  // =========================================================================

  server.registerPrompt(
    'play_splendor_turn',
    {
      title: 'Play Next Splendor Turn',
      description: 'Structured prompt guiding an AI Agent through inspecting legal actions and executing an optimal Splendor turn.',
      argsSchema: {
        roomCode: z.string(),
      },
    },
    ({ roomCode }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `You are playing a live Splendor match in room ${roomCode}.\n` +
              `1. Read resource \`splendor://skills/rules-and-strategy\` if you have not yet.\n` +
              `2. Call \`get_game_state\` and \`get_legal_actions\` for room ${roomCode}.\n` +
              `3. Evaluate noble synergy, immediate high-PV purchases, 10-gem cap efficiency, and blocking reserves.\n` +
              `4. Execute exactly one legal move with \`expectedTurnSequence\` and a concise 1-sentence \`rationale\`.\n` +
              `5. If \`requiresGemReturn\` is true afterward, immediately call \`return_excess_gems\`.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'broadcast_splendor_match',
    {
      title: 'Broadcast Live Splendor Commentary',
      description: 'Prompt guiding an Omniscient Commentator AI Agent to narrate the match onto the tabletop & TV screen.',
      argsSchema: {
        roomCode: z.string(),
      },
    },
    ({ roomCode }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `You are the Omniscient Broadcast Commentator for Splendor room ${roomCode}.\n` +
              `1. Read resource \`splendor://skills/commentator-guide\`.\n` +
              `2. Call \`get_broadcast_feed\` for room ${roomCode} to inspect all hidden reserved cards, highlights, and recent moves.\n` +
              `3. Call \`post_commentary\` with a vivid 1–2 sentence Korean play-by-play call and the matching tone (\`normal\`, \`analysis\`, \`hype\`, or \`turning-point\`).`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'review_splendor_match',
    {
      title: 'Post-Game Replay Review & Strategy Upgrade',
      description: 'Prompt guiding an AI Agent to review a saved Splendor replay JSON and formulate concrete strategic improvements.',
      argsSchema: {
        matchId: z.string(),
      },
    },
    ({ matchId }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Review completed Splendor match \`${matchId}\` to improve your future play.\n` +
              `1. Read resource \`splendor://skills/replay-review-guide\`.\n` +
              `2. Call \`analyze_match_replay(matchId="${matchId}")\`.\n` +
              `3. Inspect key \`turningPoints\` using \`get_match_replay\` around those turn numbers.\n` +
              `4. Summarize the top 3 strategic lessons and concrete rules to follow in your next match.`,
          },
        },
      ],
    })
  );

  return server;
}

/**
 * Creates an Express Router mounting the Streamable HTTP MCP endpoint at `/`
 * (intended to be mounted at `/mcp` in server/index.js).
 */
export function createMcpExpressRouter({
  roomManager,
  replayStore,
  executeRecordedAction,
  broadcastRoomState,
  emitCommentary,
  onWaiterAttached = null,
  maxSessions = MAX_MCP_SESSIONS,
  maxSessionsPerIp = MAX_MCP_SESSIONS_PER_IP,
  rateLimitPerMin = DEFAULT_MCP_RATE_LIMIT_PER_MIN,
}) {
  const router = express.Router();
  const sessions = new Map(); // sessionId -> { transport, server, lastUsedAt, ip, abortController }
  const ipRateBuckets = new Map(); // ip -> { windowStart, count }
  let pendingInits = 0;

  const closeSessionEntry = (sid, entry) => {
    sessions.delete(sid);
    try {
      entry?.abortController?.abort(new Error('MCP session closed'));
    } catch {
      // ignore
    }
    try {
      entry?.transport?.close?.();
    } catch {
      // ignore close errors
    }
    try {
      entry?.server?.close?.();
    } catch {
      // ignore close errors
    }
  };

  // Periodic cleanup of stale MCP HTTP sessions and IP rate buckets
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [sid, entry] of [...sessions.entries()]) {
      if (now - entry.lastUsedAt > SESSION_TTL_MS) {
        closeSessionEntry(sid, entry);
      }
    }
    for (const [ip, bucket] of ipRateBuckets.entries()) {
      if (now - bucket.windowStart > 60_000) {
        ipRateBuckets.delete(ip);
      }
    }
  }, 5 * 60 * 1000);
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

  // Origin validation, per-IP rate limiting & scoped CORS middleware for /mcp
  router.use((req, res, next) => {
    const originCheck = isAllowedMcpOrigin(req);
    if (!originCheck.allowed) {
      res.status(403).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Forbidden Origin for MCP endpoint' },
        id: null,
      });
      return;
    }
    if (originCheck.echoOrigin) {
      res.setHeader('Access-Control-Allow-Origin', originCheck.echoOrigin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID, Authorization, Accept'
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, Mcp-Protocol-Version');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    if (rateLimitPerMin > 0) {
      const MAX_IP_BUCKETS = 10000;
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      const now = Date.now();
      if (!ipRateBuckets.has(ip) && ipRateBuckets.size >= MAX_IP_BUCKETS) {
        for (const [k, b] of ipRateBuckets.entries()) {
          if (now - b.windowStart >= 60_000 || ipRateBuckets.size >= MAX_IP_BUCKETS) {
            ipRateBuckets.delete(k);
            if (ipRateBuckets.size < MAX_IP_BUCKETS) break;
          }
        }
      }
      let bucket = ipRateBuckets.get(ip);
      if (!bucket || now - bucket.windowStart >= 60_000) {
        bucket = { windowStart: now, count: 0 };
        ipRateBuckets.set(ip, bucket);
      }
      bucket.count += 1;
      if (bucket.count > rateLimitPerMin) {
        res.status(429).json({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Too Many Requests on MCP endpoint' },
          id: null,
        });
        return;
      }
    }

    next();
  });

  router.post('/', async (req, res) => {
    const bearerToken = extractBearerToken(req);
    const sessionId = req.headers['mcp-session-id'];
    const reqAbortController = new AbortController();
    const onAborted = () => {
      if (!res.writableEnded) reqAbortController.abort();
    };
    req.on('aborted', onAborted);
    res.on('close', onAborted);

    try {
      if (typeof sessionId === 'string' && sessionId.trim()) {
        const entry = sessions.get(sessionId);
        if (!entry) {
          // MCP Streamable HTTP spec: unknown/expired Mcp-Session-Id MUST return 404 so clients re-initialize cleanly
          res.status(404).json({
            jsonrpc: '2.0',
            error: {
              code: -32000,
              message: 'Session not found or expired. Re-initialize via POST /mcp.',
            },
            id: null,
          });
          return;
        }
        entry.lastUsedAt = Date.now();
        const merged = mergeAbortSignals(reqAbortController.signal, entry.abortController?.signal);
        try {
          await requestContextStorage.run({ bearerToken, abortSignal: merged.signal }, async () => {
            await entry.transport.handleRequest(req, res, req.body);
          });
        } finally {
          merged.cleanup();
        }
        return;
      }

      await requestContextStorage.run({ bearerToken, abortSignal: reqAbortController.signal }, async () => {
        if (!sessionId && isInitializeRequest(req.body)) {
          const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
          const effectivePerIpCap = Math.min(maxSessions, Math.max(1, Number(maxSessionsPerIp) || MAX_MCP_SESSIONS_PER_IP));
          const now = Date.now();

          // Reclaim oldest idle session(s) if at capacity so stale sessions cannot DoS legitimate agents
          if (sessions.size + pendingInits >= maxSessions) {
            let oldestIdleSid = null;
            let oldestIdleAt = Infinity;
            for (const [sid, entry] of sessions.entries()) {
              if (now - entry.lastUsedAt >= IDLE_EVICT_MS && entry.lastUsedAt < oldestIdleAt) {
                oldestIdleAt = entry.lastUsedAt;
                oldestIdleSid = sid;
              }
            }
            if (oldestIdleSid) {
              closeSessionEntry(oldestIdleSid, sessions.get(oldestIdleSid));
            }
          }

          let ipSessionCount = 0;
          let oldestIpIdleSid = null;
          let oldestIpIdleAt = Infinity;
          for (const [sid, entry] of sessions.entries()) {
            if (entry.ip === clientIp) {
              ipSessionCount += 1;
              if (now - entry.lastUsedAt >= IDLE_EVICT_MS && entry.lastUsedAt < oldestIpIdleAt) {
                oldestIpIdleAt = entry.lastUsedAt;
                oldestIpIdleSid = sid;
              }
            }
          }
          if (ipSessionCount >= effectivePerIpCap && oldestIpIdleSid) {
            closeSessionEntry(oldestIpIdleSid, sessions.get(oldestIpIdleSid));
            ipSessionCount -= 1;
          }

          if (sessions.size + pendingInits >= maxSessions || ipSessionCount >= effectivePerIpCap) {
            res.status(503).json({
              jsonrpc: '2.0',
              error: {
                code: -32000,
                message: 'Service Unavailable: Maximum concurrent MCP sessions reached.',
              },
              id: null,
            });
            return;
          }
          pendingInits += 1;
          let transport = null;
          const sessionAbortController = new AbortController();
          try {
            const mcpServer = createSplendorMcpServer({
              roomManager,
              replayStore,
              executeRecordedAction,
              broadcastRoomState,
              emitCommentary,
              onWaiterAttached,
            });

            transport = new StreamableHTTPServerTransport({
              sessionIdGenerator: () => crypto.randomUUID(),
              onsessioninitialized: (sid) => {
                sessions.set(sid, {
                  transport,
                  server: mcpServer,
                  lastUsedAt: Date.now(),
                  ip: clientIp,
                  abortController: sessionAbortController,
                });
              },
            });

            transport.onclose = () => {
              sessionAbortController.abort(new Error('MCP transport closed'));
              if (transport.sessionId) {
                sessions.delete(transport.sessionId);
              }
            };

            await mcpServer.connect(transport);
            await transport.handleRequest(req, res, req.body);
          } catch (initErr) {
            sessionAbortController.abort(initErr);
            if (transport?.sessionId) sessions.delete(transport.sessionId);
            try {
              await transport?.close?.();
            } catch {
              // ignore cleanup errors
            }
            throw initErr;
          } finally {
            pendingInits = Math.max(0, pendingInits - 1);
          }
          return;
        }

        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Bad Request: Missing Mcp-Session-Id (send initialize first).',
          },
          id: null,
        });
      });
    } catch (err) {
      console.error('MCP POST handler error:', err?.message || err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error' },
          id: null,
        });
      }
    } finally {
      req.off('aborted', onAborted);
      res.off('close', onAborted);
    }
  });

  router.get('/', async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Missing Mcp-Session-Id header.' },
        id: null,
      });
      return;
    }
    if (!sessions.has(sessionId)) {
      res.status(404).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Session not found or expired.' },
        id: null,
      });
      return;
    }
    const bearerToken = extractBearerToken(req);
    const entry = sessions.get(sessionId);
    entry.lastUsedAt = Date.now();
    try {
      await requestContextStorage.run({ bearerToken, abortSignal: entry.abortController?.signal || null }, async () => {
        await entry.transport.handleRequest(req, res);
      });
    } catch (err) {
      console.error('MCP GET handler error:', err?.message || err);
      if (!res.headersSent) {
        res.status(500).end();
      }
    }
  });

  router.delete('/', async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Missing Mcp-Session-Id header.' },
        id: null,
      });
      return;
    }
    if (!sessions.has(sessionId)) {
      res.status(404).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Session not found or expired.' },
        id: null,
      });
      return;
    }
    const entry = sessions.get(sessionId);
    try {
      await entry.transport.handleRequest(req, res);
      // Only remove & abort the session if DELETE succeeded (prevents orphaning SSE stream on 400 rejection)
      if (res.statusCode < 400) {
        closeSessionEntry(sessionId, entry);
      }
    } catch (err) {
      console.error('MCP DELETE handler error:', err?.message || err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error' },
          id: null,
        });
      }
    }
  });

  // Spec-compliant 405 for unsupported methods on /mcp and JSON 404 for unknown subpaths
  router.all('/', (_req, res) => {
    res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method Not Allowed on /mcp' },
      id: null,
    });
  });

  router.use((_req, res) => {
    res.status(404).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Unknown MCP subpath' },
      id: null,
    });
  });

  router.activeSessionCount = () => sessions.size;
  router.close = () => {
    clearInterval(cleanupTimer);
    for (const [sid, entry] of [...sessions.entries()]) {
      closeSessionEntry(sid, entry);
    }
    sessions.clear();
    ipRateBuckets.clear();
  };
  return router;
}
