// Procedural Web Audio API Renaissance Sound Engine:
// - Lush looping Renaissance chamber BGM sequencer (switchable per theme, smooth fade ON/OFF)
// - Crisp, clearly audible tabletop foley & musical chimes (chip clacks, collects, returns,
//   card selects, buys, reserves, 3D card flips, noble & victory fanfares)
// - Zero external audio assets; auto-unlocks cleanly on first user gesture.

import {
  DEFAULT_SOUND_THEME,
  getSoundTheme,
  getBgmScore,
  clampVolume,
  buildEventNotes,
  getGemPitchRatio,
  computeSfxBusGain,
  computeBgmBusGain,
} from './soundThemes';

const BGM_LOOKAHEAD_MS = 100;
const BGM_SCHEDULE_AHEAD_SEC = 0.28;

let audioCtx = null;
let sfxBus = null;
let bgmBus = null;
let sharedNoiseBuffer = null;
let lifecycleListenersAttached = false;

let activeThemeId = DEFAULT_SOUND_THEME;
let masterVolume = 0.78;
let bgmVolume = 0.52;
let bgmEnabled = false;
let bgmRunning = false;
let bgmTimerId = null;
let bgmNextStepTime = 0;
let bgmStepIndex = 0;
let bgmNotesScheduled = 0;
let unlockListenersAttached = false;
let detachUnlockListenersFn = null;
let hasUserGesture = false;

const stateListeners = new Set();

const sfxCounts = {
  chipPick: 0,
  chipCollect: 0,
  chipReturn: 0,
  cardSelect: 0,
  cardBuy: 0,
  cardReserve: 0,
  cardDeal: 0,
  turnBell: 0,
  turnTransition: 0,
  nobleFanfare: 0,
  victoryFanfare: 0,
  victoryTallyTick: 0,
  victoryTallyComplete: 0,
  countdownTick: 0,
};

function buildAudioSnapshot() {
  const ctxState = audioCtx ? audioCtx.state : 'uninitialized';
  return {
    contextState: ctxState,
    theme: activeThemeId,
    masterVolume,
    bgmEnabled,
    bgmRunning,
    bgmPlaying: bgmEnabled && bgmRunning && ctxState === 'running',
    bgmVolume,
    bgmNotesScheduled,
    sfxCounts: { ...sfxCounts },
  };
}

