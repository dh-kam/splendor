import portraitMerchantPlayer from '../assets/images/portrait_merchant_player_1795513975972.webp';
import portraitAiLorenzo from '../assets/images/portrait_ai_lorenzo_1795513974870.webp';
import portraitAiBeatrice from '../assets/images/portrait_ai_beatrice_1795513975429.webp';
import portraitAiCosimo from '../assets/images/portrait_ai_cosimo_1795513976101.webp';
import portraitNobleEmperor from '../assets/images/portrait_noble_emperor_1795513973761.webp';
import portraitNobleDuchess from '../assets/images/portrait_noble_duchess.webp';
import cardBackTier1 from '../assets/images/card_back_tier1_1795516577384.webp';
import cardBackTier2 from '../assets/images/card_back_tier2_1795516578799.webp';
import cardBackTier3 from '../assets/images/card_back_tier3_1795516579159.webp';
import {
  resolveNoblePortraitKey,
  resolveNoblePortraitCandidateKeys,
} from './noblePortraits';

export const PUBLIC_BASE =
  typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
    ? import.meta.env.BASE_URL
    : '/';

export function pub(relativePath) {
  const clean = String(relativePath || '').replace(/^\/+/, '');
  return `${PUBLIC_BASE}${clean}`;
}

export const GEM_META = {
  white: { label: '다이아몬드', short: '다이아', en: 'Diamond', symbol: '◆' },
  blue: { label: '사파이어', short: '사파이어', en: 'Sapphire', symbol: '▲' },
  green: { label: '에메랄드', short: '에메랄드', en: 'Emerald', symbol: '■' },
  red: { label: '루비', short: '루비', en: 'Ruby', symbol: '●' },
  black: { label: '오닉스', short: '오닉스', en: 'Onyx', symbol: '✕' },
  gold: { label: '황금 조커', short: '황금', en: 'Gold', symbol: '★' },
};

// Steam Splendor exact vertical chip column order (top -> bottom)
export const STEAM_TOKEN_ORDER = ['gold', 'black', 'red', 'green', 'blue', 'white'];
export const GEM_COLORS = ['white', 'blue', 'green', 'red', 'black'];
export const ALL_GEM_COLORS = ['white', 'blue', 'green', 'red', 'black', 'gold'];

export const PORTRAITS = {
  player: portraitMerchantPlayer,
  lorenzo: portraitAiLorenzo,
  beatrice: portraitAiBeatrice,
  cosimo: portraitAiCosimo,
  emperor: portraitNobleEmperor,
  duchess: portraitNobleDuchess,
};

const PLAYER_PORTRAIT_CYCLE = [
  portraitMerchantPlayer,
  portraitAiLorenzo,
  portraitAiBeatrice,
  portraitAiCosimo,
];

const PRELOADED_PORTRAIT_REFS = [];
let portraitsPreloaded = false;

export function preloadTabletopPortraits() {
  if (portraitsPreloaded || typeof window === 'undefined' || typeof Image === 'undefined') {
    return;
  }
  portraitsPreloaded = true;
  const urls = Array.from(new Set(Object.values(PORTRAITS).filter(Boolean)));
  for (const url of urls) {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    if (typeof img.decode === 'function') {
      img.decode().catch(() => {});
    }
    PRELOADED_PORTRAIT_REFS.push(img);
  }
}

export function getPlayerPortrait(player, index = 0) {
  if (!player) return portraitMerchantPlayer;
  if (!player.isAi) return portraitMerchantPlayer;
  if (player.name?.includes('로렌초') || player.id === 'sandbox_ai1') return portraitAiLorenzo;
  if (player.name?.includes('베아트리체') || player.id === 'sandbox_ai2') return portraitAiBeatrice;
  if (player.name?.includes('코시모') || player.id === 'sandbox_ai3') return portraitAiCosimo;
  const safeIndex = typeof index === 'number' && Number.isFinite(index)
    ? ((Math.trunc(index) % PLAYER_PORTRAIT_CYCLE.length) + PLAYER_PORTRAIT_CYCLE.length) % PLAYER_PORTRAIT_CYCLE.length
    : 0;
  return PLAYER_PORTRAIT_CYCLE[safeIndex];
}

export function getNoblePortrait(noble, index = 0) {
  const key = resolveNoblePortraitKey(noble, index);
  return PORTRAITS[key] || portraitNobleDuchess;
}

