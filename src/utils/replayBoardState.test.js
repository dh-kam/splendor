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

  // Step 3: Turn 3 reserves l2-2 -> l2-5 is newly dealt on board + gold -1 + commentary matched + reservedCards populated
  const step3 = reconstructReplayFrame(sample, 3);
  assert.equal(step3.gemDeltas.gold, -1);
  assert.equal(step3.newCardIds.has('l2-5'), true);
  assert.equal(step3.board.deckCounts[2], 25);
  assert.equal(step3.deckDeltas[2], -1);
  assert.equal(step3.players[2].reservedCount, 1);
  assert.equal(step3.players[2].reservedCards.length, 1);
  assert.equal(step3.players[2].reservedCards[0].id, 'l2-2');
  assert.ok(step3.relevantCommentary);
  assert.equal(step3.relevantCommentary.id, 'c-demo-1');

  // Step 13: Blind deck reserve from tier 1 -> deckDeltas[1] === -1
  const step13 = reconstructReplayFrame(sample, 13);
  assert.equal(step13.currentTurn.action.type, 'reserve-card');
  assert.equal(step13.currentTurn.action.fromDeck, true);
  assert.equal(step13.deckDeltas[1], -1);

  // Final step: Turn 63 buys reserved l2-2 and legitimately claims noble n3 to reach 15 PV
  const finalStep = reconstructReplayFrame(sample, sample.turns.length);
  assert.equal(finalStep.isFinal, true);
  assert.equal(finalStep.claimedNobleIds.has('n3'), true);
  assert.equal(finalStep.board.nobles.length, 3);
  assert.equal(finalStep.players[2].points, 15);
  assert.equal(finalStep.players[2].nobleIds.includes('n3'), true);
  assert.equal(finalStep.players[2].reservedCards.length, 0);
});

test('computeClientReplayAnalysis derives player efficiency metrics and turning points from local JSON', () => {
  const sample = buildSampleDemoReplay();
  const analysis = computeClientReplayAnalysis(sample);

  assert.equal(analysis.matchId, sample.matchId);
  assert.equal(analysis.totalTurns, sample.turns.filter((t) => t.action?.type !== 'return-gems').length);
  assert.equal(analysis.playerStats.length, 3);
  assert.equal(analysis.playerStats[0].id, 'demo-p3');
  assert.equal(analysis.playerStats[0].finalPoints, 15);
  assert.equal(analysis.playerStats[0].reserveConversionRate, 100);
  const lastTurnNum = sample.turns[sample.turns.length - 1].turnNumber;
  assert.ok(analysis.turningPoints.some((tp) => tp.turnNumber === lastTurnNum && tp.flags.includes('noble-visit')));
});

test('buildSampleDemoReplay strictly obeys Splendor gem conservation and legality on every turn', () => {
  const sample = buildSampleDemoReplay();
  const allColors = ['white', 'blue', 'green', 'red', 'black', 'gold'];

  for (let s = 0; s <= sample.turns.length; s += 1) {
    const frame = reconstructReplayFrame(sample, s);
    for (const color of allColors) {
      const playerSum = frame.players.reduce((sum, p) => sum + (p.gems[color] || 0), 0);
      assert.equal(
        frame.board.gems[color] + playerSum,
        5,
        `Step ${s}: total ${color} gems must stay conserved at 5`
      );
      assert.ok(frame.board.gems[color] >= 0 && frame.board.gems[color] <= 5);
    }
    for (const p of frame.players) {
      assert.ok(p.totalGems <= 10, `Step ${s}: ${p.id} held ${p.totalGems} > 10 gems`);
    }
  }
});