function syncDebugHook() {
  if (typeof window === 'undefined') return;
  const snapshot = buildAudioSnapshot();
  window.__SPLENDOR_AUDIO__ = snapshot;
  stateListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function subscribeAudioState(listener) {
  if (typeof listener !== 'function') return () => {};
  stateListeners.add(listener);
  listener(buildAudioSnapshot());
  return () => {
    stateListeners.delete(listener);
  };
}

function playSilentUnlockPulse(ctx) {
  try {
    const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // Ignore hardware wake-up errors
  }
}

function getAudioEngine() {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    audioCtx = new AudioContextClass();

    // Soft studio limiter so overlapping chimes & BGM stay warm and never clip
    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-12, audioCtx.currentTime);
    compressor.knee.setValueAtTime(16, audioCtx.currentTime);
    compressor.ratio.setValueAtTime(4, audioCtx.currentTime);
    compressor.attack.setValueAtTime(0.003, audioCtx.currentTime);
    compressor.release.setValueAtTime(0.14, audioCtx.currentTime);

    // Independent SFX and BGM buses feed the studio limiter directly so
    // adjusting/muting SFX never crushes or silences Renaissance BGM.
    sfxBus = audioCtx.createGain();
    sfxBus.gain.setValueAtTime(computeSfxBusGain(masterVolume), audioCtx.currentTime);

    bgmBus = audioCtx.createGain();
    bgmBus.gain.setValueAtTime(computeBgmBusGain(bgmVolume, bgmEnabled), audioCtx.currentTime);

    sfxBus.connect(compressor);
    bgmBus.connect(compressor);
    compressor.connect(audioCtx.destination);

    // Automatically start BGM and re-arm gesture unlock if iOS/WebView transitions to 'interrupted' or 'suspended'
    audioCtx.addEventListener('statechange', () => {
      if (audioCtx && audioCtx.state === 'running') {
        detachUnlockListenersFn?.();
        if (bgmEnabled && !bgmRunning && (typeof document === 'undefined' || !document.hidden)) {
          startBgmLoop();
          return;
        }
      } else if (audioCtx && (audioCtx.state === 'suspended' || audioCtx.state === 'interrupted')) {
        if (bgmRunning) {
          bgmRunning = false;
          if (bgmTimerId) {
            clearInterval(bgmTimerId);
            bgmTimerId = null;
          }
        }
        initAudioUnlock();
      }
      syncDebugHook();
    });

    if (!lifecycleListenersAttached && typeof document !== 'undefined') {
      lifecycleListenersAttached = true;
      const handleVisibilityChange = () => {
        if (document.hidden) {
          if (bgmTimerId) {
            clearInterval(bgmTimerId);
            bgmTimerId = null;
            bgmRunning = false;
          }
          syncDebugHook();
          return;
        }
        if (audioCtx && (audioCtx.state === 'suspended' || audioCtx.state === 'interrupted') && hasUserGesture) {
          audioCtx
            .resume()
            .then(() => {
              if (audioCtx?.state === 'running' && bgmEnabled && !bgmRunning) {
                startBgmLoop();
              } else {
                syncDebugHook();
              }
            })
            .catch(() => {
              initAudioUnlock();
            });
        } else if (audioCtx?.state === 'running' && bgmEnabled && !bgmRunning) {
          startBgmLoop();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('pageshow', handleVisibilityChange);
    }
  }
  syncDebugHook();
  return { ctx: audioCtx, sfxOut: sfxBus, bgmOut: bgmBus };
}

function withUnlockedAudio(callback) {
  const engine = getAudioEngine();
  if (!engine) return;
  const { ctx } = engine;
  if (ctx.state === 'running') {
    callback(engine);
    if (bgmEnabled && !bgmRunning && (typeof document === 'undefined' || !document.hidden)) {
      startBgmLoop();
    }
    return;
  }
  if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
    ctx
      .resume()
      .then(() => {
        syncDebugHook();
        if (ctx.state === 'running') {
          callback(engine);
          if (bgmEnabled && !bgmRunning && (typeof document === 'undefined' || !document.hidden)) {
            startBgmLoop();
          }
        }
      })
      .catch(() => {
        initAudioUnlock();
      });
  }
}

export function unlockAudio() {
  hasUserGesture = true;
  const engine = getAudioEngine();
  if (!engine) return false;
  const { ctx } = engine;
  if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
    playSilentUnlockPulse(ctx);
    ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running' && bgmEnabled && !bgmRunning && (typeof document === 'undefined' || !document.hidden)) {
          startBgmLoop();
        } else {
          syncDebugHook();
        }
      })
      .catch(() => {});
    return false;
  }
  if (ctx.state === 'running') {
    if (bgmEnabled && !bgmRunning && (typeof document === 'undefined' || !document.hidden)) {
      startBgmLoop();
    } else {
      syncDebugHook();
    }
    return true;
  }
  return false;
}

export function initAudioUnlock() {
  if (typeof window === 'undefined' || unlockListenersAttached) return;
  unlockListenersAttached = true;

  const onUserGesture = (event) => {
    // Let dedicated BGM toggle buttons / 'B' shortcut manage their own unlock/toggle
    // inside their click/keydown handler so pointerdown never races ahead of click.
    if (event?.target?.closest?.('[data-bgm-toggle="true"], [data-popover-bgm-toggle="true"]')) {
      return;
    }
    // Never trigger a React BGM state re-render mid-press on the Start Game button;
    // launchSandboxGame unlocks audio directly when the press completes.
    if (
      (event?.type === 'pointerdown' || event?.type === 'mousedown') &&
      event?.target?.closest?.('[data-start="true"]')
    ) {
      return;
    }
    if (event?.type === 'keydown' && (event.key === 'b' || event.key === 'B')) {
      return;
    }
    if (!audioCtx || audioCtx.state !== 'running' || (bgmEnabled && !bgmRunning)) {
      unlockAudio();
    }
  };

  // Use capture phase + guaranteed HTML user-activation events (click, pointerup,
  // mousedown, touchend, keydown) so cross-origin iframes (e.g. AI Studio Preview)
  // and mobile WebViews always unlock Web Audio on the very first interaction.
  const gestureEvents = ['pointerdown', 'pointerup', 'mousedown', 'click', 'touchend', 'keydown'];
  detachUnlockListenersFn = () => {
    if (!unlockListenersAttached) return;
    unlockListenersAttached = false;
    gestureEvents.forEach((evt) => {
      window.removeEventListener(evt, onUserGesture, { capture: true });
    });
    detachUnlockListenersFn = null;
  };
  gestureEvents.forEach((evt) => {
    window.addEventListener(evt, onUserGesture, { capture: true, passive: true });
  });

  syncDebugHook();
}

