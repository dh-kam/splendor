import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager, LOCAL_ROOM_ID, canResetRoom } from './roomManager.js';

test('canResetRoom blocks resets during active playing games unless explicitly authorized', () => {
  const activePlaying = { game: { status: 'playing' }, leftToSetup: false };

  assert.equal(canResetRoom(null).allowed, true);
  assert.equal(canResetRoom({ game: { status: 'lobby' } }).allowed, true);
  assert.equal(canResetRoom({ game: { status: 'finished' } }).allowed, true);

  // Blocked while playing without authorization
  assert.deepEqual(canResetRoom(activePlaying, { trigger: 'unknown' }), {
    allowed: false,
    reason: 'active-game-in-progress',
  });
  assert.deepEqual(canResetRoom(activePlaying, { trigger: 'end-of-game' }), {
    allowed: false,
    reason: 'active-game-in-progress',
  });
  assert.deepEqual(
    canResetRoom(activePlaying, { trigger: 'explicit-user-restart', explicitConfirm: false }),
    { allowed: false, reason: 'active-game-in-progress' }
  );
  assert.deepEqual(
    canResetRoom(activePlaying, { trigger: 'new-match-from-lobby' }),
    { allowed: false, reason: 'active-game-in-progress' }
  );

  // Allowed when returned to setup or explicitly confirmed
  assert.deepEqual(
    canResetRoom({ game: { status: 'playing' }, leftToSetup: true }, { trigger: 'new-match-from-lobby' }),
    { allowed: true, reason: 'returned-to-setup' }
  );
  assert.deepEqual(
    canResetRoom(activePlaying, { trigger: 'explicit-user-restart', explicitConfirm: true }),
    { allowed: true, reason: 'explicit-user-restart' }
  );
});

test('concurrent sandbox rooms stay completely isolated when another player starts or restarts', () => {
  const manager = new RoomManager();

  const roomAId = manager.resolveSandboxRoomId('tab_a', 'p_user_a');
  const roomBId = manager.resolveSandboxRoomId('tab_b', 'p_user_b');
  assert.notEqual(roomAId, roomBId);

  const { room: roomA, reset: resetA } = manager.createOrResetSandboxRoom(roomAId, {
    mode: 'pve',
    count: 3,
    playerId: 'p_user_a',
    playerName: '베네치아 상인 A',
    socketId: 'sock_a',
  });
  assert.equal(resetA, true);

  // Player A takes 3 gems in Room A
  const takeA = roomA.game.takeThreeGems('p_user_a', ['white', 'blue', 'green']);
  assert.equal(takeA.success, true);
  const snapshotBoardA = roomA.game.board[1].map((c) => c.id);
  const snapshotSeqA = roomA.game.turnSequence;

  // Player B starts a brand-new sandbox match in Room B
  const { room: roomB, reset: resetB } = manager.createOrResetSandboxRoom(roomBId, {
    mode: 'pve',
    count: 4,
    playerId: 'p_user_b',
    playerName: '피렌체 상인 B',
    socketId: 'sock_b',
  });
  assert.equal(resetB, true);
  assert.equal(roomB.game.players.length, 4);
  assert.equal(roomB.game.players[0].id, 'p_user_b');

  // Room A MUST be completely untouched: same cards, same gems, same playerId, same turnSequence
  assert.equal(roomA.game.players.length, 3);
  assert.equal(roomA.game.players[0].id, 'p_user_a');
  assert.equal(roomA.game.players[0].gems.white, 1);
  assert.equal(roomA.game.players[0].gems.blue, 1);
  assert.equal(roomA.game.players[0].gems.green, 1);
  assert.equal(roomA.game.turnSequence, snapshotSeqA);
  assert.deepEqual(roomA.game.board[1].map((c) => c.id), snapshotBoardA);

  // Explicitly confirmed restart of Room B must also leave Room A untouched
  const restartB = manager.restartRoom(roomB, {
    trigger: 'explicit-user-restart',
    explicitConfirm: true,
  });
  assert.equal(restartB.reset, true);
  assert.equal(roomA.game.players[0].id, 'p_user_a');
  assert.equal(roomA.game.players[0].gems.white, 1);
  assert.equal(roomA.game.turnSequence, snapshotSeqA);
});

