import test from 'node:test';
import assert from 'node:assert/strict';
import { SplendorGame } from './game.js';
import { LEVEL_1_CARDS, LEVEL_2_CARDS, LEVEL_3_CARDS, NOBLES } from './cards.js';

test('sets up gem bank and nobles according to player count', () => {
  const g2 = new SplendorGame();
  g2.addPlayer('p1', 'Lorenzo');
  g2.addPlayer('p2', 'Beatrice');
  assert.equal(g2.start(), true);
  assert.equal(g2.gems.white, 4);
  assert.equal(g2.gems.gold, 5);
  assert.equal(g2.nobles.length, 3);

  const g4 = new SplendorGame();
  g4.addPlayer('p1', 'A');
  g4.addPlayer('p2', 'B');
  g4.addPlayer('p3', 'C');
  g4.addPlayer('p4', 'D');
  assert.equal(g4.start(), true);
  assert.equal(g4.gems.red, 7);
  assert.equal(g4.nobles.length, 5);
});

test('takes 3 distinct gems and enforces >10 gem return before advancing turn', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  // Give p1 9 gems first
  game.players[0].gems.white = 5;
  game.players[0].gems.blue = 4;

  const res = game.takeThreeGems('p1', ['green', 'red', 'black']);
  assert.equal(res.success, true);
  // Total is now 12 (> 10), so turn stays on p1 and requiresGemReturn is true
  assert.equal(game.currentPlayerIndex, 0);
  assert.equal(game.players[0].requiresGemReturn, true);

  const ret = game.returnGems('p1', { white: 2, blue: 0, green: 0, red: 0, black: 0, gold: 0 });
  assert.equal(ret.success, true);
  assert.equal(game.players[0].requiresGemReturn, undefined);
  assert.equal(game.currentPlayerIndex, 1);
});

test('reserves card from board or top of deck and grants gold token', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  const initialDeck1 = game.decks[1].length;
  const res = game.reserveCard('p1', null, 1);
  assert.equal(res.success, true);
  assert.equal(game.players[0].reserved.length, 1);
  assert.equal(game.players[0].gems.gold, 1);
  assert.equal(game.decks[1].length, initialDeck1 - 1);
});

test('buys card using permanent discounts and gold joker, then triggers noble visit and victory', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  const card = game.board[3][0];
  // Give p1 discounts and plenty of gold to buy the tier 3 card
  game.players[0].discounts = { white: 4, blue: 4, green: 4, red: 4, black: 4 };
  game.players[0].gems.gold = 5;
  game.players[0].points = 12;

  const buyRes = game.buyCard('p1', card.id);
  assert.equal(buyRes.success, true);
  assert.equal(game.players[0].points >= 15, true);
  // End of round happens after p2 completes turn
  assert.equal(game.status, 'playing');

  // p2 takes 3 gems to complete the round
  const endRound = game.takeThreeGems('p2', ['white', 'blue', 'green']);
  assert.equal(endRound.success, true);
  assert.equal(game.status, 'finished');
  assert.equal(game.winner.id, 'p1');
});

test('returnGems blocks negative gem minting, non-integers, unknown keys, and non-object payloads', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  const p1 = game.players[0];
  p1.gems = { white: 6, blue: 5, green: 0, red: 0, black: 0, gold: 0 };
  p1.requiresGemReturn = true;

  // Negative gold minting cheat: white +5, gold -4 -> sum 1, would leave total 10 while minting 4 gold!
  const negCheat = game.returnGems('p1', { white: 5, gold: -4 });
  assert.equal(negCheat.success, false);
  assert.equal(p1.gems.gold, 0);
  assert.equal(game.gems.gold, 5);

  // Unknown key injection (previously created NaN)
  const unknownKey = game.returnGems('p1', { hacked: 1 });
  assert.equal(unknownKey.success, false);
  assert.equal(p1.gems.hacked, undefined);

  // Float / NaN / null / array payloads
  assert.equal(game.returnGems('p1', { white: 0.5, blue: 0.5 }).success, false);
  assert.equal(game.returnGems('p1', null).success, false);
  assert.equal(game.returnGems('p1', [1]).success, false);
});

