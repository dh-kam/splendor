// Persistent Match History (기보) Recorder, Safe Local JSON Store, & Strategic Replay Analyzer
// Security: Enforces strict matchId validation + path.resolve confinement + atomic writes + retention cap.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { computeCardPayment, countTotalGems, GEM_COLORS } from './legalActions.js';

const MATCH_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const DEFAULT_MAX_REPLAYS = 200;
const DEFAULT_CACHE_SIZE = 32;

function sanitizeAgentMetaForPublic(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const clean = { ...meta };
  delete clean.customDirective;
  return clean;
}

/**
 * Strips sensitive room identifiers and persistent playerIds from replay index summaries
 * so public /api/replays listings never leak live sandbox roomIds, private friend roomCodes,
 * or reusable localStorage playerIds.
 */
export function sanitizeReplaySummary(summary) {
  if (!summary || typeof summary !== 'object') return summary;
  const idMap = new Map();
  const mapId = (rawId) => {
    if (typeof rawId !== 'string' || !rawId) return rawId;
    if (!idMap.has(rawId)) idMap.set(rawId, `seat_${idMap.size + 1}`);
    return idMap.get(rawId);
  };
  const players = Array.isArray(summary.players)
    ? summary.players.map((p) => ({
        ...p,
        id: mapId(p?.id),
      }))
    : [];
  const winner = summary.winner
    ? {
        ...summary.winner,
        id: mapId(summary.winner.id),
      }
    : null;
  return {
    ...summary,
    roomCode: summary.mode === 'agent' ? summary.roomCode || null : null,
    winner,
    players,
  };
}

/**
 * Produces a public-safe copy of a full match replay JSON:
 * - Removes internal `roomId` (`sandbox:sb_...`) and private friend `roomCode`
 * - Remaps all persistent `playerId`s consistently to match-local `seat_1`..`seat_4` IDs
 * - Strips untrusted `agentMeta.customDirective` strings
 */
export function sanitizeReplayForPublic(replay) {
  if (!replay || typeof replay !== 'object') return replay;
  const idMap = new Map();
  const mapId = (rawId) => {
    if (typeof rawId !== 'string' || !rawId) return rawId;
    if (!idMap.has(rawId)) idMap.set(rawId, `seat_${idMap.size + 1}`);
    return idMap.get(rawId);
  };

  // Seed deterministic seat order from initialPlayers first
  for (const p of replay.initialPlayers || []) {
    if (p?.id) mapId(p.id);
  }
  for (const p of replay.finalStandings || []) {
    if (p?.id) mapId(p.id);
  }

  const sanitizePlayerRef = (p) =>
    p && typeof p === 'object'
      ? {
          ...p,
          id: mapId(p.id),
          ...(p.agentMeta !== undefined ? { agentMeta: sanitizeAgentMetaForPublic(p.agentMeta) } : {}),
        }
      : p;

  const sanitizeSnapshot = (snap) =>
    snap && typeof snap === 'object'
      ? {
          ...snap,
          id: mapId(snap.id),
          ...(snap.agentMeta !== undefined ? { agentMeta: sanitizeAgentMetaForPublic(snap.agentMeta) } : {}),
        }
      : snap;

  return {
    ...replay,
    roomId: null,
    roomCode: replay.mode === 'agent' ? replay.roomCode || null : null,
    initialPlayers: Array.isArray(replay.initialPlayers)
      ? replay.initialPlayers.map(sanitizePlayerRef)
      : [],
    finalStandings: Array.isArray(replay.finalStandings)
      ? replay.finalStandings.map(sanitizePlayerRef)
      : [],
    winner: replay.winner ? sanitizePlayerRef(replay.winner) : null,
    winners: Array.isArray(replay.winners) ? replay.winners.map(sanitizePlayerRef) : undefined,
    turns: Array.isArray(replay.turns)
      ? replay.turns.map((t) => ({
          ...t,
          actorId: mapId(t.actorId),
          ...(t.agentMeta !== undefined ? { agentMeta: sanitizeAgentMetaForPublic(t.agentMeta) } : {}),
          preActor: sanitizeSnapshot(t.preActor),
          postActor: sanitizeSnapshot(t.postActor),
          standingsSnapshot: Array.isArray(t.standingsSnapshot)
            ? t.standingsSnapshot.map((s) => ({ ...s, id: mapId(s.id) }))
            : [],
        }))
      : [],
  };
}