test('validateReplayJson rejects malformed elements, oversized arrays, and sanitizes React-breaking objects', () => {
  assert.equal(validateReplayJson({ turns: [null] }).valid, false);
  assert.equal(validateReplayJson({ turns: [{ action: 'not-an-object' }] }).valid, false);
  assert.equal(validateReplayJson({ turns: Array.from({ length: 1001 }, () => ({})) }).valid, false);

  const sanitized = validateReplayJson({
    matchId: 'edge_case',
    initialBoard: {
      gems: { white: 5 },
      nobles: [null, { id: 'n1', points: 3, cost: { white: 3 } }],
      board: { 1: [null], 2: [], 3: [] },
      deckCounts: { 1: 10, 2: 10, 3: 10 },
    },
    commentary: [null, { text: { malicious: 'object' } }, { text: '정상 해설', turnNumber: 1 }],
    turns: [
      {
        turnNumber: 1,
        actorId: 'p1',
        actorName: { bad: 'object' },
        action: { type: 'take-gems', colors: 'not-array' },
        rationale: ['bad-array'],
      },
    ],
    winners: [
      { id: 'p1', name: '공동1', points: 15, cardCount: 10 },
      { id: 'p2', name: '공동2', points: 15, cardCount: 10 },
    ],
  });

  assert.equal(sanitized.valid, true);
  assert.equal(sanitized.replay.initialBoard.nobles.length, 1);
  assert.equal(sanitized.replay.commentary.length, 1);
  assert.equal(typeof sanitized.replay.turns[0].actorName, 'string');
  assert.deepEqual(sanitized.replay.turns[0].action.colors, []);
  assert.equal(sanitized.replay.turns[0].rationale, null);
  assert.equal(sanitized.replay.winners.length, 2);

  // Must not throw when reconstructing frame or analyzing sanitized replay
  const frame = reconstructReplayFrame(sanitized.replay, 1);
  assert.ok(frame);
  const analysis = computeClientReplayAnalysis(sanitized.replay);
  assert.equal(analysis.winners.length, 2);
});

test('computeClientReplayAnalysis applies fewest-cards tie-breaker, tied ranks, and excludes return-gems from turn count', () => {
  const replay = {
    matchId: 'tie_break_test',
    initialPlayers: [
      { seatIndex: 0, id: 'p1', name: '많은카드', seatType: 'human' },
      { seatIndex: 1, id: 'p2', name: '적은카드A', seatType: 'human' },
      { seatIndex: 2, id: 'p3', name: '적은카드B', seatType: 'human' },
    ],
    initialBoard: { gems: {}, nobles: [], board: { 1: [], 2: [], 3: [] }, deckCounts: { 1: 0, 2: 0, 3: 0 } },
    turns: [
      {
        turnNumber: 1,
        actorId: 'p1',
        actorName: '많은카드',
        action: { type: 'buy-card', card: { id: 'c1', level: 3, color: 'blue', points: 4 } },
        postActor: { points: 15, cardCount: 12, gems: {} },
      },
      {
        turnNumber: 1,
        actorId: 'p1',
        actorName: '많은카드',
        action: { type: 'return-gems', gemCounts: { white: 1 } },
        postActor: { points: 15, cardCount: 12, gems: {} },
      },
      {
        turnNumber: 2,
        actorId: 'p2',
        actorName: '적은카드A',
        action: { type: 'buy-card', card: { id: 'c2', level: 3, color: 'green', points: 4 } },
        postActor: { points: 15, cardCount: 9, gems: {} },
      },
      {
        turnNumber: 3,
        actorId: 'p3',
        actorName: '적은카드B',
        action: { type: 'buy-card', card: { id: 'c3', level: 3, color: 'red', points: 4 } },
        postActor: { points: 15, cardCount: 9, gems: {} },
      },
    ],
    commentary: [],
  };

  const analysis = computeClientReplayAnalysis(replay);
  assert.equal(analysis.totalTurns, 3);
  assert.equal(analysis.totalSteps, 4);
  assert.equal(analysis.playerStats[0].rank, 1);
  assert.equal(analysis.playerStats[1].rank, 1);
  assert.equal(analysis.playerStats[2].id, 'p1');
  assert.equal(analysis.playerStats[2].rank, 3);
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
