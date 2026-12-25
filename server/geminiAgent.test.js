import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as ioc } from 'socket.io-client';
import { SplendorGame } from './game.js';
import { computeLegalActions } from './legalActions.js';
import { createSplendorServer } from './index.js';
import {
  AgentRegistry,
  resolveAllowedGeminiModels,
  buildIndexedActionMenu,
  buildSplendorAgentPrompt,
  executeAgentActionItem,
  verifyGeminiConnection,
  decideGeminiMove,
  classifyGeminiError,
} from './geminiAgent.js';

test('AgentRegistry seeds defaults, validates custom profiles, and shares model verification status', () => {
  const registry = new AgentRegistry();
  const initial = registry.listProfiles();
  assert.ok(initial.some((p) => p.id === 'builtin-guild' && p.verified === true));
  assert.ok(initial.some((p) => p.id === 'gemini-balanced' && p.verified === false));
  assert.ok(initial.some((p) => p.id === 'mcp-external' && p.verified === true));

  // Reject too-short custom profile name
  const bad = registry.createCustomGeminiProfile({ name: 'a' });
  assert.equal(bad.ok, false);

  // Mark gemini-4-hydrogen verified -> all gemini-4-hydrogen profiles become verified
  registry.markModelVerification('gemini-4-hydrogen', { ok: true, latencyMs: 280 });
  assert.equal(registry.getProfile('gemini-balanced').verified, true);
  assert.equal(registry.getProfile('gemini-noble').verified, true);
  assert.equal(registry.getProfile('gemini-rush').verified, false); // uses gemini-3.1-flash-lite

  // New custom profile on already-verified model inherits verification status
  const created = registry.createCustomGeminiProfile({
    name: '피렌체 대부호',
    model: 'gemini-4-hydrogen',
    persona: 'disruptor',
    customDirective: '상대의 3단계 카드를 우선 견제하세요.',
  });
  assert.equal(created.ok, true);
  assert.equal(created.profile.verified, true);
  assert.equal(created.profile.persona, 'disruptor');

  // Built-in profiles cannot be deleted; custom profiles can
  assert.equal(registry.deleteProfile('gemini-balanced').ok, false);
  assert.equal(registry.deleteProfile(created.profile.id).ok, true);
});

test('verifyGeminiConnection reports missing key cleanly and succeeds with mock server client', async () => {
  const missing = await verifyGeminiConnection({ apiKey: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'GEMINI_KEY_MISSING');

  const fakeClient = {
    models: {
      generateContent: async () => ({ text: '{"ready": true}' }),
    },
  };
  const verified = await verifyGeminiConnection({
    model: 'gemini-4-hydrogen',
    client: fakeClient,
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.model, 'gemini-4-hydrogen');
  assert.ok(verified.latencyMs >= 1);
});

test('buildIndexedActionMenu, prompt builder, and decideGeminiMove execute valid Splendor turn', async () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Gemini 전략가', {
    seatType: 'gemini-agent',
    agentMeta: { provider: 'gemini', model: 'gemini-4-hydrogen', persona: 'balanced' },
  });
  game.addPlayer('p2', '로렌초 (AI)', { seatType: 'builtin-ai' });
  assert.equal(game.start(), true);

  const legal = computeLegalActions(game, 'p1');
  const menu = buildIndexedActionMenu(legal);
  assert.ok(menu.length > 0);

  const { systemInstruction, userPrompt } = buildSplendorAgentPrompt(game, 'p1', menu, {
    persona: 'noble-hunter',
  });
  assert.match(systemInstruction, /귀족 사냥꾼/);
  assert.match(userPrompt, /legalActions/);

  const fakeClient = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          actionIndex: 0,
          rationale: '초반 엔진 구축을 위해 최적의 합법 행동을 선택했습니다.',
        }),
      }),
    },
  };

  const decision = await decideGeminiMove({
    game,
    playerId: 'p1',
    profile: { model: 'gemini-4-hydrogen', persona: 'balanced' },
    client: fakeClient,
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.actionItem.index, 0);
  assert.match(decision.rationale, /초반 엔진/);

  const execRes = executeAgentActionItem(game, 'p1', decision.actionItem);
  assert.equal(execRes.success, true);
  assert.equal(game.getCurrentPlayer().id, 'p2');
});

