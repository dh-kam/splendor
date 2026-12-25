import { LEVEL_1_CARDS, LEVEL_2_CARDS, LEVEL_3_CARDS, NOBLES } from './cards.js';

function secureRandomInt(max) {
  if (max <= 1) return 0;
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const range = 0x100000000;
    const limit = range - (range % max);
    const buf = new Uint32Array(1);
    let val;
    do {
      globalThis.crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    return val % max;
  }
  return Math.floor(Math.random() * max);
}

function secureRandomHex(byteLen = 5) {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(byteLen);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random()
    .toString(16)
    .slice(2, 2 + byteLen * 2)
    .padEnd(byteLen * 2, '0');
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export const TURN_DURATION_MS = 30000;
export const AUTO_TURN_DURATION_MS = 10000;
export const DEFAULT_AGENT_TURN_DURATION_MS = 60000;
export const TURN_TRANSITION_GRACE_MS = 900;

export const NON_GOLD_COLORS = new Set(['white', 'blue', 'green', 'red', 'black']);
export const ALL_GEM_COLOR_SET = new Set(['white', 'blue', 'green', 'red', 'black', 'gold']);
export const GEM_COLOR_LIST = ['white', 'blue', 'green', 'red', 'black'];

function cloneCard(card) {
  if (!card) return card;
  return {
    ...card,
    cost: card.cost ? { ...card.cost } : {},
  };
}

function cloneNoble(noble) {
  if (!noble) return noble;
  return {
    ...noble,
    cost: noble.cost ? { ...noble.cost } : {},
  };
}

/**
 * Computes exact payment for a card strictly from `card.cost` (never `card.color`):
 * applies permanent bonus discounts per cost color, deducts available gems of each
 * cost color, and covers any remaining shortfall with gold jokers.
 */
export function calculateCardPayment(player, card) {
  const gemsToPay = { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 };
  if (!player || !card || card.id === 'secret') {
    return { affordable: false, gemsToPay, goldRequired: 0 };
  }
  const cost = card.cost || {};
  let goldRequired = 0;

  for (const color of GEM_COLOR_LIST) {
    const cardCost = cost[color] || 0;
    const discount = player.discounts?.[color] || 0;
    const netCost = Math.max(0, cardCost - discount);
    const held = player.gems?.[color] || 0;

    if (held >= netCost) {
      gemsToPay[color] = netCost;
    } else {
      gemsToPay[color] = held;
      goldRequired += netCost - held;
    }
  }

  const affordable = (player.gems?.gold || 0) >= goldRequired;
  gemsToPay.gold = goldRequired;
  return { affordable, gemsToPay, goldRequired };
}

export class SplendorGame {
  constructor() {
    this.status = 'lobby'; // lobby, playing, finished
    this.players = []; // Array of { id, name, gems, cards, discounts, reserved, points, nobles, autoMode, seatType, agentMeta }
    this.currentPlayerIndex = 0;
    this.turnSequence = 0;
    this.matchEpoch = 1;
    this.consecutivePassCount = 0;
    this.turnDurationMs = TURN_DURATION_MS;
    this.agentTurnDurationMs = DEFAULT_AGENT_TURN_DURATION_MS; // 0 = unlimited for MCP agents
    this.turnStartedAt = null;
    this.turnDeadlineAt = null;
    this.turnClockPaused = false;
    this.turnPausedRemainingMs = null;
    this.nobles = [];
    this.decks = {
      1: [],
      2: [],
      3: []
    };
    this.board = {
      1: [],
      2: [],
      3: []
    };
    this.gems = {
      white: 0,
      blue: 0,
      green: 0,
      red: 0,
      black: 0,
      gold: 5
    };
    this.logs = [];
    this.lastTurnInfo = null;
    this.gameCreated = Date.now();
    this.focusMap = {};
    this.winner = null;
    this.winners = [];
  }

  setFocus(playerId, cardId) {
    if (typeof playerId !== 'string' || !this.players.some((p) => p.id === playerId)) {
      return false;
    }
    if (typeof cardId !== 'string' || !cardId.trim() || cardId.length > 32) {
      return false;
    }
    this.focusMap[playerId] = cardId.trim();
    return true;
  }

  clearFocus(playerId) {
    if (typeof playerId !== 'string') return;
    delete this.focusMap[playerId];
  }

  addPlayer(id, name, options = {}) {
    if (this.status !== 'lobby') return false;
    if (this.players.length >= 4) return false;
    if (this.players.some(p => p.id === id)) return false;

    const isAi = Boolean(options.isAi);
    const seatType = options.seatType || (isAi ? 'builtin-ai' : 'human');

    this.players.push({
      id,
      name,
      gems: { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 },
      cards: [],
      discounts: { white: 0, blue: 0, green: 0, red: 0, black: 0 },
      reserved: [],
      points: 0,
      nobles: [],
      autoMode: false,
      isAi: seatType === 'builtin-ai' || seatType === 'gemini-agent',
      seatType,
      agentMeta: options.agentMeta || null,
    });

    this.log(`${name} 상인이 길드에 입장했습니다.`);
    return true;
  }

  resetPlayerForLobby(player) {
    if (!player) return;
    player.gems = { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 };
    player.cards = [];
    player.discounts = { white: 0, blue: 0, green: 0, red: 0, black: 0 };
    player.reserved = [];
    player.points = 0;
    player.nobles = [];
    player.autoMode = false;
    delete player.requiresGemReturn;
  }

  removePlayer(id) {
    const idx = this.players.findIndex(p => p.id === id);
    if (idx !== -1) {
      const removed = this.players[idx];
      const name = removed.name;
      const wasPlaying = this.status === 'playing';
      if (wasPlaying && removed.gems) {
        for (const color of ALL_GEM_COLOR_SET) {
          const held = Number(removed.gems[color]) || 0;
          if (held > 0) {
            this.gems[color] = (this.gems[color] || 0) + held;
          }
        }
      }
      this.players.splice(idx, 1);
      delete this.focusMap[id];
      this.log(`${name} 상인이 퇴장했습니다.`);
      if (wasPlaying && this.players.length < 2) {
        this.status = 'lobby';
        this.currentPlayerIndex = 0;
        this.turnStartedAt = null;
        this.turnDeadlineAt = null;
        this.turnClockPaused = false;
        this.turnPausedRemainingMs = null;
        this.consecutivePassCount = 0;
        this.focusMap = {};
        this.nobles = [];
        this.board = { 1: [], 2: [], 3: [] };
        this.decks = { 1: [], 2: [], 3: [] };
        for (const p of this.players) {
          this.resetPlayerForLobby(p);
        }
        this.log(`인원 부족으로 게임이 종료되었습니다.`);
      } else if (this.players.length > 0) {
        const removedActive = idx === this.currentPlayerIndex;
        let wrappedRound = false;
        if (idx < this.currentPlayerIndex) {
          this.currentPlayerIndex -= 1;
        } else if (this.currentPlayerIndex >= this.players.length) {
          this.currentPlayerIndex = 0;
          wrappedRound = true;
        }
        if (wasPlaying && removedActive) {
          if (wrappedRound) {
            const qualifiers = this.players.filter((p) => p.points >= 15);
            if (qualifiers.length > 0) {
              this.finalizeMatchByStandings(qualifiers, { isStalemate: false });
              return true;
            }
          }
          this.resetTurnClock();
        }
      } else {
        this.currentPlayerIndex = 0;
      }
      return true;
    }
    return false;
  }

  start() {
    if (this.status !== 'lobby') return false;
    if (this.players.length < 2 || this.players.length > 4) return false;

    const playerCount = this.players.length;
    for (const p of this.players) {
      this.resetPlayerForLobby(p);
    }
    this.focusMap = {};
    this.consecutivePassCount = 0;

    // Set up gems
    let gemCount = 7;
    if (playerCount === 2) gemCount = 4;
    if (playerCount === 3) gemCount = 5;

    this.gems = {
      white: gemCount,
      blue: gemCount,
      green: gemCount,
      red: gemCount,
      black: gemCount,
      gold: 5
    };

    // Set up decks (clone cards & cost maps so each match has isolated immutable cost objects)
    this.decks[1] = shuffle(LEVEL_1_CARDS.map(cloneCard));
    this.decks[2] = shuffle(LEVEL_2_CARDS.map(cloneCard));
    this.decks[3] = shuffle(LEVEL_3_CARDS.map(cloneCard));

    // Set up board
    for (let tier = 1; tier <= 3; tier++) {
      this.board[tier] = [];
      for (let i = 0; i < 4; i++) {
        if (this.decks[tier].length > 0) {
          this.board[tier].push(this.decks[tier].pop());
        }
      }
    }

    // Set up nobles
    const shuffledNobles = shuffle(NOBLES.map(cloneNoble));
    this.nobles = shuffledNobles.slice(0, playerCount + 1);

    this.currentPlayerIndex = 0;
    this.status = 'playing';
    this.winner = null;
    this.winners = [];
    this.logs = [];
    this.resetTurnClock();
    this.log(`길드 대전 시작! ${this.players[0].name}의 차례입니다.`);
    return true;
  }

  getActiveTurnDurationMs() {
    const active = this.getCurrentPlayer();
    if (active && (active.seatType === 'mcp-agent' || active.seatType === 'gemini-agent')) {
      if (this.agentTurnDurationMs === 0) return null; // unlimited turn clock
      return this.agentTurnDurationMs || DEFAULT_AGENT_TURN_DURATION_MS;
    }
    if (active && !active.isAi && active.autoMode) {
      return AUTO_TURN_DURATION_MS;
    }
    return TURN_DURATION_MS;
  }

  resetTurnClock({ transitionDelayMs = 0 } = {}) {
    this.turnSequence += 1;
    const now = Date.now();
    this.turnDurationMs = this.getActiveTurnDurationMs();
    const startAt = now + Math.max(0, Number(transitionDelayMs) || 0);
    this.turnStartedAt = startAt;
    this.turnDeadlineAt = this.turnDurationMs == null ? null : startAt + this.turnDurationMs;
    this.turnClockPaused = false;
    this.turnPausedRemainingMs = null;
  }

  /**
   * Pauses the active human turn clock while preserving exact remaining ms.
   * Intended for solo PvE inspection/confirmation dialogs so turn timeout/AUTO
   * never fires behind a modal.
   */
  pauseTurnClock(playerId, now = Date.now()) {
    if (this.status !== 'playing') return { changed: false };
    const active = this.getCurrentPlayer();
    if (!active || active.id !== playerId || active.isAi || active.seatType === 'mcp-agent') {
      return { changed: false };
    }
    if (this.turnClockPaused || typeof this.turnDeadlineAt !== 'number') {
      return { changed: false };
    }
    const duration = this.turnDurationMs || TURN_DURATION_MS;
    const remainingMs = Math.max(0, Math.min(duration, this.turnDeadlineAt - now));
    this.turnClockPaused = true;
    this.turnPausedRemainingMs = remainingMs;
    this.turnDeadlineAt = null;
    return { changed: true, remainingMs };
  }

  /**
   * Resumes a paused turn clock from the saved remaining milliseconds without
   * incrementing turnSequence so in-progress chip selection stays active.
   */
  resumeTurnClock(playerId = null, now = Date.now()) {
    if (this.status !== 'playing' || !this.turnClockPaused) {
      return { changed: false };
    }
    const active = this.getCurrentPlayer();
    if (playerId && (!active || active.id !== playerId)) {
      return { changed: false };
    }
    const duration = this.turnDurationMs || TURN_DURATION_MS;
    const remainingMs =
      typeof this.turnPausedRemainingMs === 'number'
        ? Math.max(0, Math.min(duration, this.turnPausedRemainingMs))
        : duration;
    this.turnClockPaused = false;
    this.turnPausedRemainingMs = null;
    this.turnDeadlineAt = now + remainingMs;
    if (typeof this.turnStartedAt !== 'number' || this.turnStartedAt > now) {
      this.turnStartedAt = now;
    }
    return { changed: true, remainingMs };
  }

  /**
   * Disables AUTO mode for a human player. If it is currently their turn,
   * restores the full 30-second turn clock without incrementing turnSequence
   * so in-progress chip selection stays active.
   */
  disableAutoMode(playerId, { extendClock = true } = {}) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || player.isAi || !player.autoMode) {
      return { changed: false };
    }
    player.autoMode = false;
    this.log(`${player.name}: AUTO 모드 해제 (수동 조작 전환)`);

    if (
      extendClock &&
      this.status === 'playing' &&
      this.getCurrentPlayer()?.id === playerId
    ) {
      const now = Date.now();
      this.turnDurationMs = TURN_DURATION_MS;
      this.turnStartedAt = now;
      if (this.turnClockPaused) {
        this.turnPausedRemainingMs = TURN_DURATION_MS;
        this.turnDeadlineAt = null;
      } else {
        this.turnDeadlineAt = now + TURN_DURATION_MS;
      }
    }
    return { changed: true };
  }

  log(message) {
    this.logs.unshift({
      id: secureRandomHex(5),
      time: new Date().toLocaleTimeString(),
      text: message
    });
    if (this.logs.length > 30) this.logs.pop();
  }

  getCurrentPlayer() {
    return this.players[this.currentPlayerIndex];
  }

  // --- ACTIONS ---

  // 1. Take gems of different colors (up to 3, or all available if bank has < 3 colors)
  takeThreeGems(playerId, colors) {
    const turnErr = this.getTurnError(playerId);
    if (turnErr) return { success: false, reason: turnErr };
    if (!Array.isArray(colors)) {
      return { success: false, reason: 'Invalid gem colors payload' };
    }

    // Count how many different colors (excluding gold) are available in the bank (count > 0)
    const availableColorsInBank = Object.entries(this.gems)
      .filter(([color, count]) => NON_GOLD_COLORS.has(color) && count > 0)
      .map(([color]) => color);

    if (availableColorsInBank.length === 0) {
      return { success: false, reason: 'No non-gold gems available in bank' };
    }

    const expectedCount = Math.min(3, availableColorsInBank.length);
    if (colors.length !== expectedCount) {
      return { success: false, reason: `Must select exactly ${expectedCount} colors (available colors in bank: ${availableColorsInBank.length})` };
    }
    if (new Set(colors).size !== expectedCount) {
      return { success: false, reason: "Colors must be different" };
    }

    // Strict whitelist + availability validation before any mutation
    for (const color of colors) {
      if (color === 'gold') return { success: false, reason: "Cannot select gold" };
      if (typeof color !== 'string' || !NON_GOLD_COLORS.has(color)) {
        return { success: false, reason: `Invalid gem color: ${String(color)}` };
      }
      if ((this.gems[color] || 0) <= 0) {
        return { success: false, reason: `No ${color} gems left in bank` };
      }
    }

    const player = this.getCurrentPlayer();

    // Execute
    for (const color of colors) {
      this.gems[color]--;
      player.gems[color]++;
    }

    const korMap = { white: '다이아', blue: '사파이어', green: '에메랄드', red: '루비', black: '오닉스', gold: '황금' };
    this.log(`${player.name}: 보석 획득 (${colors.map(c => korMap[c] || c).join(', ')})`);
    this.consecutivePassCount = 0;
    const visitedNobles = this.endTurn();
    return {
      success: true,
      action: { type: 'take-gems', colors: [...colors] },
      visitedNobles,
    };
  }

  // 2. Take 2 gems of the same color
  takeTwoGems(playerId, color) {
    const turnErr = this.getTurnError(playerId);
    if (turnErr) return { success: false, reason: turnErr };
    if (color === 'gold') return { success: false, reason: "Cannot select gold" };
    if (typeof color !== 'string' || !NON_GOLD_COLORS.has(color)) {
      return { success: false, reason: `Invalid gem color: ${String(color)}` };
    }

    const player = this.getCurrentPlayer();

    if ((this.gems[color] || 0) < 4) {
      return { success: false, reason: `Must be at least 4 ${color} gems in bank to take 2` };
    }

    // Execute
    this.gems[color] -= 2;
    player.gems[color] += 2;

    const korMap = { white: '다이아', blue: '사파이어', green: '에메랄드', red: '루비', black: '오닉스' };
    this.log(`${player.name}: ${korMap[color] || color} 보석 2개 획득`);
    this.consecutivePassCount = 0;
    const visitedNobles = this.endTurn();
    return {
      success: true,
      action: { type: 'take-two-gems', color },
      visitedNobles,
    };
  }

  // 3. Reserve a card
  reserveCard(playerId, cardId, tier) {
    const turnErr = this.getTurnError(playerId);
    if (turnErr) return { success: false, reason: turnErr };

    const player = this.getCurrentPlayer();
    if (player.reserved.length >= 3) {
      return { success: false, reason: "Cannot reserve more than 3 cards" };
    }

    let card = null;
    let fromDeck = false;
    const hasExplicitCardId = typeof cardId === 'string' && cardId.trim().length > 0;

    if (hasExplicitCardId) {
      // Find exact requested card on the board (never silently fall back to blind deck draw)
      for (let t = 1; t <= 3; t++) {
        const idx = this.board[t].findIndex(c => c.id === cardId);
        if (idx !== -1) {
          card = this.board[t][idx];
          this.board[t].splice(idx, 1);
          // Replace card on board
          if (this.decks[t].length > 0) {
            this.board[t].push(this.decks[t].pop());
          }
          break;
        }
      }
      if (!card) {
        return { success: false, reason: "Card not found" };
      }
    } else if (tier !== null && tier !== undefined && [1, 2, 3].includes(Number(tier))) {
      // Draw blindly from top of the requested tier deck
      const deckTier = Number(tier);
      if (this.decks[deckTier].length > 0) {
        card = this.decks[deckTier].pop();
        fromDeck = true;
      } else {
        return { success: false, reason: "Deck is empty" };
      }
    } else {
      return { success: false, reason: "Card not found" };
    }

    // Give gold if available
    let gotGold = false;
    if (this.gems.gold > 0) {
      this.gems.gold--;
      player.gems.gold++;
      gotGold = true;
    }

    const reservedCard = cloneCard(card);
    player.reserved.push(reservedCard);
    
    this.log(`${player.name}: ${reservedCard.level}단계 카드 킵${gotGold ? ' (황금 +1)' : ''}`);
    this.consecutivePassCount = 0;
    const visitedNobles = this.endTurn();
    return {
      success: true,
      action: {
        type: 'reserve-card',
        cardId: reservedCard.id,
        card: {
          id: reservedCard.id,
          level: reservedCard.level,
          color: reservedCard.color,
          points: reservedCard.points,
          cost: { ...reservedCard.cost },
        },
        fromDeck,
        gotGold,
      },
      visitedNobles,
    };
  }

  // 4. Buy a card
  buyCard(playerId, cardId) {
    const turnErr = this.getTurnError(playerId);
    if (turnErr) return { success: false, reason: turnErr };
    if (typeof cardId !== 'string' || !cardId.trim()) {
      return { success: false, reason: "Card not found" };
    }

    const player = this.getCurrentPlayer();
    let card = null;
    let fromReserved = false;
    let boardTier = null;
    let boardIdx = -1;

    // Search board
    for (let t = 1; t <= 3; t++) {
      const idx = this.board[t].findIndex(c => c.id === cardId);
      if (idx !== -1) {
        card = this.board[t][idx];
        boardTier = t;
        boardIdx = idx;
        break;
      }
    }

    // Search reserved
    if (!card) {
      const idx = player.reserved.findIndex(c => c.id === cardId);
      if (idx !== -1) {
        card = player.reserved[idx];
        fromReserved = true;
      }
    }

    if (!card) {
      return { success: false, reason: "Card not found" };
    }

    // Calculate cost strictly from card.cost (never card.color)
    const { affordable, gemsToPay } = calculateCardPayment(player, card);
    if (!affordable) {
      return { success: false, reason: "Cannot afford this card" };
    }

    // Execute payment
    for (const color of ['white', 'blue', 'green', 'red', 'black', 'gold']) {
      player.gems[color] -= gemsToPay[color];
      this.gems[color] += gemsToPay[color];
    }

    // Remove card from where it was
    if (fromReserved) {
      const idx = player.reserved.findIndex(c => c.id === cardId);
      player.reserved.splice(idx, 1);
    } else {
      this.board[boardTier].splice(boardIdx, 1);
      // Replace card on board
      if (this.decks[boardTier].length > 0) {
        this.board[boardTier].push(this.decks[boardTier].pop());
      }
    }

    // Add card to player
    const purchasedCard = cloneCard(card);
    player.cards.push(purchasedCard);
    player.discounts[purchasedCard.color]++;
    player.points += purchasedCard.points;

    const korMap = { white: '다이아', blue: '사파이어', green: '에메랄드', red: '루비', black: '오닉스' };
    this.log(`${player.name}: ${purchasedCard.level}단계 ${korMap[purchasedCard.color] || purchasedCard.color} 카드 구매 (+${purchasedCard.points} PV)`);

    this.consecutivePassCount = 0;
    const visitedNobles = this.endTurn();
    return {
      success: true,
      action: {
        type: 'buy-card',
        cardId: purchasedCard.id,
        card: {
          id: purchasedCard.id,
          level: purchasedCard.level,
          color: purchasedCard.color,
          points: purchasedCard.points,
          cost: { ...purchasedCard.cost },
        },
        fromReserved,
        gemsPaid: gemsToPay,
      },
      visitedNobles,
    };
  }

  // Return gems if count > 10
  returnGems(playerId, gemCounts) {
    if (!this.validateTurn(playerId, { allowDuringGemReturn: true })) {
      return { success: false, reason: '현재 차례가 아닙니다.' };
    }
    const player = this.getCurrentPlayer();
    if (!player) return { success: false, reason: "Player not found" };
    if (!gemCounts || typeof gemCounts !== 'object' || Array.isArray(gemCounts)) {
      return { success: false, reason: "Invalid gemCounts payload" };
    }

    const totalGems = Object.values(player.gems).reduce((a, b) => a + b, 0);
    if (totalGems <= 10) return { success: false, reason: "You do not have more than 10 gems" };

    // Strict key whitelist & non-negative integer validation (prevents negative gem minting & NaN corruption)
    const cleanCounts = { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 };
    let returnTotal = 0;
    for (const [color, rawVal] of Object.entries(gemCounts)) {
      if (!ALL_GEM_COLOR_SET.has(color)) {
        return { success: false, reason: `Invalid gem color: ${color}` };
      }
      if (typeof rawVal !== 'number' || !Number.isInteger(rawVal) || rawVal < 0) {
        return { success: false, reason: `Gem return count for ${color} must be a non-negative integer` };
      }
      if (player.gems[color] < rawVal) {
        return { success: false, reason: `You don't have enough ${color} gems to return` };
      }
      cleanCounts[color] = rawVal;
      returnTotal += rawVal;
    }

    if (totalGems - returnTotal !== 10) {
      return { success: false, reason: "Must return enough gems to have exactly 10" };
    }

    // Execute return using validated cleanCounts only
    for (const color of ALL_GEM_COLOR_SET) {
      if (cleanCounts[color] > 0) {
        player.gems[color] -= cleanCounts[color];
        this.gems[color] += cleanCounts[color];
      }
    }

    this.log(`${player.name}: 보석 ${returnTotal}개 반납 완료`);

    // Clear flag and advance turn
    delete player.requiresGemReturn;
    this.consecutivePassCount = 0;
    const visitedNobles = this.endTurn();

    return {
      success: true,
      action: {
        type: 'return-gems',
        gemCounts: { ...cleanCounts },
        returnTotal,
      },
      visitedNobles,
    };
  }

  hasAnyLegalAction(playerId) {
    if (this.status !== 'playing') return false;
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return false;
    if (player.requiresGemReturn) return true;
    for (const color of GEM_COLOR_LIST) {
      if ((this.gems[color] || 0) > 0) return true;
    }
    for (const card of player.reserved || []) {
      if (calculateCardPayment(player, card).affordable) return true;
    }
    for (let t = 1; t <= 3; t += 1) {
      for (const card of this.board[t] || []) {
        if (calculateCardPayment(player, card).affordable) return true;
      }
    }
    if ((player.reserved?.length || 0) < 3) {
      for (let t = 1; t <= 3; t += 1) {
        if ((this.board[t]?.length || 0) > 0 || (this.decks[t]?.length || 0) > 0) {
          return true;
        }
      }
    }
    return false;
  }

  // 5. Pass turn (only legal when zero other actions exist: empty bank + 3 reserved + 0 affordable cards)
  passTurn(playerId) {
    const turnErr = this.getTurnError(playerId);
    if (turnErr) return { success: false, reason: turnErr };
    if (this.hasAnyLegalAction(playerId)) {
      return { success: false, reason: '수행 가능한 행동이 남아 있어 턴을 패스할 수 없습니다.' };
    }
    const player = this.getCurrentPlayer();
    this.consecutivePassCount += 1;
    this.log(`${player.name}: 수행 가능한 행동이 없어 턴을 패스했습니다.`);
    const visitedNobles = this.endTurn();
    return {
      success: true,
      action: { type: 'pass' },
      visitedNobles,
    };
  }

  // --- HELPERS ---

  getTurnError(playerId) {
    if (this.status !== 'playing') return '진행 중인 게임이 아닙니다.';
    const player = this.getCurrentPlayer();
    if (!player || player.id !== playerId) return '현재 상대 상인의 차례입니다.';
    if (player.requiresGemReturn) return '보석 10개 초과: 먼저 초과 보석을 반납해 주세요.';
    return null;
  }

  validateTurn(playerId, { allowDuringGemReturn = false } = {}) {
    if (this.status !== 'playing') return false;
    const player = this.getCurrentPlayer();
    if (!player || player.id !== playerId) return false;
    if (!allowDuringGemReturn && player.requiresGemReturn) return false;
    return true;
  }

  checkNobles(player) {
    // Official Splendor rule: at most ONE noble can visit per turn even if multiple qualify.
    const eligibleNobles = [];
    for (let i = 0; i < this.nobles.length; i++) {
      const noble = this.nobles[i];
      let eligible = true;
      for (const color in noble.cost) {
        if ((player.discounts[color] || 0) < noble.cost[color]) {
          eligible = false;
          break;
        }
      }
      if (eligible) {
        eligibleNobles.push(noble);
        this.nobles.splice(i, 1); // Remove from board
        break;
      }
    }

    for (const noble of eligibleNobles) {
      player.nobles.push(noble);
      player.points += noble.points;
      this.log(`귀족 후원! ${player.name} +${noble.points} PV 획득!`);
    }
    return eligibleNobles;
  }

  finalizeMatchByStandings(candidates, { isStalemate = false } = {}) {
    if (!Array.isArray(candidates) || candidates.length === 0) return;
    let bestPlayers = [candidates[0]];
    for (let i = 1; i < candidates.length; i++) {
      const p = candidates[i];
      const best = bestPlayers[0];
      if (p.points > best.points) {
        bestPlayers = [p];
      } else if (p.points === best.points) {
        if (p.cards.length < best.cards.length) {
          bestPlayers = [p];
        } else if (p.cards.length === best.cards.length) {
          bestPlayers.push(p);
        }
      }
    }
    const bestPlayer = bestPlayers[0];
    this.status = 'finished';
    this.winner = bestPlayer;
    this.winners = bestPlayers;
    this.turnStartedAt = null;
    this.turnDeadlineAt = null;
    this.turnClockPaused = false;
    this.turnPausedRemainingMs = null;
    this.turnSequence += 1;
    const prefix = isStalemate ? '교착 종료(전원 패스)! ' : '게임 종료! ';
    if (bestPlayers.length > 1) {
      const names = bestPlayers.map((p) => p.name).join(', ');
      this.log(`${prefix}${names} 공동 우승 (${bestPlayer.points} PV, 카드 ${bestPlayer.cards.length}장)`);
    } else {
      this.log(`${prefix}${bestPlayer.name} 최종 우승 (${bestPlayer.points} PV)`);
    }
  }

  endTurn() {
    const player = this.getCurrentPlayer();
    const totalGems = Object.values(player.gems).reduce((a, b) => a + b, 0);

    if (totalGems > 10) {
      this.status = 'playing';
      player.requiresGemReturn = true;
      this.resetTurnClock();
      this.log(`${player.name}: 보석 한도 초과 (${totalGems}개 → ${totalGems - 10}개 반납 필요)`);
      return [];
    }

    delete player.requiresGemReturn;
    delete this.focusMap[player.id];

    // Official Splendor rule: check noble visit at the end of EVERY completed turn (at most 1 per turn).
    const visitedNobles = this.checkNobles(player);

    // Stalemate termination if every player passed consecutively with zero legal moves
    if (this.players.length > 0 && this.consecutivePassCount >= this.players.length) {
      this.finalizeMatchByStandings(this.players, { isStalemate: true });
      return visitedNobles;
    }

    this.currentPlayerIndex = (this.currentPlayerIndex + 1) % this.players.length;

    if (this.currentPlayerIndex === 0) {
      const qualifiers = this.players.filter(p => p.points >= 15);
      if (qualifiers.length > 0) {
        this.finalizeMatchByStandings(qualifiers, { isStalemate: false });
        return visitedNobles;
      }
    }

    this.resetTurnClock({ transitionDelayMs: TURN_TRANSITION_GRACE_MS });
    this.log(`${this.players[this.currentPlayerIndex].name}의 차례입니다.`);
    return visitedNobles;
  }
}
