import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SplendorGame } from './game.js';
import {
  ReplayStore,
  isValidMatchId,
  resolveSafeReplayPath,
  createMatchRecorder,
  capturePreActionContext,
  recordTurnAction,
  finalizeMatchRecord,
  analyzeMatchReplay,
  sanitizeReplayForPublic,
} from './replayStore.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'splendor-replays-test-'));
}

test('isValidMatchId and resolveSafeReplayPath block path traversal attempts', () => {
  assert.equal(isValidMatchId('spl_ABCD_20260101_a1b2c3'), true);
  assert.equal(isValidMatchId('../etc/passwd'), false);
  assert.equal(isValidMatchId('foo/bar'), false);
  assert.equal(isValidMatchId('a..b'), false);
  assert.equal(isValidMatchId('ab'), false);

  const base = makeTempDir();
  try {
    assert.ok(resolveSafeReplayPath(base, 'spl_valid_1234.json'));
    assert.equal(resolveSafeReplayPath(base, '../escape.json'), null);
    assert.equal(resolveSafeReplayPath(base, 'sub/nested.json'), null);
    assert.equal(resolveSafeReplayPath(base, '..\\win.json'), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('ReplayStore saves, lists, retrieves, enforces retention cap, and deletes matches safely', () => {
  const base = makeTempDir();
  try {
    const store = new ReplayStore(base, { maxReplays: 2 });

    const mkReplay = (id, winnerName) => ({
      schemaVersion: 1,
      matchId: id,
      roomCode: 'RM01',
      mode: 'agent',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      initialPlayers: [{ id: 'p1', name: winnerName, seatType: 'mcp-agent' }],
      finalStandings: [{ rank: 1, id: 'p1', name: winnerName, seatType: 'mcp-agent', points: 15, cardCount: 9 }],
      winner: { id: 'p1', name: winnerName, points: 15, cardCount: 9 },
      turns: [],
      commentary: [],
    });

    store.saveMatch(mkReplay('match_0001', 'Alpha'));
    store.saveMatch(mkReplay('match_0002', 'Beta'));
    store.saveMatch(mkReplay('match_0003', 'Gamma')); // exceeds maxReplays=2 -> match_0001 evicted

    const list = store.listMatches();
    assert.equal(list.length, 2);
    assert.equal(list[0].matchId, 'match_0003');
    assert.equal(list[1].matchId, 'match_0002');
    assert.equal(store.getMatch('match_0001'), null);
    assert.equal(store.getMatch('match_0003')?.winner?.name, 'Gamma');
    assert.equal(store.getMatch('../match_0003'), null);

    assert.equal(store.deleteMatch('match_0002'), true);
    assert.equal(store.listMatches().length, 1);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Match recorder + analyzeMatchReplay computes efficiency metrics, missed high-PV buys, and turning points', () => {
  const game = new SplendorGame();
  game.agentTurnDurationMs = 60000;
  game.addPlayer('p1', 'Agent Alpha', { seatType: 'mcp-agent', agentMeta: { model: 'gemini' } });
  game.addPlayer('p2', 'Agent Beta', { seatType: 'mcp-agent', agentMeta: { model: 'claude' } });
  game.start();

  const room = { id: 'replay-room', roomCode: 'RPLY', kind: 'party', mode: 'agent', game, commentary: [] };
  const recorder = createMatchRecorder(room);

  // Turn 1: p1 has enough gems to buy a high-PV card (3 PV), but chooses to take 3 gems instead -> missed-high-pv-buy!
  const p1 = game.players[0];
  const highCard = { id: 'high-3pv', level: 2, color: 'blue', points: 3, cost: { white: 1 } };
  game.board[2][0] = highCard;
  p1.gems.white = 1;

  const pre1 = capturePreActionContext(game, p1.id);
  const res1 = game.takeThreeGems(p1.id, ['blue', 'green', 'red']);
  assert.equal(res1.success, true);
  const entry1 = recordTurnAction(recorder, game, pre1, {
    actorId: p1.id,
    action: res1.action,
    rationale: 'Collecting diverse gems first',
  });
  assert.ok(entry1.strategicFlags.includes('missed-high-pv-buy'));
  assert.equal(entry1.rationale, 'Collecting diverse gems first');

  // Turn 2: p2 reserves a card
  const p2 = game.players[1];
  const targetReserve = game.board[1][0];
  const pre2 = capturePreActionContext(game, p2.id);
  const res2 = game.reserveCard(p2.id, targetReserve.id);
  assert.equal(res2.success, true);
  recordTurnAction(recorder, game, pre2, {
    actorId: p2.id,
    action: res2.action,
    rationale: 'Securing cheap Tier-1 discount',
  });

  // Turn 3: p1 now buys highCard (+3 PV, and let's bump to 15 to trigger final-round-trigger)
  p1.points = 12;
  const pre3 = capturePreActionContext(game, p1.id);
  const res3 = game.buyCard(p1.id, highCard.id);
  assert.equal(res3.success, true);
  const entry3 = recordTurnAction(recorder, game, pre3, {
    actorId: p1.id,
    action: res3.action,
    visitedNobles: res3.visitedNobles || [],
  });
  assert.ok(entry3.strategicFlags.includes('high-pv-buy'));
  assert.ok(entry3.strategicFlags.includes('final-round-trigger'));

  finalizeMatchRecord(recorder, room);
  const analysis = analyzeMatchReplay(recorder);

  assert.equal(analysis.matchId, recorder.matchId);
  assert.equal(analysis.totalTurns, 3);
  const p1Stats = analysis.playerStats.find((s) => s.id === p1.id);
  assert.ok(p1Stats);
  assert.equal(p1Stats.missedHighPvBuys, 1);
  assert.equal(p1Stats.actionCounts['buy-card'], 1);
  assert.equal(p1Stats.actionCounts['take-gems'], 1);
  assert.ok(p1Stats.recommendations.length > 0);
  assert.ok(analysis.turningPoints.some((tp) => tp.flags.includes('final-round-trigger')));
  assert.ok(analysis.turningPoints.some((tp) => tp.flags.includes('missed-high-pv-buy')));
});

test('recordTurnAction keeps roundNumber aligned when return-gems micro-steps occur', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'A');
  game.addPlayer('p2', 'B');
  game.start();

  const room = { id: 'rnd-room', roomCode: 'RND1', kind: 'party', mode: 'party', game, commentary: [] };
  const recorder = createMatchRecorder(room);

  // Round 1, p1 starts with 9 gems -> takes 3 -> triggers return-gems -> returns 2
  game.players[0].gems = { white: 5, blue: 4, green: 0, red: 0, black: 0, gold: 0 };
  const pre1 = capturePreActionContext(game, 'p1');
  const r1 = game.takeThreeGems('p1', ['green', 'red', 'black']);
  const t1 = recordTurnAction(recorder, game, pre1, { actorId: 'p1', action: r1.action });
  assert.equal(t1.roundNumber, 1);

  const preRet = capturePreActionContext(game, 'p1');
  const rRet = game.returnGems('p1', { white: 2, blue: 0, green: 0, red: 0, black: 0, gold: 0 });
  const tRet = recordTurnAction(recorder, game, preRet, { actorId: 'p1', action: rRet.action });
  assert.equal(tRet.roundNumber, 1);

  // Still Round 1 for p2's first turn (must NOT drift to Round 2!)
  const pre2 = capturePreActionContext(game, 'p2');
  const r2 = game.takeThreeGems('p2', ['white', 'blue', 'green']);
  const t2 = recordTurnAction(recorder, game, pre2, { actorId: 'p2', action: r2.action });
  assert.equal(t2.roundNumber, 1);

  // Round 2 begins on p1's second primary turn
  const pre3 = capturePreActionContext(game, 'p1');
  const r3 = game.reserveCard('p1', null, 1);
  const t3 = recordTurnAction(recorder, game, pre3, { actorId: 'p1', action: r3.action });
  assert.equal(t3.roundNumber, 2);
});

test('ReplayStore async methods cache reads and sanitizeReplayForPublic anonymizes IDs while preserving analysis', async () => {
  const base = makeTempDir();
  try {
    const store = new ReplayStore(base);
    const replay = {
      schemaVersion: 1,
      matchId: 'match_async_san_1',
      roomId: 'sandbox:sb_secret_tab',
      roomCode: 'PRIV99',
      mode: 'party',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      initialPlayers: [
        { seatIndex: 0, id: 'p_real_user', name: 'Alice', seatType: 'human' },
        { seatIndex: 1, id: 'gemini_1', name: 'Gemini', seatType: 'gemini-agent', agentMeta: { model: 'gemini-4-hydrogen', customDirective: 'secret-prompt' } },
      ],
      finalStandings: [
        { rank: 1, id: 'p_real_user', name: 'Alice', seatType: 'human', points: 15, cardCount: 8 },
      ],
      winner: { id: 'p_real_user', name: 'Alice', points: 15, cardCount: 8 },
      turns: [
        {
          turnNumber: 1,
          roundNumber: 1,
          actorId: 'p_real_user',
          actorName: 'Alice',
          action: { type: 'take-gems', colors: ['white', 'blue', 'green'] },
          preActor: { id: 'p_real_user', points: 0 },
          postActor: { id: 'p_real_user', points: 0 },
          standingsSnapshot: [{ id: 'p_real_user', name: 'Alice', points: 0, cardCount: 0, totalGems: 3 }],
        },
      ],
      commentary: [],
    };

    store.saveMatch(replay);
    const list = await store.listMatchesAsync();
    assert.equal(list.length, 1);

    const loaded = await store.getMatchAsync('match_async_san_1');
    assert.equal(loaded.matchId, 'match_async_san_1');

    const sanitized = sanitizeReplayForPublic(loaded);
    assert.equal(sanitized.roomId, null);
    assert.equal(sanitized.roomCode, null);
    assert.equal(sanitized.initialPlayers[0].id, 'seat_1');
    assert.equal(sanitized.turns[0].actorId, 'seat_1');
    assert.equal(sanitized.initialPlayers[1].agentMeta.customDirective, undefined);

    const analysis1 = await store.getPublicMatchAnalysisAsync('match_async_san_1');
    const analysis2 = await store.getPublicMatchAnalysisAsync('match_async_san_1');
    assert.equal(analysis1, analysis2, 'Second call should hit in-memory analysis cache');
    assert.equal(analysis1.playerStats[0].id, 'seat_1');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('finalizeMatchRecord assigns tied rank 1 to co-winners and ReplayStore invalidates list cache on saveMatch', async () => {
  const base = makeTempDir();
  try {
    const store = new ReplayStore(base);
    const game = new SplendorGame();
    game.addPlayer('p1', 'CoWin A');
    game.addPlayer('p2', 'CoWin B');
    game.addPlayer('p3', 'RunnerUp');
    game.start();
    game.players[0].points = 15;
    game.players[1].points = 15;
    game.players[2].points = 12;
    game.status = 'finished';
    game.winner = game.players[0];
    game.winners = [game.players[0], game.players[1]];

    const room = { id: 'tie_room', roomCode: 'TIE1', kind: 'party', mode: 'agent', game, commentary: [] };
    const rec = createMatchRecorder(room);
    finalizeMatchRecord(rec, room);

    assert.equal(rec.finalStandings[0].rank, 1);
    assert.equal(rec.finalStandings[1].rank, 1);
    assert.equal(rec.finalStandings[2].rank, 3);
    assert.equal(rec.winners.length, 2);

    // Ensure listMatchesAsync followed by saveMatch never serves stale cache
    const emptyList = await store.listMatchesAsync();
    assert.equal(emptyList.length, 0);
    store.saveMatch(rec);
    const afterSave = await store.listMatchesAsync();
    assert.equal(afterSave.length, 1);
    assert.equal(afterSave[0].matchId, rec.matchId);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

