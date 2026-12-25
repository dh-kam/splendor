import { useState, useRef, useEffect } from 'react';
import {
  X,
  Copy,
  Check,
  Bot,
  Radio,
  Play,
  Cpu,
  User,
  Clock,
  Code2,
  Sparkles,
} from 'lucide-react';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';

function maskToken(token) {
  if (!token || token.length < 12) return '••••••••';
  return `${token.slice(0, 6)}••••${token.slice(-4)}`;
}

function formatTimeoutLabel(ms) {
  if (ms === 0) return '무제한';
  const sec = Math.round((ms || 60000) / 1000);
  return `${sec}초`;
}

/**
 * Modal drawer displaying the embedded /mcp Streamable HTTP endpoint,
 * per-seat AI Agent tokens, Omniscient Commentator token, and quick config snippet.
 */
export function McpConnectDrawer({
  mcpInfo,
  players = [],
  shareOrigin = '',
  gameStatus = 'lobby',
  onStartMatch,
  onClose,
}) {
  const [copiedKey, setCopiedKey] = useState(null);
  const [showSnippet, setShowSnippet] = useState(false);
  const copyTimerRef = useRef(null);
  const dialogRef = useDialogFocusTrap(Boolean(mcpInfo));

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  if (!mcpInfo) return null;

  const baseOrigin =
    shareOrigin || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
  const mcpEndpointUrl = `${baseOrigin.replace(/\/+$/, '')}/mcp`;

  const scheduleResetCopied = (key) => {
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
      copyTimerRef.current = null;
    }, 1800);
  };

  const copyText = async (key, value) => {
    if (!value) return;
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied && typeof document !== 'undefined') {
      // Clipboard fallback for non-secure contexts
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        copied = Boolean(document.execCommand?.('copy'));
      } catch {
        copied = false;
      } finally {
        document.body.removeChild(textarea);
      }
    }
    if (copied) {
      setCopiedKey(key);
      scheduleResetCopied(key);
    }
  };

  // Merge live player connection state from gameState.players with host seat tokens
  const mergedSeats = (mcpInfo.seats || []).map((seat, idx) => {
    const live = seat.playerId ? players.find((p) => p.id === seat.playerId) : null;
    const isOpenSlot = Boolean(seat.openSlot && !live);
    return {
      ...seat,
      key: seat.playerId || `open-${seat.seatIndex ?? idx}`,
      name: live?.name || seat.name,
      openSlot: isOpenSlot,
      connected: isOpenSlot
        ? false
        : seat.seatType === 'mcp-agent'
          ? Boolean(live?.agentMeta?.connected || seat.connected)
          : true,
      agentMeta: live?.agentMeta || seat.agentMeta || null,
    };
  });
  const seatedCount = mergedSeats.filter((s) => !s.openSlot).length;
  const openHumanCount = mergedSeats.filter((s) => s.openSlot).length;
  const canStartMatch = seatedCount >= 2;

  // Keep live tokens masked in the visible JSON snippet to prevent accidental leaks during screen-sharing
  const sampleConfigJson = JSON.stringify(
    {
      mcpServers: {
        splendor: {
          type: 'http',
          url: mcpEndpointUrl,
          headers: {
            Authorization: 'Bearer <PASTE_SEAT_OR_COMMENTATOR_TOKEN>',
          },
        },
      },
    },
    null,
    2
  );

  return (
    <div
      className="steam-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="MCP AI 에이전트 연결 정보"
      data-testid="mcp-connect-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} tabIndex={-1} className="steam-modal-card mcp-connect-modal">
        <div className="modal-header-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Bot size={20} color="#e2bd6d" aria-hidden="true" />
            <h2 className="modal-title">MCP AI 에이전트 · 중계 연결</h2>
          </div>
          <button
            type="button"
            className="dock-icon-btn"
            style={{ width: 30, height: 30 }}
            onClick={onClose}
            aria-label="MCP 연결 창 닫기"
          >
            <X size={16} />
          </button>
        </div>

        {/* Endpoint + Room Metadata */}
        <div className="mcp-endpoint-box">
          <div className="mcp-endpoint-meta-row">
            <span className="mcp-meta-label">
              방 코드 <strong className="numeric" data-testid="mcp-room-code">{mcpInfo.roomCode}</strong>
            </span>
            <span className="mcp-meta-label">
              <Clock size={13} aria-hidden="true" /> 에이전트 턴 제한{' '}
              <strong className="numeric">{formatTimeoutLabel(mcpInfo.agentTurnDurationMs)}</strong>
            </span>
          </div>

          <div className="mcp-copy-field">
            <div className="mcp-copy-field-text">
              <span className="mcp-field-caption">Streamable HTTP MCP 엔드포인트</span>
              <code className="mcp-endpoint-code" data-testid="mcp-endpoint-url">
                {mcpEndpointUrl}
              </code>
            </div>
            <button
              type="button"
              className="mcp-copy-btn"
              onClick={() => copyText('endpoint', mcpEndpointUrl)}
              aria-label="MCP 엔드포인트 URL 복사"
            >
              {copiedKey === 'endpoint' ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedKey === 'endpoint' ? '복사됨' : 'URL 복사'}</span>
            </button>
          </div>
        </div>

        {/* Seat Roster & Tokens */}
        <div className="mcp-section-block">
          <h3 className="mcp-section-title">좌석별 접속 토큰 ({mergedSeats.length}인)</h3>
          <div className="mcp-seat-list">
            {mergedSeats.map((seat) => {
              const seatKey = `seat-${seat.playerId}`;
              const isMcp = seat.seatType === 'mcp-agent';
              const isGemini = seat.seatType === 'gemini-agent';
              const isAi = seat.seatType === 'builtin-ai';
              return (
                <div key={seat.key} className="mcp-seat-row" data-mcp-seat={seat.playerId || seat.key}>
                  <div className="mcp-seat-left">
                    <span className="mcp-seat-idx numeric">{seat.seatIndex + 1}</span>
                    <div className="mcp-seat-identity">
                      <span className="mcp-seat-name">
                        {isMcp ? (
                          <Bot size={14} color="#e2bd6d" aria-hidden="true" />
                        ) : isGemini ? (
                          <Sparkles size={14} color="#f5d07a" aria-hidden="true" />
                        ) : isAi ? (
                          <Cpu size={14} color="#8db6ff" aria-hidden="true" />
                        ) : (
                          <User size={14} color="#8ce5b4" aria-hidden="true" />
                        )}
                        {seat.name}
                      </span>
                      <span className="mcp-seat-sub">
                        {seat.openSlot
                          ? `방 코드 ${mcpInfo.roomCode}로 모바일/웹 친구 참가 대기 중`
                          : isMcp
                            ? seat.connected
                              ? `연결 완료${seat.agentMeta?.model ? ` · ${seat.agentMeta.model}` : ''}`
                              : 'MCP 에이전트 접속 대기 중 (join_seat)'
                            : isGemini
                              ? `Gemini AI 서버 연동${seat.agentMeta?.model ? ` · ${seat.agentMeta.model}` : ''}`
                              : isAi
                                ? '내장 휴리스틱 AI (자동 진행)'
                                : '플레이어 좌석'}
                      </span>
                    </div>
                  </div>

                  <div className="mcp-seat-right">
                    {seat.token ? (
                      <>
                        <code className="mcp-token-masked numeric">{maskToken(seat.token)}</code>
                        <button
                          type="button"
                          className="mcp-copy-btn is-sm"
                          onClick={() => copyText(seatKey, seat.token)}
                          aria-label={`${seat.name} 좌석 토큰 복사`}
                        >
                          {copiedKey === seatKey ? <Check size={13} /> : <Copy size={13} />}
                          <span>{copiedKey === seatKey ? '복사됨' : '토큰 복사'}</span>
                        </button>
                      </>
                    ) : seat.openSlot ? (
                      <button
                        type="button"
                        className="mcp-copy-btn is-sm"
                        onClick={() => copyText(seat.key, `${baseOrigin.replace(/\/+$/, '')}/?view=player&room=${encodeURIComponent(mcpInfo.roomCode || '')}`)}
                      >
                        {copiedKey === seat.key ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedKey === seat.key ? '복사됨' : '초대 링크 복사'}</span>
                      </button>
                    ) : (
                      <span className="mcp-seat-no-token">토큰 불필요</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Omniscient Broadcast Commentator Section */}
        <div className="mcp-section-block is-commentator">
          <div className="mcp-commentator-head">
            <span className="mcp-section-title" style={{ margin: 0 }}>
              <Radio size={15} color="#f5cf78" aria-hidden="true" /> 전지적 중계 에이전트 토큰 (읽기 + 중계 전용)
            </span>
          </div>
          <p className="mcp-commentator-desc">
            모든 플레이어의 비공개 킵 카드를 조회(<code>get_broadcast_feed</code>)하고 게임 화면 상단에 실시간 중계 자막(<code>post_commentary</code>)을 송출합니다. 게임 조작 권한은 차단됩니다.
          </p>
          <div className="mcp-copy-field">
            <code className="mcp-token-masked numeric" data-testid="mcp-commentator-token">
              {maskToken(mcpInfo.commentatorToken)}
            </code>
            <button
              type="button"
              className="mcp-copy-btn"
              onClick={() => copyText('commentator', mcpInfo.commentatorToken)}
              aria-label="전지적 중계 에이전트 토큰 복사"
            >
              {copiedKey === 'commentator' ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedKey === 'commentator' ? '복사됨' : '중계 토큰 복사'}</span>
            </button>
          </div>
        </div>

        {/* Collapsible JSON Config Snippet */}
        <div className="mcp-snippet-wrap">
          <button
            type="button"
            className="mcp-snippet-toggle"
            onClick={() => setShowSnippet((v) => !v)}
            aria-expanded={showSnippet}
          >
            <Code2 size={14} aria-hidden="true" />
            <span>{showSnippet ? 'MCP 클라이언트 설정 JSON 접기' : 'MCP 클라이언트 설정 JSON 예시 보기'}</span>
          </button>
          {showSnippet && (
            <div className="mcp-snippet-box">
              <pre className="mcp-snippet-pre">{sampleConfigJson}</pre>
              <button
                type="button"
                className="mcp-copy-btn is-sm"
                onClick={() => copyText('snippet', sampleConfigJson)}
              >
                {copiedKey === 'snippet' ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedKey === 'snippet' ? '복사됨' : 'JSON 복사'}</span>
              </button>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="mcp-drawer-actions">
          {gameStatus === 'lobby' && typeof onStartMatch === 'function' && (
            <button
              type="button"
              className="btn-gilded-primary"
              data-testid="mcp-start-match-btn"
              disabled={!canStartMatch}
              title={
                !canStartMatch
                  ? '게임을 시작하려면 최소 2명의 참가자가 필요합니다.'
                  : openHumanCount > 0
                    ? `초대 대기 좌석 ${openHumanCount}자리가 남아 있습니다. 지금 시작하면 현재 착석 인원으로 진행됩니다.`
                    : undefined
              }
              onClick={() => {
                onStartMatch();
                onClose();
              }}
            >
              <Play size={16} aria-hidden="true" />
              {canStartMatch
                ? openHumanCount > 0
                  ? `현재 인원으로 시작 (${seatedCount}/${mergedSeats.length}인)`
                  : `대전 시작 (${seatedCount}인)`
                : `참가자 대기 중 (${seatedCount}/2인 필요)`}
            </button>
          )}
          <button type="button" className="btn-gilded-secondary" onClick={onClose}>
            {gameStatus === 'lobby' ? '대기하며 창 닫기' : '게임 화면으로 돌아가기'}
          </button>
        </div>
      </div>
    </div>
  );
}
