import { useState, useRef, useEffect, useCallback } from 'react';
import { diffGameStates } from '../utils/gameEffects';
import { escapeAttrValue, getCenterRect } from '../utils/clientSession';
import {
  playChipCollect,
  playChipReturn,
  playCardBuy,
  playCardReserve,
  playCardDeal,
  playTurnTransition,
  playNobleFanfare,
  playVictoryFanfare,
} from '../utils/soundFx';

function resolvePlayerTarget(pid, gemColor = null, forReserved = false) {
  const safePid = escapeAttrValue(pid);
  let dockEl;
  try {
    dockEl = document.querySelector(`[data-dock-merchant="${safePid}"]`);
  } catch {
    dockEl = null;
  }
  if (dockEl) {
    if (forReserved) {
      const res = getCenterRect('[data-dock-reserved="true"]');
      if (res) return res;
    }
    if (gemColor === 'gold') {
      const g = getCenterRect('[data-dock-gold="true"]');
      if (g) return g;
    } else if (gemColor) {
      const c = getCenterRect(`[data-dock-color="${escapeAttrValue(gemColor)}"]`);
      if (c) return c;
    }
    const r = dockEl.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: r };
  }
  return getCenterRect(`[data-player-plaque="${safePid}"]`);
}

/**
 * Manages tabletop dynamic particle/flight FX (flying 3D poker chips, flying cards,
 * starlight sparkles, prestige score pops, newly dealt card flip highlights,
 * opponent action whispers, noble banners, and gilded turn transitions).
 */
