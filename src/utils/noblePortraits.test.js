import test from 'node:test';
import assert from 'node:assert/strict';
import { NOBLES } from '../../server/cards.js';
import {
  NOBLE_PORTRAIT_KEYS,
  NOBLE_PORTRAIT_KEY_BY_ID,
  resolveNoblePortraitKey,
  resolveNoblePortraitCandidateKeys,
  getNobleFallbackTheme,
} from './noblePortraits.js';

test('every noble defined in server/cards.js has an explicit valid portrait key and full fallback chain', () => {
  assert.ok(NOBLES.length >= 10, 'expected at least 10 nobles');
  const keySet = new Set(NOBLE_PORTRAIT_KEYS);

  for (let i = 0; i < NOBLES.length; i += 1) {
    const noble = NOBLES[i];
    assert.ok(
      Object.prototype.hasOwnProperty.call(NOBLE_PORTRAIT_KEY_BY_ID, noble.id),
      `missing explicit portrait mapping for noble ${noble.id}`,
    );

    const key = resolveNoblePortraitKey(noble, i);
    assert.ok(keySet.has(key), `invalid portrait key "${key}" for noble ${noble.id}`);

    const candidates = resolveNoblePortraitCandidateKeys(noble, i);
    assert.equal(candidates[0], key);
    assert.equal(candidates.length, NOBLE_PORTRAIT_KEYS.length);
    assert.equal(new Set(candidates).size, NOBLE_PORTRAIT_KEYS.length);

    const theme = getNobleFallbackTheme(noble, i);
    assert.ok(theme.bgTop && theme.robe && theme.trim, `incomplete fallback theme for ${noble.id}`);
  }
});

test('unknown or missing noble IDs and negative indices never resolve to undefined', () => {
  for (const [noble, idx] of [
    [null, 0],
    [undefined, -3],
    [{ id: '' }, NaN],
    [{ id: 'custom_99' }, 2],
    [{ id: 'mystery' }, 17],
  ]) {
    const key = resolveNoblePortraitKey(noble, idx);
    assert.ok(NOBLE_PORTRAIT_KEYS.includes(key));
    const candidates = resolveNoblePortraitCandidateKeys(noble, idx);
    assert.equal(candidates.length, NOBLE_PORTRAIT_KEYS.length);
  }
});
