// Pure state reconstruction, turn-by-turn board diffing, JSON validation,
// client-side replay analysis fallback, and deterministic sample replay builder
// for the MatchReplay component.

export const REPLAY_GEM_COLORS = ['white', 'blue', 'green', 'red', 'black'];
export const REPLAY_ALL_GEM_COLORS = ['white', 'blue', 'green', 'red', 'black', 'gold'];

const EMPTY_GEMS = { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 };
const EMPTY_DISCOUNTS = { white: 0, blue: 0, green: 0, red: 0, black: 0 };

function cloneGems(g = {}) {
  return {
    white: Number(g.white) || 0,
    blue: Number(g.blue) || 0,
    green: Number(g.green) || 0,
    red: Number(g.red) || 0,
    black: Number(g.black) || 0,
    gold: Number(g.gold) || 0,
  };
}

function cloneDiscounts(d = {}) {
  return {
    white: Number(d.white) || 0,
    blue: Number(d.blue) || 0,
    green: Number(d.green) || 0,
    red: Number(d.red) || 0,
    black: Number(d.black) || 0,
  };
}

function totalGemCount(gems = {}) {
  return REPLAY_ALL_GEM_COLORS.reduce((sum, c) => sum + (Number(gems[c]) || 0), 0);
}

function normalizeBoardSnapshot(snap) {
  if (!snap || typeof snap !== 'object') {
    return {
      gems: { ...EMPTY_GEMS },
      nobles: [],
      board: { 1: [], 2: [], 3: [] },
      deckCounts: { 1: 0, 2: 0, 3: 0 },
    };
  }
  return {
    gems: cloneGems(snap.gems),
    nobles: Array.isArray(snap.nobles) ? snap.nobles : [],
    board: {
      1: Array.isArray(snap.board?.[1]) ? snap.board[1] : [],
      2: Array.isArray(snap.board?.[2]) ? snap.board[2] : [],
      3: Array.isArray(snap.board?.[3]) ? snap.board[3] : [],
    },
    deckCounts: {
      1: Number(snap.deckCounts?.[1]) || 0,
      2: Number(snap.deckCounts?.[2]) || 0,
      3: Number(snap.deckCounts?.[3]) || 0,
    },
  };
}

/**
 * Validates and normalizes an uploaded or fetched JSON match replay object.
 * Returns `{ valid: true, replay }` or `{ valid: false, error }`.
 */
export function validateReplayJson(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: '유효한 JSON 객체 형식이 아닙니다.' };
  }
  const source = raw.replay && typeof raw.replay === 'object' ? raw.replay : raw;
  if (!Array.isArray(source.turns)) {
    return { valid: false, error: '기보 파일에 turns 배열이 없습니다.' };
  }
  if (!source.initialBoard && source.turns.length === 0) {
    return { valid: false, error: '초기 보드 정보와 턴 기록이 모두 비어 있습니다.' };
  }

  const normalized = {
    schemaVersion: source.schemaVersion || 1,
    matchId:
      typeof source.matchId === 'string' && source.matchId.trim()
        ? source.matchId.trim().slice(0, 64)
        : `local_${Date.now()}`,
    roomCode: source.roomCode || null,
    mode: source.mode || 'local-json',
    startedAt: source.startedAt || null,
    finishedAt: source.finishedAt || null,
    initialPlayers: Array.isArray(source.initialPlayers) ? source.initialPlayers : [],
    initialBoard: source.initialBoard
      ? normalizeBoardSnapshot(source.initialBoard)
      : normalizeBoardSnapshot(source.turns[0]?.postBoard),
    turns: source.turns,
    commentary: Array.isArray(source.commentary) ? source.commentary : [],
    finalStandings: Array.isArray(source.finalStandings) ? source.finalStandings : [],
    winner: source.winner || null,
  };

  return { valid: true, replay: normalized };
}

/**
 * Computes the complete visual board & player state at a given step index:
 * - stepIndex === 0: Initial board before Turn 1
 * - stepIndex === k (1..turns.length): Board & players immediately after turns[k - 1]
 * Also computes visual diffs vs stepIndex - 1 (bank gem deltas, newly dealt cards, claimed nobles).
 */
