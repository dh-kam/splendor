import test from 'node:test';
import assert from 'node:assert/strict';
import { canAffordCard, getCardPaymentBreakdown } from './cardEconomy.js';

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
    shortfall: 0,
  });
  assert.deepEqual(breakdown.items[1], {
    color: 'blue',
    raw: 2,
    discount: 0,
    net: 2,
    held: 1,
    shortfall: 1,
  });
  assert.deepEqual(breakdown.items[2], {
    color: 'green',
    raw: 2,
    discount: 1,
    net: 1,
    held: 0,
    shortfall: 1,
  });
});
