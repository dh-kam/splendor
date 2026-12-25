import { safeStorageGet, safeStorageSet } from './safeStorage';
import { normalizeClientRoomCode } from './castBridge';

export function escapeAttrValue(value) {
  const str = String(value ?? '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(str);
  }
  return str.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

export function getCenterRect(selector) {
  try {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: r };
  } catch {
    return null;
  }
}

export function getStoredSessionToken(scopeKey) {
  if (!scopeKey) return null;
  const key = `splendor_sess_tok_${scopeKey}`;
  return safeStorageGet('local', key) || safeStorageGet('session', key);
}

export function saveStoredSessionToken(scopeKey, token) {
  if (!scopeKey || !token) return;
  const key = `splendor_sess_tok_${scopeKey}`;
  safeStorageSet('local', key, token);
  safeStorageSet('session', key, token);
}

export function getStoredHostToken(roomCode) {
  const norm = normalizeClientRoomCode(roomCode);
  if (!norm) return null;
  const key = `splendor_host_tok_${norm}`;
  return safeStorageGet('local', key) || safeStorageGet('session', key);
}

export function saveStoredHostToken(roomCode, hostToken) {
  const norm = normalizeClientRoomCode(roomCode);
  if (!norm || !hostToken) return;
  const key = `splendor_host_tok_${norm}`;
  safeStorageSet('local', key, hostToken);
  safeStorageSet('session', key, hostToken);
}

export function getInitialRoute() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  const autostart = params.get('autostart') === '1';
  const victoryDemo = params.get('victoryDemo') === '1';
  const roomCode = normalizeClientRoomCode(params.get('room') || '');
  const isCastReceiver = params.get('cast') === '1';
  if (victoryDemo) {
    return { viewMode: 'sandbox', autostart: false, victoryDemo: true, roomCode: '', isCastReceiver: false };
  }
  if (view === 'tv' || isCastReceiver) {
    return { viewMode: 'tv', autostart: false, victoryDemo: false, roomCode, isCastReceiver };
  }
  if (view === 'player') {
    return { viewMode: 'player', autostart: false, victoryDemo: false, roomCode, isCastReceiver: false };
  }
  if (view === 'sandbox' || autostart) {
    return { viewMode: 'sandbox', autostart, victoryDemo: false, roomCode: '', isCastReceiver: false };
  }
  return { viewMode: 'selector', autostart: false, victoryDemo: false, roomCode, isCastReceiver: false };
}

export function randomClientToken(byteLen = 8) {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(byteLen);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function getOrCreatePlayerId() {
  let id = safeStorageGet('local', 'splendor_player_id');
  if (!id) {
    id = `p_${randomClientToken(6)}`;
    safeStorageSet('local', 'splendor_player_id', id);
  }
  return id;
}

export function getOrCreateSandboxRoomId() {
  let id = safeStorageGet('session', 'splendor_sandbox_room_id');
  if (!id) {
    id = `sb_${randomClientToken(6)}_${Date.now().toString(36)}`;
    safeStorageSet('session', 'splendor_sandbox_room_id', id);
  }
  return id;
}
