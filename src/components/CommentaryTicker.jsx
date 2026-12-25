import { memo, useState } from 'react';
import { Radio, ChevronDown, ChevronUp, X } from 'lucide-react';

const TONE_LABELS = {
  normal: '해설',
  analysis: '전략 분석',
  hype: '하이라이트',
  'turning-point': '승부처',
};

/**
 * Unobtrusive Renaissance Broadcast Commentary Ribbon displayed at the top of
 * the tabletop & Chromecast TV view whenever an Omniscient Commentator AI Agent
 * posts live play-by-play commentary.
 */
export const CommentaryTicker = memo(function CommentaryTicker({ commentary = [] }) {
  const [expanded, setExpanded] = useState(false);
  const [minimized, setMinimized] = useState(false);

  if (!Array.isArray(commentary) || commentary.length === 0) {
    return null;
  }

  const latest = commentary[commentary.length - 1];
  const toneKey = latest?.tone || 'normal';
  const toneLabel = TONE_LABELS[toneKey] || '해설';

  if (minimized) {
    return (
      <div className="commentary-ticker-minimized" data-testid="commentary-ticker-minimized">
        <button
          type="button"
          className="commentary-reopen-btn"
          onClick={() => setMinimized(false)}
          aria-label="AI 실시간 중계 자막 다시 열기"
        >
          <Radio size={13} aria-hidden="true" />
          <span>AI 중계 ({commentary.length})</span>
        </button>
      </div>
    );
  }

  return (
    <section
      className={`commentary-ticker-wrap is-tone-${toneKey}`}
      aria-label="AI 실시간 중계 해설"
      aria-live="polite"
      data-testid="commentary-ticker"
    >
      <div className="commentary-ticker-bar">
        <div className="commentary-tone-marker">
          <Radio size={13} className="commentary-live-icon" aria-hidden="true" />
          <span className="commentary-tone-text">{toneLabel}</span>
          <span className="commentary-author-name">{latest.author || 'AI 중계진'}</span>
        </div>

        <p className="commentary-latest-line" title={latest.text}>
          {latest.text}
        </p>

        <div className="commentary-bar-controls">
          <button
            type="button"
            className="commentary-ctrl-btn"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={expanded ? '중계 기록 접기' : '중계 기록 펼치기'}
            title={expanded ? '중계 기록 접기' : '중계 기록 전체 보기'}
          >
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          <button
            type="button"
            className="commentary-ctrl-btn"
            onClick={() => {
              setExpanded(false);
              setMinimized(true);
            }}
            aria-label="중계 자막 최소화"
            title="중계 자막 접어두기"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="commentary-history-drawer" data-testid="commentary-history-drawer">
          {[...commentary].reverse().map((item) => {
            const itemTone = item.tone || 'normal';
            const timeLabel = item.timestamp
              ? new Date(item.timestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })
              : '';
            return (
              <div key={item.id} className={`commentary-history-row is-tone-${itemTone}`}>
                <div className="commentary-history-meta">
                  <span className="commentary-history-tone">{TONE_LABELS[itemTone] || '해설'}</span>
                  <span className="commentary-history-author">{item.author || 'AI 중계진'}</span>
                  {timeLabel && <span className="commentary-history-time numeric">{timeLabel}</span>}
                </div>
                <p className="commentary-history-text">{item.text}</p>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});
