import { memo, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { TurnGlowBorder } from './TurnGlowBorder';

function shouldEnablePortraitVideo() {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  if (navigator.connection?.saveData) return false;
  if ((window.innerWidth || 0) <= 760) return false;
  return true;
}

/**
 * Title-screen merchant portrait card.
 * Renders a crisp static portrait by default (zero CSS zoom/scale).
 * When spotlighted (by rotation or deliberate hover), mounts and plays only
 * the active merchant's gesture video (avoiding 4+ concurrent MediaCodec decoders).
 */
export const SetupPortraitCard = memo(function SetupPortraitCard({
  seat,
  seatIndex,
  isSpotlight = false,
  onSpotlightComplete,
  onRequestSpotlight,
  playerName,
  onPlayerNameChange,
  onRemoveSeat,
  assignedProfileId = 'builtin-guild',
  verifiedProfiles = [],
  hasVerifiedGemini = false,
  onAssignProfile,
  onOpenAgentSettings,
}) {
  const videoRef = useRef(null);
  const completedRef = useRef(false);
  const hoverTimerRef = useRef(null);
  const onSpotlightCompleteRef = useRef(onSpotlightComplete);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [allowVideo] = useState(() => shouldEnablePortraitVideo());

  useEffect(() => {
    onSpotlightCompleteRef.current = onSpotlightComplete;
  }, [onSpotlightComplete]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const hasVideo = Boolean(seat.videoSrc) && allowVideo;
  const shouldMountVideo = isSpotlight && hasVideo;
  const showVideo = shouldMountVideo && videoPlaying;

  useEffect(() => {
    if (!isSpotlight) {
      return undefined;
    }

    completedRef.current = false;

    if (!hasVideo) {
      const holdTimer = setTimeout(() => {
        if (!completedRef.current) {
          completedRef.current = true;
          onSpotlightCompleteRef.current?.(seatIndex);
        }
      }, 2800);
      return () => clearTimeout(holdTimer);
    }

    const video = videoRef.current;
    if (video) {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Autoplay policy fallback: keep spotlight clean and advance
        });
      }
    }

    // Safety fallback so spotlight rotation never stalls even if media fails
    const fallbackTimer = setTimeout(() => {
      if (!completedRef.current) {
        completedRef.current = true;
        setVideoPlaying(false);
        onSpotlightCompleteRef.current?.(seatIndex);
      }
    }, 6800);

    return () => {
      clearTimeout(fallbackTimer);
      setVideoPlaying(false);
      if (video) {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch {
          // Ignore teardown errors
        }
      }
    };
  }, [isSpotlight, hasVideo, seatIndex]);

  const handleVideoEnded = () => {
    setVideoPlaying(false);
    if (!completedRef.current) {
      completedRef.current = true;
      onSpotlightCompleteRef.current?.(seatIndex);
    }
  };

  const handleMouseEnter = () => {
    if (!hasVideo || isSpotlight) return;
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      onRequestSpotlight?.(seatIndex);
    }, 170);
  };

  const handleMouseLeave = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const assignedProfile = !seat.isHuman
    ? verifiedProfiles.find((p) => p.id === assignedProfileId) || null
    : null;
  const isGeminiAssigned = assignedProfile?.provider === 'gemini';
  const displayRole = seat.isHuman
    ? seat.role
    : isGeminiAssigned
      ? 'Gemini AI'
      : seat.role;

  return (
    <div
      className={`setup-seat-card ${seat.isHuman ? 'is-human' : ''} ${isGeminiAssigned ? 'is-gemini-seat' : ''} ${isSpotlight ? 'is-spotlight' : ''}`}
      style={{
        '--card-stagger': `${seatIndex * 0.9}s`,
        '--portrait-pos': seat.portraitPos || '50% 24%',
      }}
      data-setup-seat={seatIndex}
      data-spotlight={isSpotlight ? 'true' : 'false'}
      data-video-playing={showVideo ? 'true' : 'false'}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <TurnGlowBorder active={isSpotlight} rx={15} inset={2} />
      <span className="setup-card-sheen" aria-hidden="true" />
      <span className="setup-card-glint glint-a" aria-hidden="true" />
      <span className="setup-card-glint glint-b" aria-hidden="true" />

      <div className={`setup-seat-portrait-wrap ${isSpotlight ? 'is-spotlight' : ''}`}>
        <img
          src={seat.img}
          alt={seat.isHuman ? (playerName || seat.name) : seat.name}
          className="setup-seat-portrait"
        />

        {shouldMountVideo && (
          <video
            ref={videoRef}
            className={`setup-seat-video ${showVideo ? 'is-visible' : ''}`}
            src={seat.videoSrc}
            poster={seat.img}
            autoPlay
            muted
            playsInline
            preload="metadata"
            aria-hidden="true"
            onPlaying={() => setVideoPlaying(true)}
            onPause={() => setVideoPlaying(false)}
            onEnded={handleVideoEnded}
            onError={() => {
              setVideoPlaying(false);
              if (isSpotlight && !completedRef.current) {
                completedRef.current = true;
                onSpotlightCompleteRef.current?.(seatIndex);
              }
            }}
          />
        )}

        <span className="setup-portrait-candlelight" aria-hidden="true" />
        <span className="setup-seat-role">{displayRole}</span>

        {onRemoveSeat && (
          <button
            type="button"
            className="setup-seat-remove"
            onClick={onRemoveSeat}
            title="3인 대전으로 변경"
            aria-label="4번째 상인 제거"
          >
            <X size={18} />
          </button>
        )}
      </div>

      <div className="setup-seat-footer">
        {seat.isHuman ? (
          <input
            type="text"
            className="setup-name-input"
            value={playerName}
            maxLength={14}
            onChange={(e) => onPlayerNameChange?.(e.target.value)}
            aria-label="플레이어 상인 이름"
            placeholder="상인 이름 입력"
          />
        ) : (
          <>
            <span className="setup-seat-name">
              {isGeminiAssigned ? assignedProfile.name : seat.name}
            </span>
            {onAssignProfile ? (
              <div className="setup-seat-assign-row">
                <select
                  className="setup-seat-controller-select"
                  data-testid={`seat-controller-select-${seatIndex}`}
                  aria-label={`${seat.name} 좌석 AI 도구 할당`}
                  value={assignedProfile ? assignedProfile.id : 'builtin-guild'}
                  onChange={(e) => {
                    if (e.target.value === '__open_settings__') {
                      onOpenAgentSettings?.();
                      return;
                    }
                    onAssignProfile(seatIndex, e.target.value);
                  }}
                >
                  {verifiedProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      ✓ {p.name}{p.provider === 'gemini' ? ` (${p.model})` : ' (내장)'}
                    </option>
                  ))}
                  {!hasVerifiedGemini && (
                    <option value="__open_settings__">
                      + AI 설정에서 Gemini 검증하기...
                    </option>
                  )}
                </select>
              </div>
            ) : (
              <span className="setup-seat-sub">르네상스 길드 AI</span>
            )}
          </>
        )}
      </div>
    </div>
  );
});