export function isValidMatchId(matchId) {
  return typeof matchId === 'string' && MATCH_ID_RE.test(matchId);
}

/**
 * Confinement helper: resolves filename strictly inside baseDir using trailing path.sep check.
 */
export function resolveSafeReplayPath(baseDir, filename) {
  const resolvedBase = path.resolve(baseDir);
  if (typeof filename !== 'string' || !filename || filename.includes('/') || filename.includes('\\')) {
    return null;
  }
  const target = path.resolve(resolvedBase, filename);
  if (!target.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return target;
}

export function generateMatchId(roomCode = null) {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  const prefix = roomCode ? `spl_${String(roomCode).replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}_` : 'spl_';
  return `${prefix}${stamp}_${rand}`;
}

export function capturePlayerSnapshot(player) {
  return {
    id: player.id,
    name: player.name,
    seatType: player.seatType || (player.isAi ? 'builtin-ai' : 'human'),
    agentMeta: player.agentMeta || null,
    points: player.points,
    gems: { ...player.gems },
    totalGems: countTotalGems(player.gems),
    discounts: { ...player.discounts },
    cardCount: player.cards.length,
    reservedCount: player.reserved.length,
    reservedIds: player.reserved.map((c) => c.id),
    nobleIds: player.nobles.map((n) => n.id),
  };
}

export function captureCompactBoardSnapshot(game) {
  return {
    gems: { ...game.gems },
    nobles: game.nobles.map((n) => ({ id: n.id, points: n.points, cost: { ...n.cost } })),
    board: {
      1: (game.board[1] || []).map((c) => ({ id: c.id, level: c.level, color: c.color, points: c.points, cost: { ...c.cost } })),
      2: (game.board[2] || []).map((c) => ({ id: c.id, level: c.level, color: c.color, points: c.points, cost: { ...c.cost } })),
      3: (game.board[3] || []).map((c) => ({ id: c.id, level: c.level, color: c.color, points: c.points, cost: { ...c.cost } })),
    },
    deckCounts: {
      1: game.decks[1]?.length || 0,
      2: game.decks[2]?.length || 0,
      3: game.decks[3]?.length || 0,
    },
  };
}

/**
 * Finds the highest-PV affordable card available to player before an action (for post-game mistake detection).
 */
export function findBestAffordableBeforeAction(game, player) {
  if (!game || !player) return null;
  let best = null;
  const candidates = [
    ...(player.reserved || []).map((c) => ({ card: c, source: 'reserved' })),
    ...(game.board?.[3] || []).map((c) => ({ card: c, source: 'board' })),
    ...(game.board?.[2] || []).map((c) => ({ card: c, source: 'board' })),
    ...(game.board?.[1] || []).map((c) => ({ card: c, source: 'board' })),
  ];
  for (const { card, source } of candidates) {
    const pay = computeCardPayment(player, card);
    if (pay.affordable) {
      if (!best || card.points > best.points || (card.points === best.points && card.level > best.level)) {
        best = {
          cardId: card.id,
          level: card.level,
          color: card.color,
          points: card.points,
          source,
        };
      }
    }
  }
  return best;
}

/**
 * Initializes an in-memory match recorder attached to a room when a game starts.
 */
export function createMatchRecorder(room) {
  const game = room.game;
  const matchId = generateMatchId(room.roomCode);
  return {
    schemaVersion: 1,
    matchId,
    roomId: room.id,
    roomCode: room.roomCode || null,
    roomKind: room.kind,
    mode: room.mode || room.kind,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    agentTurnDurationMs: game.agentTurnDurationMs ?? 60000,
    initialPlayers: game.players.map((p, seatIndex) => ({
      seatIndex,
      id: p.id,
      name: p.name,
      seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
      isAi: Boolean(p.isAi),
      agentMeta: p.agentMeta || null,
    })),
    initialBoard: captureCompactBoardSnapshot(game),
    turns: [],
    commentary: [],
    finalStandings: [],
    winner: null,
    saved: false,
  };
}

/**
 * Captures pre-action context right before mutating game state so turn recording is exact.
 */
export function capturePreActionContext(game, actorId) {
  const now = Date.now();
  const actor = game.players.find((p) => p.id === actorId);
  const turnStartedAt = game.turnStartedAt || now;
  const remainingMsAtAction =
    game.turnDeadlineAt != null ? Math.max(0, game.turnDeadlineAt - now) : null;
  return {
    capturedAt: now,
    turnSequenceBefore: game.turnSequence,
    turnDurationMs: game.turnDurationMs,
    thinkingMs: Math.max(0, now - turnStartedAt),
    remainingMsAtAction,
    actorBefore: actor ? capturePlayerSnapshot(actor) : null,
    bestAffordableBefore: actor && !actor.requiresGemReturn ? findBestAffordableBeforeAction(game, actor) : null,
    pointsBeforeAll: game.players.map((p) => ({ id: p.id, name: p.name, points: p.points })),
  };
}

/**
 * Appends a fully structured turn record (기보 엔트리) after an action succeeds.
 */
export function recordTurnAction(
  recorder,
  game,
  preCtx,
  {
    actorId,
    action,
    rationale = null,
    wasTimeoutAuto = false,
    visitedNobles = [],
  } = {}
) {
  if (!recorder || !game) return null;
  const actor = game.players.find((p) => p.id === actorId);
  if (!actor) return null;

  const turnNumber = recorder.turns.length + 1;
  const playerCount = Math.max(1, game.players.length);
  // Count only primary turns (exclude follow-up `return-gems` micro-steps) so roundNumber never drifts
  const primaryTurnsBefore = recorder.turns.filter((t) => t.action?.type !== 'return-gems').length;
  const effectivePrimaryIndex =
    action?.type === 'return-gems' ? Math.max(0, primaryTurnsBefore - 1) : primaryTurnsBefore;
  const roundNumber = Math.floor(effectivePrimaryIndex / playerCount) + 1;

  const actorAfter = capturePlayerSnapshot(actor);
  const pointsGained = actorAfter.points - (preCtx?.actorBefore?.points ?? actorAfter.points);
  const strategicFlags = [];

  if (wasTimeoutAuto) {
    strategicFlags.push('timeout-auto');
  }

  // Flag: missed affordable high-PV card (>= 2 PV) while choosing a non-buy action
  let missedAffordableHighPv = null;
  if (
    action?.type !== 'buy-card' &&
    action?.type !== 'return-gems' &&
    preCtx?.bestAffordableBefore &&
    preCtx.bestAffordableBefore.points >= 2
  ) {
    missedAffordableHighPv = preCtx.bestAffordableBefore;
    strategicFlags.push('missed-high-pv-buy');
  }

  // Flag: gem cap overflow
  if (actor.requiresGemReturn || action?.type === 'return-gems') {
    strategicFlags.push('gem-cap-overflow');
  }

  // Flag: noble visited
  if (visitedNobles && visitedNobles.length > 0) {
    strategicFlags.push('noble-visit');
  }

  // Flag: high-PV purchase
  if (action?.type === 'buy-card' && (action.card?.points || 0) >= 3) {
    strategicFlags.push('high-pv-buy');
  }

  // Flag: reserve converted to buy
  if (action?.type === 'buy-card' && action.fromReserved) {
    strategicFlags.push('reserve-converted');
  }

  // Flag: crossed 15-PV final round trigger
  if ((preCtx?.actorBefore?.points ?? 0) < 15 && actorAfter.points >= 15) {
    strategicFlags.push('final-round-trigger');
  }

  const cleanRationale =
    typeof rationale === 'string' && rationale.trim()
      ? rationale.trim().slice(0, 400)
      : null;

  const entry = {
    turnNumber,
    roundNumber,
    turnSequence: preCtx?.turnSequenceBefore ?? game.turnSequence,
    timestamp: new Date().toISOString(),
    actorId: actor.id,
    actorName: actor.name,
    seatType: actor.seatType || (actor.isAi ? 'builtin-ai' : 'human'),
    agentMeta: actor.agentMeta || null,
    turnDurationMs: preCtx?.turnDurationMs ?? game.turnDurationMs,
    thinkingMs: preCtx?.thinkingMs ?? 0,
    remainingMsAtAction: preCtx?.remainingMsAtAction ?? null,
    wasTimeoutAuto: Boolean(wasTimeoutAuto),
    action: {
      ...action,
    },
    rationale: cleanRationale,
    pointsGained,
    visitedNobles: (visitedNobles || []).map((n) => ({ id: n.id, points: n.points })),
    missedAffordableHighPv,
    strategicFlags,
    preActor: preCtx?.actorBefore || null,
    postActor: actorAfter,
    postBoard: captureCompactBoardSnapshot(game),
    standingsSnapshot: game.players.map((p) => ({
      id: p.id,
      name: p.name,
      points: p.points,
      cardCount: p.cards.length,
      totalGems: countTotalGems(p.gems),
    })),
  };

  recorder.turns.push(entry);
  return entry;
}

/**
 * Finalizes the match record with sorted final standings, winner, and commentary log.
 */
export function finalizeMatchRecord(recorder, room) {
  if (!recorder || !room?.game) return recorder;
  const game = room.game;
  recorder.finishedAt = new Date().toISOString();
  recorder.commentary = (room.commentary || []).slice();

  const sorted = [...game.players].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    return a.cards.length - b.cards.length;
  });

  let prevRank = 1;
  recorder.finalStandings = sorted.map((p, idx) => {
    const isTiedWithPrev =
      idx > 0 &&
      p.points === sorted[idx - 1].points &&
      p.cards.length === sorted[idx - 1].cards.length;
    const rank = isTiedWithPrev ? prevRank : idx + 1;
    prevRank = rank;
    return {
      rank,
      id: p.id,
      name: p.name,
      seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
      agentMeta: p.agentMeta || null,
      points: p.points,
      cardCount: p.cards.length,
      nobleCount: p.nobles.length,
      discounts: { ...p.discounts },
      unconvertedReserves: p.reserved.length,
    };
  });

  recorder.winner = game.winner
    ? {
        id: game.winner.id,
        name: game.winner.name,
        seatType: game.winner.seatType || (game.winner.isAi ? 'builtin-ai' : 'human'),
        points: game.winner.points,
        cardCount: game.winner.cards.length,
      }
    : recorder.finalStandings[0] || null;

  const coWinners =
    Array.isArray(game.winners) && game.winners.length > 0
      ? game.winners.map((w) => ({
          id: w.id,
          name: w.name,
          seatType: w.seatType || (w.isAi ? 'builtin-ai' : 'human'),
          points: w.points,
          cardCount: w.cards.length,
        }))
      : recorder.winner
        ? [recorder.winner]
        : [];
  recorder.winners = coWinners;

  return recorder;
}

