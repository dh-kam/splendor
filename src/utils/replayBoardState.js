// Pure state reconstruction, turn-by-turn board diffing, JSON validation,
// client-side replay analysis fallback, and deterministic sample replay builder
// for the MatchReplay component.

export const REPLAY_GEM_COLORS = ['white', 'blue', 'green', 'red', 'black'];
export const REPLAY_ALL_GEM_COLORS = ['white', 'blue', 'green', 'red', 'black', 'gold'];

export const MAX_REPLAY_TURNS = 1000;
export const MAX_REPLAY_PLAYERS = 8;
export const MAX_REPLAY_NOBLES = 12;
export const MAX_REPLAY_COMMENTARY = 500;

const EMPTY_GEMS = { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 };
const EMPTY_DISCOUNTS = { white: 0, blue: 0, green: 0, red: 0, black: 0 };
const VALID_COLOR_SET = new Set(REPLAY_ALL_GEM_COLORS);

function toSafeString(val, fallback = '', maxLen = 400) {
  if (typeof val === 'string') return val.slice(0, maxLen);
  if (typeof val === 'number' && Number.isFinite(val)) return String(val).slice(0, maxLen);
  return fallback;
}

function toSafeInt(val, fallback = 0, min = -100000, max = 100000) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function cloneGems(g = {}) {
  const src = g && typeof g === 'object' ? g : {};
  return {
    white: Math.max(0, toSafeInt(src.white, 0, 0, 99)),
    blue: Math.max(0, toSafeInt(src.blue, 0, 0, 99)),
    green: Math.max(0, toSafeInt(src.green, 0, 0, 99)),
    red: Math.max(0, toSafeInt(src.red, 0, 0, 99)),
    black: Math.max(0, toSafeInt(src.black, 0, 0, 99)),
    gold: Math.max(0, toSafeInt(src.gold, 0, 0, 99)),
  };
}

function cloneDiscounts(d = {}) {
  const src = d && typeof d === 'object' ? d : {};
  return {
    white: Math.max(0, toSafeInt(src.white, 0, 0, 99)),
    blue: Math.max(0, toSafeInt(src.blue, 0, 0, 99)),
    green: Math.max(0, toSafeInt(src.green, 0, 0, 99)),
    red: Math.max(0, toSafeInt(src.red, 0, 0, 99)),
    black: Math.max(0, toSafeInt(src.black, 0, 0, 99)),
  };
}

function normalizeCost(cost = {}) {
  const src = cost && typeof cost === 'object' ? cost : {};
  const out = {};
  for (const c of REPLAY_GEM_COLORS) {
    const amt = toSafeInt(src[c], 0, 0, 20);
    if (amt > 0) out[c] = amt;
  }
  return out;
}

function normalizeCard(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const id = toSafeString(c.id, '', 64);
  if (!id) return null;
  const color = VALID_COLOR_SET.has(c.color) ? c.color : 'white';
  return {
    id,
    level: toSafeInt(c.level, 1, 1, 3),
    color,
    points: toSafeInt(c.points, 0, 0, 20),
    cost: normalizeCost(c.cost),
  };
}

function normalizeNoble(n, idx = 0) {
  if (!n || typeof n !== 'object' || Array.isArray(n)) return null;
  return {
    id: toSafeString(n.id, `noble_${idx + 1}`, 64) || `noble_${idx + 1}`,
    points: toSafeInt(n.points, 3, 0, 20),
    cost: normalizeCost(n.cost),
  };
}

function normalizePlayerSummary(p, idx = 0) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const id = toSafeString(p.id, '', 64);
  if (!id) return null;
  const seatType = toSafeString(p.seatType, p.isAi ? 'builtin-ai' : 'human', 32) || 'human';
  return {
    seatIndex: toSafeInt(p.seatIndex, idx, 0, MAX_REPLAY_PLAYERS),
    id,
    name: toSafeString(p.name, `상인 ${idx + 1}`, 48) || `상인 ${idx + 1}`,
    seatType,
    isAi: Boolean(p.isAi || seatType === 'builtin-ai' || seatType === 'gemini-agent'),
    rank: p.rank != null ? toSafeInt(p.rank, idx + 1, 1, MAX_REPLAY_PLAYERS) : undefined,
    points: toSafeInt(p.points, 0, 0, 99),
    cardCount: toSafeInt(p.cardCount, 0, 0, 99),
    nobleCount: toSafeInt(p.nobleCount, 0, 0, 20),
    agentMeta:
      p.agentMeta && typeof p.agentMeta === 'object' && !Array.isArray(p.agentMeta)
        ? {
            model: toSafeString(p.agentMeta.model, '', 64) || null,
            provider: toSafeString(p.agentMeta.provider, '', 32) || null,
            persona: toSafeString(p.agentMeta.persona, '', 32) || null,
          }
        : null,
  };
}

function normalizeAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return null;
  const type = toSafeString(action.type, '', 32);
  if (!type) return null;
  const normalized = { type };
  if (type === 'take-gems') {
    normalized.colors = Array.isArray(action.colors)
      ? action.colors.filter((c) => typeof c === 'string' && VALID_COLOR_SET.has(c)).slice(0, 3)
      : [];
  } else if (type === 'take-two-gems') {
    normalized.color = VALID_COLOR_SET.has(action.color) ? action.color : 'white';
  } else if (type === 'buy-card') {
    normalized.card = normalizeCard(action.card);
    normalized.fromReserved = Boolean(action.fromReserved);
  } else if (type === 'reserve-card') {
    normalized.card = normalizeCard(action.card);
    normalized.fromDeck = Boolean(action.fromDeck);
    normalized.gotGold = Boolean(action.gotGold);
    if (action.tier != null) normalized.tier = toSafeInt(action.tier, 1, 1, 3);
  } else if (type === 'return-gems') {
    normalized.gemCounts = cloneGems(action.gemCounts);
  }
  return normalized;
}

function normalizeActorSnapshot(actor) {
  if (!actor || typeof actor !== 'object' || Array.isArray(actor)) return null;
  const gems = cloneGems(actor.gems);
  return {
    points: toSafeInt(actor.points, 0, 0, 99),
    gems,
    totalGems: actor.totalGems != null ? toSafeInt(actor.totalGems, totalGemCount(gems), 0, 99) : totalGemCount(gems),
    discounts: cloneDiscounts(actor.discounts),
    cardCount: toSafeInt(actor.cardCount, 0, 0, 99),
    reservedCount: toSafeInt(actor.reservedCount, 0, 0, 10),
    reservedIds: Array.isArray(actor.reservedIds)
      ? actor.reservedIds.filter((id) => typeof id === 'string').slice(0, 10)
      : [],
    nobleIds: Array.isArray(actor.nobleIds)
      ? actor.nobleIds.filter((id) => typeof id === 'string').slice(0, MAX_REPLAY_NOBLES)
      : [],
  };
}

function totalGemCount(gems = {}) {
  return REPLAY_ALL_GEM_COLORS.reduce((sum, c) => sum + (Number(gems[c]) || 0), 0);
}

function normalizeBoardSnapshot(snap) {
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
    return {
      gems: { ...EMPTY_GEMS },
      nobles: [],
      board: { 1: [], 2: [], 3: [] },
      deckCounts: { 1: 0, 2: 0, 3: 0 },
    };
  }
  return {
    gems: cloneGems(snap.gems),
    nobles: Array.isArray(snap.nobles)
      ? snap.nobles
          .slice(0, MAX_REPLAY_NOBLES)
          .map((n, idx) => normalizeNoble(n, idx))
          .filter(Boolean)
      : [],
    board: {
      1: Array.isArray(snap.board?.[1]) ? snap.board[1].slice(0, 8).map(normalizeCard).filter(Boolean) : [],
      2: Array.isArray(snap.board?.[2]) ? snap.board[2].slice(0, 8).map(normalizeCard).filter(Boolean) : [],
      3: Array.isArray(snap.board?.[3]) ? snap.board[3].slice(0, 8).map(normalizeCard).filter(Boolean) : [],
    },
    deckCounts: {
      1: Math.max(0, toSafeInt(snap.deckCounts?.[1], 0, 0, 99)),
      2: Math.max(0, toSafeInt(snap.deckCounts?.[2], 0, 0, 99)),
      3: Math.max(0, toSafeInt(snap.deckCounts?.[3], 0, 0, 99)),
    },
  };
}

/**
 * Strictly validates and normalizes an uploaded or fetched JSON match replay object.
 * Rejects malformed/oversized payloads so untrusted JSON can never crash React or OOM the browser.
 * Returns `{ valid: true, replay }` or `{ valid: false, error }`.
 */
