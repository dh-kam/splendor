import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reconstructReplayFrame,
  validateReplayJson,
  computeClientReplayAnalysis,
  buildSampleDemoReplay,
} from './replayBoardState.js';

test('validateReplayJson accepts valid match replay objects and rejects malformed inputs', () => {
  const sample = buildSampleDemoReplay();
  const ok = validateReplayJson(sample);
  assert.equal(ok.valid, true);
  assert.equal(ok.replay.matchId, sample.matchId);

  // Supports wrapped `{ replay: ... }` shape from /api/replays/:id
  const wrapped = validateReplayJson({ ok: true, replay: sample });
  assert.equal(wrapped.valid, true);
  assert.equal(wrapped.replay.turns.length, sample.turns.length);

  assert.equal(validateReplayJson(null).valid, false);
  assert.equal(validateReplayJson([]).valid, false);
  assert.equal(validateReplayJson({ matchId: 'bad' }).valid, false);
});

test('reconstructReplayFrame steps from initial board (step 0) through each turn with accurate visual diffs', () => {
  const sample = buildSampleDemoReplay();

  // Step 0: Initial board before any turn
  const step0 = reconstructReplayFrame(sample, 0);
  assert.equal(step0.isInitial, true);
  assert.equal(step0.currentTurn, null);
  assert.equal(step0.board.gems.white, 5);
  assert.equal(step0.board.nobles.length, 4);
  assert.equal(step0.players.length, 3);
  assert.equal(step0.players[0].points, 0);
  assert.equal(step0.newCardIds.size, 0);

  // Step 1: Turn 1 takes white, blue, green gems -> bank deltas = -1 each
  const step1 = reconstructReplayFrame(sample, 1);
  assert.equal(step1.isInitial, false);
  assert.equal(step1.actorId, 'demo-p1');
  assert.equal(step1.gemDeltas.white, -1);
  assert.equal(step1.gemDeltas.blue, -1);
  assert.equal(step1.gemDeltas.green, -1);
  assert.equal(step1.gemDeltas.red, 0);
  assert.equal(step1.players[0].totalGems, 3);

  // Step 3: Turn 3 reserves l2-2 -> l2-5 is newly dealt on board + gold -1 + commentary matched
  const step3 = reconstructReplayFrame(sample, 3);
  assert.equal(step3.gemDeltas.gold, -1);
  assert.equal(step3.newCardIds.has('l2-5'), true);
  assert.equal(step3.board.deckCounts[2], 25);
  assert.equal(step3.players[2].reservedCount, 1);
  assert.ok(step3.relevantCommentary);
  assert.equal(step3.relevantCommentary.id, 'c-demo-1');

  // Step 6 (final): Turn 6 buys reserved l2-2 and claims noble n3
  const step6 = reconstructReplayFrame(sample, 6);
  assert.equal(step6.isFinal, true);
  assert.equal(step6.claimedNobleIds.has('n3'), true);
  assert.equal(step6.board.nobles.length, 3);
  assert.equal(step6.players[2].points, 15);
  assert.equal(step6.players[2].nobleIds.includes('n3'), true);
});

test('computeClientReplayAnalysis derives player efficiency metrics and turning points from local JSON', () => {
  const sample = buildSampleDemoReplay();
  const analysis = computeClientReplayAnalysis(sample);

  assert.equal(analysis.matchId, sample.matchId);
  assert.equal(analysis.totalTurns, 6);
  assert.equal(analysis.playerStats.length, 3);
  assert.equal(analysis.playerStats[0].id, 'demo-p3');
  assert.equal(analysis.playerStats[0].finalPoints, 15);
  assert.equal(analysis.playerStats[0].reserveConversionRate, 100);
  assert.ok(analysis.turningPoints.some((tp) => tp.turnNumber === 6 && tp.flags.includes('noble-visit')));
});

test('reconstructReplayFrame matches live server commentary schema (turnSequence + timestamp)', () => {
  const sample = buildSampleDemoReplay();
  // Replace commentary with exact server RoomManager.addCommentary schema (turnSequence + timestamp, no turnNumber/createdAt)
  sample.commentary = [
    {
      id: 'cmt_live_1',
      timestamp: '2026-11-29T12:00:15.500Z',
      author: 'AI 중계진',
      tone: 'hype',
      text: '실시간 서버 스키마 중계 테스트',
      turnSequence: 3,
    },
    {
      id: 'cmt_live_ts',
      timestamp: '2026-11-29T12:00:22.500Z',
      author: 'AI 중계진',
      tone: 'analysis',
      text: '타임스탬프 매칭 테스트',
    },
  ];

  const step3 = reconstructReplayFrame(sample, 3);
  assert.equal(step3.relevantCommentary?.id, 'cmt_live_1');

  const step4 = reconstructReplayFrame(sample, 4);
  assert.equal(step4.relevantCommentary?.id, 'cmt_live_ts');
});

test('reconstructReplayFrame marks gemini-agent seats as AI for proper portrait rendering', () => {
  const replay = {
    matchId: 'gemini_portrait_test',
    initialPlayers: [
      { seatIndex: 0, id: 'seat_1', name: '베네치아 상인', seatType: 'human' },
      { seatIndex: 1, id: 'seat_2', name: 'Gemini 전략가', seatType: 'gemini-agent' },
    ],
    initialBoard: { gems: {}, nobles: [], board: { 1: [], 2: [], 3: [] }, deckCounts: { 1: 0, 2: 0, 3: 0 } },
    turns: [],
    commentary: [],
  };
  const frame = reconstructReplayFrame(replay, 0);
  assert.equal(frame.players[0].isAi, false);
  assert.equal(frame.players[1].isAi, true);
});