/**
 * Automated Strategic Replay Analyzer:
 * Computes per-player efficiency metrics, turning points, and actionable improvement suggestions
 * so AI Agents (and humans) can review past games and optimize their Splendor strategy.
 */
export function analyzeMatchReplay(replay) {
  if (!replay || !Array.isArray(replay.turns)) {
    return null;
  }

  const playersMap = new Map();
  const seedPlayers = replay.finalStandings?.length
    ? replay.finalStandings
    : replay.initialPlayers || [];

  for (const p of seedPlayers) {
    playersMap.set(p.id, {
      id: p.id,
      name: p.name,
      seatType: p.seatType || 'human',
      agentMeta: p.agentMeta || null,
      rank: p.rank || null,
      finalPoints: p.points ?? 0,
      finalCardCount: p.cardCount ?? 0,
      nobleCount: p.nobleCount ?? 0,
      unconvertedReserves: p.unconvertedReserves ?? 0,
      totalTurns: 0,
      totalThinkingMs: 0,
      avgThinkingMs: 0,
      pointsPerTurn: 0,
      actionCounts: {
        'buy-card': 0,
        'take-gems': 0,
        'take-two-gems': 0,
        'reserve-card': 0,
        'return-gems': 0,
      },
      boughtByTier: { 1: 0, 2: 0, 3: 0 },
      reservesConverted: 0,
      reserveConversionRate: 0,
      missedHighPvBuys: 0,
      gemCapOverflows: 0,
      timeoutAutos: 0,
      firstPointsTurn: null,
      firstTier2Or3Turn: null,
      recommendations: [],
    });
  }

  const turningPoints = [];

  for (const turn of replay.turns) {
    let stats = playersMap.get(turn.actorId);
    if (!stats) {
      stats = {
        id: turn.actorId,
        name: turn.actorName,
        seatType: turn.seatType || 'human',
        agentMeta: turn.agentMeta || null,
        rank: null,
        finalPoints: turn.postActor?.points ?? 0,
        finalCardCount: turn.postActor?.cardCount ?? 0,
        nobleCount: turn.postActor?.nobleIds?.length ?? 0,
        unconvertedReserves: turn.postActor?.reservedCount ?? 0,
        totalTurns: 0,
        totalThinkingMs: 0,
        avgThinkingMs: 0,
        pointsPerTurn: 0,
        actionCounts: {
          'buy-card': 0,
          'take-gems': 0,
          'take-two-gems': 0,
          'reserve-card': 0,
          'return-gems': 0,
        },
        boughtByTier: { 1: 0, 2: 0, 3: 0 },
        reservesConverted: 0,
        reserveConversionRate: 0,
        missedHighPvBuys: 0,
        gemCapOverflows: 0,
        timeoutAutos: 0,
        firstPointsTurn: null,
        firstTier2Or3Turn: null,
        recommendations: [],
      };
      playersMap.set(turn.actorId, stats);
    }

    if (turn.action?.type !== 'return-gems') {
      stats.totalTurns += 1;
      stats.totalThinkingMs += turn.thinkingMs || 0;
    }

    const actionType = turn.action?.type;
    if (actionType && stats.actionCounts[actionType] !== undefined) {
      stats.actionCounts[actionType] += 1;
    }

    if (actionType === 'buy-card' && turn.action.card) {
      const lvl = turn.action.card.level;
      if (stats.boughtByTier[lvl] !== undefined) {
        stats.boughtByTier[lvl] += 1;
      }
      if (turn.action.fromReserved) {
        stats.reservesConverted += 1;
      }
      if (stats.firstPointsTurn === null && (turn.action.card.points || 0) > 0) {
        stats.firstPointsTurn = turn.turnNumber;
      }
      if (stats.firstTier2Or3Turn === null && lvl >= 2) {
        stats.firstTier2Or3Turn = turn.turnNumber;
      }
    }

    const flags = turn.strategicFlags || [];
    if (flags.includes('missed-high-pv-buy')) stats.missedHighPvBuys += 1;
    if (flags.includes('gem-cap-overflow') && actionType !== 'return-gems') stats.gemCapOverflows += 1;
    if (flags.includes('timeout-auto')) stats.timeoutAutos += 1;

    // Track final stats dynamically if match isn't finalized yet
    if (turn.postActor) {
      stats.finalPoints = Math.max(stats.finalPoints, turn.postActor.points || 0);
      stats.finalCardCount = turn.postActor.cardCount ?? stats.finalCardCount;
      stats.unconvertedReserves = turn.postActor.reservedCount ?? stats.unconvertedReserves;
    }

    // Identify dramatic turning points
    if (
      flags.includes('final-round-trigger') ||
      flags.includes('noble-visit') ||
      (turn.pointsGained >= 4) ||
      flags.includes('missed-high-pv-buy')
    ) {
      let reason = '';
      if (flags.includes('final-round-trigger')) {
        reason = `${turn.actorName} 15점 이상 달성 — 최종 라운드 돌입 (+${turn.pointsGained} PV)`;
      } else if (flags.includes('noble-visit')) {
        reason = `${turn.actorName} 귀족 방문 영입 (총 +${turn.pointsGained} PV)`;
      } else if (turn.pointsGained >= 4) {
        reason = `${turn.actorName} 고득점 ${turn.action?.card?.level || ''}단계 카드 구매 (+${turn.pointsGained} PV)`;
      } else if (flags.includes('missed-high-pv-buy')) {
        reason = `${turn.actorName}, 즉시 구매 가능한 ${turn.missedAffordableHighPv?.points}점 카드(${turn.missedAffordableHighPv?.cardId})를 건너뜀`;
      }
      turningPoints.push({
        turnNumber: turn.turnNumber,
        roundNumber: turn.roundNumber,
        actorId: turn.actorId,
        actorName: turn.actorName,
        pointsGained: turn.pointsGained,
        flags,
        reason,
        rationale: turn.rationale || null,
      });
    }
  }

  // Compute derived metrics & per-player strategic recommendations
  const playerStats = [];
  for (const s of playersMap.values()) {
    s.avgThinkingMs = s.totalTurns > 0 ? Math.round(s.totalThinkingMs / s.totalTurns) : 0;
    s.pointsPerTurn = s.totalTurns > 0 ? Number((s.finalPoints / s.totalTurns).toFixed(2)) : 0;
    const reservesMade = s.actionCounts['reserve-card'];
    s.reserveConversionRate =
      reservesMade > 0 ? Number(((s.reservesConverted / reservesMade) * 100).toFixed(1)) : 100;

    // Actionable strategy recommendations
    if (s.missedHighPvBuys > 0) {
      s.recommendations.push(
        `즉시 구매 가능했던 고득점(2+ PV) 카드를 ${s.missedHighPvBuys}회 건너뛰었습니다. 템포 손실을 줄이려면 구매 가능 카드를 우선 검토하세요.`
      );
    }
    if (s.gemCapOverflows >= 2) {
      s.recommendations.push(
        `보석 10개 한도 초과가 ${s.gemCapOverflows}회 발생했습니다. 8~9개 보유 시점에는 무리한 3보석 채집 대신 카드 구매나 킵(황금 확보)을 고려하세요.`
      );
    }
    if (reservesMade >= 2 && s.reserveConversionRate < 50) {
      s.recommendations.push(
        `킵한 카드 ${reservesMade}장 중 ${s.reservesConverted}장만 구매로 이어졌습니다(${s.reserveConversionRate}%). 실제 구매 계획이 확실한 고효율 카드나 상대 견제용 카드만 킵하세요.`
      );
    }
    if (s.boughtByTier[1] >= 6 && s.boughtByTier[2] + s.boughtByTier[3] <= 2) {
      s.recommendations.push(
        `1단계 카드(${s.boughtByTier[1]}장) 비중이 높습니다. 중반(8~10턴) 이후에는 2~3단계 고득점 카드로 빠르게 전환하는 것이 유리합니다.`
      );
    }
    if (s.timeoutAutos > 0) {
      s.recommendations.push(
        `턴 제한 시간 초과가 ${s.timeoutAutos}회 발생했습니다. 추론 시간을 줄이거나 에이전트 턴 제한 시간을 여유 있게 설정해 보세요.`
      );
    }
    if (s.recommendations.length === 0) {
      s.recommendations.push(
        `보석 효율과 카드 전환 템포가 안정적이었습니다(턴당 ${s.pointsPerTurn} PV). 다음 경기에서는 귀족 방문 타이밍 선점이나 상대 킵 견제를 시도해 보세요.`
      );
    }

    playerStats.push(s);
  }

  playerStats.sort((a, b) => (a.rank || 99) - (b.rank || 99) || b.finalPoints - a.finalPoints);

  return {
    matchId: replay.matchId,
    roomCode: replay.roomCode,
    mode: replay.mode,
    startedAt: replay.startedAt,
    finishedAt: replay.finishedAt,
    totalTurns: replay.turns.length,
    totalRounds: replay.turns.length > 0 ? replay.turns[replay.turns.length - 1].roundNumber : 0,
    winner: replay.winner,
    playerStats,
    turningPoints: turningPoints.slice(0, 20),
    commentaryCount: replay.commentary?.length || 0,
    gemColorsUsed: GEM_COLORS,
  };
}

