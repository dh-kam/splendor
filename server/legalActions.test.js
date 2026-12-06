import test from 'node:test';
import assert from 'node:assert/strict';
import { SplendorGame } from './game.js';
import {
  computeLegalActions,
  computeCardPayment,
  buildBroadcastHighlights,
  buildRoleScopedState,
  getRemainingTurnMs,
} from './legalActions.js';

function createPlayingGame() {
  const game = new SplendorGame();
  game.agentTurnDurationMs = 60000;
  game.addPlayer('p1', 'Agent Alpha', { seatType: 'mcp-agent' });
  game.addPlayer('p2', 'Agent Beta', { seatType: 'mcp-agent' });
  game.start();
  return game;
}

test('computeLegalActions returns waiting state for non-active player and full action catalog for active player', () => {
  const game = createPlayingGame();
  const active = game.getCurrentPlayer();
  const other = game.players.find((p) => p.id !== active.id);

  const waiting = computeLegalActions(game, other.id);
  assert.equal(waiting.isMyTurn, false);
  assert.equal(waiting.phase, 'waiting');
  assert.equal(waiting.activePlayerId, active.id);

  const mine = computeLegalActions(game, active.id);
  assert.equal(mine.isMyTurn, true);
  assert.equal(mine.phase, 'action');
  assert.equal(mine.takeThreeRequiredCount, 3);
  assert.equal(mine.takeThreeOptions.length, 10); // C(5,3)
  assert.equal(mine.takeTwoColors.length, 5); // 2-player game starts with 4 of each gem
  assert.equal(mine.canReserve, true);
  assert.equal(mine.willReceiveGoldOnReserve, true);
  assert.equal(mine.reserveBoardCards.length, 12);
  assert.deepEqual(mine.reserveDeckTiers, [1, 2, 3]);
});

test('computeLegalActions detects affordable board and reserved cards and return-gems phase', () => {
  const game = createPlayingGame();
  const active = game.getCurrentPlayer();
  const boardCard = game.board[1][0];
  // 3 of every color + 1 gold = 16 gems total, guaranteed to afford ANY Tier 1 card (max single-color cost is 4)
  active.gems = { white: 3, blue: 3, green: 3, red: 3, black: 3, gold: 1 };

  const pay = computeCardPayment(active, boardCard);
  assert.equal(pay.affordable, true);

  const actions = computeLegalActions(game, active.id);
  assert.ok(actions.buyActions.some((b) => b.cardId === boardCard.id && b.source === 'board'));

  // Force return-gems phase (>10 gems)
  active.requiresGemReturn = true;
  const returnPhase = computeLegalActions(game, active.id);
  assert.equal(returnPhase.phase, 'return-gems');
  assert.equal(returnPhase.requiredGemReturnCount, 6); // 16 - 10
  assert.ok(returnPhase.suggestedGemReturn);
});

test('getRemainingTurnMs returns null for unlimited agent clock and bounded ms for timed clock', () => {
  const game = createPlayingGame();
  const now = game.turnStartedAt + 5000;
  const remaining = getRemainingTurnMs(game, now);
  assert.equal(remaining, 55000);

  game.turnDeadlineAt = null;
  assert.equal(getRemainingTurnMs(game, now), null);
});

test('buildRoleScopedState masks opponent reserved cards for player role and reveals all for commentator role', () => {
  const game = createPlayingGame();
  const [p1, p2] = game.players;
  const secretCardP1 = { id: 'card-secret-1', level: 3, color: 'blue', points: 4, cost: { white: 7 } };
  const secretCardP2 = { id: 'card-secret-2', level: 2, color: 'red', points: 3, cost: { green: 6 } };
  p1.reserved.push(secretCardP1);
  p2.reserved.push(secretCardP2);

  const room = {
    id: 'room-1',
    roomCode: 'ABCD',
    kind: 'party',
    game,
    commentary: [],
    matchRecorder: { turns: [] },
    lastSavedMatchId: null,
  };

  // Player p1 sees own reserve, but p2's reserve is masked
  const p1View = buildRoleScopedState(room, { role: 'player', viewerPlayerId: p1.id });
  assert.equal(p1View.players[0].reserved[0].id, 'card-secret-1');
  assert.equal(p1View.players[1].reserved[0].id, 'secret');
  assert.ok(p1View.legalActions);
  assert.equal(p1View.broadcastHighlights, undefined);

  // Public observer sees neither reserve
  const publicView = buildRoleScopedState(room, { role: 'public' });
  assert.equal(publicView.players[0].reserved[0].id, 'secret');
  assert.equal(publicView.players[1].reserved[0].id, 'secret');

  // Omniscient commentator sees BOTH reserves + broadcast highlights
  const commentatorView = buildRoleScopedState(room, { role: 'commentator' });
  assert.equal(commentatorView.players[0].reserved[0].id, 'card-secret-1');
  assert.equal(commentatorView.players[1].reserved[0].id, 'card-secret-2');
  assert.ok(Array.isArray(commentatorView.broadcastHighlights));
});

test('buildBroadcastHighlights detects ready hidden reserve, 1-away noble, and 15-PV final round', () => {
  const game = createPlayingGame();
  const [p1] = game.players;

  // Ready hidden 4-PV reserve card
  p1.reserved.push({ id: 'res-4pv', level: 3, color: 'black', points: 4, cost: { white: 2 } });
  p1.gems.white = 2;

  // 1 card away from first noble
  const noble = game.nobles[0];
  const entries = Object.entries(noble.cost);
  for (const [color, req] of entries) {
    p1.discounts[color] = req;
  }
  p1.discounts[entries[0][0]] = Math.max(0, entries[0][1] - 1);

  // Cross 15 PV
  p1.points = 15;

  const highlights = buildBroadcastHighlights(game);
  assert.ok(highlights.some((h) => h.type === 'final-round'));
  assert.ok(highlights.some((h) => h.type === 'hidden-reserve-ready' && h.cardId === 'res-4pv'));
  assert.ok(highlights.some((h) => h.type === 'noble-one-away' && h.nobleId === noble.id));
});

test('buildRoleScopedState and buildBroadcastHighlights expose shared victory winners array', () => {
  const game = createPlayingGame();
  const [p1, p2] = game.players;
  p1.points = 15;
  p1.cards = [{ id: 'c1', level: 1, color: 'white', points: 0 }];
  p2.points = 15;
  p2.cards = [{ id: 'c2', level: 1, color: 'blue', points: 0 }];
  game.currentPlayerIndex = 1;
  game.endTurn();

  const room = {
    id: 'room-tie',
    roomCode: 'TIES',
    kind: 'party',
    game,
    commentary: [],
    matchRecorder: { turns: [] },
    lastSavedMatchId: null,
  };

  const state = buildRoleScopedState(room, { role: 'public' });
  assert.equal(state.winners.length, 2);
  assert.deepEqual(
    state.winners.map((w) => w.id),
    ['p1', 'p2']
  );

  const highlights = buildBroadcastHighlights(game);
  const finishHighlight = highlights.find((h) => h.type === 'match-finished');
  assert.ok(finishHighlight);
  assert.ok(finishHighlight.summary.includes('공동 우승'));
});
