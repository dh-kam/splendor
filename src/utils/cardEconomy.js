const GEM_COLORS = ['white', 'blue', 'green', 'red', 'black'];

export const EMPTY_RETURN_SELECTION = {
  white: 0,
  blue: 0,
  green: 0,
  red: 0,
  black: 0,
  gold: 0,
};

export function canAffordCard(player, card) {
  if (!player || !card || card.id === 'secret') return false;
  let goldNeeded = 0;
  for (const color of GEM_COLORS) {
    const cost = card.cost?.[color] || 0;
    const discount = player.discounts?.[color] || 0;
    const net = Math.max(0, cost - discount);
    const held = player.gems?.[color] || 0;
    if (held < net) {
      goldNeeded += net - held;
    }
  }
  return (player.gems?.gold || 0) >= goldNeeded;
}

export function getCardPaymentBreakdown(player, card) {
  if (!player || !card) return { items: [], goldNeeded: 0, affordable: false };
  const items = [];
  let goldNeeded = 0;
  for (const color of GEM_COLORS) {
    const raw = card.cost?.[color] || 0;
    if (raw === 0) continue;
    const discount = player.discounts?.[color] || 0;
    const net = Math.max(0, raw - discount);
    const held = player.gems?.[color] || 0;
    const shortfall = Math.max(0, net - held);
    goldNeeded += shortfall;
    items.push({ color, raw, discount, net, held, shortfall });
  }
  const affordable = (player.gems?.gold || 0) >= goldNeeded;
  return { items, goldNeeded, affordable };
}
