import { useState, useEffect, useRef, useCallback } from 'react';
import {
  initAudioUnlock,
  unlockAudio,
  isBgmPlaying,
  subscribeAudioState,
  setSoundTheme,
  setMasterVolume,
  setBgmEnabled,
  setBgmVolume,
  playThemePreview,
} from '../utils/soundFx';
import { safeStorageGet, safeStorageSet } from '../utils/safeStorage';
import { getSoundTheme, clampVolume, resolveBgmToggleAction } from '../utils/soundThemes';

/**
 * Manages persisted Renaissance sound theme, BGM playback, SFX mute/volume,
 * and SoundThemePopover visibility across all views.
 */
export function useAudioSettings() {
  const [muted, setMuted] = useState(() => safeStorageGet('local', 'splendor_sound_muted') === '1');
  const [bgmEnabled, setBgmEnabledState] = useState(
    () => safeStorageGet('local', 'splendor_bgm_enabled') !== '0'
  );
  const [bgmPlaying, setBgmPlaying] = useState(() => isBgmPlaying());
  const [bgmVolume, setBgmVolumeState] = useState(() =>
    clampVolume(safeStorageGet('local', 'splendor_bgm_volume') ?? 0.52)
  );
  const [soundTheme, setSoundThemeState] = useState(() =>
    getSoundTheme(safeStorageGet('local', 'splendor_sound_theme')).id
  );
  const [soundVolume, setSoundVolumeState] = useState(() =>
    clampVolume(safeStorageGet('local', 'splendor_sound_volume') ?? 0.78)
  );
  const [showSoundPanel, setShowSoundPanel] = useState(false);
  const [soundPanelPlacement, setSoundPanelPlacement] = useState('corner'); // 'corner' | 'dock'

  const mutedRef = useRef(muted);
  const showSoundPanelRef = useRef(showSoundPanel);
  const soundPanelPlacementRef = useRef(soundPanelPlacement);

  useEffect(() => {
    showSoundPanelRef.current = showSoundPanel;
  }, [showSoundPanel]);

  useEffect(() => {
    soundPanelPlacementRef.current = soundPanelPlacement;
  }, [soundPanelPlacement]);

  useEffect(() => {
    mutedRef.current = muted;
    safeStorageSet('local', 'splendor_sound_muted', muted ? '1' : '0');
  }, [muted]);

  useEffect(() => {
    setBgmEnabled(bgmEnabled);
    safeStorageSet('local', 'splendor_bgm_enabled', bgmEnabled ? '1' : '0');
  }, [bgmEnabled]);

  useEffect(() => {
    setBgmVolume(bgmVolume);
    safeStorageSet('local', 'splendor_bgm_volume', String(bgmVolume));
  }, [bgmVolume]);

  useEffect(() => {
    setSoundTheme(soundTheme);
    safeStorageSet('local', 'splendor_sound_theme', soundTheme);
  }, [soundTheme]);

  useEffect(() => {
    setMasterVolume(soundVolume);
    safeStorageSet('local', 'splendor_sound_volume', String(soundVolume));
  }, [soundVolume]);

  useEffect(() => {
    initAudioUnlock();
    return subscribeAudioState((snap) => {
      setBgmPlaying(Boolean(snap.bgmPlaying));
    });
  }, []);

  const handleToggleBgm = useCallback(() => {
    const decision = resolveBgmToggleAction({
      bgmEnabled,
      isBgmRunning: isBgmPlaying(),
    });
    // Execute audio unlock & state change synchronously inside the DOM user gesture
    // (never inside a React setState updater, which StrictMode invokes twice / asynchronously).
    if (decision.nextEnabled) {
      unlockAudio();
      setBgmEnabled(true, { fromUserGesture: true });
      if (!bgmEnabled) {
        setBgmEnabledState(true);
      }
    } else {
      setBgmEnabled(false, { fromUserGesture: true });
      setBgmEnabledState(false);
    }
  }, [bgmEnabled]);

  const handleBgmVolumeChange = useCallback(
    (nextVol) => {
      const clamped = clampVolume(nextVol);
      setBgmVolumeState(clamped);
      setBgmVolume(clamped);
      if (clamped > 0) {
        unlockAudio();
        if (!bgmEnabled) {
          setBgmEnabledState(true);
          setBgmEnabled(true, { fromUserGesture: true });
        } else if (!isBgmPlaying()) {
          setBgmEnabled(true, { fromUserGesture: true });
        }
      } else if (clamped <= 0.001 && bgmEnabled) {
        setBgmEnabledState(false);
        setBgmEnabled(false, { fromUserGesture: true });
      }
    },
    [bgmEnabled]
  );

  const handleSelectSoundTheme = useCallback(
    (nextThemeId) => {
      const resolved = setSoundTheme(nextThemeId);
      setSoundThemeState(resolved);
      if (!muted) {
        playThemePreview(resolved, false);
      }
    },
    [muted]
  );

  const handleVolumeChange = useCallback(
    (nextVol) => {
      const clamped = clampVolume(nextVol);
      setSoundVolumeState(clamped);
      setMasterVolume(clamped);
      if (clamped > 0 && muted) {
        setMuted(false);
      }
    },
    [muted]
  );

  const toggleMute = useCallback(() => {
    setMuted((m) => !m);
  }, []);

  const openSoundPanelAt = useCallback((placement = 'corner') => {
    if (showSoundPanelRef.current && soundPanelPlacementRef.current !== placement) {
      soundPanelPlacementRef.current = placement;
      setSoundPanelPlacement(placement);
      return;
    }
    const nextOpen = !showSoundPanelRef.current;
    showSoundPanelRef.current = nextOpen;
    soundPanelPlacementRef.current = placement;
    setSoundPanelPlacement(placement);
    setShowSoundPanel(nextOpen);
  }, []);

  return {
    muted,
    mutedRef,
    setMuted,
    toggleMute,
    bgmEnabled,
    bgmPlaying,
    bgmVolume,
    soundTheme,
    soundVolume,
    showSoundPanel,
    setShowSoundPanel,
    soundPanelPlacement,
    setSoundPanelPlacement,
    openSoundPanelAt,
    handleToggleBgm,
    handleBgmVolumeChange,
    handleSelectSoundTheme,
    handleVolumeChange,
  };
}