/**
 * Local persistent JSON store for completed Splendor matches (`data/replays/`).
 */
export class ReplayStore {
  constructor(
    baseDir = process.env.REPLAY_DIR || path.resolve(process.cwd(), 'data/replays'),
    { maxReplays = DEFAULT_MAX_REPLAYS, maxCacheEntries = DEFAULT_CACHE_SIZE } = {}
  ) {
    this.baseDir = path.resolve(baseDir);
    this.maxReplays = maxReplays;
    this.maxCacheEntries = maxCacheEntries;
    this.matchCache = new Map();
    this.publicAnalysisCache = new Map();
    this.indexCache = null;
    this.indexGeneration = 0;
    this.ensureDir();
  }

  isWritable() {
    try {
      this.ensureDir();
      fs.accessSync(this.baseDir, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  setCached(cacheMap, key, value) {
    if (cacheMap.has(key)) cacheMap.delete(key);
    cacheMap.set(key, value);
    if (cacheMap.size > this.maxCacheEntries) {
      const oldestKey = cacheMap.keys().next().value;
      cacheMap.delete(oldestKey);
    }
  }

  invalidateCaches(matchId = null) {
    this.indexGeneration += 1;
    this.indexCache = null;
    if (matchId) {
      this.matchCache.delete(matchId);
      this.publicAnalysisCache.delete(matchId);
    } else {
      this.matchCache.clear();
      this.publicAnalysisCache.clear();
    }
  }

  ensureDir() {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  getIndexPath() {
    return resolveSafeReplayPath(this.baseDir, 'index.json');
  }

  getLockPath() {
    return resolveSafeReplayPath(this.baseDir, '.index.lock');
  }

  /**
   * Serializes read-modify-write mutations to index.json using an exclusive lockfile
   * with stale-lock recovery and WITHOUT blocking the Node.js event loop via Atomics.wait.
   */
  withIndexLock(fn) {
    this.ensureDir();
    const lockPath = this.getLockPath();
    if (!lockPath) return fn();

    let lockFd = null;
    let lastErr = null;
    const maxAttempts = 8;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        lockFd = fs.openSync(lockPath, 'wx');
        fs.writeSync(lockFd, `${process.pid}:${Date.now()}`);
        break;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        lastErr = err;
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 5000) {
            try {
              fs.unlinkSync(lockPath);
            } catch {
              // ignore race unlink
            }
          }
        } catch {
          // lock vanished between openSync and statSync; retry immediately
        }
      }
    }

    if (lockFd === null) {
      throw new Error('Replay index lock is busy', { cause: lastErr });
    }

    try {
      return fn();
    } finally {
      try {
        fs.closeSync(lockFd);
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  }

  readIndex() {
    this.ensureDir();
    const indexPath = this.getIndexPath();
    if (!indexPath || !fs.existsSync(indexPath)) return [];
    try {
      const raw = fs.readFileSync(indexPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  writeFileAtomic(targetPath, dataObj) {
    this.ensureDir();
    const tmpPath = `${targetPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(dataObj, null, 2), 'utf8');
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore tmp cleanup failure
      }
      throw err;
    }
  }

  saveMatch(replay) {
    if (!replay || !isValidMatchId(replay.matchId)) {
      throw new Error('Invalid matchId for replay persistence');
    }
    this.ensureDir();
    const targetPath = resolveSafeReplayPath(this.baseDir, `${replay.matchId}.json`);
    if (!targetPath) {
      throw new Error('Unsafe replay file path rejected');
    }

    const summary = {
      matchId: replay.matchId,
      roomCode: replay.roomCode || null,
      mode: replay.mode || 'party',
      startedAt: replay.startedAt,
      finishedAt: replay.finishedAt || new Date().toISOString(),
      totalTurns: replay.turns?.length || 0,
      winner: replay.winner || null,
      players: (replay.finalStandings?.length ? replay.finalStandings : replay.initialPlayers || []).map((p) => ({
        id: p.id,
        name: p.name,
        seatType: p.seatType || 'human',
        points: p.points ?? 0,
        cardCount: p.cardCount ?? 0,
      })),
    };

    // Acquire the index lock BEFORE writing the replay file so a lock failure never orphans files on disk
    this.withIndexLock(() => {
      this.writeFileAtomic(targetPath, replay);

      const index = this.readIndex().filter((item) => item.matchId !== replay.matchId);
      index.unshift(summary);

      // Enforce bounded disk retention (and evict dropped matches from in-memory caches)
      while (index.length > this.maxReplays) {
        const dropped = index.pop();
        if (dropped && isValidMatchId(dropped.matchId)) {
          this.matchCache.delete(dropped.matchId);
          this.publicAnalysisCache.delete(dropped.matchId);
          const droppedPath = resolveSafeReplayPath(this.baseDir, `${dropped.matchId}.json`);
          if (droppedPath && fs.existsSync(droppedPath)) {
            try {
              fs.unlinkSync(droppedPath);
            } catch {
              // ignore cleanup errors
            }
          }
        }
      }

      const indexPath = this.getIndexPath();
      if (indexPath) {
        this.writeFileAtomic(indexPath, index);
      }
    });

    this.invalidateCaches(replay.matchId);
    return summary;
  }

  listMatches({ limit = 30, mode = null } = {}) {
    const cleanLimit = Math.min(100, Math.max(1, Number(limit) || 30));
    let items = this.readIndex();
    if (mode && typeof mode === 'string') {
      items = items.filter((m) => m.mode === mode);
    }
    return items.slice(0, cleanLimit);
  }

  async listMatchesAsync({ limit = 30, mode = null } = {}) {
    const cleanLimit = Math.min(100, Math.max(1, Number(limit) || 30));
    let items = this.indexCache;
    if (!items) {
      const readGen = this.indexGeneration;
      const indexPath = this.getIndexPath();
      if (!indexPath) {
        items = [];
      } else {
        try {
          const raw = await fs.promises.readFile(indexPath, 'utf8');
          const parsed = JSON.parse(raw);
          items = Array.isArray(parsed) ? parsed : [];
        } catch {
          items = [];
        }
      }
      // Only cache if no saveMatch/invalidation happened while the async read was in flight
      if (this.indexGeneration === readGen) {
        this.indexCache = items;
      }
    }
    if (mode && typeof mode === 'string') {
      items = items.filter((m) => m.mode === mode);
    }
    return items.slice(0, cleanLimit);
  }

  getMatch(matchId) {
    if (!isValidMatchId(matchId)) return null;
    if (this.matchCache.has(matchId)) {
      const hit = this.matchCache.get(matchId);
      this.setCached(this.matchCache, matchId, hit);
      return hit;
    }
    const targetPath = resolveSafeReplayPath(this.baseDir, `${matchId}.json`);
    if (!targetPath || !fs.existsSync(targetPath)) return null;
    try {
      const raw = fs.readFileSync(targetPath, 'utf8');
      const parsed = JSON.parse(raw);
      this.setCached(this.matchCache, matchId, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  async getMatchAsync(matchId) {
    if (!isValidMatchId(matchId)) return null;
    if (this.matchCache.has(matchId)) {
      const hit = this.matchCache.get(matchId);
      this.setCached(this.matchCache, matchId, hit);
      return hit;
    }
    const targetPath = resolveSafeReplayPath(this.baseDir, `${matchId}.json`);
    if (!targetPath) return null;
    try {
      const raw = await fs.promises.readFile(targetPath, 'utf8');
      const parsed = JSON.parse(raw);
      this.setCached(this.matchCache, matchId, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  async getPublicMatchAnalysisAsync(matchId) {
    if (!isValidMatchId(matchId)) return null;
    if (this.publicAnalysisCache.has(matchId)) {
      const hit = this.publicAnalysisCache.get(matchId);
      this.setCached(this.publicAnalysisCache, matchId, hit);
      return hit;
    }
    const raw = await this.getMatchAsync(matchId);
    if (!raw) return null;
    const analysis = analyzeMatchReplay(sanitizeReplayForPublic(raw));
    if (analysis) {
      this.setCached(this.publicAnalysisCache, matchId, analysis);
    }
    return analysis;
  }

  deleteMatch(matchId) {
    if (!isValidMatchId(matchId)) return false;
    const targetPath = resolveSafeReplayPath(this.baseDir, `${matchId}.json`);
    if (!targetPath) return false;
    return this.withIndexLock(() => {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      const index = this.readIndex().filter((item) => item.matchId !== matchId);
      const indexPath = this.getIndexPath();
      if (indexPath) {
        this.writeFileAtomic(indexPath, index);
      }
      this.invalidateCaches(matchId);
      return true;
    });
  }
}