// =========================================================================
// RENAISSANCE CHAMBER BGM SEQUENCER
// =========================================================================

function scheduleBgmVoice(ctx, dest, { freq, start, dur, peak, wave, lowpassHz, attack = 0.02 }) {
  if (!freq || freq < 40) return;
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = wave || 'triangle';
  osc.frequency.setValueAtTime(freq, start);

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(lowpassHz || 1800, start);
  filter.Q.setValueAtTime(0.7, start);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(peak, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);

  osc.start(start);
  osc.stop(start + dur + 0.03);
  bgmNotesScheduled += 1;
}

function tickBgmScheduler() {
  if (typeof document !== 'undefined' && document.hidden) return;
  if (!bgmEnabled || !audioCtx || audioCtx.state !== 'running' || !bgmBus) return;
  const score = getBgmScore(activeThemeId);
  const stepSec = score.stepSec || 0.38;

  if (bgmNextStepTime < audioCtx.currentTime - 0.15) {
    bgmNextStepTime = audioCtx.currentTime + 0.03;
  }

  const prevScheduled = bgmNotesScheduled;
  while (bgmNextStepTime < audioCtx.currentTime + BGM_SCHEDULE_AHEAD_SEC) {
    const step = score.steps[bgmStepIndex % score.steps.length];
    const t = bgmNextStepTime;

    if (step.bass) {
      scheduleBgmVoice(audioCtx, bgmBus, {
        freq: step.bass,
        start: t,
        dur: stepSec * 3.6,
        peak: 0.14,
        wave: score.bassWave,
        lowpassHz: 780,
        attack: 0.04,
      });
    }
    if (step.arp) {
      scheduleBgmVoice(audioCtx, bgmBus, {
        freq: step.arp,
        start: t,
        dur: stepSec * 1.45,
        peak: 0.1,
        wave: score.arpWave,
        lowpassHz: score.lowpassHz,
        attack: 0.014,
      });
    }
    if (step.lead) {
      scheduleBgmVoice(audioCtx, bgmBus, {
        freq: step.lead,
        start: t + 0.012,
        dur: stepSec * 1.85,
        peak: 0.115,
        wave: score.leadWave,
        lowpassHz: score.lowpassHz * 1.15,
        attack: 0.018,
      });
      // Soft octave/fifth air shimmer
      scheduleBgmVoice(audioCtx, bgmBus, {
        freq: step.lead * 1.5,
        start: t + 0.02,
        dur: stepSec * 1.1,
        peak: 0.028,
        wave: 'sine',
        lowpassHz: score.lowpassHz * 1.3,
        attack: 0.025,
      });
    }

    bgmNextStepTime += stepSec;
    bgmStepIndex = (bgmStepIndex + 1) % score.steps.length;
  }

  if (bgmNotesScheduled !== prevScheduled) {
    syncDebugHook();
  }
}

function startBgmLoop() {
  const engine = getAudioEngine();
  if (!engine || !bgmEnabled) return;
  const { ctx, bgmOut } = engine;
  if (ctx.state !== 'running') return;

  const now = ctx.currentTime;
  if (!bgmRunning) {
    bgmRunning = true;
    bgmNextStepTime = now + 0.02;
    if (bgmTimerId) clearInterval(bgmTimerId);
    bgmTimerId = setInterval(tickBgmScheduler, BGM_LOOKAHEAD_MS);
  }

  const targetGain = computeBgmBusGain(bgmVolume, true);
  bgmOut.gain.cancelScheduledValues(now);
  bgmOut.gain.setValueAtTime(Math.max(0.0001, bgmOut.gain.value || 0.0001), now);
  bgmOut.gain.linearRampToValueAtTime(targetGain, now + 0.16);
  tickBgmScheduler();
  syncDebugHook();
}

