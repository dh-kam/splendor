import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAffordCard,
  getCardPaymentBreakdown,
  resolveLiveInspectCard,
} from './cardEconomy.js';

test('canAffordCard accounts for permanent discounts, gold jokers, and secret cards', () => {
  const player = {
    gems: { white: 1, blue: 0, green: 2, red: 0, black: 0, gold: 1 },
    discounts: { white: 2, blue: 1, green: 0, red: 0, black: 0 },
  };

  assert.equal(canAffordCard(player, { id: 'secret', level: 2, color: 'secret' }), false);
  assert.equal(
    canAffordCard(player, { id: 'c1', cost: { white: 3, blue: 2, green: 2 } }),
    true
  );
  assert.equal(
    canAffordCard(player, { id: 'c2', cost: { white: 3, blue: 3, green: 2 } }),
    false
  );
});

test('getCardPaymentBreakdown computes per-color net costs and gold shortfall', () => {
  const player = {
    gems: { white: 1, blue: 1, green: 0, red: 0, black: 0, gold: 2 },
    discounts: { white: 2, blue: 0, green: 1, red: 0, black: 0 },
  };
  const card = { id: 'c3', cost: { white: 3, blue: 2, green: 2 } };
  const breakdown = getCardPaymentBreakdown(player, card);

  assert.equal(breakdown.affordable, true);
  assert.equal(breakdown.goldNeeded, 2);
  assert.equal(breakdown.items.length, 3);
  assert.deepEqual(breakdown.items[0], {
    color: 'white',
    raw: 3,
    discount: 2,
    net: 1,
    held: 1,
    paid: 1,
    shortfall: 0,
  });
  assert.deepEqual(breakdown.items[1], {
    color: 'blue',
    raw: 2,
    discount: 0,
    net: 2,
    held: 1,
    paid: 1,
    shortfall: 1,
  });
  assert.deepEqual(breakdown.items[2], {
    color: 'green',
    raw: 2,
    discount: 1,
    net: 1,
    held: 0,
    paid: 0,
    shortfall: 1,
  });
  assert.deepEqual(breakdown.gemsToPay, {
    white: 1,
    blue: 1,
    green: 0,
    red: 0,
    black: 0,
    gold: 2,
  });
});

test('card affordability and payment breakdown always use actual cost color, never bonus color', () => {
  // Case 1: Sapphire bonus card costing Ruby 3 with Ruby discount 1 + Ruby 2 (0 Sapphire, 0 Gold)
  const sapphireCostRubyCard = {
    id: 'u1_ruby3',
    level: 1,
    color: 'blue',
    points: 0,
    cost: { red: 3 },
  };
  const rubyPlayer = {
    gems: { white: 0, blue: 0, green: 0, red: 2, black: 0, gold: 0 },
    discounts: { white: 0, blue: 0, green: 0, red: 1, black: 0 },
  };
  const rubyBreakdown = getCardPaymentBreakdown(rubyPlayer, sapphireCostRubyCard);
  assert.equal(rubyBreakdown.affordable, true);
  assert.equal(canAffordCard(rubyPlayer, sapphireCostRubyCard), true);
  assert.equal(rubyBreakdown.goldNeeded, 0);
  assert.deepEqual(rubyBreakdown.items, [
    { color: 'red', raw: 3, discount: 1, net: 2, held: 2, paid: 2, shortfall: 0 },
  ]);
  assert.deepEqual(rubyBreakdown.gemsToPay, {
    white: 0,
    blue: 0,
    green: 0,
    red: 2,
    black: 0,
    gold: 0,
  });

  // Case 2: Diamond bonus card costing Emerald 3 while holding Emerald 2 + Gold 1 + Diamond 2 + Sapphire 2
  const diamondCostEmeraldCard = {
    id: 'w1_emerald3',
    level: 1,
    color: 'white',
    points: 0,
    cost: { green: 3 },
  };
  const emeraldPlayer = {
    gems: { white: 2, blue: 2, green: 2, red: 0, black: 0, gold: 1 },
    discounts: { white: 0, blue: 0, green: 0, red: 0, black: 0 },
  };
  const emeraldBreakdown = getCardPaymentBreakdown(emeraldPlayer, diamondCostEmeraldCard);
  assert.equal(emeraldBreakdown.affordable, true);
  assert.equal(emeraldBreakdown.goldNeeded, 1);
  assert.deepEqual(emeraldBreakdown.items, [
    { color: 'green', raw: 3, discount: 0, net: 3, held: 2, paid: 2, shortfall: 1 },
  ]);
  assert.deepEqual(emeraldBreakdown.gemsToPay, {
    white: 0,
    blue: 0,
    green: 2,
    red: 0,
    black: 0,
    gold: 1,
  });
});

test('resolveLiveInspectCard returns authoritative live reserved or board card by id', () => {
  const liveReserved = { id: 'u1_res', level: 1, color: 'blue', points: 0, cost: { red: 3 } };
  const liveBoard = { id: 'w1_mkt', level: 1, color: 'white', points: 0, cost: { green: 3 } };
  const gameState = { board: { 1: [liveBoard], 2: [], 3: [] } };
  const player = { reserved: [liveReserved] };

  const staleReserved = { id: 'u1_res', level: 1, color: 'blue', points: 0, cost: { blue: 3 } };
  const resolvedRes = resolveLiveInspectCard(gameState, player, {
    card: staleReserved,
    fromReserved: true,
  });
  assert.deepEqual(resolvedRes.cost, { red: 3 });

  const staleBoard = { id: 'w1_mkt', level: 1, color: 'white', points: 0, cost: { white: 3 } };
  const resolvedBoard = resolveLiveInspectCard(gameState, player, {
    card: staleBoard,
    fromReserved: false,
  });
  assert.deepEqual(resolvedBoard.cost, { green: 3 });

  // Removed board card or already-bought reserved card must return null (no ghost modal!)
  assert.equal(
    resolveLiveInspectCard(gameState, player, {
      card: { id: 'removed_card', level: 1, color: 'red', points: 0, cost: { red: 3 } },
      fromReserved: false,
    }),
    null
  );
  assert.equal(
    resolveLiveInspectCard(gameState, player, {
      card: { id: 'already_bought_res', level: 2, color: 'blue', points: 2, cost: { blue: 5 } },
      fromReserved: true,
    }),
    null
  );
});