test('takeThreeGems and takeTwoGems reject invalid colors, non-arrays, and empty-bank free pass', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  assert.equal(game.takeThreeGems('p1', null).success, false);
  assert.equal(game.takeThreeGems('p1', ['white', 'blue', 'invalid']).success, false);
  assert.equal(game.takeTwoGems('p1', 'invalid').success, false);
  assert.equal(game.gems.invalid, undefined);

  // Empty bank must reject takeThreeGems([]) instead of granting a free pass
  game.gems = { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 5 };
  assert.equal(game.takeThreeGems('p1', []).success, false);
});

test('reserveCard with missing cardId never silently falls back to blind deck draw', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  const initialDeck1 = game.decks[1].length;
  const res = game.reserveCard('p1', 'nonexistent_card_id', 1);
  assert.equal(res.success, false);
  assert.equal(game.decks[1].length, initialDeck1);
  assert.equal(game.players[0].reserved.length, 0);
});

test('checkNobles enforces official max 1 noble per turn rule', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  game.nobles = [
    { id: 'n_a', points: 3, cost: { white: 3 } },
    { id: 'n_b', points: 3, cost: { blue: 3 } },
  ];
  const p1 = game.players[0];
  p1.discounts = { white: 4, blue: 4, green: 0, red: 0, black: 0 };

  const visited = game.checkNobles(p1);
  assert.equal(visited.length, 1);
  assert.equal(p1.nobles.length, 1);
  assert.equal(game.nobles.length, 1);
});

test('endTurn records shared victory in winners array on exact points and card-count tie', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Lorenzo');
  game.addPlayer('p2', 'Cosimo');
  game.start();

  game.players[0].points = 15;
  game.players[0].cards = [{ id: 'c1' }, { id: 'c2' }];
  game.players[1].points = 15;
  game.players[1].cards = [{ id: 'c3' }, { id: 'c4' }];
  game.currentPlayerIndex = 1;

  game.endTurn();
  assert.equal(game.status, 'finished');
  assert.equal(game.winners.length, 2);
  assert.deepEqual(game.winners.map((w) => w.id), ['p1', 'p2']);
});

test('removePlayer keeps currentPlayerIndex valid and clears focus', () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'A');
  game.addPlayer('p2', 'B');
  game.addPlayer('p3', 'C');
  game.start();

  game.setFocus('p3', game.board[1][0].id);
  game.currentPlayerIndex = 2; // p3 active
  assert.equal(game.removePlayer('p3'), true);
  assert.equal(game.currentPlayerIndex, 0);
  assert.ok(game.getCurrentPlayer());
  assert.equal(game.focusMap.p3, undefined);
});

test('official Splendor deck has 90 unique cards (40/30/20) and balanced Tier 3 3-pt 4-color costs', () => {
  assert.equal(LEVEL_1_CARDS.length, 40);
  assert.equal(LEVEL_2_CARDS.length, 30);
  assert.equal(LEVEL_3_CARDS.length, 20);
  assert.equal(NOBLES.length, 10);

  const allCards = [...LEVEL_1_CARDS, ...LEVEL_2_CARDS, ...LEVEL_3_CARDS];
  assert.equal(new Set(allCards.map((c) => c.id)).size, 90);

  const tier3ThreePt = LEVEL_3_CARDS.filter((c) => c.points === 3);
  assert.equal(tier3ThreePt.length, 5);
  for (const card of tier3ThreePt) {
    assert.equal(Object.keys(card.cost).length, 4, `${card.id} should have 4-color cost`);
  }

  // All 10 official nobles must have unique canonical cost signatures and balanced color frequency (5 each)
  const nobleSigs = NOBLES.map((n) =>
    Object.entries(n.cost)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([c, v]) => `${c}:${v}`)
      .join(',')
  );
  assert.equal(new Set(nobleSigs).size, 10, 'All 10 nobles must have unique cost combinations');

  const colorFreq = { white: 0, blue: 0, green: 0, red: 0, black: 0 };
  for (const n of NOBLES) {
    for (const c of Object.keys(n.cost)) {
      colorFreq[c] += 1;
    }
  }
  assert.deepEqual(colorFreq, { white: 5, blue: 5, green: 5, red: 5, black: 5 });
});
