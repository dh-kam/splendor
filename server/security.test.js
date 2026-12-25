import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { io as ioc } from 'socket.io-client';
import { createSplendorServer } from './index.js';

function waitForEvent(socket, eventName, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for socket event '${eventName}'`));
    }, timeoutMs);
    const onEvent = (payload) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(eventName, onEvent);
  });
}

function emitWithAck(socket, eventName, payload) {
  return new Promise((resolve) => {
    socket.emit(eventName, payload, (ack) => resolve(ack));
  });
}

test('End-to-end Socket.IO & HTTP adversarial security suite', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splendor-sec-e2e-'));
  const srv = createSplendorServer({
    port: 0,
    nodeEnv: 'production',
    corsOrigin: '*',
    replayDir: tempDir,
  });

  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const connectClient = () =>
    new Promise((resolve, reject) => {
      const s = ioc(baseUrl, { transports: ['websocket'], forceNew: true });
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });

  const sockets = [];
  try {
    // 1. HTTP security headers (including CSP in production) & /api/* JSON 404
    const api404 = await fetch(`${baseUrl}/api/nonexistent-endpoint`);
    assert.equal(api404.status, 404);
    assert.equal(api404.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(api404.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.ok(api404.headers.get('content-security-policy')?.includes("default-src 'self'"));
    assert.equal(api404.headers.get('x-powered-by'), null);
    const body404 = await api404.json();
    assert.equal(body404.ok, false);

    const hostSock = await connectClient();
    const guestSock = await connectClient();
    const attackerSock = await connectClient();
    sockets.push(hostSock, guestSock, attackerSock);

    // 2. Host creates an MCP Agent room (Human host + MCP Agent seat)
    const created = await emitWithAck(hostSock, 'create-agent-room', {
      playerId: 'host_real',
      name: '방장',
      seats: [
        { seatType: 'human', name: '방장', playerId: 'host_real' },
        { seatType: 'mcp-agent', name: '에이전트 알파' },
      ],
    });
    assert.equal(created.ok, true);
    assert.ok(created.roomCode);
    assert.ok(created.hostToken);
    assert.ok(created.commentatorToken);

    const roomCode = created.roomCode;
    const mcpAgentSeat = created.seats.find((s) => s.seatType === 'mcp-agent');

    // 3. Attacker joins as read-only TV, reads public hostId, and tries to steal MCP tokens via get-room-mcp-info
    attackerSock.emit('register-tv', { roomCode });
    const tvState = await waitForEvent(attackerSock, 'state-update');
    assert.equal(tvState.hostId, 'host_real');

    const stolenMcp = await emitWithAck(attackerSock, 'get-room-mcp-info', {
      roomCode,
      playerId: 'host_real',
    });
    assert.equal(stolenMcp.ok, false);
    assert.equal(stolenMcp.reason, 'not-host');

    // Legitimate authenticated host CAN retrieve MCP info
    const legitMcp = await emitWithAck(hostSock, 'get-room-mcp-info', { roomCode });
    assert.equal(legitMcp.ok, true);
    assert.equal(legitMcp.commentatorToken, created.commentatorToken);

    // 4. Attacker cannot overwrite the active roomCode via create-party-room
    const overwriteAttempt = await emitWithAck(attackerSock, 'create-party-room', {
      playerId: 'evil_actor',
      name: 'Evil',
      roomCode,
    });
    assert.equal(overwriteAttempt.ok, false);
    assert.equal(overwriteAttempt.reason, 'room-code-taken');

    // 5. Attacker cannot hijack host's seat via join-party-room without sessionToken
    const hijackAttempt = await emitWithAck(attackerSock, 'join-party-room', {
      roomCode,
      playerId: 'host_real',
      name: 'Hijacker',
    });
    assert.equal(hijackAttempt.ok, false);
    assert.equal(hijackAttempt.reason, 'unauthorized-reconnect');

    // 6. Start game as host, then verify attacker cannot impersonate host or MCP agent on gameplay actions
    hostSock.emit('start-party-game', { roomCode });
    const startedState = await waitForEvent(hostSock, 'state-update');
    assert.equal(startedState.status, 'playing');

    // Attacker (on TV) tries to take gems spoofing host_real's playerId
    const errPromise = waitForEvent(attackerSock, 'error-message');
    attackerSock.emit('take-gems', { playerId: 'host_real', colors: ['white', 'blue', 'green'] });
    await errPromise;

    const room = srv.roomManager.getPartyRoomByCode(roomCode);
    assert.equal(room.game.turnSequence, 1, 'Spoofed action must NOT advance turn');

    // Host takes a legitimate turn so turn moves to MCP Agent
    hostSock.emit('take-gems', { colors: ['white', 'blue', 'green'] });
    const afterHostTurn = await waitForEvent(hostSock, 'state-update');
    assert.equal(afterHostTurn.turnSequence, 2);
    assert.equal(afterHostTurn.players[afterHostTurn.currentPlayerIndex].id, mcpAgentSeat.playerId);

    // Host tries to drive MCP Agent seat via Socket.IO spoofing -> MUST FAIL
    const spoofAgentErr = waitForEvent(hostSock, 'error-message');
    hostSock.emit('take-gems', { playerId: mcpAgentSeat.playerId, colors: ['white', 'blue', 'green'] });
    await spoofAgentErr;
    assert.equal(room.game.turnSequence, 2);

    // 7. Attacker tries to crash server with null/undefined Socket.IO payloads -> server must survive!
    attackerSock.emit('take-gems', null);
    attackerSock.emit('take-two-gems');
    attackerSock.emit('return-gems', null);
    attackerSock.emit('buy-card', 12345);
    attackerSock.emit('join-game', null);
    attackerSock.emit('focus-card', undefined);

    // 8. Production test-reset-game and unauthorized restart-game must be blocked
    const prodResetErr = waitForEvent(hostSock, 'error-message');
    hostSock.emit('test-reset-game', { confirmed: true });
    await prodResetErr;
    assert.equal(room.game.status, 'playing');

    const unauthRestartErr = waitForEvent(attackerSock, 'error-message');
    attackerSock.emit('restart-game', { trigger: 'explicit-user-restart', explicitConfirm: true });
    await unauthRestartErr;
    assert.equal(room.game.status, 'playing');

    // Verify server is still healthy after malformed payload barrage
    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);

    // 9. Verify playerId with DOM selector injection characters is rejected
    const badIdJoin = await emitWithAck(guestSock, 'create-party-room', {
      playerId: 'evil"] .medal',
      name: 'Bad',
    });
    assert.equal(badIdJoin.ok, false);
    assert.equal(badIdJoin.reason, 'invalid-player-id');

    // 10. Spectator/AI-only Agent Room host can reconnect via register-tv and still start using hostToken
    const specHostSock = await connectClient();
    sockets.push(specHostSock);
    const aiOnlyRoom = await emitWithAck(specHostSock, 'create-agent-room', {
      playerId: 'spec_host',
      name: 'Host',
      seats: [
        { seatType: 'mcp-agent', name: 'Bot 1' },
        { seatType: 'mcp-agent', name: 'Bot 2' },
      ],
    });
    assert.equal(aiOnlyRoom.ok, true);
    // Simulate reconnect that drops socket.data.hostRoomId via register-tv
    specHostSock.emit('register-tv', { roomCode: aiOnlyRoom.roomCode });
    await waitForEvent(specHostSock, 'state-update');
    // Host can still start match with hostToken
    specHostSock.emit('start-party-game', { roomCode: aiOnlyRoom.roomCode, hostToken: aiOnlyRoom.hostToken });
    const aiStarted = await waitForEvent(specHostSock, 'state-update');
    assert.equal(aiStarted.status, 'playing');
    specHostSock.emit('leave-tv');

    // 11. Local table join-game ignores client isAi: true and caps 1 lobby seat per socket
    const localSock = await connectClient();
    sockets.push(localSock);
    const j1 = await emitWithAck(localSock, 'join-game', { playerId: 'loc_1', name: 'A', isAi: true });
    assert.equal(j1.ok, true);
    const j2 = await emitWithAck(localSock, 'join-game', { playerId: 'loc_2', name: 'B', isAi: true });
    assert.equal(j2.ok, true);
    const localRoom = srv.roomManager.getLocalRoom();
    assert.equal(localRoom.game.players.length, 1);
    assert.equal(localRoom.game.players[0].id, 'loc_2');
    assert.equal(localRoom.game.players[0].isAi, false);

    // 12. Host leaving an empty lobby party room immediately closes the room (prevents MAX_ROOMS leak)
    const leakSock = await connectClient();
    sockets.push(leakSock);
    const tempParty = await emitWithAck(leakSock, 'create-party-room', {
      playerId: 'temp_host',
      name: 'Temp Host',
    });
    assert.equal(tempParty.ok, true);
    assert.ok(srv.roomManager.getPartyRoomByCode(tempParty.roomCode));
    leakSock.emit('leave-party-room');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(
      srv.roomManager.getPartyRoomByCode(tempParty.roomCode),
      null,
      'Empty lobby party room must be closed immediately when host leaves',
    );

    // 13. Spectator sandbox created by socket A cannot be attached to or reset by socket B
    const sbOwnerSock = await connectClient();
    const sbIntruderSock = await connectClient();
    sockets.push(sbOwnerSock, sbIntruderSock);
    sbOwnerSock.emit('start-sandbox', { mode: 'spec', aiCount: 2, roomId: 'sec_spec_room' });
    const sbState = await waitForEvent(sbOwnerSock, 'state-update');
    assert.equal(sbState.roomId, 'sandbox:sec_spec_room');

    const sbIntruderMissing = waitForEvent(sbIntruderSock, 'sandbox-session-missing');
    sbIntruderSock.emit('register-sandbox', { roomId: 'sec_spec_room' });
    await sbIntruderMissing;

    const sbResetErr = waitForEvent(sbIntruderSock, 'error-message');
    sbIntruderSock.emit('start-sandbox', {
      mode: 'spec',
      aiCount: 2,
      roomId: 'sec_spec_room',
      trigger: 'explicit-user-restart',
      explicitConfirm: true,
    });
    await sbResetErr;

    // 14. Default trustProxy: false blocks X-Forwarded-Host Origin spoofing on /mcp
    const spoofedMcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        origin: 'https://evil.example',
        'x-forwarded-host': 'evil.example',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(spoofedMcpRes.status, 403);

    // 15. PvE sandbox sessionToken anti-hijack, AI hidden reserve masking, and /api/replays ID sanitization
    const pveOwner = await connectClient();
    const pveOwnerReconnect = await connectClient();
    const pveAttacker = await connectClient();
    sockets.push(pveOwner, pveOwnerReconnect, pveAttacker);

    const pveAck = await emitWithAck(pveOwner, 'start-sandbox', {
      roomId: 'sec_pve_hijack_room',
      mode: 'pve',
      count: 3,
      playerId: 'p_victim_999',
      playerName: '피해자 상인',
    });
    assert.equal(pveAck.ok, true);
    assert.ok(pveAck.sessionToken, 'Sandbox must issue an opaque sessionToken');

    // Verify AI reserved cards are masked in PvE state-update while human reserved cards are visible
    const pveRoom = srv.roomManager.getRoom('sandbox:sec_pve_hijack_room');
    pveRoom.game.players[1].reserved.push({ id: 'secret_ai_card', level: 3, color: 'red', points: 5, cost: { white: 7 } });
    pveRoom.game.players[0].reserved.push({ id: 'my_own_card', level: 2, color: 'blue', points: 2, cost: { red: 5 } });
    const maskedPvePromise = waitForEvent(pveOwner, 'state-update');
    pveOwner.emit('register-sandbox', {
      roomId: 'sec_pve_hijack_room',
      playerId: 'p_victim_999',
      sessionToken: pveAck.sessionToken,
    });
    const maskedPve = await maskedPvePromise;
    assert.equal(maskedPve.players[0].reserved[0].id, 'my_own_card');
    assert.equal(maskedPve.players[1].reserved[0].id, 'secret');

    // Attacker with leaked roomId + playerId (but NO sessionToken) MUST BE BLOCKED from register-sandbox & pause
    const hijackMissing = waitForEvent(pveAttacker, 'sandbox-session-missing');
    pveAttacker.emit('register-sandbox', { roomId: 'sec_pve_hijack_room', playerId: 'p_victim_999' });
    await hijackMissing;

    const hijackPause = await emitWithAck(pveAttacker, 'set-turn-clock-pause', {
      roomId: 'sec_pve_hijack_room',
      playerId: 'p_victim_999',
      paused: true,
    });
    assert.equal(hijackPause.ok, false);

    // Legitimate owner reconnecting on a fresh socket WITH sessionToken succeeds!
    const legitReattach = waitForEvent(pveOwnerReconnect, 'state-update');
    pveOwnerReconnect.emit('register-sandbox', {
      roomId: 'sec_pve_hijack_room',
      playerId: 'p_victim_999',
      sessionToken: pveAck.sessionToken,
    });
    const reattachedState = await legitReattach;
    assert.equal(reattachedState.roomId, 'sandbox:sec_pve_hijack_room');

    // Finish match & persist replay -> verify /api/replays strips sandbox roomId and raw persistent playerId
    pveRoom.game.status = 'finished';
    pveRoom.game.winner = pveRoom.game.players[0];
    pveRoom.game.winners = [pveRoom.game.players[0]];
    srv.replayStore.saveMatch({
      ...pveRoom.matchRecorder,
      finishedAt: new Date().toISOString(),
      winner: { id: 'p_victim_999', name: '피해자 상인', points: 15, cardCount: 9 },
      finalStandings: [{ rank: 1, id: 'p_victim_999', name: '피해자 상인', seatType: 'human', points: 15, cardCount: 9 }],
    });
    const replayId = pveRoom.matchRecorder.matchId;

    const replayListRes = await fetch(`${baseUrl}/api/replays`);
    const replayListJson = await replayListRes.json();
    const listed = replayListJson.replays.find((r) => r.matchId === replayId);
    assert.ok(listed);
    assert.equal(listed.roomCode, null);
    assert.ok(!JSON.stringify(listed).includes('p_victim_999'), 'Listing must not leak persistent playerId');

    const replayDetailRes = await fetch(`${baseUrl}/api/replays/${replayId}`);
    const replayDetailJson = await replayDetailRes.json();
    assert.equal(replayDetailJson.replay.roomId, null, 'Public replay must strip sandbox roomId');
    assert.ok(
      !JSON.stringify(replayDetailJson.replay).includes('p_victim_999'),
      'Public replay must anonymize persistent playerId'
    );
    assert.ok(
      !JSON.stringify(replayDetailJson.replay).includes('sec_pve_hijack_room'),
      'Public replay must not leak sandboxRoomId'
    );
  } finally {
    for (const s of sockets) s.disconnect();
    await srv.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