function stopBgmLoop() {
  bgmRunning = false;
  if (bgmTimerId) {
    clearInterval(bgmTimerId);
    bgmTimerId = null;
  }
  if (audioCtx && bgmBus) {
    const now = audioCtx.currentTime;
    bgmBus.gain.cancelScheduledValues(now);
    bgmBus.gain.setValueAtTime(Math.max(0.0001, bgmBus.gain.value || 0.0001), now);
    bgmBus.gain.linearRampToValueAtTime(0.0001, now + 0.1);
  }
  syncDebugHook();
}

export function setBgmEnabled(enabled, { fromUserGesture = false } = {}) {
  bgmEnabled = Boolean(enabled);
  if (fromUserGesture) {
    hasUserGesture = true;
  }
  if (bgmEnabled) {
    if (hasUserGesture || audioCtx) {
      const engine = getAudioEngine();
      if (engine) {
        if (engine.ctx.state === 'running') {
          startBgmLoop();
        } else {
          if (fromUserGesture) {
            playSilentUnlockPulse(engine.ctx);
          }
          engine.ctx
            .resume()
            .then(() => {
              if (bgmEnabled && engine.ctx.state === 'running') {
                startBgmLoop();
              } else {
                syncDebugHook();
              }
            })
            .catch(() => {});
        }
      }
    }
  } else {
    stopBgmLoop();
  }
  syncDebugHook();
  return bgmEnabled;
}

export function isBgmEnabled() {
  return bgmEnabled;
}

export function isBgmPlaying() {
  return bgmEnabled && bgmRunning && Boolean(audioCtx && audioCtx.state === 'running');
}

export function setBgmVolume(vol) {
  bgmVolume = clampVolume(vol);
  if (bgmBus && audioCtx && bgmEnabled) {
    const now = audioCtx.currentTime;
    bgmBus.gain.cancelScheduledValues(now);
    bgmBus.gain.setValueAtTime(Math.max(0.0001, bgmBus.gain.value || 0.0001), now);
    bgmBus.gain.linearRampToValueAtTime(computeBgmBusGain(bgmVolume, true), now + 0.05);
  }
  syncDebugHook();
  return bgmVolume;
}

export function getBgmVolume() {
  return bgmVolume;
}

export function setSoundTheme(themeId) {
  activeThemeId = getSoundTheme(themeId).id;
  syncDebugHook();
  return activeThemeId;
}

export function getActiveSoundTheme() {
  return activeThemeId;
}

export function setMasterVolume(vol) {
  masterVolume = clampVolume(vol);
  if (sfxBus && audioCtx) {
    const now = audioCtx.currentTime;
    sfxBus.gain.cancelScheduledValues(now);
    sfxBus.gain.setValueAtTime(Math.max(0.0001, sfxBus.gain.value || 0.0001), now);
    sfxBus.gain.linearRampToValueAtTime(computeSfxBusGain(masterVolume), now + 0.04);
  }
  syncDebugHook();
  return masterVolume;
}

export function getMasterVolume() {
  return masterVolume;
}

export function getAudioDebugState() {
  return buildAudioSnapshot();
}

// =========================================================================
// TACTILE FOLEY & THEMED MUSICAL SFX SYNTHESIS
// =========================================================================

