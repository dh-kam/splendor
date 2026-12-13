export const NOBLE_PORTRAIT_KEYS = [
  'duchess',
  'emperor',
  'beatrice',
  'cosimo',
  'lorenzo',
  'player',
];

export const NOBLE_PORTRAIT_KEY_BY_ID = {
  n1: 'duchess',
  n2: 'emperor',
  n3: 'beatrice',
  n4: 'cosimo',
  n5: 'lorenzo',
  n6: 'player',
  n7: 'emperor',
  n8: 'duchess',
  n9: 'cosimo',
  n10: 'beatrice',
};

export const NOBLE_FALLBACK_THEMES = {
  duchess: {
    bgTop: '#4c1d3d',
    bgMid: '#2a1026',
    bgBot: '#150814',
    halo: '#f5d08a',
    robe: '#7c1d36',
    trim: '#f3cb78',
    jewel: '#ef4444',
  },
  emperor: {
    bgTop: '#4a1b1b',
    bgMid: '#2b1014',
    bgBot: '#16080b',
    halo: '#fbbf24',
    robe: '#8a1c24',
    trim: '#fde08a',
    jewel: '#f59e0b',
  },
  beatrice: {
    bgTop: '#1d2d4a',
    bgMid: '#121b30',
    bgBot: '#090e1c',
    halo: '#e5c98a',
    robe: '#1e293b',
    trim: '#e7c57c',
    jewel: '#38bdf8',
  },
  cosimo: {
    bgTop: '#163d34',
    bgMid: '#0e2621',
    bgBot: '#071412',
    halo: '#f2cc7b',
    robe: '#0f4c3a',
    trim: '#f0ca78',
    jewel: '#10b981',
  },
  lorenzo: {
    bgTop: '#43182f',
    bgMid: '#280e1d',
    bgBot: '#14060f',
    halo: '#f3cf87',
    robe: '#6d162c',
    trim: '#eec777',
    jewel: '#c084fc',
  },
  player: {
    bgTop: '#2f2442',
    bgMid: '#1b152a',
    bgBot: '#0e0b18',
    halo: '#e9c882',
    robe: '#27203a',
    trim: '#e8c477',
    jewel: '#60a5fa',
  },
};

function safeModulo(value, length) {
  return ((value % length) + length) % length;
}

export function resolveNoblePortraitKey(noble, index = 0) {
  const id = typeof noble?.id === 'string' ? noble.id.trim() : '';
  if (id && Object.prototype.hasOwnProperty.call(NOBLE_PORTRAIT_KEY_BY_ID, id)) {
    return NOBLE_PORTRAIT_KEY_BY_ID[id];
  }
  const numeric = parseInt(id.replace(/\D/g, ''), 10);
  if (Number.isFinite(numeric) && numeric > 0) {
    return NOBLE_PORTRAIT_KEYS[safeModulo(numeric - 1, NOBLE_PORTRAIT_KEYS.length)];
  }
  if (typeof index === 'number' && Number.isFinite(index)) {
    return NOBLE_PORTRAIT_KEYS[safeModulo(Math.trunc(index), NOBLE_PORTRAIT_KEYS.length)];
  }
  return NOBLE_PORTRAIT_KEYS[0];
}

export function resolveNoblePortraitCandidateKeys(noble, index = 0) {
  const primary = resolveNoblePortraitKey(noble, index);
  const rest = NOBLE_PORTRAIT_KEYS.filter((k) => k !== primary);
  return [primary, ...rest];
}

export function getNobleFallbackTheme(noble, index = 0) {
  const key = resolveNoblePortraitKey(noble, index);
  return NOBLE_FALLBACK_THEMES[key] || NOBLE_FALLBACK_THEMES.duchess;
}