export function reconstructReplayFrame(replay, rawStepIndex = 0) {
  if (!replay) return null;
  const turns = Array.isArray(replay.turns) ? replay.turns : [];
  const maxStep = turns.length;
  const stepIndex = Math.max(0, Math.min(maxStep, Math.floor(Number(rawStepIndex) || 0)));

  // Seed players map from initialPlayers (fallback to standings / turn actors)
  const playersMap = new Map();
  const seedList =
    Array.isArray(replay.initialPlayers) && replay.initialPlayers.length > 0
      ? replay.initialPlayers
      : Array.isArray(replay.finalStandings) && replay.finalStandings.length > 0
        ? replay.finalStandings
        : [];

  seedList.forEach((p, idx) => {
    if (!p?.id) return;
    playersMap.set(p.id, {
      seatIndex: p.seatIndex ?? idx,
      id: p.id,
      name: p.name || `상인 ${idx + 1}`,
      seatType: p.seatType || (p.isAi ? 'builtin-ai' : 'human'),
      isAi: Boolean(p.isAi || p.seatType === 'builtin-ai' || p.seatType === 'gemini-agent'),
      agentMeta: p.agentMeta || null,
      points: 0,
      gems: { ...EMPTY_GEMS },
      totalGems: 0,
      discounts: { ...EMPTY_DISCOUNTS },
      cardCount: 0,
      reservedCount: 0,
      reservedIds: [],
      nobleIds: [],
    });
  });

  // Also ensure any actor appearing in turns exists in playersMap
  turns.forEach((t) => {
    if (t?.actorId && !playersMap.has(t.actorId)) {
      playersMap.set(t.actorId, {
        seatIndex: playersMap.size,
        id: t.actorId,
        name: t.actorName || t.actorId,
        seatType: t.seatType || 'human',
        isAi: t.seatType === 'builtin-ai' || t.seatType === 'gemini-agent',
        agentMeta: t.agentMeta || null,
        points: 0,
        gems: { ...EMPTY_GEMS },
        totalGems: 0,
        discounts: { ...EMPTY_DISCOUNTS },
        cardCount: 0,
        reservedCount: 0,
        reservedIds: [],
        nobleIds: [],
      });
    }
  });

  const initialBoard = normalizeBoardSnapshot(replay.initialBoard);
  let prevBoard = initialBoard;
  let currentBoard = initialBoard;

  // Apply turns 1..stepIndex sequentially to reconstruct every player's exact state
  for (let i = 0; i < stepIndex; i += 1) {
    const turn = turns[i];
    if (!turn) continue;
    prevBoard = currentBoard;
    if (turn.postBoard) {
      currentBoard = normalizeBoardSnapshot(turn.postBoard);
    }

    // Update acting player from full postActor snapshot
    if (turn.actorId && turn.postActor && playersMap.has(turn.actorId)) {
      const target = playersMap.get(turn.actorId);
      const pa = turn.postActor;
      target.points = Number(pa.points) || 0;
      target.gems = cloneGems(pa.gems);
      target.totalGems = pa.totalGems ?? totalGemCount(target.gems);
      target.discounts = cloneDiscounts(pa.discounts);
      target.cardCount = Number(pa.cardCount) || 0;
      target.reservedCount = Number(pa.reservedCount) || 0;
      target.reservedIds = Array.isArray(pa.reservedIds) ? [...pa.reservedIds] : [];
      target.nobleIds = Array.isArray(pa.nobleIds) ? [...pa.nobleIds] : [];
    }

    // Sync points/cardCount/totalGems for all players from standingsSnapshot if present
    if (Array.isArray(turn.standingsSnapshot)) {
      for (const st of turn.standingsSnapshot) {
        if (!st?.id || !playersMap.has(st.id)) continue;
        const target = playersMap.get(st.id);
        target.points = Number(st.points) || 0;
        target.cardCount = Number(st.cardCount) || 0;
        target.totalGems = Number(st.totalGems) || target.totalGems;
      }
    }
  }

  const currentTurn = stepIndex > 0 ? turns[stepIndex - 1] : null;
  const players = Array.from(playersMap.values()).sort((a, b) => a.seatIndex - b.seatIndex);

  // Compute visual board deltas for stepIndex > 0
  const gemDeltas = { ...EMPTY_GEMS };
  const newCardIds = new Set();
  const claimedNobleIds = new Set();
  let actorGemDeltas = { ...EMPTY_GEMS };

  if (stepIndex > 0 && currentTurn) {
    for (const color of REPLAY_ALL_GEM_COLORS) {
      gemDeltas[color] = (currentBoard.gems[color] || 0) - (prevBoard.gems[color] || 0);
    }

    // Detect newly dealt cards on board compared to prevBoard
    const prevIds = new Set();
    for (const tier of [1, 2, 3]) {
      for (const c of prevBoard.board[tier] || []) {
        if (c?.id) prevIds.add(c.id);
      }
    }
    for (const tier of [1, 2, 3]) {
      for (const c of currentBoard.board[tier] || []) {
        if (c?.id && !prevIds.has(c.id)) {
          newCardIds.add(c.id);
        }
      }
    }

    // Detect claimed nobles
    if (Array.isArray(currentTurn.visitedNobles)) {
      for (const n of currentTurn.visitedNobles) {
        if (n?.id) claimedNobleIds.add(n.id);
      }
    }

    // Actor gem deltas
    if (currentTurn.preActor && currentTurn.postActor) {
      for (const color of REPLAY_ALL_GEM_COLORS) {
        actorGemDeltas[color] =
          (currentTurn.postActor.gems?.[color] || 0) - (currentTurn.preActor.gems?.[color] || 0);
      }
    }
  }

  // Match any commentary posted around this turn (by timestamp or turnNumber)
  const relevantCommentary = findCommentaryForStep(replay, stepIndex, currentTurn);

  return {
    stepIndex,
    maxStep,
    isInitial: stepIndex === 0,
    isFinal: stepIndex === maxStep && maxStep > 0,
    board: currentBoard,
    prevBoard,
    players,
    currentTurn,
    actorId: currentTurn?.actorId || null,
    gemDeltas,
    actorGemDeltas,
    newCardIds,
    claimedNobleIds,
    relevantCommentary,
  };
}

