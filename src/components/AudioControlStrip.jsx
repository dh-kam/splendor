import { memo } from 'react';
import { Music, Volume2, VolumeX, SlidersHorizontal, BookOpen, ShieldCheck } from 'lucide-react';
import { getSoundTheme } from '../utils/soundThemes';
import { SoundThemePopover } from './SoundThemePopover';

/**
 * Reusable Renaissance audio control bar + theme popover shared across
 * Setup screen, TV lobby, Mobile controller, and Tabletop top bar.
 */
export const AudioControlStrip = memo(function AudioControlStrip({
  variant = 'tabletop', // 'setup' | 'tv-lobby' | 'mobile' | 'tabletop'
  audio,
  onOpenReplayArchive,
  onOpenAgentSettings,
  verifiedGeminiCount = 0,
  onSettingsOpenSideEffect,
  renderPopover = true,
  leftSlot = null,
}) {
  const {
    muted,
    toggleMute,
    bgmEnabled,
    bgmPlaying,
    bgmVolume,
    soundTheme,
    soundVolume,
    showSoundPanel,
    setShowSoundPanel,
    openSoundPanelAt,
    handleToggleBgm,
    handleBgmVolumeChange,
    handleSelectSoundTheme,
    handleVolumeChange,
  } = audio;

  const activeThemeMeta = getSoundTheme(soundTheme);
  const bgmLabel = bgmEnabled ? (bgmPlaying ? 'BGM ON' : 'BGM 재생') : 'BGM OFF';
  const bgmTitle = bgmEnabled
    ? bgmPlaying
      ? '배경음악 끄기 (B)'
      : '클릭하여 배경음악 재생 시작 (B)'
    : '배경음악 켜기 (B)';

  const handleSettingsClick = () => {
    openSoundPanelAt('corner');
    if (typeof onSettingsOpenSideEffect === 'function') {
      onSettingsOpenSideEffect();
    }
  };

  const popoverNode =
    renderPopover && showSoundPanel ? (
      <SoundThemePopover
        soundTheme={soundTheme}
        onSelectTheme={handleSelectSoundTheme}
        bgmEnabled={bgmEnabled}
        onToggleBgm={handleToggleBgm}
        bgmVolume={bgmVolume}
        onBgmVolumeChange={handleBgmVolumeChange}
        muted={muted}
        onToggleMute={toggleMute}
        volume={soundVolume}
        onVolumeChange={handleVolumeChange}
        onClose={() => setShowSoundPanel(false)}
        placement="corner"
      />
    ) : null;

  if (variant === 'setup') {
    const hasVerifiedGemini = verifiedGeminiCount > 0;
    return (
      <>
        <div className="setup-sound-corner-group">
          {typeof onOpenAgentSettings === 'function' && (
            <button
              type="button"
              className={`setup-sound-corner-btn ${hasVerifiedGemini ? 'is-active' : ''}`}
              onClick={onOpenAgentSettings}
              data-testid="open-agent-settings-btn"
              aria-label="AI 에이전트 연결 및 동작 검증 설정 열기"
              title="Gemini API · MCP 에이전트 연결 검증 및 프로필 관리"
            >
              <ShieldCheck size={15} />
              <span>AI 설정{hasVerifiedGemini ? ` (${verifiedGeminiCount})` : ''}</span>
            </button>
          )}

          {typeof onOpenReplayArchive === 'function' && (
            <button
              type="button"
              className="setup-sound-corner-btn"
              onClick={() => onOpenReplayArchive(null)}
              data-testid="open-replay-archive-btn"
              aria-label="경기 기보 및 전략 복기 열기"
              title="저장된 경기 기보 · AI 전략 복기"
            >
              <BookOpen size={15} />
              <span>기보 · 복기</span>
            </button>
          )}

          <button
            type="button"
            className={`setup-sound-corner-btn is-bgm ${bgmEnabled ? 'is-active' : ''}`}
            onClick={handleToggleBgm}
            data-bgm-toggle="true"
            aria-pressed={bgmEnabled && bgmPlaying}
            aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
            title={bgmTitle}
          >
            <Music size={15} />
            <span>{bgmLabel}</span>
          </button>

          <button
            type="button"
            className={`setup-sound-corner-btn ${showSoundPanel ? 'is-active' : ''}`}
            onClick={handleSettingsClick}
            data-sound-settings="true"
            aria-label="르네상스 음향 테마 및 효과음 설정"
            aria-expanded={showSoundPanel}
          >
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            <span>{muted ? '효과음 꺼짐' : activeThemeMeta.name}</span>
          </button>
        </div>
        {popoverNode}
      </>
    );
  }

  if (variant === 'tv-lobby') {
    return (
      <>
        <div className="setup-sound-corner-group" data-testid="top-audio-bar">
          <button
            type="button"
            className={`setup-sound-corner-btn is-bgm ${bgmEnabled ? 'is-active' : ''}`}
            onClick={handleToggleBgm}
            data-bgm-toggle="true"
            aria-pressed={bgmEnabled && bgmPlaying}
            aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
          >
            <Music size={15} />
            <span>{bgmLabel}</span>
          </button>
          <button
            type="button"
            className={`setup-sound-corner-btn ${!muted ? 'is-active' : ''}`}
            onClick={toggleMute}
            data-sfx-toggle="true"
            aria-pressed={!muted}
            aria-label={muted ? '효과음 켜기' : '효과음 끄기'}
          >
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            <span>{muted ? '효과음 OFF' : '효과음 ON'}</span>
          </button>
          <button
            type="button"
            className={`setup-sound-corner-btn ${showSoundPanel ? 'is-active' : ''}`}
            onClick={handleSettingsClick}
            data-sound-settings="true"
            aria-label="르네상스 음향 테마 및 음량 설정"
            aria-expanded={showSoundPanel}
          >
            <SlidersHorizontal size={14} />
            <span>{activeThemeMeta.name}</span>
          </button>
        </div>
        {popoverNode}
      </>
    );
  }

  if (variant === 'mobile') {
    return (
      <>
        <div className="mobile-top-audio-strip" data-testid="top-audio-bar" aria-label="배경음악 및 효과음 설정">
          <button
            type="button"
            className={`tabletop-audio-pill ${bgmEnabled ? 'is-active' : 'is-off'}`}
            onClick={handleToggleBgm}
            data-bgm-toggle="true"
            aria-pressed={bgmEnabled && bgmPlaying}
            aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
          >
            <Music size={13} />
            <span>{bgmLabel}</span>
          </button>
          <button
            type="button"
            className={`tabletop-audio-pill ${!muted ? 'is-active' : 'is-off'}`}
            onClick={toggleMute}
            data-sfx-toggle="true"
            aria-pressed={!muted}
            aria-label={muted ? '효과음 켜기' : '효과음 끄기'}
          >
            {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
            <span>{muted ? '효과음 OFF' : '효과음 ON'}</span>
          </button>
          <button
            type="button"
            className={`tabletop-audio-pill ${showSoundPanel ? 'is-active' : ''}`}
            onClick={handleSettingsClick}
            data-sound-settings="true"
            aria-label="르네상스 음향 테마 및 음량 설정"
            aria-expanded={showSoundPanel}
          >
            <SlidersHorizontal size={13} />
            <span>{activeThemeMeta.name}</span>
          </button>
        </div>
        {popoverNode}
      </>
    );
  }

  // variant === 'tabletop'
  return (
    <header className="tabletop-top-bar" aria-label="게임 상단 음향 메뉴" data-testid="top-audio-bar">
      <div className="tabletop-top-bar-left">{leftSlot}</div>
      <div className="tabletop-top-audio-group">
        <button
          type="button"
          className={`tabletop-audio-pill ${bgmEnabled ? 'is-active' : 'is-off'}`}
          onClick={handleToggleBgm}
          data-bgm-toggle="true"
          aria-pressed={bgmEnabled && bgmPlaying}
          aria-label={bgmEnabled && bgmPlaying ? '배경음악 끄기' : '배경음악 켜기'}
          title={bgmTitle}
        >
          <Music size={14} aria-hidden="true" />
          <span>{bgmLabel}</span>
        </button>

        <button
          type="button"
          className={`tabletop-audio-pill ${!muted ? 'is-active' : 'is-off'}`}
          onClick={toggleMute}
          data-sfx-toggle="true"
          aria-pressed={!muted}
          aria-label={muted ? '효과음 켜기' : '효과음 끄기'}
          title={muted ? '효과음 켜기 (M)' : '효과음 끄기 (M)'}
        >
          {muted ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
          <span>{muted ? '효과음 OFF' : '효과음 ON'}</span>
        </button>

        <button
          type="button"
          className={`tabletop-audio-pill ${showSoundPanel ? 'is-active' : ''}`}
          onClick={handleSettingsClick}
          data-sound-settings="true"
          aria-label="르네상스 음향 테마 및 음량 설정"
          aria-expanded={showSoundPanel}
          title={`음향 테마 · 음량 설정 (${activeThemeMeta.name})`}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>{activeThemeMeta.name}</span>
        </button>
      </div>
    </header>
  );
});