test('classifyGeminiError maps 403/429/404 cleanly without masking errors', () => {
  assert.equal(classifyGeminiError({ status: 403, message: 'API_KEY_INVALID' }).code, 'API_KEY_INVALID');
  assert.equal(classifyGeminiError({ status: 429, message: 'RESOURCE_EXHAUSTED' }).code, 'RESOURCE_EXHAUSTED');
  assert.equal(classifyGeminiError({ status: 404, message: 'NOT_FOUND' }).code, 'MODEL_NOT_FOUND');
});

test('Server /api/agents/* endpoints verify, manage profiles, gate seats, and execute live Gemini turns', async () => {
  const tmpReplayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splendor-gemini-test-'));
  let turnCalls = 0;
  const fakeClient = {
    models: {
      generateContent: async ({ contents }) => {
        if (String(contents).includes('readiness')) {
          return { text: '{"ready": true}' };
        }
        turnCalls += 1;
        return {
          text: JSON.stringify({
            actionIndex: 0,
            rationale: '서버 통합 테스트용 Gemini 최적 합법 수입니다.',
          }),
        };
      },
    },
  };

  const srv = createSplendorServer({
    port: 0,
    nodeEnv: 'test',
    replayDir: tmpReplayDir,
    geminiClient: fakeClient,
    geminiTurnDelayMs: 20,
  });

  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let client = null;

  try {
    // 1. Registry lists defaults and reflects configured Gemini client
    const regRes = await fetch(`${baseUrl}/api/agents/registry`);
    assert.equal(regRes.status, 200);
    const regData = await regRes.json();
    assert.equal(regData.ok, true);
    assert.equal(regData.geminiKeyConfigured, true);
    assert.ok(regData.profiles.some((p) => p.id === 'gemini-balanced' && p.verified === false));

    // 2. Rejects creating an agent room with an unverified Gemini seat
    const rejectedRoom = srv.roomManager.createAgentRoom({
      hostPlayerId: 'host_u1',
      hostName: '호스트',
      agentRegistry: srv.agentRegistry,
      seats: [
        { seatType: 'human', name: '호스트', playerId: 'host_u1' },
        { seatType: 'gemini-agent', profileId: 'gemini-balanced', name: '미검증 Gemini' },
      ],
    });
    assert.equal(rejectedRoom.ok, false);
    assert.equal(rejectedRoom.reason, 'unverified-gemini-profile');

    // 3. Verify gemini-4-hydrogen via POST /api/agents/verify
    const verRes = await fetch(`${baseUrl}/api/agents/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: 'gemini-balanced', model: 'gemini-4-hydrogen' }),
    });
    assert.equal(verRes.status, 200);
    const verData = await verRes.json();
    assert.equal(verData.ok, true);
    assert.ok(verData.profiles.some((p) => p.id === 'gemini-balanced' && p.verified === true));

    // 4. Create and delete a custom Gemini profile via REST API
    const createProfRes = await fetch(`${baseUrl}/api/agents/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '베네치아 AI 대부호',
        model: 'gemini-4-hydrogen',
        persona: 'noble-hunter',
        customDirective: '귀족 색상을 집중 수집',
      }),
    });
    assert.equal(createProfRes.status, 201);
    const createdProfData = await createProfRes.json();
    assert.equal(createdProfData.ok, true);
    assert.equal(createdProfData.profile.verified, true);

    // 5. Launch a sandbox spectator room with seat 0 assigned to the verified Gemini profile
    client = ioc(baseUrl, { transports: ['websocket'] });
    await new Promise((resolve) => client.once('connect', resolve));

    const states = [];
    const movedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for Gemini turn execution')), 4000);
      client.on('state-update', (s) => {
        states.push(s);
        if (s.turnSequence >= 2) {
          clearTimeout(timer);
          resolve(s);
        }
      });
    });

    client.emit('start-sandbox', {
      roomId: 'gemini_live_room',
      mode: 'spec',
      count: 3,
      seatAssignments: [
        { seatType: 'gemini-agent', profileId: createdProfData.profile.id, name: createdProfData.profile.name },
        { seatType: 'builtin-ai' },
        { seatType: 'builtin-ai' },
      ],
    });

    const afterMoveState = await movedPromise;
    assert.equal(afterMoveState.players[0].seatType, 'gemini-agent');
    assert.equal(afterMoveState.players[0].name, '베네치아 AI 대부호');
    assert.ok(turnCalls >= 1, 'Expected mocked Gemini client to be called for seat 0 turn');

    const room = srv.roomManager.getRoom('sandbox:gemini_live_room');
    assert.ok(room?.matchRecorder?.turns?.length >= 1);
    assert.match(room.matchRecorder.turns[0].rationale || '', /Gemini 최적 합법 수/);

    // 6. Delete custom profile
    const delRes = await fetch(`${baseUrl}/api/agents/profiles/${encodeURIComponent(createdProfData.profile.id)}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const delData = await delRes.json();
    assert.equal(delData.ok, true);
    assert.ok(!delData.profiles.some((p) => p.id === createdProfData.profile.id));
  } finally {
    client?.disconnect();
    await srv.close();
    fs.rmSync(tmpReplayDir, { recursive: true, force: true });
  }
});

test('Gemini hardening: strict ready/actionIndex validation, CSRF/admin token/rate limit, no global downgrade DoS, and anti-deadlock fallback', async () => {
  // 1. Strict JSON & ready:true check in verifyGeminiConnection
  const badReady = await verifyGeminiConnection({
    model: 'gemini-4-hydrogen',
    client: { models: { generateContent: async () => ({ text: '{"ready": false}' }) } },
  });
  assert.equal(badReady.ok, false);
  assert.equal(badReady.code, 'NOT_READY');

  const nonJsonReady = await verifyGeminiConnection({
    model: 'gemini-4-hydrogen',
    client: { models: { generateContent: async () => ({ text: 'not-json' }) } },
  });
  assert.equal(nonJsonReady.ok, false);
  assert.equal(nonJsonReady.code, 'INVALID_RESPONSE');

  // 2. Strict actionIndex bounds in decideGeminiMove (never silently substitutes index 0)
  const g = new SplendorGame();
  g.addPlayer('g1', 'Gemini', { seatType: 'gemini-agent' });
  g.addPlayer('g2', 'AI', { seatType: 'builtin-ai' });
  g.start();
  const oobDecision = await decideGeminiMove({
    game: g,
    playerId: 'g1',
    profile: { model: 'gemini-4-hydrogen', persona: 'balanced' },
    client: { models: { generateContent: async () => ({ text: '{"actionIndex": 999, "rationale": "bad"}' }) } },
  });
  assert.equal(oobDecision.ok, false);
  assert.equal(oobDecision.code, 'INVALID_ACTION_INDEX');

  // 3. Configurable GEMINI_MODELS override
  const customModels = resolveAllowedGeminiModels('gemini-2.5-flash, gemini-2.5-pro');
  assert.deepEqual(
    customModels.map((m) => m.id),
    ['gemini-2.5-flash', 'gemini-2.5-pro']
  );

  // 4. Server endpoint hardening: Origin CSRF block, AGENT_ADMIN_TOKEN, dedicated verify rate limit, no global downgrade on 429
  const tmpReplayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splendor-gemini-sec-'));
  let failMode = false;
  const mockClient = {
    models: {
      generateContent: async ({ contents }) => {
        if (failMode) {
          const err = new Error('RESOURCE_EXHAUSTED');
          err.status = 429;
          throw err;
        }
        if (String(contents).includes('readiness')) {
          return { text: '{"ready": true}' };
        }
        return { text: '{"actionIndex": 0, "rationale": "ok"}' };
      },
    },
  };

  const srv = createSplendorServer({
    port: 0,
    nodeEnv: 'production',
    replayDir: tmpReplayDir,
    agentAdminToken: 'super-secret-admin-tok',
    agentVerifyRateLimitPerMin: 2,
    geminiClient: mockClient,
    geminiTurnDelayMs: 20,
  });

  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let hostSock = null;

  try {
    // Cross-site Origin blocked with 403
    const csrfRes = await fetch(`${baseUrl}/api/agents/profiles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil-attacker.example',
        authorization: 'Bearer super-secret-admin-tok',
      },
      body: JSON.stringify({ name: 'CSRF Bot' }),
    });
    assert.equal(csrfRes.status, 403);

    // Missing admin token blocked with 401
    const unauthRes = await fetch(`${baseUrl}/api/agents/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-4-hydrogen' }),
    });
    assert.equal(unauthRes.status, 401);

    // Authorized verify succeeds (count = 1)
    const okVerify = await fetch(`${baseUrl}/api/agents/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer super-secret-admin-tok',
      },
      body: JSON.stringify({ model: 'gemini-4-hydrogen' }),
    });
    assert.equal(okVerify.status, 200);
    assert.equal(srv.agentRegistry.getProfile('gemini-balanced').verified, true);

    // Subsequent transient 429 verify MUST NOT globally downgrade already-verified model (count = 2)
    failMode = true;
    const transientFail = await fetch(`${baseUrl}/api/agents/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer super-secret-admin-tok',
      },
      body: JSON.stringify({ model: 'gemini-4-hydrogen' }),
    });
    assert.equal(transientFail.status, 429);
    assert.equal(
      srv.agentRegistry.getProfile('gemini-balanced').verified,
      true,
      'Transient 429 must not globally revoke already-verified model'
    );

    // 3rd verify in 1 minute hits dedicated verify rate limit (429)
    const rateLimited = await fetch(`${baseUrl}/api/agents/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer super-secret-admin-tok',
      },
      body: JSON.stringify({ model: 'gemini-4-hydrogen' }),
    });
    assert.equal(rateLimited.status, 429);

    // 5. Unlimited-clock (agentTurnDurationMs: 0) Agent Room recovers from Gemini 429 instead of deadlocking!
    hostSock = ioc(baseUrl, { transports: ['websocket'] });
    await new Promise((resolve) => hostSock.once('connect', resolve));

    const created = await new Promise((resolve) =>
      hostSock.emit(
        'create-agent-room',
        {
          playerId: 'host_u1',
          name: '방장',
          agentTurnDurationMs: 0,
          seats: [
            { seatType: 'gemini-agent', profileId: 'gemini-balanced', name: 'Gemini 무제한' },
            { seatType: 'human', name: '방장', playerId: 'host_u1' },
          ],
        },
        resolve
      )
    );
    assert.equal(created.ok, true);

    const recoveredTurn = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Unlimited-clock Gemini room deadlocked on 429!')), 3000);
      hostSock.on('state-update', (s) => {
        if (s.status === 'playing' && s.turnSequence >= 2) {
          clearTimeout(t);
          resolve(s);
        }
      });
    });

    hostSock.emit('start-party-game', { roomCode: created.roomCode, hostToken: created.hostToken });
    const afterRecovery = await recoveredTurn;
    assert.equal(afterRecovery.turnSequence, 2);
    assert.equal(afterRecovery.players[afterRecovery.currentPlayerIndex].id, 'host_u1');
    // Verify customDirective is never leaked via state-update agentMeta
    assert.equal(afterRecovery.players[0].agentMeta?.customDirective, undefined);

    // 6. Unattended Gemini-only Agent Room pauses Gemini API calls once all observers disconnect
    failMode = false;
    let unattendedCalls = 0;
    const origGenerate = mockClient.models.generateContent;
    mockClient.models.generateContent = async (args) => {
      unattendedCalls += 1;
      return origGenerate(args);
    };

    const unattendedSock = ioc(baseUrl, { transports: ['websocket'] });
    await new Promise((resolve) => unattendedSock.once('connect', resolve));
    const aiRoom = await new Promise((resolve) =>
      unattendedSock.emit(
        'create-agent-room',
        {
          playerId: 'host_u2',
          name: '방장2',
          seats: [
            { seatType: 'gemini-agent', profileId: 'gemini-balanced', name: 'Gemini A' },
            { seatType: 'gemini-agent', profileId: 'gemini-noble', name: 'Gemini B' },
          ],
        },
        resolve
      )
    );
    assert.equal(aiRoom.ok, true);
    unattendedSock.emit('start-party-game', { roomCode: aiRoom.roomCode, hostToken: aiRoom.hostToken });
    // Immediately disconnect observer -> unattended Gemini calls must stop
    unattendedSock.disconnect();
    await new Promise((r) => setTimeout(r, 80));
    const countAfterDisconnect = unattendedCalls;
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(
      unattendedCalls,
      countAfterDisconnect,
      'Unattended Gemini-only party room must pause billable Gemini calls after observers disconnect'
    );
  } finally {
    hostSock?.disconnect();
    await srv.close();
    fs.rmSync(tmpReplayDir, { recursive: true, force: true });
  }
});
