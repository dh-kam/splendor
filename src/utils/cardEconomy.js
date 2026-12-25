const GEM_COLORS = ['white', 'blue', 'green', 'red', 'black'];

export const EMPTY_RETURN_SELECTION = {
  white: 0,
  blue: 0,
  green: 0,
  red: 0,
  black: 0,
  gold: 0,
};

export function getCardPaymentBreakdown(player, card) {
  const gemsToPay = { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 };
  if (!player || !card || card.id === 'secret') {
    return { items: [], goldNeeded: 0, affordable: false, gemsToPay };
  }
  const items = [];
  let goldNeeded = 0;
  for (const color of GEM_COLORS) {
    const raw = card.cost?.[color] || 0;
    if (raw === 0) continue;
    const discount = player.discounts?.[color] || 0;
    const net = Math.max(0, raw - discount);
    const held = player.gems?.[color] || 0;
    const paid = Math.min(held, net);
    const shortfall = Math.max(0, net - held);
    gemsToPay[color] = paid;
    goldNeeded += shortfall;
    items.push({ color, raw, discount, net, held, paid, shortfall });
  }
  gemsToPay.gold = goldNeeded;
  const affordable = (player.gems?.gold || 0) >= goldNeeded;
  return { items, goldNeeded, affordable, gemsToPay };
}

export function canAffordCard(player, card) {
  return getCardPaymentBreakdown(player, card).affordable;
}

export function resolveLiveInspectCard(gameState, player, inspectCard) {
  const fallback = inspectCard?.card || null;
  if (!fallback || !fallback.id) return null;
  if (inspectCard.fromReserved) {
    if (!Array.isArray(player?.reserved)) return null;
    const liveReserved = player.reserved.find((c) => c && c.id === fallback.id);
    return liveReserved || null;
  }
  const board = gameState?.board;
  if (board) {
    for (const tier of [1, 2, 3]) {
      const liveBoardCard = (board[tier] || []).find((c) => c && c.id === fallback.id);
      if (liveBoardCard) return liveBoardCard;
    }
    return null;
  }
  return fallback;
}
