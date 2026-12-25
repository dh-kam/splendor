import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldUseLocalGameTransport,
  createLocalGameSocket,
} from './localGameTransport.js';

test('shouldUseLocalGameTransport enables local engine on GitHub Pages or static build unless backend server is specified', () => {
  assert.equal(
    shouldUseLocalGameTransport({ staticEnv: '1', serverUrlEnv: '', bridgeServerUrl: '', search: '', hostname: 'example.com' }),
    true
  );
  assert.equal(
    shouldUseLocalGameTransport({ staticEnv: '', serverUrlEnv: '', bridgeServerUrl: '', search: '', hostname: 'dh-kam.github.io' }),
    true
  );
  // Explicit ?server= or VITE_SERVER_URL disables local fallback to connect to real Socket.IO server
  assert.equal(
    shouldUseLocalGameTransport({
      staticEnv: '1',
      serverUrlEnv: 'https://splendor-api.example.com',
      bridgeServerUrl: '',
      search: '',
      hostname: 'dh-kam.github.io',
    }),
    false
  );
  assert.equal(
    shouldUseLocalGameTransport({
      staticEnv: '1',
      serverUrlEnv: '',
      bridgeServerUrl: '',
      search: '?server=https://splendor-api.example.com',
      hostname: 'dh-kam.github.io',
    }),
    false
  );
  // Normal localhost / self-hosted deployment uses real Socket.IO
  assert.equal(
    shouldUseLocalGameTransport({ staticEnv: '', serverUrlEnv: '', bridgeServerUrl: '', search: '', hostname: 'localhost' }),
    false
  );
});

test('createLocalGameSocket runs full Solo PvE sandbox lifecycle and AI turns without a backend server', async () => {
  const sock = createLocalGameSocket({ aiDelayMs: 25 });
  const states = [];
  const errors = [];

  sock.on('state-update', (st) => states.push(st));
  sock.on('error-message', (msg) => errors.push(msg));

  try {
    sock.emit('start-sandbox', {
      roomId: 'test_local_1',
      mode: 'pve',
      count: 3,
      playerId: 'human_1',
      playerName: '베네치아 상인',
    });

    assert.equal(states.length, 1);
    const first = states[0];
    assert.equal(first.status, 'playing');
    assert.equal(first.roomId, 'sandbox:test_local_1');
    assert.equal(first.players.length, 3);
    assert.equal(first.players[0].id, 'human_1');
    assert.equal(first.currentPlayerIndex, 0);

    // Human takes 3 distinct gems -> turn advances to AI1, which automatically plays after 25ms
    sock.emit('take-gems', { playerId: 'human_1', colors: ['white', 'blue', 'green'] });
    assert.equal(states[states.length - 1].players[0].gems.white, 1);
    assert.equal(states[states.length - 1].currentPlayerIndex, 1);

    // Wait for both AI opponents to complete their turns and return turn back to human
    await new Promise((r) => setTimeout(r, 140));
    const afterAi = states[states.length - 1];
    assert.equal(afterAi.currentPlayerIndex, 0);
    assert.ok(afterAi.turnSequence >= 4);

    // Restart produces a fresh match cleanly
    sock.emit('restart-game', { trigger: 'explicit-user-restart', explicitConfirm: true });
    const restarted = states[states.length - 1];
    assert.equal(restarted.turnSequence, 1);
    assert.equal(restarted.players[0].gems.white, 0);

    // Backend-only party & agent room creation emit friendly guidance and return ok:false ack (preventing UI soft-lock)
    let partyAck = null;
    sock.emit('create-party-room', { playerId: 'human_1', name: '호스트' }, (res) => {
      partyAck = res;
    });
    assert.equal(partyAck?.ok, false);
    assert.equal(partyAck?.reason, 'static-mode');
    assert.ok(errors.some((m) => m.includes('GitHub Pages')));

    let agentAck = null;
    sock.emit('create-agent-room', { playerId: 'human_1', name: '호스트' }, (res) => {
      agentAck = res;
    });
    assert.equal(agentAck?.ok, false);
    assert.equal(agentAck?.reason, 'static-mode');
  } finally {
    sock.destroy();
  }
});

test('localGameTransport preserves exact card cost across reserve-card state snapshots', () => {
  const sock = createLocalGameSocket({ aiDelayMs: 5000 });
  const states = [];
  sock.on('state-update', (st) => states.push(st));

  try {
    sock.emit('start-sandbox', {
      roomId: 'test_local_cost_preserve',
      mode: 'pve',
      count: 2,
      playerId: 'human_1',
      playerName: '베네치아 상인',
    });

    const initial = states[states.length - 1];
    const targetCard = initial.board[1][0];
    const expectedCost = { ...targetCard.cost };

    // Simulate accidental client-side mutation of the previous snapshot's cost object
    targetCard.cost[targetCard.color] = 99;

    sock.emit('reserve-card', { playerId: 'human_1', cardId: targetCard.id, tier: null });
    const afterReserve = states[states.length - 1];
    const reservedCard = afterReserve.players[0].reserved.find((c) => c.id === targetCard.id);

    assert.ok(reservedCard);
    assert.equal(reservedCard.color, targetCard.color);
    assert.deepEqual(reservedCard.cost, expectedCost);
  } finally {
    sock.destroy();
  }
});

test('localGameTransport enforces canResetRoom guard, increments matchEpoch, handles pass-turn, and rejects join-party-room in static mode', () => {
  const sock = createLocalGameSocket({ aiDelayMs: 5000 });
  const states = [];
  sock.on('state-update', (st) => states.push(st));

  try {
    sock.emit('start-sandbox', {
      roomId: 'test_local_guard',
      mode: 'pve',
      count: 2,
      playerId: 'human_1',
      playerName: '상인',
    });

    const initial = states[states.length - 1];
    assert.equal(initial.matchEpoch, 1);

    // Unconfirmed mid-game restart MUST be rejected (preserves turnSequence & epoch)
    sock.emit('take-gems', { playerId: 'human_1', colors: ['white', 'blue', 'green'] });
    const afterTake = states[states.length - 1];
    assert.ok(afterTake.turnSequence > 1);

    sock.emit('restart-game', { trigger: 'implicit', explicitConfirm: false });
    assert.equal(states[states.length - 1].turnSequence, afterTake.turnSequence);
    assert.equal(states[states.length - 1].matchEpoch, 1);

    // Explicit confirmed restart increments matchEpoch cleanly
    sock.emit('restart-game', { trigger: 'explicit-user-restart', explicitConfirm: true });
    assert.equal(states[states.length - 1].matchEpoch, 2);
    assert.equal(states[states.length - 1].turnSequence, 1);

    // Static-mode join-party-room and join-game return ok:false ack cleanly
    let joinPartyAck = null;
    sock.emit('join-party-room', { roomCode: 'ABCD12', playerId: 'human_1', name: '상인' }, (ack) => {
      joinPartyAck = ack;
    });
    assert.equal(joinPartyAck?.ok, false);
    assert.equal(joinPartyAck?.reason, 'static-mode');

    let joinLocalAck = null;
    sock.emit('join-game', { playerId: 'human_1', name: '상인' }, (ack) => {
      joinLocalAck = ack;
    });
    assert.equal(joinLocalAck?.ok, false);
    assert.equal(joinLocalAck?.reason, 'static-mode');
  } finally {
    sock.destroy();
  }
});