test('active match blocks unauthorized start-sandbox & restart-game resets, preserving board and chips', () => {
  const manager = new RoomManager();
  const roomId = manager.resolveSandboxRoomId('tab_guard', 'p_guard');

  const { room, sessionToken } = manager.createOrResetSandboxRoom(roomId, {
    mode: 'pve',
    count: 3,
    playerId: 'p_guard',
    playerName: '베네치아 상인',
    socketId: 'sock_1',
  });
  assert.ok(sessionToken);

  assert.equal(room.game.takeThreeGems('p_guard', ['white', 'blue', 'green']).success, true);
  const boardSnapshot = [1, 2, 3].map((t) => room.game.board[t].map((c) => c.id));
  const gemsSnapshot = { ...room.game.gems };
  const seqSnapshot = room.game.turnSequence;

  // Attacker on another socket with leaked roomId+playerId but no sessionToken -> MUST BE REJECTED
  const hijackAttempt = manager.createOrResetSandboxRoom(roomId, {
    mode: 'pve',
    count: 3,
    playerId: 'p_guard',
    playerName: 'Hijacker',
    socketId: 'sock_evil',
    trigger: 'explicit-user-restart',
    explicitConfirm: true,
  });
  assert.equal(hijackAttempt.room, null);
  assert.equal(hijackAttempt.reason, 'sandbox-ownership-mismatch');

  // Duplicate start-sandbox while playing without leaving to setup (valid sessionToken) -> MUST BE BLOCKED
  const dupStart = manager.createOrResetSandboxRoom(roomId, {
    mode: 'pve',
    count: 3,
    playerId: 'p_guard',
    playerName: '베네치아 상인',
    socketId: 'sock_2',
    sessionToken,
    trigger: 'new-match-from-lobby',
  });
  assert.equal(dupStart.reset, false);
  assert.equal(dupStart.reason, 'active-game-in-progress');
  assert.deepEqual(
    [1, 2, 3].map((t) => room.game.board[t].map((c) => c.id)),
    boardSnapshot
  );
  assert.deepEqual(room.game.gems, gemsSnapshot);
  assert.equal(room.game.turnSequence, seqSnapshot);

  // Unconfirmed restart-game while playing -> MUST BE BLOCKED
  const blockedRestart = manager.restartRoom(room, { trigger: 'unknown', explicitConfirm: false });
  assert.equal(blockedRestart.reset, false);
  assert.equal(blockedRestart.reason, 'active-game-in-progress');
  assert.equal(room.game.turnSequence, seqSnapshot);

  // Once game finishes (end-of-game rule), restart is allowed cleanly
  room.game.status = 'finished';
  const endGameRestart = manager.restartRoom(room, { trigger: 'end-of-game' });
  assert.equal(endGameRestart.reset, true);
  assert.equal(endGameRestart.reason, 'end-of-game');
  assert.equal(room.game.status, 'playing');
  assert.equal(room.game.turnSequence, 1);

  // Explicit leave-to-setup also authorizes starting a fresh match from setup screen (with valid sessionToken)
  manager.markLeftToSetup(room);
  const freshStart = manager.createOrResetSandboxRoom(roomId, {
    mode: 'pve',
    count: 4,
    playerId: 'p_guard',
    playerName: '베네치아 상인',
    socketId: 'sock_3',
    sessionToken,
    trigger: 'new-match-from-lobby',
  });
  assert.equal(freshStart.reset, true);
  assert.equal(freshStart.reason, 'returned-to-setup');
  assert.equal(room.game.players.length, 4);
});