function findCommentaryForStep(replay, stepIndex, currentTurn) {
  const list = Array.isArray(replay?.commentary) ? replay.commentary : [];
  if (list.length === 0 || stepIndex === 0 || !currentTurn) return null;

  // 1. Direct turnNumber match (demo replays & enriched live replays)
  const byTurn = list.find(
    (c) => typeof c.turnNumber === 'number' && c.turnNumber > 0 && c.turnNumber === currentTurn.turnNumber
  );
  if (byTurn) return byTurn;

  // 2. Direct turnSequence match (live server RoomManager.addCommentary schema)
  if (typeof currentTurn.turnSequence === 'number') {
    const bySeq = list.find(
      (c) => typeof c.turnSequence === 'number' && c.turnSequence === currentTurn.turnSequence
    );
    if (bySeq) return bySeq;
  }

  // 3. Timestamp window fallback (supports both `timestamp` ISO string and `createdAt`,
  //    skipping entries explicitly tagged for a different turnNumber/turnSequence)
  if (currentTurn.timestamp) {
    const currTs = Date.parse(currentTurn.timestamp);
    const prevTurn = stepIndex > 1 ? replay.turns[stepIndex - 2] : null;
    const prevTs = prevTurn?.timestamp ? Date.parse(prevTurn.timestamp) : 0;
    const matched = list.find((c) => {
      if (typeof c.turnNumber === 'number' && c.turnNumber > 0 && c.turnNumber !== currentTurn.turnNumber) {
        return false;
      }
      if (
        typeof c.turnSequence === 'number' &&
        typeof currentTurn.turnSequence === 'number' &&
        c.turnSequence !== currentTurn.turnSequence
      ) {
        return false;
      }
      const rawTs = c.timestamp ?? c.createdAt;
      const ts = typeof rawTs === 'number' ? rawTs : Date.parse(rawTs || '');
      return !Number.isNaN(ts) && ts > prevTs && ts <= currTs + 4000;
    });
    if (matched) return matched;
  }
  return null;
}

/**
 * Lightweight client-side replay analyzer fallback (used when a user imports a local
 * JSON replay file directly from disk without hitting `/api/replays/:id/analysis`).
 */
