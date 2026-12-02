import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { RoomManager } from './roomManager.js';
import {
  ReplayStore,
  capturePreActionContext,
  recordTurnAction,
  finalizeMatchRecord,
} from './replayStore.js';
import { createMcpExpressRouter, isAllowedMcpOrigin } from './mcpServer.js';

/**
 * Helper: Sends an MCP Streamable HTTP JSON-RPC request and parses either JSON or SSE payload.
 */
async function mcpRpc(baseUrl, payload, { sessionId = null, bearerToken = null, origin = null } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  if (origin) headers.Origin = origin;

  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  const nextSessionId = res.headers.get('mcp-session-id') || sessionId;
  let parsed = null;
  const contentType = res.headers.get('content-type') || '';

  if (contentType.includes('text/event-stream')) {
    const dataLines = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length > 0) {
      parsed = JSON.parse(dataLines[dataLines.length - 1]);
    }
  } else if (text.trim()) {
    parsed = JSON.parse(text);
  }

  return { status: res.status, sessionId: nextSessionId, body: parsed, raw: text };
}

function parseToolJson(rpcResponse) {
  const text = rpcResponse?.body?.result?.content?.[0]?.text;
  assert.ok(text, `Expected tool content text, got: ${JSON.stringify(rpcResponse?.body)}`);
  return JSON.parse(text);
}

