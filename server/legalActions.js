// Pure functions for computing legal Splendor actions, role-scoped state views,
// and omniscient broadcast highlights for MCP AI Agents & Commentator Agents.

import { buildExcessGemReturn, getMissingGemsCount } from './autoMove.js';
import { calculateCardPayment } from './game.js';

export const GEM_COLORS = ['white', 'blue', 'green', 'red', 'black'];
export const ALL_GEM_COLORS = ['white', 'blue', 'green', 'red', 'black', 'gold'];

export function countTotalGems(gems = {}) {
  return ALL_GEM_COLORS.reduce((sum, c) => sum + (Number(gems[c]) || 0), 0);
}

export function computeCardPayment(player, card) {
  return calculateCardPayment(player, card);
}

/**
 * Generates all valid combinations of k distinct items from arr (used for 3-gem options).
 */
function combinations(arr, k) {
  const result = [];
  function backtrack(start, chosen) {
    if (chosen.length === k) {
      result.push([...chosen]);
      return;
    }
    for (let i = start; i < arr.length; i += 1) {
      chosen.push(arr[i]);
      backtrack(i + 1, chosen);
      chosen.pop();
    }
  }
  backtrack(0, []);
  return result;
}

/**
 * Computes exact remaining turn clock in milliseconds (null if unlimited or not playing).
 */
export function getRemainingTurnMs(game, now = Date.now()) {
  if (!game || game.status !== 'playing') return null;
  if (game.turnClockPaused && typeof game.turnPausedRemainingMs === 'number') {
    return Math.max(0, game.turnPausedRemainingMs);
  }
  if (game.turnDeadlineAt == null) return null; // unlimited agent turn clock
  return Math.max(0, game.turnDeadlineAt - now);
}

/**
 * Computes the complete set of currently legal actions for a specific player.
 * Gives AI Agents exact valid card IDs, costs, gem combos, and return counts.
 */
export function computeLegalActions(game, playerId, now = Date.now()) {
  if (!game) {
    return { isMyTurn: false, phase: 'unknown', actions: {} };
  }

  const player = game.players.find((p) => p.id === playerId);
  if (!player) {
    return {
      isMyTurn: false,
      phase: 'not-seated',
      turnSequence: game.turnSequence,
      remainingMs: getRemainingTurnMs(game, now),
    };
  }

  if (game.status !== 'playing') {
    return {
      isMyTurn: false,
      phase: game.status, // 'lobby' | 'finished'
      turnSequence: game.turnSequence,
      remainingMs: null,
    };
  }

  const active = game.getCurrentPlayer();
  const isMyTurn = Boolean(active && active.id === playerId);
  const remainingMs = getRemainingTurnMs(game, now);

  if (!isMyTurn) {
    return {
      isMyTurn: false,
      phase: 'waiting',
      activePlayerId: active?.id || null,
      activePlayerName: active?.name || null,
      turnSequence: game.turnSequence,
      remainingMs,
    };
  }

  const totalGems = countTotalGems(player.gems);
  if (player.requiresGemReturn && totalGems > 10) {
    return {
      isMyTurn: true,
      phase: 'return-gems',
      turnSequence: game.turnSequence,
      remainingMs,
      totalGems,
      requiredGemReturnCount: totalGems - 10,
      heldGems: { ...player.gems },
      suggestedGemReturn: buildExcessGemReturn(player),
    };
  }

  // 1. Affordable cards (board + own reserved)
  const buyActions = [];
  for (const card of player.reserved || []) {
    const pay = computeCardPayment(player, card);
    if (pay.affordable) {
      buyActions.push({
        cardId: card.id,
        source: 'reserved',
        level: card.level,
        color: card.color,
        points: card.points,
        gemsToPay: pay.gemsToPay,
        goldRequired: pay.goldRequired,
      });
    }
  }
  for (let tier = 1; tier <= 3; tier += 1) {
    for (const card of game.board?.[tier] || []) {
      const pay = computeCardPayment(player, card);
      if (pay.affordable) {
        buyActions.push({
          cardId: card.id,
          source: 'board',
          level: card.level,
          color: card.color,
          points: card.points,
          gemsToPay: pay.gemsToPay,
          goldRequired: pay.goldRequired,
        });
      }
    }
  }
  buyActions.sort((a, b) => b.points - a.points || b.level - a.level);

  // 2. Gem takes
  const availableBankColors = GEM_COLORS.filter((c) => (game.gems?.[c] || 0) > 0);
  const takeThreeCount = Math.min(3, availableBankColors.length);
  const takeThreeOptions =
    takeThreeCount > 0 ? combinations(availableBankColors, takeThreeCount) : [];
  const takeTwoColors = GEM_COLORS.filter((c) => (game.gems?.[c] || 0) >= 4);

  // 3. Reserves
  const canReserve = (player.reserved?.length || 0) < 3;
  const reserveBoardCardIds = [];
  const reserveDeckTiers = [];
  if (canReserve) {
    for (let tier = 1; tier <= 3; tier += 1) {
      for (const card of game.board?.[tier] || []) {
        reserveBoardCardIds.push({
          cardId: card.id,
          level: card.level,
          color: card.color,
          points: card.points,
        });
      }
      if ((game.decks?.[tier]?.length || 0) > 0) {
        reserveDeckTiers.push(tier);
      }
    }
  }

  const canPass =
    buyActions.length === 0 &&
    takeThreeOptions.length === 0 &&
    takeTwoColors.length === 0 &&
    reserveBoardCardIds.length === 0 &&
    reserveDeckTiers.length === 0;

  return {
    isMyTurn: true,
    phase: 'action',
    turnSequence: game.turnSequence,
    matchEpoch: game.matchEpoch || 1,
    remainingMs,
    totalGems,
    gemSlotsBeforeCap: Math.max(0, 10 - totalGems),
    buyActions,
    takeThreeRequiredCount: takeThreeCount,
    takeThreeOptions,
    takeTwoColors,
    canReserve,
    willReceiveGoldOnReserve: canReserve && (game.gems?.gold || 0) > 0,
    reserveBoardCards: reserveBoardCardIds,
    reserveDeckTiers,
    canPass,
  };
}