export function computeClientReplayAnalysis(replay) {
  if (!replay || !Array.isArray(replay.turns)) return null;
  const playersMap = new Map();
  const seeds = replay.finalStandings?.length ? replay.finalStandings : replay.initialPlayers || [];
  seeds.forEach((p, idx) => {
    if (!p?.id) return;
    playersMap.set(p.id, {
      id: p.id,
      name: p.name || `상인 ${idx + 1}`,
      seatType: p.seatType || 'human',
      rank: p.rank || null,
      finalPoints: p.points ?? 0,
      finalCardCount: p.cardCount ?? 0,
      totalTurns: 0,
      totalThinkingMs: 0,
      avgThinkingMs: 0,
      pointsPerTurn: 0,
      actionCounts: { 'buy-card': 0, 'take-gems': 0, 'take-two-gems': 0, 'reserve-card': 0, 'return-gems': 0 },
      boughtByTier: { 1: 0, 2: 0, 3: 0 },
      reservesConverted: 0,
      reserveConversionRate: 100,
      missedHighPvBuys: 0,
      gemCapOverflows: 0,
      timeoutAutos: 0,
      recommendations: [],
    });
  });

  const turningPoints = [];

  for (const turn of replay.turns) {
    let stats = playersMap.get(turn.actorId);
    if (!stats && turn.actorId) {
      stats = {
        id: turn.actorId,
        name: turn.actorName || turn.actorId,
        seatType: turn.seatType || 'human',
        rank: null,
        finalPoints: 0,
        finalCardCount: 0,
        totalTurns: 0,
        totalThinkingMs: 0,
        avgThinkingMs: 0,
        pointsPerTurn: 0,
        actionCounts: { 'buy-card': 0, 'take-gems': 0, 'take-two-gems': 0, 'reserve-card': 0, 'return-gems': 0 },
        boughtByTier: { 1: 0, 2: 0, 3: 0 },
        reservesConverted: 0,
        reserveConversionRate: 100,
        missedHighPvBuys: 0,
        gemCapOverflows: 0,
        timeoutAutos: 0,
        recommendations: [],
      };
      playersMap.set(turn.actorId, stats);
    }
    if (!stats) continue;

    const actionType = turn.action?.type;
    if (actionType !== 'return-gems') {
      stats.totalTurns += 1;
      stats.totalThinkingMs += Number(turn.thinkingMs) || 0;
    }
    if (actionType && stats.actionCounts[actionType] !== undefined) {
      stats.actionCounts[actionType] += 1;
    }
    if (actionType === 'buy-card' && turn.action.card) {
      const lvl = turn.action.card.level;
      if (stats.boughtByTier[lvl] !== undefined) stats.boughtByTier[lvl] += 1;
      if (turn.action.fromReserved) stats.reservesConverted += 1;
    }
    const flags = Array.isArray(turn.strategicFlags) ? turn.strategicFlags : [];
    if (flags.includes('missed-high-pv-buy')) stats.missedHighPvBuys += 1;
    if (flags.includes('gem-cap-overflow') && actionType !== 'return-gems') stats.gemCapOverflows += 1;
    if (flags.includes('timeout-auto')) stats.timeoutAutos += 1;

    if (turn.postActor) {
      stats.finalPoints = Math.max(stats.finalPoints, Number(turn.postActor.points) || 0);
      stats.finalCardCount = Number(turn.postActor.cardCount) || stats.finalCardCount;
    }

    if (
      flags.includes('final-round-trigger') ||
      flags.includes('noble-visit') ||
      (turn.pointsGained || 0) >= 4 ||
      flags.includes('missed-high-pv-buy')
    ) {
      let reason = `${turn.actorName} 주요 분기점`;
      if (flags.includes('final-round-trigger')) {
        reason = `${turn.actorName} 15점 달성 — 최종 라운드 돌입 (+${turn.pointsGained} PV)`;
      } else if (flags.includes('noble-visit')) {
        reason = `${turn.actorName} 귀족 방문 영입 (총 +${turn.pointsGained} PV)`;
      } else if ((turn.pointsGained || 0) >= 4) {
        reason = `${turn.actorName} 고득점 ${turn.action?.card?.level || ''}단계 카드 구매 (+${turn.pointsGained} PV)`;
      } else if (flags.includes('missed-high-pv-buy')) {
        reason = `${turn.actorName}, 즉시 구매 가능한 ${turn.missedAffordableHighPv?.points || 2}점 카드를 건너뜀`;
      }
      turningPoints.push({
        turnNumber: turn.turnNumber,
        roundNumber: turn.roundNumber,
        actorId: turn.actorId,
        actorName: turn.actorName,
        pointsGained: turn.pointsGained || 0,
        flags,
        reason,
      });
    }
  }

  const playerStats = Array.from(playersMap.values()).map((s) => {
    const avgThinkingMs = s.totalTurns > 0 ? Math.round(s.totalThinkingMs / s.totalTurns) : 0;
    const pointsPerTurn = s.totalTurns > 0 ? Number((s.finalPoints / s.totalTurns).toFixed(2)) : 0;
    const reservesMade = s.actionCounts['reserve-card'];
    const reserveConversionRate =
      reservesMade > 0 ? Number(((s.reservesConverted / reservesMade) * 100).toFixed(1)) : 100;
    const recommendations = [];
    if (s.missedHighPvBuys > 0) {
      recommendations.push(`즉시 구매 가능했던 고득점 카드를 ${s.missedHighPvBuys}회 건너뛰었습니다. 템포 손실에 유의하세요.`);
    }
    if (s.gemCapOverflows >= 2) {
      recommendations.push(`보석 10개 한도 초과가 ${s.gemCapOverflows}회 발생했습니다.`);
    }
    if (recommendations.length === 0) {
      recommendations.push(`안정적인 보석 운용과 카드 전환 템포를 보였습니다(턴당 ${pointsPerTurn} PV).`);
    }
    return {
      ...s,
      avgThinkingMs,
      pointsPerTurn,
      reserveConversionRate,
      recommendations,
    };
  });

  playerStats.sort((a, b) => (a.rank || 99) - (b.rank || 99) || b.finalPoints - a.finalPoints);
  playerStats.forEach((ps, idx) => {
    if (!ps.rank) ps.rank = idx + 1;
  });

  return {
    matchId: replay.matchId,
    roomCode: replay.roomCode,
    mode: replay.mode,
    totalTurns: replay.turns.length,
    winner: replay.winner,
    playerStats,
    turningPoints: turningPoints.slice(0, 20),
  };
}