test('sandbox rooms never interfere with the shared local TV/mobile table room', () => {
  const manager = new RoomManager();
  const localRoom = manager.getLocalRoom();
  assert.equal(localRoom.id, LOCAL_ROOM_ID);
  assert.equal(localRoom.game.addPlayer('m1', '모바일1'), true);
  assert.equal(localRoom.game.addPlayer('m2', '모바일2'), true);
  assert.equal(localRoom.game.start(), true);

  const sbId = manager.resolveSandboxRoomId('tab_solo', 'solo_p1');
  manager.createOrResetSandboxRoom(sbId, {
    mode: 'pve',
    count: 3,
    playerId: 'solo_p1',
    playerName: '솔로',
    socketId: 'sock_solo',
  });

  // Local room stays playing with its exact 2 players
  assert.equal(localRoom.game.status, 'playing');
  assert.deepEqual(
    localRoom.game.players.map((p) => p.id),
    ['m1', 'm2']
  );
});

test('pruneStaleSandboxRooms removes only idle sandbox rooms and preserves active & local rooms', () => {
  const manager = new RoomManager();
  const activeId = manager.resolveSandboxRoomId('active_tab', 'p1');
  const staleId = manager.resolveSandboxRoomId('stale_tab', 'p2');

  const { room: activeRoom } = manager.createOrResetSandboxRoom(activeId, {
    playerId: 'p1',
    playerName: 'A',
  });
  const { room: staleRoom } = manager.createOrResetSandboxRoom(staleId, {
    playerId: 'p2',
    playerName: 'B',
  });
  activeRoom.lastActivityAt = Date.now() - 30 * 60 * 1000;
  staleRoom.lastActivityAt = Date.now() - 30 * 60 * 1000;

  manager.pruneStaleSandboxRooms(new Set([activeId]), 15 * 60 * 1000);

  assert.ok(manager.getRoom(activeId));
  assert.equal(manager.getRoom(staleId), null);
  assert.ok(manager.getRoom(LOCAL_ROOM_ID));
});

test('party room creates room code, seats host + up to 3 guests (max 4), and blocks 5th joiner', () => {
  const manager = new RoomManager();
  const created = manager.createPartyRoom({
    hostPlayerId: 'host_1',
    hostName: '호스트 상인',
    socketId: 'sock_host',
  });
  assert.equal(created.ok, true);
  assert.match(created.roomCode, /^[A-Z0-9]{6}$/);
  assert.equal(created.room.hostId, 'host_1');
  assert.equal(created.room.game.players.length, 1);

  // Up to 3 guests (total 4 players) can join cleanly
  const g1 = manager.joinPartyRoom(created.roomCode, { playerId: 'g1', name: '친구1', socketId: 's1' });
  const g2 = manager.joinPartyRoom(created.roomCode.toLowerCase(), { playerId: 'g2', name: '친구2', socketId: 's2' });
  const g3 = manager.joinPartyRoom(created.roomCode, { playerId: 'g3', name: '친구3', socketId: 's3' });
  assert.equal(g1.ok, true);
  assert.equal(g2.ok, true);
  assert.equal(g3.ok, true);
  assert.equal(created.room.game.players.length, 4);

  // 5th player is rejected
  const g4 = manager.joinPartyRoom(created.roomCode, { playerId: 'g4', name: '초과인원', socketId: 's4' });
  assert.equal(g4.ok, false);
  assert.equal(g4.reason, 'room-full');

  // Reconnecting an existing member without valid sessionToken MUST be rejected (prevents seat hijacking)
  const hijackAttempt = manager.joinPartyRoom(created.roomCode, { playerId: 'g2', name: '해커', socketId: 's_evil' });
  assert.equal(hijackAttempt.ok, false);
  assert.equal(hijackAttempt.reason, 'unauthorized-reconnect');

  // Reconnecting an existing member WITH valid sessionToken is idempotent and succeeds even when full
  const reconnect = manager.joinPartyRoom(created.roomCode, {
    playerId: 'g2',
    name: '친구2',
    socketId: 's2_new',
    sessionToken: g2.sessionToken,
  });
  assert.equal(reconnect.ok, true);
  assert.equal(reconnect.reconnected, true);
  assert.equal(created.room.game.players.length, 4);

  // Non-host or missing requesterId cannot start or add AI; host starts cleanly
  assert.equal(manager.startPartyRoom(created.roomCode, 'g1').reason, 'not-host');
  assert.equal(manager.startPartyRoom(created.roomCode, null).reason, 'not-host');
  assert.equal(manager.startPartyRoom(created.roomCode, '').reason, 'not-host');
  assert.equal(manager.addAiPlayerToPartyRoom(created.roomCode, null).reason, 'not-host');

  const hostStart = manager.startPartyRoom(created.roomCode, 'host_1');
  assert.equal(hostStart.ok, true);
  assert.equal(created.room.game.status, 'playing');

  // Late joiner after start is rejected
  const late = manager.joinPartyRoom(created.roomCode, { playerId: 'late', name: '지각생', socketId: 's_late' });
  assert.equal(late.ok, false);
  assert.equal(late.reason, 'already-started');
});