export function useTabletopFx() {
  const [flyingChips, setFlyingChips] = useState([]);
  const [flyingCards, setFlyingCards] = useState([]);
  const [sparkles, setSparkles] = useState([]);
  const [scorePops, setScorePops] = useState([]);
  const [newlyDealtIds, setNewlyDealtIds] = useState([]);
  const [opponentWhisper, setOpponentWhisper] = useState(null);
  const [scorePulseIds, setScorePulseIds] = useState([]);
  const [fxBanner, setFxBanner] = useState(null);
  const [turnTransition, setTurnTransition] = useState(null);

  const fxSeqRef = useRef(0);
  const fxTimersRef = useRef(new Set());

  const scheduleFxCleanup = useCallback((fn, ms) => {
    const t = setTimeout(() => {
      fxTimersRef.current.delete(t);
      fn();
    }, ms);
    fxTimersRef.current.add(t);
  }, []);

  useEffect(() => {
    const timers = fxTimersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  const triggerBankClickSparkle = useCallback(
    (color) => {
      const bankPos = getCenterRect(`[data-gem-bank="${escapeAttrValue(color)}"]`);
      if (!bankPos) return;
      fxSeqRef.current += 1;
      const spId = `fx_click_${fxSeqRef.current}`;
      setSparkles((prev) => [
        ...prev,
        { id: spId, x: bankPos.x + 12, y: bankPos.y - 4, color, scale: 0.82 },
      ]);
      scheduleFxCleanup(() => {
        setSparkles((prev) => prev.filter((s) => s.id !== spId));
      }, 950);
    },
    [scheduleFxCleanup]
  );

  const triggerDiffEffects = useCallback(
    (prev, state, { myId, isMuted, recentLocalSfx }) => {
      if (!prev || prev.status !== 'playing' || state.status === 'lobby') return;

      const nextId = () => {
        fxSeqRef.current += 1;
        return `fx_${fxSeqRef.current}`;
      };

      const spawnSparkleAt = (x, y, color = 'gold', delayMs = 0, scale = 1) => {
        const spId = nextId();
        const emit = () => {
          setSparkles((curr) => [...curr, { id: spId, x, y, color, scale }]);
          scheduleFxCleanup(() => {
            setSparkles((curr) => curr.filter((s) => s.id !== spId));
          }, 1050);
        };
        if (delayMs > 0) {
          scheduleFxCleanup(emit, delayMs);
        } else {
          emit();
        }
      };

      const fx = diffGameStates(prev, state);
      const nowMs = Date.now();
      const recentLocal = recentLocalSfx || { kind: '', at: 0 };

      // 1. Flying 3D poker chips: Bank -> Player
      const newChips = [];
      fx.takenGems.forEach(({ playerId: pid, colors }) => {
        const playedLocally =
          pid === myId && recentLocal.kind === 'chipCollect' && nowMs - recentLocal.at < 800;
        if (!playedLocally && colors.length > 0) {
          playChipCollect(isMuted, colors, pid === myId ? 0.95 : 0.72);
        }
        colors.forEach((color, idx) => {
          const from = getCenterRect(`[data-gem-bank="${escapeAttrValue(color)}"]`);
          const to = resolvePlayerTarget(pid, color, false);
          if (from && to) {
            const id = nextId();
            const delayMs = idx * 115;
            newChips.push({
              id,
              color,
              fromX: from.x,
              fromY: from.y,
              toX: to.x,
              toY: to.y,
              arcY: -86 - (idx % 2) * 32,
              delayMs,
            });
            spawnSparkleAt(from.x, from.y, color, delayMs, 0.72);
            spawnSparkleAt(to.x, to.y, color, delayMs + 760, 1.05);
          }
        });
      });

      // 2. Spent / returned chips flying back: Player -> Bank
      fx.returnedGems.forEach(({ playerId: pid, colors }) => {
        const playedLocally =
          pid === myId && recentLocal.kind === 'chipReturn' && nowMs - recentLocal.at < 800;
        if (!playedLocally && colors.length > 0) {
          scheduleFxCleanup(
            () => playChipReturn(isMuted, colors, pid === myId ? 0.92 : 0.7),
            60
          );
        }
        colors.slice(0, 5).forEach((color, idx) => {
          const from = resolvePlayerTarget(pid, color, false);
          const to = getCenterRect(`[data-gem-bank="${escapeAttrValue(color)}"]`);
          if (from && to) {
            const delayMs = idx * 75;
            newChips.push({
              id: nextId(),
              color,
              fromX: from.x,
              fromY: from.y,
              toX: to.x,
              toY: to.y,
              arcY: -64,
              delayMs,
            });
            spawnSparkleAt(to.x, to.y, color, delayMs + 760, 0.85);
          }
        });
      });

      if (newChips.length > 0) {
        const ids = new Set(newChips.map((c) => c.id));
        setFlyingChips((curr) => [...curr, ...newChips]);
        scheduleFxCleanup(() => {
          setFlyingChips((curr) => curr.filter((c) => !ids.has(c.id)));
        }, 1350);
      }

      // 3. Flying card clone when bought or reserved from board
      const newCards = [];
      const removedOrigins = [];
      fx.boardRemovals.forEach(({ card, actorId, action }) => {
        const from = getCenterRect(`[data-card-id="${escapeAttrValue(card.id)}"]`);
        const to = actorId
          ? resolvePlayerTarget(actorId, card.color, action === 'reserve')
          : null;
        if (from && to) {
          const id = nextId();
          newCards.push({
            id,
            card,
            action,
            fromX: from.rect.left,
            fromY: from.rect.top,
            width: from.rect.width,
            height: from.rect.height,
            toX: to.x - from.rect.width / 2,
            toY: to.y - from.rect.height / 2,
          });
          removedOrigins.push({ x: from.x, y: from.y, color: card.color });
          spawnSparkleAt(from.x, from.y, action === 'reserve' ? 'gold' : card.color, 0, 1.0);
          spawnSparkleAt(to.x, to.y, action === 'reserve' ? 'gold' : card.color, 740, 1.25);

          const expectedKind = action === 'reserve' ? 'cardReserve' : 'cardBuy';
          const playedLocally =
            actorId === myId && recentLocal.kind === expectedKind && nowMs - recentLocal.at < 800;
          if (!playedLocally) {
            const vol = actorId === myId ? 0.95 : 0.72;
            if (action === 'reserve') playCardReserve(isMuted, vol);
            else playCardBuy(isMuted, vol);
          }
        }
      });

      if (newCards.length > 0) {
        const ids = new Set(newCards.map((c) => c.id));
        setFlyingCards((curr) => [...curr, ...newCards]);
        scheduleFxCleanup(() => {
          setFlyingCards((curr) => curr.filter((c) => !ids.has(c.id)));
        }, 1080);
      }

      // 4. Newly dealt replacement cards perform 3D card flip from deck
      if (fx.dealtCardIds.length > 0) {
        const dealtSet = new Set(fx.dealtCardIds);
        fx.dealtCardIds.forEach((_, idx) => {
          scheduleFxCleanup(() => playCardDeal(isMuted, 0.92), 180 + idx * 140);
        });
        setNewlyDealtIds((curr) => [...new Set([...curr, ...fx.dealtCardIds])]);
        removedOrigins.forEach((orig) => {
          spawnSparkleAt(orig.x, orig.y, 'gold', 960, 0.92);
        });
        scheduleFxCleanup(() => {
          setNewlyDealtIds((curr) => curr.filter((id) => !dealtSet.has(id)));
        }, 1360);
      }

      // 5. Floating golden prestige +N popups & score medal bounce
      if (fx.scoreGains.length > 0) {
        const pops = [];
        const pulsed = [];
        fx.scoreGains.forEach(({ playerId: pid, delta }) => {
          pulsed.push(pid);
          const safePid = escapeAttrValue(pid);
          const medalPos =
            getCenterRect(`[data-dock-merchant="${safePid}"] .prestige-medal`) ||
            getCenterRect(`[data-player-plaque="${safePid}"] .prestige-medal`);
          if (medalPos) {
            pops.push({ id: nextId(), x: medalPos.x, y: medalPos.y - 14, delta });
            spawnSparkleAt(medalPos.x, medalPos.y, 'gold', 60, 1.3);
          }
        });
        if (pops.length > 0) {
          const popIds = new Set(pops.map((p) => p.id));
          setScorePops((curr) => [...curr, ...pops]);
          scheduleFxCleanup(() => {
            setScorePops((curr) => curr.filter((p) => !popIds.has(p.id)));
          }, 1850);
        }
        if (pulsed.length > 0) {
          const pulsedSet = new Set(pulsed);
          setScorePulseIds((curr) => [...new Set([...curr, ...pulsed])]);
          scheduleFxCleanup(() => {
            setScorePulseIds((curr) => curr.filter((id) => !pulsedSet.has(id)));
          }, 1150);
        }
      }

      // 6. Noble Visit Royal Fanfare & Banner + Twin Golden Starbursts
      const hasNobleVisit = fx.nobleVisits.length > 0;
      if (hasNobleVisit) {
        const visit = fx.nobleVisits[0];
        playNobleFanfare(isMuted);
        const bId = nextId();
        const cleanName = (visit.playerName || '').replace(' (AI)', '');
        setFxBanner({
          id: bId,
          kind: 'noble',
          text: `귀족 방문 · ${cleanName} (+${visit.noble.points} 승점)`,
        });
        spawnSparkleAt(window.innerWidth * 0.42, 68, 'gold', 120, 1.35);
        spawnSparkleAt(window.innerWidth * 0.58, 68, 'gold', 260, 1.35);
        scheduleFxCleanup(() => {
          setFxBanner((curr) => (curr?.id === bId ? null : curr));
        }, 2850);
      }

      // 7. Turn-Conclusion Gilded Transition Flourish
      if (fx.turnChangedTo) {
        const {
          playerId: toId,
          playerName: rawToName,
          isAi: toIsAi,
          fromPlayerId: fromId,
          fromPlayerName: rawFromName,
        } = fx.turnChangedTo;
        const isSelfTurn = !toIsAi && toId === myId;
        const cleanFrom = (rawFromName || '').replace(' (AI)', '').trim();
        const cleanTo = (rawToName || '').replace(' (AI)', '').trim();
        const tId = nextId();

        setTurnTransition({
          id: tId,
          fromId,
          toId,
          fromName: cleanFrom,
          toName: cleanTo,
          isSelf: isSelfTurn,
          hideCrest: hasNobleVisit,
        });
        playTurnTransition(isMuted, { isSelf: isSelfTurn, subtle: hasNobleVisit });
        scheduleFxCleanup(() => {
          setTurnTransition((curr) => (curr?.id === tId ? null : curr));
        }, 900);

        if (isSelfTurn) {
          const portraitPos = getCenterRect(
            `[data-dock-merchant="${escapeAttrValue(myId)}"] .dock-avatar-frame`
          );
          if (portraitPos) {
            spawnSparkleAt(portraitPos.x + 68, portraitPos.rect.top - 28, 'gold', 120, 0.92);
          }
        } else {
          const nextPlaquePos = getCenterRect(
            `[data-player-plaque="${escapeAttrValue(toId)}"] .opponent-avatar-frame`
          );
          if (nextPlaquePos) {
            spawnSparkleAt(nextPlaquePos.x, nextPlaquePos.y, 'gold', 150, 0.78);
          }
        }
      }

      // 8. Opponent action whisper banner (rendered in dedicated in-flow notice lane)
      if (fx.actorWhisper && fx.actorWhisper.playerId !== myId) {
        const { playerId: pid, text } = fx.actorWhisper;
        const actorObj =
          state.players?.find((p) => p.id === pid) ||
          prev?.players?.find((p) => p.id === pid);
        const cleanActorName = (actorObj?.name || '').replace(' (AI)', '').trim();
        const wId = nextId();
        setOpponentWhisper({
          id: wId,
          playerId: pid,
          playerName: cleanActorName,
          text,
        });
        scheduleFxCleanup(() => {
          setOpponentWhisper((curr) => (curr?.id === wId ? null : curr));
        }, 2600);
      }

      // 9. Victory Notification Fanfare when match transitions to finished
      if (state.status === 'finished') {
        const isHumanWinner = Boolean(
          (state.winner && state.winner.id === myId) ||
            (Array.isArray(state.winners) && state.winners.some((w) => w.id === myId))
        );
        scheduleFxCleanup(() => playVictoryFanfare(isMuted, isHumanWinner), 240);
      }
    },
    [scheduleFxCleanup]
  );

  const clearOpponentWhisper = useCallback(() => {
    setOpponentWhisper(null);
  }, []);

  return {
    flyingChips,
    flyingCards,
    sparkles,
    scorePops,
    newlyDealtIds,
    opponentWhisper,
    clearOpponentWhisper,
    scorePulseIds,
    fxBanner,
    turnTransition,
    triggerBankClickSparkle,
    triggerDiffEffects,
  };
}