test('Embedded /mcp Streamable HTTP end-to-end: skills, auth, gameplay, omniscient commentary, Origin block, and replay analysis', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splendor-mcp-e2e-'));
  const roomManager = new RoomManager();
  const replayStore = new ReplayStore(tempDir);
  const broadcastLog = [];
  const commentaryLog = [];

  const executeRecordedAction = (room, actorId, actionFn, { rationale = null, wasTimeoutAuto = false } = {}) => {
    const preCtx = capturePreActionContext(room.game, actorId);
    const result = actionFn();
    if (result?.success) {
      if (room.matchRecorder) {
        recordTurnAction(room.matchRecorder, room.game, preCtx, {
          actorId,
          action: result.action,
          rationale,
          wasTimeoutAuto,
          visitedNobles: result.visitedNobles || [],
        });
      }
      if (room.game.status === 'finished' && room.matchRecorder && !room.matchRecorder.saved) {
        finalizeMatchRecord(room.matchRecorder, room);
        replayStore.saveMatch(room.matchRecorder);
        room.matchRecorder.saved = true;
        room.lastSavedMatchId = room.matchRecorder.matchId;
      }
      roomManager.notifyTurnWaiters(room);
    }
    return result;
  };

  const app = express();
  app.use(express.json({ limit: '256kb' }));
  app.use(
    '/mcp',
    createMcpExpressRouter({
      roomManager,
      replayStore,
      executeRecordedAction,
      broadcastRoomState: (room) => broadcastLog.push(room.id),
      emitCommentary: (room, entry) => commentaryLog.push({ roomId: room.id, entry }),
    })
  );

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Forbidden cross-site Origin must be rejected with 403
    const forbidden = await mcpRpc(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'evil-client', version: '1.0.0' },
        },
      },
      { origin: 'https://evil-attacker.example' }
    );
    assert.equal(forbidden.status, 403);

    // 2. Initialize legitimate MCP session
    const init = await mcpRpc(baseUrl, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test-agent', version: '1.0.0' },
      },
    });
    assert.equal(init.status, 200);
    assert.ok(init.sessionId, 'Must issue Mcp-Session-Id');
    const sid = init.sessionId;

    await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { sessionId: sid }
    );

    // 3. List & read MCP Skill Resources
    const resList = await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} },
      { sessionId: sid }
    );
    const uris = resList.body.result.resources.map((r) => r.uri);
    assert.ok(uris.includes('splendor://skills/rules-and-strategy'));
    assert.ok(uris.includes('splendor://skills/commentator-guide'));
    assert.ok(uris.includes('splendor://skills/replay-review-guide'));

    const skillRead = await mcpRpc(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'splendor://skills/rules-and-strategy' },
      },
      { sessionId: sid }
    );
    assert.ok(skillRead.body.result.contents[0].text.includes('15'));

    // 4. List Tools & Prompts
    const toolsList = await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} },
      { sessionId: sid }
    );
    const toolNames = toolsList.body.result.tools.map((t) => t.name);
    for (const expected of [
      'create_agent_room',
      'join_seat',
      'start_match',
      'get_game_state',
      'get_legal_actions',
      'take_three_gems',
      'buy_card',
      'reserve_card',
      'get_broadcast_feed',
      'post_commentary',
      'list_replays',
      'get_match_replay',
      'analyze_match_replay',
    ]) {
      assert.ok(toolNames.includes(expected), `Missing tool: ${expected}`);
    }

    const promptsList = await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', id: 5, method: 'prompts/list', params: {} },
      { sessionId: sid }
    );
    assert.equal(promptsList.body.result.prompts.length, 3);

    // 5. Create 2-seat MCP Agent room
    const createdRpc = await mcpRpc(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'create_agent_room',
          arguments: {
            agentTurnDurationMs: 60000,
            seats: [
              { seatType: 'mcp-agent', name: 'Medici Bot' },
              { seatType: 'mcp-agent', name: 'Borgia Bot' },
            ],
          },
        },
      },
      { sessionId: sid }
    );
    const created = parseToolJson(createdRpc);
    assert.equal(created.ok, true);
    assert.ok(created.roomCode);
    assert.equal(created.seats.length, 2);
    assert.ok(created.commentatorToken);
    assert.ok(created.hostToken);

    const seat0 = created.seats[0];
    const seat1 = created.seats[1];
    const roomCode = created.roomCode;

    // 6. Both MCP Agents claim their seats
    const join0 = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: {
            name: 'join_seat',
            arguments: { roomCode, token: seat0.token, agentName: 'Medici Strategist', model: 'gemini-3' },
          },
        },
        { sessionId: sid }
      )
    );
    assert.equal(join0.ok, true);

    const join1 = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 8,
          method: 'tools/call',
          params: {
            name: 'join_seat',
            arguments: { roomCode, token: seat1.token, agentName: 'Borgia Tactician', model: 'claude-4' },
          },
        },
        { sessionId: sid }
      )
    );
    assert.equal(join1.ok, true);

    // 7. Start match with host token
    const started = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: {
            name: 'start_match',
            arguments: { roomCode, token: created.hostToken },
          },
        },
        { sessionId: sid }
      )
    );
    assert.equal(started.ok, true);
    assert.equal(started.status, 'playing');

    // 8. Verify commentator token CANNOT play gameplay actions (strict read-only + commentary)
    const commentatorCheat = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: {
            name: 'take_three_gems',
            arguments: {
              roomCode,
              token: created.commentatorToken,
              colors: ['white', 'blue', 'green'],
            },
          },
        },
        { sessionId: sid }
      )
    );
    assert.equal(commentatorCheat.ok, false);
    assert.equal(commentatorCheat.error, 'unauthorized');

    // 9. Active player inspects legal actions & executes reserve_card with rationale
    const activeToken = started.activePlayerId === seat0.playerId ? seat0.token : seat1.token;
    const otherToken = started.activePlayerId === seat0.playerId ? seat1.token : seat0.token;

    const legalResp = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: {
            name: 'get_legal_actions',
            arguments: { roomCode },
          },
        },
        { sessionId: sid, bearerToken: activeToken }
      )
    );
    assert.equal(legalResp.ok, true);
    assert.equal(legalResp.legalActions.isMyTurn, true);
    assert.equal(legalResp.legalActions.phase, 'action');

    // Verify stale expectedTurnSequence is safely rejected
    const staleReject = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 12,
          method: 'tools/call',
          params: {
            name: 'take_three_gems',
            arguments: {
              roomCode,
              colors: ['white', 'blue', 'green'],
              expectedTurnSequence: legalResp.legalActions.turnSequence + 99,
            },
          },
        },
        { sessionId: sid, bearerToken: activeToken }
      )
    );
    assert.equal(staleReject.ok, false);
    assert.equal(staleReject.error, 'stale-turn-sequence');

    // Execute real reserve_card (Tier 3 deck secret draw) so we can test omniscient visibility!
    const reserveRes = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: {
            name: 'reserve_card',
            arguments: {
              roomCode,
              tier: 3,
              expectedTurnSequence: legalResp.legalActions.turnSequence,
              rationale: 'Securing a high-tier blind card and gold wild token',
            },
          },
        },
        { sessionId: sid, bearerToken: activeToken }
      )
    );
    assert.equal(reserveRes.ok, true);

    // 10. Verify opponent's get_game_state masks the reserved card, while commentator's get_broadcast_feed reveals it!
    const oppStateResp = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 14,
          method: 'tools/call',
          params: { name: 'get_game_state', arguments: { roomCode } },
        },
        { sessionId: sid, bearerToken: otherToken }
      )
    );
    const reserverInOppView = oppStateResp.state.players.find((p) => p.id === started.activePlayerId);
    assert.equal(reserverInOppView.reserved.length, 1);
    assert.equal(reserverInOppView.reserved[0].id, 'secret');

    const broadcastFeed = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 15,
          method: 'tools/call',
          params: { name: 'get_broadcast_feed', arguments: { roomCode } },
        },
        { sessionId: sid, bearerToken: created.commentatorToken }
      )
    );
    const reserverInCommView = broadcastFeed.state.players.find((p) => p.id === started.activePlayerId);
    assert.equal(reserverInCommView.reserved.length, 1);
    assert.notEqual(reserverInCommView.reserved[0].id, 'secret');
    assert.equal(reserverInCommView.reserved[0].level, 3);

    // 11. Commentator posts live broadcast commentary
    const postComm = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 16,
          method: 'tools/call',
          params: {
            name: 'post_commentary',
            arguments: {
              roomCode,
              text: '메디치 전략가가 첫 턴부터 3단계 비공개 카드를 킵하며 황금 보석을 확보했습니다!',
              tone: 'hype',
              author: 'AI 중계진',
            },
          },
        },
        { sessionId: sid, bearerToken: created.commentatorToken }
      )
    );
    assert.equal(postComm.ok, true);
    assert.equal(commentaryLog.length, 1);
    assert.equal(commentaryLog[0].entry.tone, 'hype');

    // 12. Save replay & verify list_replays, get_match_replay, analyze_match_replay
    const liveRoom = roomManager.getPartyRoomByCode(roomCode);
    finalizeMatchRecord(liveRoom.matchRecorder, liveRoom);
    replayStore.saveMatch(liveRoom.matchRecorder);
    const savedMatchId = liveRoom.matchRecorder.matchId;

    const listReplays = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 17,
          method: 'tools/call',
          params: { name: 'list_replays', arguments: { limit: 10 } },
        },
        { sessionId: sid }
      )
    );
    assert.equal(listReplays.replays.length, 1);
    assert.equal(listReplays.replays[0].matchId, savedMatchId);

    const replayDoc = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 18,
          method: 'tools/call',
          params: { name: 'get_match_replay', arguments: { matchId: savedMatchId } },
        },
        { sessionId: sid }
      )
    );
    assert.equal(replayDoc.replay.turns.length, 1);
    assert.equal(replayDoc.replay.turns[0].rationale, 'Securing a high-tier blind card and gold wild token');

    const analysisResp = parseToolJson(
      await mcpRpc(
        baseUrl,
        {
          jsonrpc: '2.0',
          id: 19,
          method: 'tools/call',
          params: { name: 'analyze_match_replay', arguments: { matchId: savedMatchId } },
        },
        { sessionId: sid }
      )
    );
    assert.equal(analysisResp.analysis.matchId, savedMatchId);
    assert.equal(analysisResp.analysis.totalTurns, 1);
    assert.ok(analysisResp.analysis.playerStats.length >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('MCP security: session cap returns 503 and isAllowedMcpOrigin rejects localhost & spoofed headers in production', async () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    // Production Host must NOT accept arbitrary localhost Origin or spoofed x-forwarded-host without trust proxy
    const resLocalhost = isAllowedMcpOrigin({
      headers: { origin: 'http://localhost:9999', host: 'splendor.prod.example' },
      app: { get: () => false },
    });
    assert.equal(resLocalhost.allowed, false);

    const resSpoofedFwd = isAllowedMcpOrigin({
      headers: {
        origin: 'https://evil.example',
        host: 'splendor.prod.example',
        'x-forwarded-host': 'evil.example',
      },
      app: { get: () => false },
    });
    assert.equal(resSpoofedFwd.allowed, false);

    const resSameHost = isAllowedMcpOrigin({
      headers: { origin: 'https://splendor.prod.example', host: 'splendor.prod.example' },
      app: { get: () => false },
    });
    assert.equal(resSameHost.allowed, true);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }

  // Enforce maxSessions cap
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splendor-mcp-cap-'));
  const roomManager = new RoomManager();
  const replayStore = new ReplayStore(tempDir);
  const app = express();
  app.use(express.json({ limit: '256kb' }));
  app.use(
    '/mcp',
    createMcpExpressRouter({
      roomManager,
      replayStore,
      executeRecordedAction: () => ({ success: false }),
      broadcastRoomState: () => {},
      emitCommentary: () => {},
      maxSessions: 1,
    })
  );
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const first = await mcpRpc(baseUrl, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'a', version: '1' } },
    });
    assert.equal(first.status, 200);

    const second = await mcpRpc(baseUrl, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'b', version: '1' } },
    });
    assert.equal(second.status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('MCP timeline resource blocks anonymous live reads and masks opponent reservedIds & live rationale, plus HTTP 429 rate limit', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splendor-mcp-tl-'));
  const roomManager = new RoomManager();
  const replayStore = new ReplayStore(tempDir);

  const created = roomManager.createAgentRoom({
    seats: [
      { seatType: 'mcp-agent', name: 'Alpha' },
      { seatType: 'mcp-agent', name: 'Beta' },
    ],
  });
  const room = created.room;
  roomManager.startPartyRoom(room.roomCode, room.hostId);

  const [p0, p1] = room.game.players;
  const seat0Token = room.seatTokens.get(p0.id);
  const seat1Token = room.seatTokens.get(p1.id);

  // p0 blindly reserves a Tier 3 card with a secret rationale
  const pre = capturePreActionContext(room.game, p0.id);
  const res = room.game.reserveCard(p0.id, null, 3);
  assert.equal(res.success, true);
  recordTurnAction(room.matchRecorder, room.game, pre, {
    actorId: p0.id,
    action: res.action,
    rationale: 'Secret plan: buying my hidden 5-PV card next turn',
  });

  const app = express();
  app.use(express.json({ limit: '256kb' }));
  app.use(
    '/mcp',
    createMcpExpressRouter({
      roomManager,
      replayStore,
      executeRecordedAction: () => ({ success: false }),
      broadcastRoomState: () => {},
      emitCommentary: () => {},
      rateLimitPerMin: 10,
    })
  );
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const init = await mcpRpc(baseUrl, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    });
    const sid = init.sessionId;
    const uri = `splendor://rooms/${room.roomCode}/timeline`;

    // 1. Anonymous caller cannot read live timeline
    const anonResp = await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri } },
      { sessionId: sid }
    );
    const anonJson = JSON.parse(anonResp.body.result.contents[0].text);
    assert.equal(anonJson.error, 'unauthorized');

    // 2. Opponent (p1) sees masked action, masked reservedIds, and redacted live rationale
    const oppResp = await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri } },
      { sessionId: sid, bearerToken: seat1Token }
    );
    const oppJson = JSON.parse(oppResp.body.result.contents[0].text);
    assert.equal(oppJson.turns[0].action.cardId, 'secret');
    assert.deepEqual(oppJson.turns[0].postActor.reservedIds, ['secret']);
    assert.equal(oppJson.turns[0].rationale, null);

    // 3. Owner (p0) and omniscient commentator still see real cardId and rationale
    const ownResp = await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri } },
      { sessionId: sid, bearerToken: seat0Token }
    );
    const ownJson = JSON.parse(ownResp.body.result.contents[0].text);
    assert.notEqual(ownJson.turns[0].action.cardId, 'secret');
    assert.ok(ownJson.turns[0].rationale.includes('Secret plan'));

    const commResp = await mcpRpc(
      baseUrl,
      { jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri } },
      { sessionId: sid, bearerToken: created.commentatorToken }
    );
    const commJson = JSON.parse(commResp.body.result.contents[0].text);
    assert.notEqual(commJson.turns[0].action.cardId, 'secret');
    assert.notEqual(commJson.turns[0].postActor.reservedIds[0], 'secret');

    // 4. Exceeding rateLimitPerMin triggers HTTP 429
    let got429 = false;
    for (let i = 0; i < 12; i += 1) {
      const r = await mcpRpc(
        baseUrl,
        { jsonrpc: '2.0', id: 100 + i, method: 'tools/list', params: {} },
        { sessionId: sid }
      );
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