test('party room host can fill empty seats with AI up to max 4 players and concurrent party rooms stay isolated', () => {
  const manager = new RoomManager();
  const roomA = manager.createPartyRoom({ hostPlayerId: 'hA', hostName: '호스트A', socketId: 'sA' });
  const roomB = manager.createPartyRoom({ hostPlayerId: 'hB', hostName: '호스트B', socketId: 'sB' });
  assert.notEqual(roomA.roomCode, roomB.roomCode);

  const aiAdd = manager.addAiPlayerToPartyRoom(roomA.roomCode, 'hA');
  assert.equal(aiAdd.ok, true);
  assert.equal(roomA.room.game.players.length, 2);
  assert.equal(roomA.room.game.players[1].isAi, true);

  // Room B remains completely unaffected
  assert.equal(roomB.room.game.players.length, 1);
  assert.equal(roomB.room.game.players[0].id, 'hB');
});

test('createPartyRoom & createAgentRoom never overwrite existing roomCode, enforce maxRooms, and closeRoom wakes waiters', async () => {
  const manager = new RoomManager({ maxRooms: 3 }); // includes LOCAL_ROOM_ID
  const r1 = manager.createPartyRoom({ hostPlayerId: 'h1', hostName: 'Host 1', roomCode: 'SAFE99' });
  assert.equal(r1.ok, true);

  // Attempting to overwrite existing roomCode must be rejected
  const dupParty = manager.createPartyRoom({ hostPlayerId: 'evil', hostName: 'Evil', roomCode: 'SAFE99' });
  assert.equal(dupParty.ok, false);
  assert.equal(dupParty.reason, 'room-code-taken');

  const dupAgent = manager.createAgentRoom({ roomCode: 'SAFE99' });
  assert.equal(dupAgent.ok, false);
  assert.equal(dupAgent.reason, 'room-code-taken');

  // Room cap enforced cleanly
  const r2 = manager.createPartyRoom({ hostPlayerId: 'h2', hostName: 'Host 2' });
  assert.equal(r2.ok, true);
  const r3 = manager.createPartyRoom({ hostPlayerId: 'h3', hostName: 'Host 3' });
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, 'server-room-limit');

  // Pending waitForPlayerTurn wakes immediately when room is closed/pruned
  const waitPromise = manager.waitForPlayerTurn(r1.room, 'h1', 20000);
  manager.closeRoom(r1.room);
  const wake = await waitPromise;
  assert.equal(wake.reason, 'room-closed');
});