const NOBLE_CANDIDATE_CACHE = new Map();

export function getNoblePortraitCandidates(noble, index = 0) {
  const cacheKey = `${noble?.id || ''}:${index}`;
  const cached = NOBLE_CANDIDATE_CACHE.get(cacheKey);
  if (cached) return cached;
  const keys = resolveNoblePortraitCandidateKeys(noble, index);
  const urls = Array.from(new Set(keys.map((key) => PORTRAITS[key]).filter(Boolean)));
  if (NOBLE_CANDIDATE_CACHE.size < 128) {
    NOBLE_CANDIDATE_CACHE.set(cacheKey, urls);
  }
  return urls;
}

const CARD_ART_MAP = {
  1: {
    white: { img: pub('images/mine.webp'), pos: 'center 40%' },
    blue: { img: pub('images/caravan.webp'), pos: 'center 45%' },
    green: { img: pub('images/mine.webp'), pos: '75% 30%' },
    red: { img: pub('images/caravan.webp'), pos: '20% 50%' },
    black: { img: pub('images/gem_cutter.webp'), pos: 'center 35%' },
  },
  2: {
    white: { img: pub('images/ship.webp'), pos: 'center 45%' },
    blue: { img: pub('images/gem_cutter.webp'), pos: 'center 35%' },
    green: { img: pub('images/caravan.webp'), pos: '65% 40%' },
    red: { img: pub('images/gem_cutter.webp'), pos: '25% 40%' },
    black: { img: pub('images/ship.webp'), pos: '80% 45%' },
  },
  3: {
    white: { img: pub('images/jewelry_shop.webp'), pos: 'center 40%' },
    blue: { img: pub('images/ship.webp'), pos: '35% 35%' },
    green: { img: pub('images/jewelry_shop.webp'), pos: '75% 40%' },
    red: { img: pub('images/gem_cutter.webp'), pos: '60% 35%' },
    black: { img: pub('images/jewelry_shop.webp'), pos: '20% 45%' },
  },
};

const CARD_TINT_MAP = {
  white: 'rgba(226, 232, 240, 0.10)',
  blue: 'rgba(30, 82, 168, 0.18)',
  green: 'rgba(18, 118, 72, 0.16)',
  red: 'rgba(168, 32, 32, 0.16)',
  black: 'rgba(54, 30, 20, 0.22)',
};

const CARD_ART_STYLE_CACHE = new Map();

export function getCardArtStyle(card) {
  if (!card || card.id === 'secret') return undefined;
  const cacheKey = `${card.level || 0}:${card.color || ''}`;
  const cached = CARD_ART_STYLE_CACHE.get(cacheKey);
  if (cached) return cached;
  const entry = CARD_ART_MAP[card.level]?.[card.color] || {
    img: pub('images/jewelry_shop.webp'),
    pos: 'center',
  };
  const tint = CARD_TINT_MAP[card.color] || 'rgba(16, 10, 14, 0.08)';
  const style = {
    backgroundImage: `linear-gradient(180deg, ${tint} 20%, rgba(16, 10, 14, 0.22) 72%, rgba(12, 7, 11, 0.66) 100%), url(${entry.img})`,
    backgroundPosition: entry.pos,
  };
  CARD_ART_STYLE_CACHE.set(cacheKey, style);
  return style;
}

export const CARD_BACK_ART = {
  1: {
    img: cardBackTier1,
    size: '125% 121%',
    pos: 'center center',
  },
  2: {
    img: cardBackTier2,
    size: '116% 112%',
    pos: 'center center',
  },
  3: {
    img: cardBackTier3,
    size: '133% 127%',
    pos: 'center center',
  },
};

const CARD_BACK_STYLE_CACHE = new Map();

export function getCardBackStyle(tier = 1) {
  const cached = CARD_BACK_STYLE_CACHE.get(tier);
  if (cached) return cached;
  const entry = CARD_BACK_ART[tier] || CARD_BACK_ART[1];
  const style = {
    backgroundImage: `url(${entry.img})`,
    backgroundSize: entry.size,
    backgroundPosition: entry.pos,
    backgroundRepeat: 'no-repeat',
  };
  CARD_BACK_STYLE_CACHE.set(tier, style);
  return style;
}
