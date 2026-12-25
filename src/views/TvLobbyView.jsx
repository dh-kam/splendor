import { QRCodeSVG } from 'qrcode.react';
import { Cast } from 'lucide-react';
import { SplendorEmblem } from '../components/SplendorVisuals';
import { AudioControlStrip } from '../components/AudioControlStrip';
import { MAX_PARTY_PLAYERS } from '../utils/castBridge';

export function TvLobbyView({
  toastMsg,
  audio,
  isCastReceiver,
  activeRoomCode,
  partyJoinUrl,
  gameState,
  players,
  playerId,
  onStartPartyGame,
  onLeaveTvToSelector,
  onResetLocalTable,
}) {
  const maxSeats = gameState?.maxPlayers || MAX_PARTY_PLAYERS;

  return (
    <main className="tv-lobby-shell" data-cast-receiver={isCastReceiver ? 'true' : 'false'}>
      {toastMsg && (
        <div className="steam-toast" role="alert">
          {toastMsg}
        </div>
      )}
      {!isCastReceiver && <AudioControlStrip variant="tv-lobby" audio={audio} />}
      <SplendorEmblem />
      <div className="tv-lobby-grid">
        <div className="tv-panel" style={{ alignItems: 'center', textAlign: 'center' }}>
          <h2 className="setup-rule-title" style={{ fontSize: '1.25rem' }}>
            {activeRoomCode
              ? `파티 방 · ${activeRoomCode}`
              : isCastReceiver
                ? 'Chromecast 연결 대기'
                : '모바일 참가 QR'}
          </h2>
          {isCastReceiver && !activeRoomCode ? (
            <p style={{ fontSize: '0.88rem', color: 'var(--ink-secondary)', margin: '12px 0', lineHeight: 1.5 }}>
              Android 앱에서 파티 방을 만든 뒤 <strong>Chromecast 연결</strong>을 누르면 이 TV 화면이 자동으로 해당 방 보드에 연동됩니다.
            </p>
          ) : (
            <>
              <div className="qr-frame">
                <QRCodeSVG value={partyJoinUrl} size={188} level="M" />
              </div>
              <p style={{ fontSize: '0.8rem', color: 'var(--ink-secondary)', margin: 0 }}>
                스마트폰 카메라로 스캔해 최대 {maxSeats}명까지 함께 참가하세요.
              </p>
              <p className="selectable-code" style={{ fontSize: '0.74rem', color: 'var(--ink-muted)', wordBreak: 'break-all', margin: 0 }}>
                {partyJoinUrl}
              </p>
            </>
          )}
        </div>

        <div className="tv-panel" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
              <h2 className="setup-rule-title" style={{ fontSize: '1.25rem', margin: 0 }}>
                참가 대기 상인 ({players.length} / {maxSeats})
              </h2>
              {isCastReceiver && (
                <span className="tv-cast-pill">
                  <Cast size={13} /> Chromecast TV
                </span>
              )}
            </div>
            {players.length === 0 ? (
              <p style={{ color: 'var(--ink-muted)', fontSize: '0.92rem' }}>
                {activeRoomCode
                  ? `방 코드 ${activeRoomCode}에 연결 중입니다. 호스트 휴대폰에서 친구를 초대해 주세요.`
                  : isCastReceiver
                    ? 'Sender 앱으로부터 방 코드(ATTACH_ROOM)를 기다리는 중입니다...'
                    : '호스트 휴대폰에서 파티 방을 만들거나 QR 코드를 스캔해 입장하세요.'}
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {players.map((p, idx) => (
                  <div key={p.id} className="victory-row">
                    <span style={{ fontWeight: 700 }}>
                      {idx + 1}. {p.name}
                      {gameState?.hostId === p.id ? ' (방장)' : ''}
                    </span>
                    <span style={{ fontSize: '0.8rem', color: 'var(--gold-primary)' }}>
                      {p.isAi ? 'AI 상인' : '준비 완료'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {isCastReceiver ? (
            <p className="tv-cast-wait-note">
              {activeRoomCode
                ? <>방장 스마트폰에서 <strong>게임 시작</strong>을 누르면 이 TV 화면이 바로 게임 보드로 전환됩니다.</>
                : 'Android 스마트폰에서 파티 방을 생성하고 Cast 버튼을 눌러주세요.'}
            </p>
          ) : (
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn-gilded-primary"
                style={{ flex: '1 1 180px' }}
                disabled={players.length < 2 || Boolean(activeRoomCode && gameState?.hostId !== playerId)}
                onClick={onStartPartyGame}
              >
                {activeRoomCode && gameState?.hostId !== playerId
                  ? `방장 시작 대기 (${players.length}/${maxSeats})`
                  : `게임 시작 (${players.length}인)`}
              </button>
              {!activeRoomCode && onResetLocalTable && players.length > 0 && (
                <button
                  type="button"
                  className="btn-gilded-secondary"
                  onClick={onResetLocalTable}
                >
                  대기실 초기화
                </button>
              )}
              <button
                type="button"
                className="btn-gilded-secondary"
                onClick={onLeaveTvToSelector}
              >
                돌아가기
              </button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