test('waitForPlayerTurn cleans up immediately on AbortSignal, createAgentRoom supports multi-human open slots & dedupes IDs, and sandbox enforces ownership', async () => {
  const manager = new RoomManager();

  // 1. Multi-human + MCP room leaves 2nd human seat open for real guest join
  const agentRoom = manager.createAgentRoom({
    hostPlayerId: 'host_u1',
    hostName: 'Host',
    seats: [
      { seatType: 'human', name: 'Host', playerId: 'host_u1' },
      { seatType: 'human', name: 'Guest' },
      { seatType: 'mcp-agent', name: 'Bot', playerId: 'host_u1' }, // duplicate ID attempt must be deduped!
    ],
  });
  assert.equal(agentRoom.ok, true);
  assert.equal(agentRoom.room.maxPlayers, 3);
  assert.equal(agentRoom.room.game.players.length, 2); // host + deduped mcp-agent; 1 open human slot remains!
  assert.equal(new Set(agentRoom.room.game.players.map((p) => p.id)).size, 2);

  // Guest can join the open human slot cleanly
  const guestJoin = manager.joinPartyRoom(agentRoom.roomCode, {
    playerId: 'guest_u2',
    name: 'Friend',
    socketId: 's_guest',
  });
  assert.equal(guestJoin.ok, true);
  assert.equal(agentRoom.room.game.players.length, 3);

  // 2. AbortSignal immediately releases turnWaiter slot
  const ac = new AbortController();
  const waitP = manager.waitForPlayerTurn(agentRoom.room, 'host_u1', 25000, { signal: ac.signal });
  assert.equal(agentRoom.room.turnWaiters.size, 1);
  ac.abort();
  const aborted = await waitP;
  assert.equal(aborted.reason, 'aborted');
  assert.equal(agentRoom.room.turnWaiters.size, 0);

  // 3. Another playerId cannot hijack or reset an active sandbox room
  const sbId = manager.resolveSandboxRoomId('private_sb', 'alice');
  const sb = manager.createOrResetSandboxRoom(sbId, {
    mode: 'pve',
    playerId: 'alice',
    playerName: 'Alice',
    socketId: 's_alice',
  });
  assert.equal(sb.reset, true);

  const hijack = manager.createOrResetSandboxRoom(sbId, {
    mode: 'pve',
    playerId: 'mallory',
    playerName: 'Mallory',
    socketId: 's_mallory',
    trigger: 'explicit-user-restart',
    explicitConfirm: true,
  });
  assert.equal(hijack.room, null);
  assert.equal(hijack.reason, 'sandbox-ownership-mismatch');
});

test('3rd-pass hardening: listPublicRooms hides private party rooms, joinAgentSeat validates seatType/status, and spec sandbox enforces socket ownership', () => {
  const manager = new RoomManager();

  // 1. Private party room is hidden from public room listing, while agent room & local table remain listed
  const priv = manager.createPartyRoom({ hostPlayerId: 'h_priv', hostName: 'Private Host', socketId: 's_priv' });
  assert.equal(priv.ok, true);
  const pubAgent = manager.createAgentRoom({
    hostPlayerId: 'h_ag',
    hostName: 'Agent Host',
    seats: [
      { seatType: 'human', name: 'Agent Host', playerId: 'h_ag' },
      { seatType: 'mcp-agent', name: 'Bot Alpha' },
    ],
  });
  assert.equal(pubAgent.ok, true);

  const listedCodes = manager.listPublicRooms().map((r) => r.roomCode).filter(Boolean);
  assert.ok(!listedCodes.includes(priv.roomCode), 'Private party roomCode must NOT be exposed in listPublicRooms');
  assert.ok(listedCodes.includes(pubAgent.roomCode), 'Agent room should remain discoverable');

  // 2. joinAgentSeat rejects non-mcp-agent (human) seats and finished matches
  const humanSeat = pubAgent.seats.find((s) => s.seatType === 'human');
  const humanSeatTry = manager.joinAgentSeat(pubAgent.roomCode, { token: humanSeat.token, agentName: 'SpoofBot' });
  assert.equal(humanSeatTry.ok, false);
  assert.equal(humanSeatTry.reason, 'not-agent-seat');

  const mcpSeat = pubAgent.seats.find((s) => s.seatType === 'mcp-agent');
  pubAgent.room.game.status = 'finished';
  const finishedTry = manager.joinAgentSeat(pubAgent.roomCode, { token: mcpSeat.token, agentName: 'LateBot' });
  assert.equal(finishedTry.ok, false);
  assert.equal(finishedTry.reason, 'match-finished');

  // 3. resolveSandboxRoomId rejects malformed/oversized IDs
  assert.equal(manager.resolveSandboxRoomId('bad room!@#', null), null);
  assert.equal(manager.resolveSandboxRoomId('x'.repeat(100), null), null);

  // 4. Spectator sandbox enforces ownerSocketId ownership
  const specId = manager.resolveSandboxRoomId('spec_room_1', null);
  assert.equal(specId, 'sandbox:spec_room_1');
  const specCreated = manager.createOrResetSandboxRoom(specId, {
    mode: 'spec',
    socketId: 'sock_owner',
  });
  assert.equal(specCreated.reset, true);
  assert.equal(specCreated.room.ownerSocketId, 'sock_owner');

  const specHijack = manager.createOrResetSandboxRoom(specId, {
    mode: 'spec',
    socketId: 'sock_intruder',
    trigger: 'explicit-user-restart',
    explicitConfirm: true,
  });
  assert.equal(specHijack.room, null);
  assert.equal(specHijack.reason, 'sandbox-ownership-mismatch');
});