function scheduleNotesOnEngine(engine, notes, volume = 1, themeId = activeThemeId, baseDelay = 0) {
  if (!engine || !notes || notes.length === 0) return;
  const { ctx, sfxOut } = engine;
  const theme = getSoundTheme(themeId);
  const now = ctx.currentTime + baseDelay;
  const volScale = clampVolume(volume) * theme.masterGain;
  if (volScale <= 0.001) return;

  notes.forEach((n) => {
    const start = now + (n.delay || 0);
    const dur = Math.max(0.045, n.dur || 0.2);
    const peak = Math.max(0.001, (n.gain || 0.05) * volScale);

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = n.wave || 'triangle';
    osc.frequency.setValueAtTime(n.freq, start);
    if (n.endFreq && n.endFreq > 20) {
      osc.frequency.exponentialRampToValueAtTime(n.endFreq, start + dur * 0.85);
    }

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(n.filterHz || theme.lowpassHz, start);
    filter.Q.setValueAtTime(0.9, start);

    const attack = Math.min(0.015, dur * 0.14);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(peak, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(sfxOut);

    osc.start(start);
    osc.stop(start + dur + 0.03);
  });
}

function getSharedNoiseBuffer(ctx) {
  if (sharedNoiseBuffer && sharedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return sharedNoiseBuffer;
  }
  const len = Math.max(4096, Math.floor(ctx.sampleRate * 0.35));
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  sharedNoiseBuffer = buffer;
  return sharedNoiseBuffer;
}

function scheduleNoiseBurst(engine, {
  volume = 0.65,
  durationSec = 0.07,
  startHz = 1800,
  endHz = 1100,
  q = 1.4,
  delaySec = 0,
}) {
  if (!engine) return;
  const { ctx, sfxOut } = engine;
  const now = ctx.currentTime + delaySec;

  const noise = ctx.createBufferSource();
  noise.buffer = getSharedNoiseBuffer(ctx);
  noise.loop = true;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(startHz, now);
  filter.frequency.exponentialRampToValueAtTime(Math.max(120, endHz), now + durationSec);
  filter.Q.value = q;

  const gain = ctx.createGain();
  const peak = Math.max(0.001, 0.085 * clampVolume(volume));
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peak, now + Math.min(0.012, durationSec * 0.2));
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  noise.connect(filter);
  filter.connect(gain);
  gain.connect(sfxOut);
  noise.start(now, Math.random() * 0.12, durationSec + 0.01);
  noise.stop(now + durationSec + 0.015);
}

/** Realistic ceramic/clay poker-chip clack transient */
function scheduleClayChipClack(engine, { volume = 0.9, pitchRatio = 1, delaySec = 0, descending = false }) {
  const { ctx, sfxOut } = engine;
  const t = ctx.currentTime + delaySec;
  const v = clampVolume(volume);

  // 1. Crisp ceramic edge snap (filtered noise transient)
  scheduleNoiseBurst(engine, {
    volume: v * 0.72,
    durationSec: 0.026,
    startHz: 3200 * pitchRatio,
    endHz: 1500 * pitchRatio,
    q: 2.6,
    delaySec,
  });

  // 2. Resonant clay chip body clink
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  const startFreq = (descending ? 1320 : 1680) * pitchRatio;
  const endFreq = (descending ? 760 : 1120) * pitchRatio;
  osc.frequency.setValueAtTime(startFreq, t);
  osc.frequency.exponentialRampToValueAtTime(endFreq, t + 0.045);

  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(0.075 * v, t + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);

  osc.connect(gain);
  gain.connect(sfxOut);
  osc.start(t);
  osc.stop(t + 0.065);
}

/** Tactile linen card snap + velvet placement tap */
function scheduleCardFlipFoley(engine, { volume = 0.85, delaySec = 0 }) {
  const { ctx, sfxOut } = engine;
  const v = clampVolume(volume);

  // 1. Crisp card edge flick / rising air whoosh as it flips
  scheduleNoiseBurst(engine, {
    volume: v * 0.95,
    durationSec: 0.085,
    startHz: 1400,
    endHz: 3200,
    q: 1.3,
    delaySec,
  });

  // 2. Soft linen snap settling onto the velvet tabletop
  scheduleNoiseBurst(engine, {
    volume: v * 0.65,
    durationSec: 0.042,
    startHz: 2400,
    endHz: 900,
    q: 1.8,
    delaySec: delaySec + 0.078,
  });

  // 3. Subtle warm wooden table placement thock
  const t = ctx.currentTime + delaySec + 0.078;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(240, t);
  osc.frequency.exponentialRampToValueAtTime(108, t + 0.055);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(0.055 * v, t + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  osc.connect(gain);
  gain.connect(sfxOut);
  osc.start(t);
  osc.stop(t + 0.07);
}

/** Subtle parchment brush + tier-aware Renaissance pluck when selecting/inspecting a card */
export function playCardSelect(muted = false, tier = 1, volume = 1, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.cardSelect += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    scheduleNoiseBurst(engine, {
      volume: 0.58 * volume,
      durationSec: 0.055,
      startHz: 1950,
      endHz: 1150,
    });
    const notes = buildEventNotes(themeId, 'cardSelect', { tier });
    scheduleNotesOnEngine(engine, notes, volume, themeId);
  });
}