/**
 * Generates a realistic, deterministic 8-turn Splendor showcase replay JSON
 * so users can immediately step through visual board updates even before finishing a live match.
 */
export function buildSampleDemoReplay() {
  const initialBoard = {
    gems: { white: 5, blue: 5, green: 5, red: 5, black: 5, gold: 5 },
    nobles: [
      { id: 'n1', points: 3, cost: { white: 3, blue: 3, green: 3 } },
      { id: 'n2', points: 3, cost: { red: 4, black: 4 } },
      { id: 'n3', points: 3, cost: { blue: 4, green: 4 } },
      { id: 'n4', points: 3, cost: { white: 4, black: 4 } },
    ],
    board: {
      3: [
        { id: 'l3-1', level: 3, color: 'blue', points: 4, cost: { white: 7 } },
        { id: 'l3-2', level: 3, color: 'green', points: 4, cost: { blue: 6, green: 3, white: 3 } },
        { id: 'l3-3', level: 3, color: 'red', points: 5, cost: { green: 7, red: 3 } },
        { id: 'l3-4', level: 3, color: 'black', points: 3, cost: { white: 3, blue: 3, green: 5, red: 3 } },
      ],
      2: [
        { id: 'l2-1', level: 2, color: 'white', points: 2, cost: { green: 1, red: 4, black: 2 } },
        { id: 'l2-2', level: 2, color: 'blue', points: 3, cost: { blue: 6 } },
        { id: 'l2-3', level: 2, color: 'green', points: 2, cost: { white: 4, blue: 2, black: 1 } },
        { id: 'l2-4', level: 2, color: 'red', points: 1, cost: { blue: 2, red: 2, black: 3 } },
      ],
      1: [
        { id: 'l1-1', level: 1, color: 'blue', points: 0, cost: { white: 1, green: 1, red: 1, black: 1 } },
        { id: 'l1-2', level: 1, color: 'green', points: 1, cost: { black: 4 } },
        { id: 'l1-3', level: 1, color: 'white', points: 0, cost: { blue: 2, green: 1 } },
        { id: 'l1-4', level: 1, color: 'red', points: 0, cost: { white: 2, blue: 1 } },
      ],
    },
    deckCounts: { 1: 36, 2: 26, 3: 16 },
  };

  const baseBoard1 = structuredClone(initialBoard);
  baseBoard1.gems = { white: 4, blue: 4, green: 4, red: 5, black: 5, gold: 5 };

  const baseBoard2 = structuredClone(baseBoard1);
  baseBoard2.gems = { white: 4, blue: 4, green: 4, red: 5, black: 3, gold: 5 };

  const baseBoard3 = structuredClone(baseBoard2);
  baseBoard3.gems = { white: 4, blue: 4, green: 4, red: 5, black: 3, gold: 4 };
  baseBoard3.board[2][1] = { id: 'l2-5', level: 2, color: 'black', points: 2, cost: { white: 5 } };
  baseBoard3.deckCounts[2] = 25;

  const baseBoard4 = structuredClone(baseBoard3);
  baseBoard4.gems = { white: 4, blue: 6, green: 5, red: 5, black: 3, gold: 4 };
  baseBoard4.board[1][2] = { id: 'l1-5', level: 1, color: 'black', points: 1, cost: { blue: 4 } };
  baseBoard4.deckCounts[1] = 35;

  const baseBoard5 = structuredClone(baseBoard4);
  baseBoard5.gems = { white: 4, blue: 6, green: 5, red: 5, black: 5, gold: 4 };
  baseBoard5.board[1][1] = { id: 'l1-6', level: 1, color: 'red', points: 1, cost: { white: 4 } };
  baseBoard5.deckCounts[1] = 34;

  const baseBoard6 = structuredClone(baseBoard5);
  baseBoard6.gems = { white: 4, blue: 6, green: 5, red: 5, black: 5, gold: 5 };
  baseBoard6.nobles = baseBoard6.nobles.filter((n) => n.id !== 'n3');

  const p1Start = {
    id: 'demo-p1',
    name: '메디치 전략가',
    seatType: 'mcp-agent',
    points: 0,
    gems: { ...EMPTY_GEMS },
    totalGems: 0,
    discounts: { ...EMPTY_DISCOUNTS },
    cardCount: 0,
    reservedCount: 0,
    reservedIds: [],
    nobleIds: [],
  };
  const p2Start = {
    id: 'demo-p2',
    name: '보르자 책략가',
    seatType: 'mcp-agent',
    points: 0,
    gems: { ...EMPTY_GEMS },
    totalGems: 0,
    discounts: { ...EMPTY_DISCOUNTS },
    cardCount: 0,
    reservedCount: 0,
    reservedIds: [],
    nobleIds: [],
  };
  const p3Start = {
    id: 'demo-p3',
    name: '로렌초 (AI)',
    seatType: 'builtin-ai',
    points: 0,
    gems: { ...EMPTY_GEMS },
    totalGems: 0,
    discounts: { ...EMPTY_DISCOUNTS },
    cardCount: 0,
    reservedCount: 0,
    reservedIds: [],
    nobleIds: [],
  };

  const p1After1 = {
    ...p1Start,
    gems: { white: 1, blue: 1, green: 1, red: 0, black: 0, gold: 0 },
    totalGems: 3,
  };
  const p2After2 = {
    ...p2Start,
    gems: { white: 0, blue: 0, green: 0, red: 0, black: 2, gold: 0 },
    totalGems: 2,
  };
  const p3After3 = {
    ...p3Start,
    gems: { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 1 },
    totalGems: 1,
    reservedCount: 1,
    reservedIds: ['l2-2'],
  };
  const p1After4 = {
    ...p1After1,
    points: 1,
    gems: { white: 1, blue: 0, green: 0, red: 0, black: 0, gold: 0 },
    totalGems: 1,
    discounts: { ...EMPTY_DISCOUNTS, white: 1 },
    cardCount: 1,
  };
  const p2After5 = {
    ...p2After2,
    points: 1,
    gems: { ...EMPTY_GEMS },
    totalGems: 0,
    discounts: { ...EMPTY_DISCOUNTS, green: 1 },
    cardCount: 1,
  };
  const p3After6 = {
    ...p3After3,
    points: 15,
    gems: { ...EMPTY_GEMS },
    totalGems: 0,
    discounts: { white: 1, blue: 4, green: 4, red: 1, black: 1 },
    cardCount: 11,
    reservedCount: 0,
    reservedIds: [],
    nobleIds: ['n3'],
  };

  return {
    schemaVersion: 1,
    matchId: 'demo_renaissance_showcase',
    roomCode: 'DEMO01',
    mode: 'agent',
    startedAt: '2026-11-29T12:00:00.000Z',
    finishedAt: '2026-11-29T12:14:30.000Z',
    initialPlayers: [
      { seatIndex: 0, id: 'demo-p1', name: '메디치 전략가', seatType: 'mcp-agent', isAi: false, agentMeta: { model: 'gemini-3' } },
      { seatIndex: 1, id: 'demo-p2', name: '보르자 책략가', seatType: 'mcp-agent', isAi: false, agentMeta: { model: 'claude-4' } },
      { seatIndex: 2, id: 'demo-p3', name: '로렌초 (AI)', seatType: 'builtin-ai', isAi: true, agentMeta: null },
    ],
    initialBoard,
    turns: [
      {
        turnNumber: 1,
        roundNumber: 1,
        turnSequence: 1,
        timestamp: '2026-11-29T12:00:04.000Z',
        actorId: 'demo-p1',
        actorName: '메디치 전략가',
        seatType: 'mcp-agent',
        thinkingMs: 1420,
        action: { type: 'take-gems', colors: ['white', 'blue', 'green'] },
        rationale: '1단계 다이아몬드 카드(청2·녹1)와 귀족 n1(백3·청3·녹3) 루트를 동시에 노리며 3색 채집.',
        pointsGained: 0,
        visitedNobles: [],
        strategicFlags: [],
        preActor: p1Start,
        postActor: p1After1,
        postBoard: baseBoard1,
        standingsSnapshot: [
          { id: 'demo-p1', name: '메디치 전략가', points: 0, cardCount: 0, totalGems: 3 },
          { id: 'demo-p2', name: '보르자 책략가', points: 0, cardCount: 0, totalGems: 0 },
          { id: 'demo-p3', name: '로렌초 (AI)', points: 0, cardCount: 0, totalGems: 0 },
        ],
      },
      {
        turnNumber: 2,
        roundNumber: 1,
        turnSequence: 2,
        timestamp: '2026-11-29T12:00:11.000Z',
        actorId: 'demo-p2',
        actorName: '보르자 책략가',
        seatType: 'mcp-agent',
        thinkingMs: 1890,
        action: { type: 'take-two-gems', color: 'black' },
        rationale: '1단계 1점 에메랄드 카드(오닉스 4)를 빠르게 확보하기 위해 오닉스 2개 선점.',
        pointsGained: 0,
        visitedNobles: [],
        strategicFlags: [],
        preActor: p2Start,
        postActor: p2After2,
        postBoard: baseBoard2,
        standingsSnapshot: [
          { id: 'demo-p1', name: '메디치 전략가', points: 0, cardCount: 0, totalGems: 3 },
          { id: 'demo-p2', name: '보르자 책략가', points: 0, cardCount: 0, totalGems: 2 },
          { id: 'demo-p3', name: '로렌초 (AI)', points: 0, cardCount: 0, totalGems: 0 },
        ],
      },
      {
        turnNumber: 3,
        roundNumber: 1,
        turnSequence: 3,
        timestamp: '2026-11-29T12:00:15.000Z',
        actorId: 'demo-p3',
        actorName: '로렌초 (AI)',
        seatType: 'builtin-ai',
        thinkingMs: 950,
        action: {
          type: 'reserve-card',
          card: { id: 'l2-2', level: 2, color: 'blue', points: 3, cost: { blue: 6 } },
          fromDeck: false,
          gotGold: true,
        },
        rationale: null,
        pointsGained: 0,
        visitedNobles: [],
        strategicFlags: [],
        preActor: p3Start,
        postActor: p3After3,
        postBoard: baseBoard3,
        standingsSnapshot: [
          { id: 'demo-p1', name: '메디치 전략가', points: 0, cardCount: 0, totalGems: 3 },
          { id: 'demo-p2', name: '보르자 책략가', points: 0, cardCount: 0, totalGems: 2 },
          { id: 'demo-p3', name: '로렌초 (AI)', points: 0, cardCount: 0, totalGems: 1 },
        ],
      },
      {
        turnNumber: 4,
        roundNumber: 2,
        turnSequence: 4,
        timestamp: '2026-11-29T12:00:22.000Z',
        actorId: 'demo-p1',
        actorName: '메디치 전략가',
        seatType: 'mcp-agent',
        thinkingMs: 1340,
        action: {
          type: 'buy-card',
          card: { id: 'l1-3', level: 1, color: 'white', points: 0, cost: { blue: 2, green: 1 } },
          fromReserved: false,
        },
        rationale: '저렴한 1단계 다이아몬드 영구 할인 엔진을 선제 구축하여 중반 2~3단계 전환 가속.',
        pointsGained: 1,
        visitedNobles: [],
        strategicFlags: [],
        preActor: p1After1,
        postActor: p1After4,
        postBoard: baseBoard4,
        standingsSnapshot: [
          { id: 'demo-p1', name: '메디치 전략가', points: 1, cardCount: 1, totalGems: 1 },
          { id: 'demo-p2', name: '보르자 책략가', points: 0, cardCount: 0, totalGems: 2 },
          { id: 'demo-p3', name: '로렌초 (AI)', points: 0, cardCount: 0, totalGems: 1 },
        ],
      },
      {
        turnNumber: 5,
        roundNumber: 2,
        turnSequence: 5,
        timestamp: '2026-11-29T12:00:29.000Z',
        actorId: 'demo-p2',
        actorName: '보르자 책략가',
        seatType: 'mcp-agent',
        thinkingMs: 1610,
        action: {
          type: 'buy-card',
          card: { id: 'l1-2', level: 1, color: 'green', points: 1, cost: { black: 4 } },
          fromReserved: false,
        },
        rationale: '1단계 1점 에메랄드 카드를 구매하며 초반 승점 선취 및 녹색 엔진 개시.',
        pointsGained: 1,
        visitedNobles: [],
        strategicFlags: [],
        preActor: p2After2,
        postActor: p2After5,
        postBoard: baseBoard5,
        standingsSnapshot: [
          { id: 'demo-p1', name: '메디치 전략가', points: 1, cardCount: 1, totalGems: 1 },
          { id: 'demo-p2', name: '보르자 책략가', points: 1, cardCount: 1, totalGems: 0 },
          { id: 'demo-p3', name: '로렌초 (AI)', points: 0, cardCount: 0, totalGems: 1 },
        ],
      },
      {
        turnNumber: 6,
        roundNumber: 2,
        turnSequence: 6,
        timestamp: '2026-11-29T12:00:35.000Z',
        actorId: 'demo-p3',
        actorName: '로렌초 (AI)',
        seatType: 'builtin-ai',
        thinkingMs: 1120,
        action: {
          type: 'buy-card',
          card: { id: 'l2-2', level: 2, color: 'blue', points: 3, cost: { blue: 6 } },
          fromReserved: true,
        },
        rationale: '킵해 둔 2단계 3점 사파이어 카드를 구매하며 귀족(청4·녹4) 방문 조건을 동시에 달성!',
        pointsGained: 6,
        visitedNobles: [{ id: 'n3', points: 3 }],
        strategicFlags: ['high-pv-buy', 'reserve-converted', 'noble-visit', 'final-round-trigger'],
        preActor: p3After3,
        postActor: p3After6,
        postBoard: baseBoard6,
        standingsSnapshot: [
          { id: 'demo-p1', name: '메디치 전략가', points: 1, cardCount: 1, totalGems: 1 },
          { id: 'demo-p2', name: '보르자 책략가', points: 1, cardCount: 1, totalGems: 0 },
          { id: 'demo-p3', name: '로렌초 (AI)', points: 15, cardCount: 11, totalGems: 0 },
        ],
      },
    ],
    commentary: [
      {
        id: 'c-demo-1',
        turnNumber: 3,
        author: 'AI 중계진',
        tone: 'analysis',
        text: '로렌초가 2단계 3점 사파이어 카드를 선점 킵하며 황금 조커까지 확보했습니다. 중반 폭발력이 기대되는 수입니다.',
      },
      {
        id: 'c-demo-2',
        turnNumber: 6,
        author: 'AI 중계진',
        tone: 'turning-point',
        text: '결정적 승부처! 킵해 둔 사파이어 3점 카드 구매와 동시에 귀족(+3점) 영입까지 성공하며 단숨에 15점에 도달합니다!',
      },
    ],
    finalStandings: [
      { rank: 1, id: 'demo-p3', name: '로렌초 (AI)', seatType: 'builtin-ai', points: 15, cardCount: 11, nobleCount: 1 },
      { rank: 2, id: 'demo-p1', name: '메디치 전략가', seatType: 'mcp-agent', points: 1, cardCount: 1, nobleCount: 0 },
      { rank: 3, id: 'demo-p2', name: '보르자 책략가', seatType: 'mcp-agent', points: 1, cardCount: 1, nobleCount: 0 },
    ],
    winner: { id: 'demo-p3', name: '로렌초 (AI)', seatType: 'builtin-ai', points: 15, cardCount: 11 },
  };
}