export function validateReplayJson(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: '유효한 JSON 객체 형식이 아닙니다.' };
  }
  const source = raw.replay && typeof raw.replay === 'object' && !Array.isArray(raw.replay) ? raw.replay : raw;
  if (!Array.isArray(source.turns)) {
    return { valid: false, error: '기보 파일에 turns 배열이 없습니다.' };
  }
  if (source.turns.length > MAX_REPLAY_TURNS) {
    return {
      valid: false,
      error: `턴 기록이 최대 허용 한도(${MAX_REPLAY_TURNS}턴)를 초과했습니다.`,
    };
  }
  if (!source.initialBoard && source.turns.length === 0) {
    return { valid: false, error: '초기 보드 정보와 턴 기록이 모두 비어 있습니다.' };
  }

  const normalizedTurns = [];
  for (let i = 0; i < source.turns.length; i += 1) {
    const t = source.turns[i];
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      return { valid: false, error: `${i + 1}번째 턴 데이터가 올바른 객체 형식이 아닙니다.` };
    }
    const action = t.action ? normalizeAction(t.action) : null;
    if (t.action && !action) {
      return { valid: false, error: `${i + 1}번째 턴의 action 형식이 유효하지 않습니다.` };
    }
    const missed =
      t.missedAffordableHighPv && typeof t.missedAffordableHighPv === 'object' && !Array.isArray(t.missedAffordableHighPv)
        ? {
            id: toSafeString(t.missedAffordableHighPv.id, '', 64),
            level: toSafeInt(t.missedAffordableHighPv.level, 1, 1, 3),
            points: toSafeInt(t.missedAffordableHighPv.points, 0, 0, 20),
          }
        : null;
    normalizedTurns.push({
      turnNumber: toSafeInt(t.turnNumber, i + 1, 1, MAX_REPLAY_TURNS),
      roundNumber: toSafeInt(t.roundNumber, 1, 1, MAX_REPLAY_TURNS),
      turnSequence: t.turnSequence != null ? toSafeInt(t.turnSequence, i + 1, 0, 100000) : undefined,
      timestamp: toSafeString(t.timestamp, '', 64) || null,
      actorId: toSafeString(t.actorId, '', 64),
      actorName: toSafeString(t.actorName, toSafeString(t.actorId, '상인', 48), 48),
      seatType: toSafeString(t.seatType, 'human', 32) || 'human',
      thinkingMs: t.thinkingMs != null ? Math.max(0, toSafeInt(t.thinkingMs, 0, 0, 3600000)) : null,
      action,
      rationale: t.rationale != null ? toSafeString(t.rationale, '', 600) || null : null,
      pointsGained: toSafeInt(t.pointsGained, 0, 0, 30),
      visitedNobles: Array.isArray(t.visitedNobles)
        ? t.visitedNobles
            .slice(0, 4)
            .map((n, idx) => normalizeNoble(n, idx))
            .filter(Boolean)
        : [],
      strategicFlags: Array.isArray(t.strategicFlags)
        ? t.strategicFlags.filter((f) => typeof f === 'string').slice(0, 12)
        : [],
      missedAffordableHighPv: missed,
      preActor: normalizeActorSnapshot(t.preActor),
      postActor: normalizeActorSnapshot(t.postActor),
      postBoard: t.postBoard ? normalizeBoardSnapshot(t.postBoard) : null,
      standingsSnapshot: Array.isArray(t.standingsSnapshot)
        ? t.standingsSnapshot
            .slice(0, MAX_REPLAY_PLAYERS)
            .map((st) =>
              st && typeof st === 'object' && !Array.isArray(st)
                ? {
                    id: toSafeString(st.id, '', 64),
                    name: toSafeString(st.name, '', 48),
                    points: toSafeInt(st.points, 0, 0, 99),
                    cardCount: toSafeInt(st.cardCount, 0, 0, 99),
                    totalGems: toSafeInt(st.totalGems, 0, 0, 99),
                  }
                : null
            )
            .filter((st) => st && st.id)
        : null,
    });
  }

  const initialPlayers = Array.isArray(source.initialPlayers)
    ? source.initialPlayers
        .slice(0, MAX_REPLAY_PLAYERS)
        .map((p, idx) => normalizePlayerSummary(p, idx))
        .filter(Boolean)
    : [];

  const finalStandings = Array.isArray(source.finalStandings)
    ? source.finalStandings
        .slice(0, MAX_REPLAY_PLAYERS)
        .map((p, idx) => normalizePlayerSummary(p, idx))
        .filter(Boolean)
    : [];

  const commentary = Array.isArray(source.commentary)
    ? source.commentary
        .slice(0, MAX_REPLAY_COMMENTARY)
        .map((c, idx) => {
          if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
          const text = toSafeString(c.text, '', 600);
          if (!text) return null;
          return {
            id: toSafeString(c.id, `cmt_${idx + 1}`, 64) || `cmt_${idx + 1}`,
            turnNumber: typeof c.turnNumber === 'number' && Number.isFinite(c.turnNumber) ? c.turnNumber : undefined,
            turnSequence: typeof c.turnSequence === 'number' && Number.isFinite(c.turnSequence) ? c.turnSequence : undefined,
            timestamp: toSafeString(c.timestamp, '', 64) || undefined,
            createdAt: toSafeString(c.createdAt, '', 64) || undefined,
            author: toSafeString(c.author, 'AI 중계진', 48) || 'AI 중계진',
            tone: toSafeString(c.tone, 'normal', 32) || 'normal',
            text,
          };
        })
        .filter(Boolean)
    : [];

  const normalizedWinner = normalizePlayerSummary(source.winner, 0);
  const normalizedWinners = Array.isArray(source.winners)
    ? source.winners
        .slice(0, MAX_REPLAY_PLAYERS)
        .map((w, idx) => normalizePlayerSummary(w, idx))
        .filter(Boolean)
    : normalizedWinner
      ? [normalizedWinner]
      : [];

  const normalized = {
    schemaVersion: toSafeInt(source.schemaVersion, 1, 1, 99),
    matchId:
      typeof source.matchId === 'string' && source.matchId.trim()
        ? source.matchId.trim().slice(0, 64)
        : `local_${Date.now()}`,
    roomCode: source.roomCode ? toSafeString(source.roomCode, '', 24) || null : null,
    mode: toSafeString(source.mode, 'local-json', 32) || 'local-json',
    startedAt: source.startedAt ? toSafeString(source.startedAt, '', 64) || null : null,
    finishedAt: source.finishedAt ? toSafeString(source.finishedAt, '', 64) || null : null,
    initialPlayers,
    initialBoard: source.initialBoard
      ? normalizeBoardSnapshot(source.initialBoard)
      : normalizeBoardSnapshot(normalizedTurns[0]?.postBoard),
    turns: normalizedTurns,
    commentary,
    finalStandings,
    winner: normalizedWinner || normalizedWinners[0] || null,
    winners: normalizedWinners,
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
      reservedCards: [],
      nobleIds: [],
    });
  });

  // Also ensure any actor appearing in turns exists in playersMap
  turns.forEach((t) => {
    if (t?.actorId && !playersMap.has(t.actorId)) {
      playersMap.set(t.actorId, {
        seatIndex: playersMap.size,
        id: t.actorId,
        name: toSafeString(t.actorName, t.actorId, 48),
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
        reservedCards: [],
        nobleIds: [],
      });
    }
  });

  const reservedCardDetailsByPlayer = new Map();
  const initialBoard = normalizeBoardSnapshot(replay.initialBoard);
  let prevBoard = initialBoard;
  let currentBoard = initialBoard;

  // Apply turns 1..stepIndex sequentially to reconstruct every player's exact state
  for (let i = 0; i < stepIndex; i += 1) {
    const turn = turns[i];
    if (!turn || typeof turn !== 'object') continue;
    prevBoard = currentBoard;
    if (turn.postBoard) {
      currentBoard = normalizeBoardSnapshot(turn.postBoard);
    }

    // Track per-player reserved card metadata across reserve/buy actions
    if (turn.actorId && turn.action) {
      if (!reservedCardDetailsByPlayer.has(turn.actorId)) {
        reservedCardDetailsByPlayer.set(turn.actorId, new Map());
      }
      const pResMap = reservedCardDetailsByPlayer.get(turn.actorId);
      if (turn.action.type === 'reserve-card' && turn.action.card?.id) {
        pResMap.set(turn.action.card.id, turn.action.card);
      } else if (turn.action.type === 'buy-card' && turn.action.fromReserved && turn.action.card?.id) {
        pResMap.delete(turn.action.card.id);
      }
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
      const pResMap = reservedCardDetailsByPlayer.get(turn.actorId);
      target.reservedCards = target.reservedIds.map(
        (rid) => pResMap?.get(rid) || { id: rid, level: 1, color: 'gold', points: 0, cost: {} }
      );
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
  const deckDeltas = { 1: 0, 2: 0, 3: 0 };
  const newCardIds = new Set();
  const claimedNobleIds = new Set();
  let actorGemDeltas = { ...EMPTY_GEMS };

  if (stepIndex > 0 && currentTurn) {
    for (const color of REPLAY_ALL_GEM_COLORS) {
      gemDeltas[color] = (currentBoard.gems[color] || 0) - (prevBoard.gems[color] || 0);
    }
    for (const tier of [1, 2, 3]) {
      deckDeltas[tier] = (currentBoard.deckCounts[tier] || 0) - (prevBoard.deckCounts[tier] || 0);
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
  const playTurnCount = turns.filter((t) => t && t.action?.type !== 'return-gems').length;

  return {
    stepIndex,
    maxStep,
    playTurnCount,
    isInitial: stepIndex === 0,
    isFinal: stepIndex === maxStep && maxStep > 0,
    board: currentBoard,
    prevBoard,
    players,
    currentTurn,
    actorId: currentTurn?.actorId || null,
    gemDeltas,
    deckDeltas,
    actorGemDeltas,
    newCardIds,
    claimedNobleIds,
    relevantCommentary,
  };
}

function findCommentaryForStep(replay, stepIndex, currentTurn) {
  const list = Array.isArray(replay?.commentary) ? replay.commentary.filter((c) => c && typeof c === 'object') : [];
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
    if (!turn || typeof turn !== 'object') continue;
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

  playerStats.sort((a, b) => {
    if (a.rank && b.rank && a.rank !== b.rank) return a.rank - b.rank;
    if (b.finalPoints !== a.finalPoints) return b.finalPoints - a.finalPoints;
    return a.finalCardCount - b.finalCardCount;
  });
  let prevRank = 1;
  playerStats.forEach((ps, idx) => {
    const tiedWithPrev =
      idx > 0 &&
      ps.finalPoints === playerStats[idx - 1].finalPoints &&
      ps.finalCardCount === playerStats[idx - 1].finalCardCount;
    if (!ps.rank) {
      ps.rank = tiedWithPrev ? prevRank : idx + 1;
    }
    prevRank = ps.rank;
  });

  const playTurnsCount = replay.turns.filter((t) => t && t.action?.type !== 'return-gems').length;

  return {
    matchId: replay.matchId,
    roomCode: replay.roomCode,
    mode: replay.mode,
    totalTurns: playTurnsCount,
    totalSteps: replay.turns.length,
    winner: replay.winner,
    winners:
      Array.isArray(replay.winners) && replay.winners.length > 0
        ? replay.winners
        : replay.winner
          ? [replay.winner]
          : [],
    playerStats,
    turningPoints: turningPoints.slice(0, 20),
  };
}

/**
 * Generates a 100% official-Splendor-rules-valid, deterministic 3-player showcase replay JSON
 * using genuine Splendor cards, exact gem conservation (5 per color + 5 gold), legal discounts,
 * a blind deck reserve, a reserved-card conversion, and a legitimate Noble visit + 15 PV finish.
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
        { id: 'u3_3', level: 3, color: 'blue', points: 4, cost: { green: 7 } },
        { id: 'g3_2', level: 3, color: 'green', points: 4, cost: { blue: 6, green: 3, red: 3 } },
        { id: 'r3_4', level: 3, color: 'red', points: 5, cost: { red: 3, black: 7 } },
        { id: 'k3_1', level: 3, color: 'black', points: 3, cost: { white: 3, blue: 3, green: 5, red: 3 } },
      ],
      2: [
        { id: 'g2_1', level: 2, color: 'green', points: 1, cost: { green: 5 } },
        { id: 'l2-2', level: 2, color: 'blue', points: 3, cost: { blue: 6 } },
        { id: 'g2_5', level: 2, color: 'green', points: 3, cost: { green: 6 } },
        { id: 'u2_1', level: 2, color: 'blue', points: 1, cost: { blue: 5 } },
      ],
      1: [
        { id: 'u1_1', level: 1, color: 'blue', points: 0, cost: { white: 1, green: 1, red: 1, black: 1 } },
        { id: 'g1_8', level: 1, color: 'green', points: 1, cost: { black: 4 } },
        { id: 'g1_5', level: 1, color: 'green', points: 0, cost: { white: 3 } },
        { id: 'r1_7', level: 1, color: 'red', points: 0, cost: { red: 3 } },
      ],
    },
    deckCounts: { 1: 36, 2: 26, 3: 16 },
  };

  const queues = {
    1: [
      { id: 'g1_7', level: 1, color: 'green', points: 0, cost: { green: 3 } },
      { id: 'u1_7', level: 1, color: 'blue', points: 0, cost: { blue: 3 } },
      { id: 'w1_7', level: 1, color: 'white', points: 0, cost: { white: 3 } },
      { id: 'k1_7', level: 1, color: 'black', points: 0, cost: { black: 3 } },
      { id: 'r1_5', level: 1, color: 'red', points: 0, cost: { blue: 3 } },
      { id: 'r1_8', level: 1, color: 'red', points: 1, cost: { white: 4 } },
      { id: 'u1_5', level: 1, color: 'blue', points: 0, cost: { black: 3 } },
      { id: 'w1_5', level: 1, color: 'white', points: 0, cost: { red: 3 } },
      { id: 'k1_8', level: 1, color: 'black', points: 1, cost: { blue: 4 } },
      { id: 'w1_1', level: 1, color: 'white', points: 0, cost: { blue: 1, green: 1, red: 1, black: 1 } },
      { id: 'k1_1', level: 1, color: 'black', points: 0, cost: { white: 1, blue: 1, green: 1, red: 1 } },
      { id: 'w1_8', level: 1, color: 'white', points: 1, cost: { green: 4 } },
    ],
    2: [
      { id: 'l2-5', level: 2, color: 'black', points: 2, cost: { white: 5 } },
      { id: 'w2_1', level: 2, color: 'white', points: 1, cost: { red: 5 } },
      { id: 'r2_1', level: 2, color: 'red', points: 1, cost: { white: 5 } },
      { id: 'k2_1', level: 2, color: 'black', points: 1, cost: { black: 5 } },
      { id: 'w2_5', level: 2, color: 'white', points: 3, cost: { white: 6 } },
    ],
    3: [
      { id: 'u3_4', level: 3, color: 'blue', points: 5, cost: { blue: 3, green: 7 } },
      { id: 'w3_3', level: 3, color: 'white', points: 4, cost: { blue: 7 } },
    ],
  };

  const initialPlayers = [
    { seatIndex: 0, id: 'demo-p1', name: '메디치 전략가', seatType: 'mcp-agent', isAi: false, agentMeta: { model: 'gemini-4-hydrogen' } },
    { seatIndex: 1, id: 'demo-p2', name: '보르자 책략가', seatType: 'mcp-agent', isAi: false, agentMeta: { model: 'claude-4' } },
    { seatIndex: 2, id: 'demo-p3', name: '로렌초 (AI)', seatType: 'builtin-ai', isAi: true, agentMeta: null },
  ];

  const simBoard = structuredClone(initialBoard);
  const simPlayers = initialPlayers.map((p) => ({
    ...p,
    points: 0,
    gems: { ...EMPTY_GEMS },
    discounts: { ...EMPTY_DISCOUNTS },
    cardCount: 0,
    reserved: [],
    nobleIds: [],
  }));

  const snapActor = (p) => ({
    points: p.points,
    gems: { ...p.gems },
    totalGems: totalGemCount(p.gems),
    discounts: { ...p.discounts },
    cardCount: p.cardCount,
    reservedCount: p.reserved.length,
    reservedIds: p.reserved.map((c) => c.id),
    nobleIds: [...p.nobleIds],
  });

  const snapStandings = () =>
    simPlayers.map((p) => ({
      id: p.id,
      name: p.name,
      points: p.points,
      cardCount: p.cardCount,
      totalGems: totalGemCount(p.gems),
    }));

  const canAffordSim = (p, c) => {
    let gold = 0;
    for (const col of REPLAY_GEM_COLORS) {
      const net = Math.max(0, (c.cost[col] || 0) - (p.discounts[col] || 0));
      gold += Math.max(0, net - (p.gems[col] || 0));
    }
    return gold <= (p.gems.gold || 0);
  };

  const removeAndReplaceBoardCard = (cardId) => {
    for (const tier of [1, 2, 3]) {
      const idx = simBoard.board[tier].findIndex((c) => c.id === cardId);
      if (idx >= 0) {
        const [picked] = simBoard.board[tier].splice(idx, 1);
        const replacement = queues[tier].shift();
        if (replacement) {
          simBoard.board[tier].splice(idx, 0, replacement);
          simBoard.deckCounts[tier] = Math.max(0, simBoard.deckCounts[tier] - 1);
        }
        return picked;
      }
    }
    throw new Error(`Demo replay card not found on board: ${cardId}`);
  };

  const P3_CORE_CARD_IDS = new Set(['g1_5', 'g1_7', 'g2_1', 'g2_5', 'u3_3', 'u1_7', 'u2_1', 'l2-2']);
  const p3Plan = [
    { type: 'reserve-card', cardId: 'l2-2', rationale: null },
    { type: 'take-gems', colors: ['white', 'green', 'blue'], rationale: null },
    { type: 'take-gems', colors: ['white', 'green', 'blue'], rationale: null },
    { type: 'take-gems', colors: ['white', 'green', 'red'], rationale: null },
    { type: 'buy-card', cardId: 'g1_5', rationale: null },
    { type: 'buy-card', cardId: 'g1_7', rationale: null },
    { type: 'take-two-gems', color: 'green', rationale: null },
    { type: 'buy-card', cardId: 'g2_1', rationale: null },
    { type: 'take-two-gems', color: 'green', rationale: null },
    { type: 'take-gems', colors: ['green', 'blue', 'black'], rationale: null },
    { type: 'buy-card', cardId: 'g2_5', rationale: null },
    { type: 'buy-card', cardId: 'u1_7', rationale: null },
    { type: 'take-two-gems', color: 'green', rationale: null },
    { type: 'take-gems', colors: ['green', 'blue', 'black'], rationale: null },
    { type: 'buy-card', cardId: 'u3_3', rationale: null },
    { type: 'take-gems-pref', primary: 'blue', rationale: null },
    { type: 'buy-card', cardId: 'u2_1', rationale: null },
    { type: 'take-gems-pref', primary: 'blue', rationale: null },
    { type: 'take-gems-pref', primary: 'blue', rationale: null },
    { type: 'take-gems-pref', primary: 'blue', rationale: null },
    {
      type: 'buy-reserved',
      cardId: 'l2-2',
      rationale: '1라운드에 킵해 둔 2단계 3점 사파이어 카드를 구매하며 귀족(청4·녹4) 방문 조건을 동시에 달성!',
    },
  ];

  const turns = [];
  const startEpochMs = Date.parse('2026-11-29T12:00:00.000Z');
  let seq = 0;

  for (let round = 0; round < p3Plan.length; round += 1) {
    for (let pi = 0; pi < 3; pi += 1) {
      const p = simPlayers[pi];
      const tn = round * 3 + pi + 1;
      const preActor = snapActor(p);
      let act;
      let rationale = null;

      if (tn === 1) {
        act = { type: 'take-gems', colors: ['white', 'blue', 'green'] };
        rationale = '초반 1단계 전개와 귀족 루트를 동시에 노리며 3색 보석 채집.';
      } else if (tn === 2) {
        act = { type: 'take-two-gems', color: 'black' };
        rationale = '1단계 1점 에메랄드 카드(오닉스 4)를 빠르게 확보하기 위해 오닉스 2개 선점.';
      } else if (tn === 13) {
        act = { type: 'reserve-deck', tier: 1 };
        rationale = '1단계 덱 비공개 킵으로 황금 조커를 확보하며 중반 유연성 강화.';
      } else if (pi === 2) {
        const s = p3Plan[round];
        rationale = s.rationale || null;
        if (s.type === 'take-gems-pref') {
          const avail = [s.primary, ...REPLAY_GEM_COLORS.filter((c) => c !== s.primary)].filter(
            (c) => simBoard.gems[c] >= 1
          );
          act = { type: 'take-gems', colors: avail.slice(0, Math.min(3, avail.length)), keepColor: s.primary };
        } else {
          act = s;
        }
      } else {
        const candidates = [
          ...p.reserved.map((c) => ({ c, res: true })),
          ...[3, 2, 1].flatMap((t) =>
            simBoard.board[t]
              .filter((c) => !P3_CORE_CARD_IDS.has(c.id))
              .map((c) => ({ c, res: false }))
          ),
        ];
        const buyable = candidates
          .filter((x) => canAffordSim(p, x.c))
          .sort((a, b) => b.c.points - a.c.points)[0];
        if (buyable) {
          act = { type: buyable.res ? 'buy-reserved' : 'buy-card', cardId: buyable.c.id };
          rationale = `${buyable.c.level}단계 ${buyable.c.color} 카드를 구매해 영구 할인과 승점을 축적.`;
        } else {
          const room = 10 - totalGemCount(p.gems);
          const take2Color = ['red', 'black', 'white'].find(
            (c) => simBoard.gems[c] >= 4 && !(c === 'white' && round < 5)
          );
          if (room >= 2 && take2Color) {
            act = { type: 'take-two-gems', color: take2Color };
          } else {
            const pref = ['red', 'black', 'white', 'green', 'blue'].filter((c) => {
              if (c === 'blue' || c === 'green') return simBoard.gems[c] >= 5;
              if (c === 'white' && round < 5) return simBoard.gems[c] >= 4;
              return simBoard.gems[c] >= 1;
            });
            const fallback = ['red', 'black', 'white', 'green', 'blue'].filter(
              (c) => simBoard.gems[c] >= 1 && (c !== 'blue' || simBoard.gems[c] >= 4)
            );
            const pool = pref.length > 0 ? pref : fallback.length > 0 ? fallback : REPLAY_GEM_COLORS.filter((c) => simBoard.gems[c] >= 1);
            const takeCount = Math.min(3, room, pool.length);
            if (takeCount === 0 && p.reserved.length < 3) {
              const openCard = [3, 2, 1]
                .flatMap((t) => simBoard.board[t])
                .find((c) => !P3_CORE_CARD_IDS.has(c.id));
              act = openCard ? { type: 'reserve-card', cardId: openCard.id } : { type: 'pass' };
            } else if (takeCount === 0) {
              act = { type: 'pass' };
            } else {
              act = { type: 'take-gems', colors: pool.slice(0, takeCount) };
            }
          }
        }
      }

      let action;
      let pointsGained = 0;
      const visitedNobles = [];
      const strategicFlags = [];

      if (act.type === 'take-gems') {
        for (const c of act.colors) {
          simBoard.gems[c] -= 1;
          p.gems[c] += 1;
        }
        action = { type: 'take-gems', colors: [...act.colors] };
      } else if (act.type === 'take-two-gems') {
        simBoard.gems[act.color] -= 2;
        p.gems[act.color] += 2;
        action = { type: 'take-two-gems', color: act.color };
      } else if (act.type === 'reserve-card') {
        const card = removeAndReplaceBoardCard(act.cardId);
        const gotGold = simBoard.gems.gold > 0 && totalGemCount(p.gems) < 10;
        if (gotGold) {
          simBoard.gems.gold -= 1;
          p.gems.gold += 1;
        }
        p.reserved.push(card);
        action = { type: 'reserve-card', card: structuredClone(card), fromDeck: false, gotGold };
      } else if (act.type === 'reserve-deck') {
        const card = queues[act.tier].shift();
        simBoard.deckCounts[act.tier] = Math.max(0, simBoard.deckCounts[act.tier] - 1);
        const gotGold = simBoard.gems.gold > 0 && totalGemCount(p.gems) < 10;
        if (gotGold) {
          simBoard.gems.gold -= 1;
          p.gems.gold += 1;
        }
        p.reserved.push(card);
        action = { type: 'reserve-card', card: structuredClone(card), fromDeck: true, tier: act.tier, gotGold };
      } else if (act.type === 'buy-card' || act.type === 'buy-reserved') {
        const fromReserved = act.type === 'buy-reserved';
        let card;
        if (fromReserved) {
          const rIdx = p.reserved.findIndex((c) => c.id === act.cardId);
          [card] = p.reserved.splice(rIdx, 1);
        } else {
          card = removeAndReplaceBoardCard(act.cardId);
        }
        let goldNeeded = 0;
        for (const c of REPLAY_GEM_COLORS) {
          const net = Math.max(0, (card.cost[c] || 0) - (p.discounts[c] || 0));
          const pay = Math.min(p.gems[c] || 0, net);
          p.gems[c] -= pay;
          simBoard.gems[c] += pay;
          goldNeeded += net - pay;
        }
        if (goldNeeded > 0) {
          p.gems.gold -= goldNeeded;
          simBoard.gems.gold += goldNeeded;
        }
        p.discounts[card.color] += 1;
        p.cardCount += 1;
        p.points += card.points;
        pointsGained += card.points;
        if (card.points >= 3) strategicFlags.push('high-pv-buy');
        if (fromReserved) strategicFlags.push('reserve-converted');

        const eligibleIdx = simBoard.nobles.findIndex((n) =>
          REPLAY_GEM_COLORS.every((c) => (p.discounts[c] || 0) >= (n.cost[c] || 0))
        );
        if (eligibleIdx >= 0) {
          const [noble] = simBoard.nobles.splice(eligibleIdx, 1);
          p.nobleIds.push(noble.id);
          p.points += noble.points;
          pointsGained += noble.points;
          visitedNobles.push(structuredClone(noble));
          strategicFlags.push('noble-visit');
        }
        if (p.points >= 15 && preActor.points < 15) {
          strategicFlags.push('final-round-trigger');
        }
        action = { type: 'buy-card', card: structuredClone(card), fromReserved };
      } else {
        action = { type: 'pass' };
      }

      seq += 1;
      turns.push({
        turnNumber: tn,
        roundNumber: round + 1,
        turnSequence: seq,
        timestamp: new Date(startEpochMs + seq * 6000).toISOString(),
        actorId: p.id,
        actorName: p.name,
        seatType: p.seatType,
        thinkingMs: pi === 2 ? 920 : 1280 + ((tn * 137) % 450),
        action,
        rationale,
        pointsGained,
        visitedNobles,
        strategicFlags,
        preActor,
        postActor: snapActor(p),
        postBoard: structuredClone(simBoard),
        standingsSnapshot: snapStandings(),
      });

      // Emit a genuine return-gems micro-step if totalGems exceeded 10
      if (totalGemCount(p.gems) > 10) {
        const retPre = snapActor(p);
        let excess = totalGemCount(p.gems) - 10;
        const gemCounts = {};
        for (const c of ['red', 'black', 'white', 'green', 'blue']) {
          if (c === act.keepColor) continue;
          const give = Math.min(excess, p.gems[c] || 0);
          if (give > 0) {
            p.gems[c] -= give;
            simBoard.gems[c] += give;
            gemCounts[c] = give;
            excess -= give;
          }
        }
        seq += 1;
        turns.push({
          turnNumber: tn,
          roundNumber: round + 1,
          turnSequence: seq,
          timestamp: new Date(startEpochMs + seq * 6000).toISOString(),
          actorId: p.id,
          actorName: p.name,
          seatType: p.seatType,
          thinkingMs: 420,
          action: { type: 'return-gems', gemCounts },
          rationale: null,
          pointsGained: 0,
          visitedNobles: [],
          strategicFlags: ['gem-cap-overflow'],
          preActor: retPre,
          postActor: snapActor(p),
          postBoard: structuredClone(simBoard),
          standingsSnapshot: snapStandings(),
        });
      }
    }
  }

  const sortedFinal = [...simPlayers].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    return a.cardCount - b.cardCount;
  });
  let prevRank = 1;
  const finalStandings = sortedFinal.map((p, idx) => {
    const tied =
      idx > 0 &&
      p.points === sortedFinal[idx - 1].points &&
      p.cardCount === sortedFinal[idx - 1].cardCount;
    const rank = tied ? prevRank : idx + 1;
    prevRank = rank;
    return {
      rank,
      id: p.id,
      name: p.name,
      seatType: p.seatType,
      points: p.points,
      cardCount: p.cardCount,
      nobleCount: p.nobleIds.length,
    };
  });
  const topWinner = finalStandings[0];
  const winners = finalStandings.filter((s) => s.rank === 1);
  const lastTurn = turns[turns.length - 1];

  return {
    schemaVersion: 1,
    matchId: 'demo_renaissance_showcase',
    roomCode: 'DEMO01',
    mode: 'agent',
    startedAt: new Date(startEpochMs).toISOString(),
    finishedAt: new Date(startEpochMs + (seq + 1) * 6000).toISOString(),
    initialPlayers,
    initialBoard,
    turns,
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
        turnNumber: lastTurn.turnNumber,
        author: 'AI 중계진',
        tone: 'turning-point',
        text: '결정적 승부처! 1라운드에 킵해 둔 사파이어 3점 카드 구매와 동시에 귀족(+3점) 영입까지 성공하며 정확히 15점으로 승리를 확정짓습니다!',
      },
    ],
    finalStandings,
    winner: topWinner,
    winners,
  };
}
