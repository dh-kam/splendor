import { useEffect, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Cpu,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  AlertTriangle,
  X,
} from 'lucide-react';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';

const PERSONA_LABELS = {
  balanced: '균형 전략가',
  rush: '속공 상인',
  'noble-hunter': '귀족 사냥꾼',
  disruptor: '견제 책략가',
};

/**
 * First-screen AI Agent & Tool Connection Settings Modal.
 * API keys are managed strictly on the server (AI Studio Settings > Secrets / GEMINI_API_KEY).
 * Users verify live connections here so only verified tools/agents are assignable to player seats.
 */
export function AgentSettingsModal({
  apiOrigin = '',
  registry,
  onRegistryUpdated,
  onClose,
}) {
  const [verifyingId, setVerifyingId] = useState(null);
  const [verifyingAll, setVerifyingAll] = useState(false);
  const [feedback, setFeedback] = useState(null); // { ok: boolean, message: string }
  const [newName, setNewName] = useState('');
  const [newModel, setNewModel] = useState('gemini-4-hydrogen');
  const [newPersona, setNewPersona] = useState('balanced');
  const [newDirective, setNewDirective] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const dialogRef = useDialogFocusTrap(true);

  const base = apiOrigin ? apiOrigin.replace(/\/+$/, '') : '';
  const profiles = registry?.profiles || [];
  const models = registry?.models || [
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Flash (Hydrogen)' },
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite' },
  ];
  const personas = registry?.personas || [
    { id: 'balanced', label: '균형 전략가' },
    { id: 'rush', label: '속공 상인' },
    { id: 'noble-hunter', label: '귀족 사냥꾼' },
    { id: 'disruptor', label: '견제 책략가' },
  ];

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const refreshRegistry = async () => {
    try {
      const res = await fetch(`${base}/api/agents/registry`);
      if (res.ok) {
        const data = await res.json();
        onRegistryUpdated?.(data);
      }
    } catch {
      // ignore transient refresh errors
    }
  };

  const handleVerifyProfile = async (profile) => {
    setVerifyingId(profile.id);
    setFeedback(null);
    try {
      const res = await fetch(`${base}/api/agents/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId: profile.id, model: profile.model }),
      });
      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data.profiles)) {
        onRegistryUpdated?.({ ...(registry || {}), profiles: data.profiles });
      } else {
        await refreshRegistry();
      }
      setFeedback({
        ok: Boolean(data.ok),
        message: data?.result?.message || (data.ok ? '연결 검증이 완료되었습니다.' : '연결 검증에 실패했습니다.'),
      });
    } catch (err) {
      setFeedback({
        ok: false,
        message: err?.message || '서버 연결 검증 요청에 실패했습니다.',
      });
    } finally {
      setVerifyingId(null);
    }
  };

  const handleVerifyAllGemini = async () => {
    setVerifyingAll(true);
    setFeedback(null);
    try {
      const uniqueModels = [...new Set(profiles.filter((p) => p.provider === 'gemini').map((p) => p.model))];
      const targets = uniqueModels.length > 0 ? uniqueModels : ['gemini-4-hydrogen'];
      let latestProfiles = profiles;
      let allOk = true;
      const messages = [];

      for (const modelId of targets) {
        const res = await fetch(`${base}/api/agents/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: modelId }),
        });
        const data = await res.json().catch(() => ({}));
        if (Array.isArray(data.profiles)) latestProfiles = data.profiles;
        if (!data.ok) allOk = false;
        if (data?.result?.message) messages.push(data.result.message);
      }

      onRegistryUpdated?.({ ...(registry || {}), profiles: latestProfiles });
      setFeedback({
        ok: allOk,
        message: messages[0] || (allOk ? '모든 Gemini 모델 연결 검증 완료!' : '일부 모델 검증에 실패했습니다.'),
      });
    } catch (err) {
      setFeedback({
        ok: false,
        message: err?.message || 'Gemini 검증 중 오류가 발생했습니다.',
      });
    } finally {
      setVerifyingAll(false);
    }
  };

  const handleCreateProfile = async (e) => {
    e.preventDefault();
    if (!newName.trim()) {
      setFeedback({ ok: false, message: '에이전트 프로필 이름을 2자 이상 입력해 주세요.' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch(`${base}/api/agents/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          model: newModel,
          persona: newPersona,
          customDirective: newDirective.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setFeedback({ ok: false, message: data.error || '프로필 추가에 실패했습니다.' });
        return;
      }
      if (Array.isArray(data.profiles)) {
        onRegistryUpdated?.({ ...(registry || {}), profiles: data.profiles });
      }
      setNewName('');
      setNewDirective('');
      setFeedback({
        ok: true,
        message: `'${data.profile.name}' 프로필을 추가했습니다.${data.profile.verified ? ' (이미 검증된 모델로 즉시 좌석 할당 가능)' : ' [동작 검증]을 눌러 활성화하세요.'}`,
      });
    } catch (err) {
      setFeedback({ ok: false, message: err?.message || '프로필 저장 중 오류가 발생했습니다.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteProfile = async (profileId) => {
    try {
      const res = await fetch(`${base}/api/agents/profiles/${encodeURIComponent(profileId)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.profiles)) {
        onRegistryUpdated?.({ ...(registry || {}), profiles: data.profiles });
      }
    } catch {
      // ignore
    }
  };

  const verifiedGeminiCount = profiles.filter((p) => p.provider === 'gemini' && p.verified).length;
  const geminiKeyReady = Boolean(registry?.geminiKeyConfigured);

  return (
    <div
      className="steam-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="AI 에이전트 연결 및 동작 검증 설정"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div ref={dialogRef} tabIndex={-1} className="steam-modal-card agent-settings-shell" data-testid="agent-settings-modal">
        <div className="modal-header-row agent-settings-header">
          <div className="agent-settings-title-group">
            <ShieldCheck size={20} color="#e2bd6d" aria-hidden="true" />
            <div>
              <h2 className="modal-title">AI 에이전트 연결 · 동작 검증</h2>
              <p className="agent-settings-sub">
                동작이 검증된 AI 도구·에이전트만 첫 화면의 플레이어 좌석에 할당할 수 있습니다.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="agent-close-btn"
            onClick={onClose}
            aria-label="AI 에이전트 설정 닫기"
          >
            <X size={18} />
          </button>
        </div>

        {/* Server-managed Gemini AI Studio Key Connection Banner */}
        <section className="agent-connection-banner" aria-label="서버 Gemini API 연결 상태">
          <div className="agent-connection-info">
            <div className="agent-connection-title-row">
              <Sparkles size={16} color="#f5d07a" aria-hidden="true" />
              <strong>Google AI Studio (Gemini API) 서버 연동</strong>
              <span className={`agent-conn-status ${geminiKeyReady ? 'is-ready' : 'is-missing'}`}>
                {geminiKeyReady ? '서버 키 감지됨' : 'Settings > Secrets 키 필요'}
              </span>
            </div>
            <p className="agent-connection-desc">
              {geminiKeyReady
                ? 'AI Studio의 Settings > Secrets(또는 서버 GEMINI_API_KEY)가 안전하게 연결되어 있습니다. 아래 [동작 검증]을 실행하면 검증된 Gemini 프로필을 바로 좌석에 배치할 수 있습니다.'
                : 'API 키는 브라우저에 입력하지 않고 AI Studio의 Settings > Secrets(또는 서버 환경변수 GEMINI_API_KEY)에서 안전하게 관리됩니다. 키 설정 후 [동작 검증]을 눌러 활성화하세요.'}
            </p>
          </div>
          <div className="agent-connection-actions">
            <button
              type="button"
              className="btn-gilded-primary agent-verify-all-btn"
              data-testid="verify-all-gemini-btn"
              disabled={verifyingAll}
              onClick={handleVerifyAllGemini}
            >
              <RefreshCw size={15} className={verifyingAll ? 'is-spinning' : ''} aria-hidden="true" />
              <span>{verifyingAll ? '검증 중...' : 'Gemini 동작 검증'}</span>
            </button>
          </div>
        </section>

        {feedback && (
          <div
            className={`agent-feedback-bar ${feedback.ok ? 'is-ok' : 'is-err'}`}
            role="status"
            data-testid="agent-verify-feedback"
          >
            {feedback.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
            <span>{feedback.message}</span>
          </div>
        )}

        <div className="agent-settings-body">
          {/* Left: Registered AI Controllers & Verification Controls */}
          <div className="agent-profiles-pane">
            <div className="agent-pane-head">
              <h3>등록된 AI 도구 · 에이전트 ({profiles.length})</h3>
              <span className="agent-pane-meta numeric">
                검증된 Gemini {verifiedGeminiCount}개
              </span>
            </div>

            <div className="agent-profiles-list" data-testid="agent-profiles-list">
              {profiles.map((p) => {
                const isVerifying = verifyingId === p.id || (verifyingAll && p.provider === 'gemini');
                const ProviderIcon = p.provider === 'gemini' ? Sparkles : p.provider === 'mcp' ? Radio : Cpu;
                return (
                  <div
                    key={p.id}
                    className={`agent-profile-row ${p.verified ? 'is-verified' : 'is-unverified'}`}
                    data-agent-profile={p.id}
                    data-agent-verified={p.verified ? 'true' : 'false'}
                  >
                    <div className="agent-profile-main">
                      <div className="agent-profile-top">
                        <ProviderIcon size={14} color="#e2bd6d" aria-hidden="true" />
                        <span className="agent-profile-name">{p.name}</span>
                        <span className="agent-profile-meta">
                          {p.model}
                          {p.provider === 'gemini' ? ` · ${PERSONA_LABELS[p.persona] || p.persona}` : ''}
                        </span>
                      </div>
                      <div className="agent-profile-status-line">
                        {p.verified ? (
                          <span className="agent-status-ok numeric">
                            <CheckCircle2 size={13} aria-hidden="true" />
                            동작 검증됨{p.latencyMs ? ` · ${p.latencyMs}ms` : ''} · 좌석 할당 가능
                          </span>
                        ) : (
                          <span className="agent-status-wait">
                            <AlertTriangle size={13} aria-hidden="true" />
                            {p.lastError || '미검증 — 검증 완료 후 좌석 할당 가능'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="agent-profile-actions">
                      <button
                        type="button"
                        className="agent-row-verify-btn"
                        data-testid={`verify-profile-${p.id}`}
                        disabled={isVerifying}
                        onClick={() => handleVerifyProfile(p)}
                      >
                        <RefreshCw size={12} className={isVerifying ? 'is-spinning' : ''} aria-hidden="true" />
                        <span>{isVerifying ? '확인 중' : p.verified ? '재검증' : '동작 검증'}</span>
                      </button>

                      {!p.builtIn && (
                        <button
                          type="button"
                          className="mcp-seat-remove-btn"
                          onClick={() => handleDeleteProfile(p.id)}
                          aria-label={`${p.name} 프로필 삭제`}
                          title="사용자 프로필 삭제"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Add Custom Gemini Agent Persona */}
          <form className="agent-create-pane" onSubmit={handleCreateProfile}>
            <div className="agent-pane-head">
              <h3>
                <Bot size={15} aria-hidden="true" /> 새 Gemini 에이전트 추가
              </h3>
            </div>
            <p className="agent-create-hint">
              서버에 연결된 하나의 Gemini 키로 서로 다른 모델·전략 성향을 가진 여러 AI 상인을 등록하고 대국에 배치할 수 있습니다.
            </p>

            <label className="agent-field-label">
              <span>상인 프로필 이름</span>
              <input
                type="text"
                className="setup-name-input agent-field-input"
                data-testid="new-agent-name-input"
                maxLength={24}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="예: 베네치아 대부호 AI"
              />
            </label>

            <label className="agent-field-label">
              <span>Gemini 모델</span>
              <select
                className="agent-field-select"
                data-testid="new-agent-model-select"
                value={newModel}
                onChange={(e) => setNewModel(e.target.value)}
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="agent-field-label">
              <span>전략 성향</span>
              <select
                className="agent-field-select"
                data-testid="new-agent-persona-select"
                value={newPersona}
                onChange={(e) => setNewPersona(e.target.value)}
              >
                {personas.map((ps) => (
                  <option key={ps.id} value={ps.id}>
                    {ps.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="agent-field-label">
              <span>추가 전술 지침 (선택)</span>
              <input
                type="text"
                className="setup-name-input agent-field-input"
                data-testid="new-agent-directive-input"
                maxLength={140}
                value={newDirective}
                onChange={(e) => setNewDirective(e.target.value)}
                placeholder="예: 2단계 사파이어 카드를 최우선으로 확보"
              />
            </label>

            <button
              type="submit"
              className="btn-gilded-secondary agent-add-submit"
              data-testid="add-gemini-profile-btn"
              disabled={submitting}
            >
              <Plus size={15} aria-hidden="true" />
              <span>{submitting ? '등록 중...' : 'Gemini 에이전트 프로필 추가'}</span>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