test('matchEpoch increments on restart & wakes turnAdvance waiters, party AI gets builtin-ai seatType, and MCP-created human seats stay joinable', async () => {
  const manager = new RoomManager();

  // 1. Party AI merchant is classified as seatType='builtin-ai', never 'human'
  const party = manager.createPartyRoom({ hostPlayerId: 'h1', hostName: 'Host', socketId: 's1' });
  const aiAdded = manager.addAiPlayerToPartyRoom(party.roomCode, 'h1');
  assert.equal(aiAdded.ok, true);
  const addedBot = party.room.game.players.find((p) => p.isAi);
  assert.ok(addedBot);
  assert.equal(addedBot.seatType, 'builtin-ai');

  // 2. Restarting a match monotonically increments matchEpoch and wakes waitForTurnAdvance
  manager.startPartyRoom(party.roomCode, 'h1');
  const epochBefore = party.room.matchEpoch;
  party.room.game.turnSequence = 14;
  const waiterPromise = manager.waitForTurnAdvance(party.room, 14, 5000);
  const restarted = manager.restartRoom(party.room, {
    trigger: 'explicit-user-restart',
    explicitConfirm: true,
  });
  assert.equal(restarted.reset, true);
  assert.equal(party.room.matchEpoch, epochBefore + 1);
  assert.equal(party.room.game.turnSequence, 1);
  const woken = await waiterPromise;
  assert.equal(woken.reason, 'match-restarted');

  // 3. MCP createAgentRoom (hostPlayerId=null) with human seat leaves open human slot joinable by real player
  const mcpRoom = manager.createAgentRoom({
    hostPlayerId: null,
    seats: [
      { seatType: 'human', name: '초대할 인간' },
      { seatType: 'mcp-agent', name: 'MCP Bot' },
    ],
  });
  assert.equal(mcpRoom.ok, true);
  assert.equal(mcpRoom.room.maxPlayers, 2);
  assert.equal(mcpRoom.room.game.players.length, 1); // Only MCP Bot seated; human seat is open!
  assert.equal(mcpRoom.seats.some((s) => s.openSlot === true && s.seatType === 'human'), true);

  const realHumanJoin = manager.joinPartyRoom(mcpRoom.roomCode, {
    playerId: 'real_human_1',
    name: '실제 플레이어',
    socketId: 's_real',
  });
  assert.equal(realHumanJoin.ok, true);
  assert.equal(mcpRoom.room.game.players.length, 2);
});


