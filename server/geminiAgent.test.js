import test from 'node:test';
import assert from 'node:assert/strict';
import { SplendorGame } from './game.js';
import { computeLegalActions } from './legalActions.js';
import {
  AgentRegistry,
  buildIndexedActionMenu,
  buildSplendorAgentPrompt,
  executeAgentActionItem,
  verifyGeminiConnection,
  decideGeminiMove,
  classifyGeminiError,
} from './geminiAgent.js';

test('AgentRegistry seeds defaults, validates custom profiles, and shares model verification status', () => {
  const registry = new AgentRegistry();
  const initial = registry.listProfiles();
  assert.ok(initial.some((p) => p.id === 'builtin-guild' && p.verified === true));
  assert.ok(initial.some((p) => p.id === 'gemini-balanced' && p.verified === false));
  assert.ok(initial.some((p) => p.id === 'mcp-external' && p.verified === true));

  // Reject too-short custom profile name
  const bad = registry.createCustomGeminiProfile({ name: 'a' });
  assert.equal(bad.ok, false);

  // Mark gemini-4-hydrogen verified -> all gemini-4-hydrogen profiles become verified
  registry.markModelVerification('gemini-4-hydrogen', { ok: true, latencyMs: 280 });
  assert.equal(registry.getProfile('gemini-balanced').verified, true);
  assert.equal(registry.getProfile('gemini-noble').verified, true);
  assert.equal(registry.getProfile('gemini-rush').verified, false); // uses gemini-3.1-flash-lite

  // New custom profile on already-verified model inherits verification status
  const created = registry.createCustomGeminiProfile({
    name: '피렌체 대부호',
    model: 'gemini-4-hydrogen',
    persona: 'disruptor',
    customDirective: '상대의 3단계 카드를 우선 견제하세요.',
  });
  assert.equal(created.ok, true);
  assert.equal(created.profile.verified, true);
  assert.equal(created.profile.persona, 'disruptor');

  // Built-in profiles cannot be deleted; custom profiles can
  assert.equal(registry.deleteProfile('gemini-balanced').ok, false);
  assert.equal(registry.deleteProfile(created.profile.id).ok, true);
});

test('verifyGeminiConnection reports missing key cleanly and succeeds with mock server client', async () => {
  const missing = await verifyGeminiConnection({ apiKey: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'GEMINI_KEY_MISSING');

  const fakeClient = {
    models: {
      generateContent: async () => ({ text: '{"ready": true}' }),
    },
  };
  const verified = await verifyGeminiConnection({
    model: 'gemini-4-hydrogen',
    client: fakeClient,
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.model, 'gemini-4-hydrogen');
  assert.ok(verified.latencyMs >= 1);
});

test('buildIndexedActionMenu, prompt builder, and decideGeminiMove execute valid Splendor turn', async () => {
  const game = new SplendorGame();
  game.addPlayer('p1', 'Gemini 전략가', {
    seatType: 'gemini-agent',
    agentMeta: { provider: 'gemini', model: 'gemini-4-hydrogen', persona: 'balanced' },
  });
  game.addPlayer('p2', '로렌초 (AI)', { seatType: 'builtin-ai' });
  assert.equal(game.start(), true);

  const legal = computeLegalActions(game, 'p1');
  const menu = buildIndexedActionMenu(legal);
  assert.ok(menu.length > 0);

  const { systemInstruction, userPrompt } = buildSplendorAgentPrompt(game, 'p1', menu, {
    persona: 'noble-hunter',
  });
  assert.match(systemInstruction, /귀족 사냥꾼/);
  assert.match(userPrompt, /legalActions/);

  const fakeClient = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          actionIndex: 0,
          rationale: '초반 엔진 구축을 위해 최적의 합법 행동을 선택했습니다.',
        }),
      }),
    },
  };

  const decision = await decideGeminiMove({
    game,
    playerId: 'p1',
    profile: { model: 'gemini-4-hydrogen', persona: 'balanced' },
    client: fakeClient,
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.actionItem.index, 0);
  assert.match(decision.rationale, /초반 엔진/);

  const execRes = executeAgentActionItem(game, 'p1', decision.actionItem);
  assert.equal(execRes.success, true);
  assert.equal(game.getCurrentPlayer().id, 'p2');
});

test('classifyGeminiError maps 403/429/404 cleanly without masking errors', () => {
  assert.equal(classifyGeminiError({ status: 403, message: 'API_KEY_INVALID' }).code, 'API_KEY_INVALID');
  assert.equal(classifyGeminiError({ status: 429, message: 'RESOURCE_EXHAUSTED' }).code, 'RESOURCE_EXHAUSTED');
  assert.equal(classifyGeminiError({ status: 404, message: 'NOT_FOUND' }).code, 'MODEL_NOT_FOUND');
});