/** Tactile clay chip clack + modal gem harmonic when picking/toggling a gem chip */
export function playChipPick(
  muted = false,
  color = 'white',
  stepIndex = 0,
  volume = 1,
  themeId = activeThemeId
) {
  if (muted) return;
  sfxCounts.chipPick += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const ratio = getGemPitchRatio(color, stepIndex);
    scheduleClayChipClack(engine, {
      volume: 0.92 * volume,
      pitchRatio: ratio,
      descending: stepIndex < 0,
    });
    const notes = buildEventNotes(themeId, 'chipPick', { color, stepIndex });
    scheduleNotesOnEngine(engine, notes, volume, themeId);
  });
}

/** Backwards-compatible alias for legacy call sites */
export function playChipClink(muted = false, pitchOffset = 0, volume = 1, color = 'white') {
  playChipPick(muted, color, pitchOffset, volume);
}

/** Staggered clay-chip cascade + Renaissance chord when collecting gems into pouch */
export function playChipCollect(muted = false, colors = [], volume = 1, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.chipCollect += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const list = Array.isArray(colors) && colors.length > 0 ? colors.slice(0, 3) : ['white', 'blue', 'green'];
    list.forEach((col, idx) => {
      scheduleClayChipClack(engine, {
        volume: 0.82 * volume,
        pitchRatio: getGemPitchRatio(col, idx),
        delaySec: idx * 0.055,
      });
    });
    const notes = buildEventNotes(themeId, 'chipCollect', { colors: list });
    scheduleNotesOnEngine(engine, notes, volume, themeId);
  });
}

/** Descending ceramic stack-return clacks when returning excess or spent chips to bank */
export function playChipReturn(muted = false, colors = [], volume = 1, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.chipReturn += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const list = Array.isArray(colors) && colors.length > 0 ? colors.slice(0, 4) : ['white', 'blue'];
    list.forEach((col, idx) => {
      scheduleClayChipClack(engine, {
        volume: 0.78 * volume,
        pitchRatio: getGemPitchRatio(col, -1) * Math.pow(0.95, idx),
        delaySec: idx * 0.065,
        descending: true,
      });
    });
    const notes = buildEventNotes(themeId, 'chipReturn', { colors: list });
    scheduleNotesOnEngine(engine, notes, volume, themeId);
  });
}

/** Crisp card pull + gilded Renaissance arpeggio when purchasing a development card */
export function playCardBuy(muted = false, volume = 1, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.cardBuy += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    scheduleCardFlipFoley(engine, { volume: 0.72 * volume });
    const notes = buildEventNotes(themeId, 'cardBuy');
    scheduleNotesOnEngine(engine, notes, volume, themeId);
  });
}

/** Card tuck + golden joker chime when reserving a card or blind deck top */
export function playCardReserve(muted = false, volume = 1, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.cardReserve += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    scheduleNoiseBurst(engine, {
      volume: 0.62 * volume,
      durationSec: 0.06,
      startHz: 1650,
      endHz: 950,
    });
    scheduleClayChipClack(engine, {
      volume: 0.75 * volume,
      pitchRatio: getGemPitchRatio('gold', 1),
      delaySec: 0.045,
    });
    const notes = buildEventNotes(themeId, 'cardReserve');
    scheduleNotesOnEngine(engine, notes, volume, themeId);
  });
}

/** Tactile 3D card-flip snap + velvet placement tap when dealing a replacement card */
export function playCardDeal(muted = false, volume = 0.88, delaySec = 0, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.cardDeal += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    scheduleCardFlipFoley(engine, { volume, delaySec });
    const notes = buildEventNotes(themeId, 'cardFlip');
    scheduleNotesOnEngine(engine, notes, volume * 0.72, themeId, delaySec);
  });
}

export function playTurnBell(muted = false, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.turnBell += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const notes = buildEventNotes(themeId, 'turnBell');
    scheduleNotesOnEngine(engine, notes, 0.9, themeId);
  });
}