/**
 * Computes dramatic highlights & strategic hooks for an Omniscient Broadcast Commentator Agent.
 * Surfaces hidden reserved card threats, noble proximity, 15-PV endgame alerts, and gem scarcity.
 */
export function buildBroadcastHighlights(game) {
  if (!game || game.status === 'lobby') return [];
  const highlights = [];

  // 1. Endgame / Victory alerts
  if (game.status === 'finished' && game.winner) {
    const coWinners = Array.isArray(game.winners) && game.winners.length > 1 ? game.winners : [game.winner];
    const summary =
      coWinners.length > 1
        ? `${coWinners.map((w) => w.name).join(', ')} 공동 우승 (${game.winner.points} PV, 카드 ${game.winner.cards?.length || 0}장)`
        : `${game.winner.name} 승리 (${game.winner.points} PV, 카드 ${game.winner.cards?.length || 0}장)`;
    highlights.push({
      type: 'match-finished',
      severity: 'turning-point',
      summary,
    });
  } else {
    const finalRoundTriggerers = game.players.filter((p) => p.points >= 15);
    if (finalRoundTriggerers.length > 0) {
      highlights.push({
        type: 'final-round',
        severity: 'turning-point',
        summary: `최종 라운드 돌입! ${finalRoundTriggerers.map((p) => `${p.name}(${p.points}점)`).join(', ')} 15점 달성`,
      });
    }
  }

  // 2. Per-player hidden threats (omniscient) & noble proximity
  for (const player of game.players) {
    // Hidden reserved cards ready to buy or 1-2 gems away
    for (const card of player.reserved || []) {
      const pay = computeCardPayment(player, card);
      if (pay.affordable && card.points >= 2) {
        highlights.push({
          type: 'hidden-reserve-ready',
          severity: card.points >= 4 || player.points + card.points >= 15 ? 'turning-point' : 'hype',
          playerId: player.id,
          playerName: player.name,
          cardId: card.id,
          cardPoints: card.points,
          cardLevel: card.level,
          summary: `${player.name}의 비공개 킵 카드(${card.level}단계 ${card.points}점) 즉시 구매 가능!`,
        });
      } else if (card.points >= 3) {
        const missing = getMissingGemsCount(player, card);
        const netMissing = Math.max(0, missing.total - (player.gems?.gold || 0));
        if (netMissing === 1) {
          highlights.push({
            type: 'hidden-reserve-near',
            severity: 'analysis',
            playerId: player.id,
            playerName: player.name,
            cardId: card.id,
            cardPoints: card.points,
            summary: `${player.name}의 비공개 킵 카드(${card.points}점) 구매까지 보석 1개 남음`,
          });
        }
      }
    }

    // Noble proximity (1 card away from visiting a noble)
    for (const noble of game.nobles || []) {
      let missingCards = 0;
      const missingColors = [];
      for (const [color, req] of Object.entries(noble.cost || {})) {
        const diff = Math.max(0, req - (player.discounts?.[color] || 0));
        if (diff > 0) {
          missingCards += diff;
          missingColors.push(`${color}(${diff})`);
        }
      }
      if (missingCards === 1) {
        highlights.push({
          type: 'noble-one-away',
          severity: 'hype',
          playerId: player.id,
          playerName: player.name,
          nobleId: noble.id,
          summary: `${player.name}, ${missingColors.join(', ')} 카드 1장만 더 구매하면 귀족(+3점) 영입!`,
        });
      }
    }

    // Close to 15 PV
    if (player.points >= 12 && player.points < 15) {
      highlights.push({
        type: 'match-point-zone',
        severity: 'turning-point',
        playerId: player.id,
        playerName: player.name,
        points: player.points,
        summary: `${player.name} 현재 ${player.points}점 — 승리권(15점) 임박`,
      });
    }
  }

  // 3. Bank scarcity (depleted gem colors)
  const depleted = GEM_COLORS.filter((c) => (game.gems?.[c] || 0) === 0);
  if (depleted.length > 0) {
    highlights.push({
      type: 'gem-scarcity',
      severity: 'analysis',
      colors: depleted,
      summary: `은행 보석 고갈: ${depleted.join(', ')}`,
    });
  }

  return highlights;
}

function sanitizePublicAgentMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const clean = {};
  if (meta.provider !== undefined) clean.provider = meta.provider;
  if (meta.profileId !== undefined) clean.profileId = meta.profileId;
  if (meta.model !== undefined) clean.model = meta.model;
  if (meta.persona !== undefined) clean.persona = meta.persona;
  if (meta.clientName !== undefined) clean.clientName = meta.clientName;
  if (meta.connected !== undefined) clean.connected = Boolean(meta.connected);
  if (meta.connectedAt !== undefined) clean.connectedAt = meta.connectedAt;
  return clean;
}

/**
 * Builds a clean, role-scoped JSON state snapshot for MCP tools & resources.
 * - role === 'commentator': Omniscient (reveals ALL players' hidden reserved cards + highlights + commentary)
 * - role === 'player': Masks other players' hidden reserved cards; attaches legalActions for viewerPlayerId
 * - role === 'public': Masks all hidden reserved cards (lobby/observer safe)
 */
export function buildRoleScopedState(
  room,
  { role = 'public', viewerPlayerId = null, now = Date.now() } = {}
) {
  const game = room.game;
  const isOmniscient = role === 'commentator';
  const currentPlayer = game.getCurrentPlayer();
  const remainingMs = getRemainingTurnMs(game, now);

  const players = game.players.map((p, seatIndex) => {
    const revealReserved = isOmniscient || (role === 'player' && p.id === viewerPlayerId);
    return {
      seatIndex,
      id: p.id,
      name: p.name,
      seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
      isAi: Boolean(p.isAi),
      agentMeta: sanitizePublicAgentMeta(p.agentMeta),
      points: p.points,
      gems: { ...p.gems },
      totalGems: countTotalGems(p.gems),
      discounts: { ...p.discounts },
      cardCount: p.cards.length,
      cards: p.cards.map((c) => ({
        id: c.id,
        level: c.level,
        color: c.color,
        points: c.points,
      })),
      nobles: p.nobles,
      requiresGemReturn: Boolean(p.requiresGemReturn),
      autoMode: Boolean(p.autoMode),
      reservedCount: p.reserved.length,
      reserved: revealReserved
        ? p.reserved.map((c) => ({ ...c, cost: { ...(c.cost || {}) } }))
        : p.reserved.map((c) => ({ id: 'secret', level: c.level, color: 'secret' })),
    };
  });

  const payload = {
    roomId: room.id,
    roomCode: room.roomCode || null,
    roomKind: room.kind,
    role,
    status: game.status,
    matchEpoch: game.matchEpoch || room.matchEpoch || 1,
    turnSequence: game.turnSequence,
    currentPlayerIndex: game.currentPlayerIndex,
    activePlayerId: currentPlayer?.id || null,
    activePlayerName: currentPlayer?.name || null,
    turnDurationMs: game.turnDurationMs,
    agentTurnDurationMs: game.agentTurnDurationMs ?? 60000,
    turnStartedAt: game.turnStartedAt,
    turnDeadlineAt: game.turnDeadlineAt,
    remainingMs,
    serverNow: now,
    gems: { ...game.gems },
    nobles: game.nobles.map((n) => ({ ...n, cost: { ...(n.cost || {}) } })),
    board: {
      1: (game.board[1] || []).map((c) => ({ ...c, cost: { ...(c.cost || {}) } })),
      2: (game.board[2] || []).map((c) => ({ ...c, cost: { ...(c.cost || {}) } })),
      3: (game.board[3] || []).map((c) => ({ ...c, cost: { ...(c.cost || {}) } })),
    },
    deckCounts: {
      1: game.decks[1]?.length || 0,
      2: game.decks[2]?.length || 0,
      3: game.decks[3]?.length || 0,
    },
    players,
    focusMap: { ...(game.focusMap || {}) },
    winner: game.winner
      ? {
          id: game.winner.id,
          name: game.winner.name,
          points: game.winner.points,
          cardCount: game.winner.cards?.length || 0,
        }
      : null,
    winners: (Array.isArray(game.winners) && game.winners.length > 0
      ? game.winners
      : game.winner
        ? [game.winner]
        : []
    ).map((w) => ({
      id: w.id,
      name: w.name,
      points: w.points,
      cardCount: w.cards?.length || 0,
    })),
    recentLogs: (game.logs || []).slice(0, 15),
    commentary: (room.commentary || []).slice(-12),
    lastSavedMatchId: room.lastSavedMatchId || null,
  };

  if (role === 'player' && viewerPlayerId) {
    payload.viewerPlayerId = viewerPlayerId;
    payload.legalActions = computeLegalActions(game, viewerPlayerId, now);
  }

  if (isOmniscient) {
    payload.broadcastHighlights = buildBroadcastHighlights(game);
    payload.recentTurns = (room.matchRecorder?.turns || []).slice(-12);
  }

  return payload;
}