/**
 * Distinct gilded Renaissance flourish paired with the visual turn-transition veil & crest.
 * Combines a silk-gold shimmer sweep with a themed ascending harp/celesta glissando.
 */
export function playTurnTransition(
  muted = false,
  { isSelf = false, subtle = false } = {},
  themeId = activeThemeId
) {
  if (muted) return;
  sfxCounts.turnTransition += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const scale = subtle ? 0.48 : isSelf ? 0.96 : 0.78;

    // 1. Velvet-gold shimmer sweep synced with the diagonal light sheen
    scheduleNoiseBurst(engine, {
      volume: 0.56 * scale,
      durationSec: 0.17,
      startHz: 1150,
      endHz: isSelf ? 3200 : 2500,
      q: 1.9,
      delaySec: 0,
    });

    // 2. Subtle high gold-leaf sparkle tail as the filigree crest illuminates
    scheduleNoiseBurst(engine, {
      volume: 0.34 * scale,
      durationSec: 0.12,
      startHz: 3400,
      endHz: 4800,
      q: 3.1,
      delaySec: 0.14,
    });

    // 3. Themed ascending gilded harp/carillon/harpsichord flourish
    const notes = buildEventNotes(themeId, 'turnTransition', { isSelf });
    scheduleNotesOnEngine(engine, notes, scale, themeId);
  });
}

export function playNobleFanfare(muted = false, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.nobleFanfare += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const notes = buildEventNotes(themeId, 'nobleFanfare');
    scheduleNotesOnEngine(engine, notes, 1, themeId);
  });
}

/** Renaissance victory notification cadence (triumphant win vs stately match finish) */
export function playVictoryFanfare(muted = false, isWinner = true, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.victoryFanfare += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const notes = buildEventNotes(themeId, isWinner ? 'victoryWin' : 'victoryFinish');
    scheduleNotesOnEngine(engine, notes, 1, themeId);
  });
}

/** Ascending gilded coin-chime tick as each victory point is tallied in the victory ceremony */
export function playVictoryTallyTick(
  muted = false,
  step = 1,
  total = 15,
  themeId = activeThemeId
) {
  if (muted) return;
  sfxCounts.victoryTallyTick += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const progress = (Math.max(1, step) - 1) / Math.max(1, total - 1);
    scheduleClayChipClack(engine, {
      volume: 0.36 + progress * 0.18,
      pitchRatio: 1.0 + progress * 0.45,
    });
    const notes = buildEventNotes(themeId, 'victoryTallyTick', { step, total });
    scheduleNotesOnEngine(engine, notes, 0.88, themeId);
  });
}

/** Triumphant gilded crown chord + shimmering gold-leaf sparkle when the point tally finishes */
export function playVictoryTallyComplete(
  muted = false,
  isWinner = true,
  themeId = activeThemeId
) {
  if (muted) return;
  sfxCounts.victoryTallyComplete += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    scheduleNoiseBurst(engine, {
      volume: 0.42,
      durationSec: 0.22,
      startHz: 2200,
      endHz: 4600,
      q: 2.4,
      delaySec: 0.02,
    });
    const notes = buildEventNotes(themeId, 'victoryTallyComplete', { isWinner });
    scheduleNotesOnEngine(engine, notes, 1.0, themeId);
  });
}

/** Short signature chord preview when switching themes */
export function playThemePreview(themeId = activeThemeId, muted = false) {
  if (muted) return;
  withUnlockedAudio((engine) => {
    const notes = buildEventNotes(themeId, 'cardSelect', { tier: 2 });
    scheduleNotesOnEngine(engine, notes, 0.95, themeId);
  });
}

/** Dramatic Renaissance timpani + chime pulse for the final 10 seconds of a turn */
export function playCountdownTick(muted = false, secondsLeft = 10, themeId = activeThemeId) {
  if (muted) return;
  sfxCounts.countdownTick += 1;
  syncDebugHook();
  withUnlockedAudio((engine) => {
    const notes = buildEventNotes(themeId, 'countdownTick', { secondsLeft });
    scheduleNotesOnEngine(engine, notes, secondsLeft <= 5 ? 1.0 : 0.85, themeId);
  });
}
