// Pure URL/origin resolution & Android/Chromecast Web Receiver bridge helpers (unit-testable)

export const CAST_NAMESPACE = 'urn:x-cast:com.splendor.guild';
export const CAST_CAF_SDK_URL =
  'https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js';
export const MAX_PARTY_PLAYERS = 4;

/**
 * Sanitizes live room-code text input while typing (uppercases, strips invalid chars, caps length)
 * without wiping partial 1..3-character inputs.
 */
export function sanitizeRoomCodeInput(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

/**
 * Normalizes a complete room code from URL query params, submitted input, or Cast messages.
 */
export function normalizeClientRoomCode(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 4 || cleaned.length > 10) return '';
  return cleaned;
}

/**
 * Strips trailing slashes and validates http/https origin strings.
 */
export function sanitizeHttpOrigin(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+$/i.test(trimmed)) return '';
  return trimmed;
}

function isLoopbackOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

function isStaticHostingOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.hostname.toLowerCase().endsWith('.github.io');
  } catch {
    return false;
  }
}

function isHttpsOrLoopback(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol === 'https:') return true;
    return isLoopbackOrigin(origin);
  } catch {
    return false;
  }
}

export function normalizeBasePath(rawBase) {
  if (typeof rawBase !== 'string') return '/';
  const trimmed = rawBase.trim();
  if (!trimmed || trimmed === '/') return '/';
  const clean = trimmed.replace(/^\/+|\/+$/g, '');
  if (!clean || /[^a-zA-Z0-9._/-]/.test(clean)) return '/';
  return `/${clean}/`;
}

function getDefaultBasePath() {
  if (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) {
    return normalizeBasePath(import.meta.env.BASE_URL);
  }
  return '/';
}

/**
 * Normalizes a public URL that may optionally include a subpath (e.g. https://user.github.io/splendor).
 * Returns { origin, basePath } with validated scheme/host and safe basePath.
 */
export function parseBaseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { origin: '', basePath: '' };
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { origin: '', basePath: '' };
    return {
      origin: u.origin,
      basePath: u.pathname && u.pathname !== '/' ? normalizeBasePath(u.pathname) : '/',
    };
  } catch {
    return { origin: '', basePath: '' };
  }
}

function parseAllowedOrigins(rawList) {
  if (Array.isArray(rawList)) {
    return rawList.map(sanitizeHttpOrigin).filter(Boolean);
  }
  if (typeof rawList === 'string' && rawList.trim()) {
    return rawList
      .split(',')
      .map(sanitizeHttpOrigin)
      .filter(Boolean);
  }
  return [];
}

/**
 * Resolves the authoritative HTTPS/WSS game server origin for Web, Android WebView, and Chromecast.
 * Priority: ?server= query param (allowlisted or loopback dev only) -> Android native bridge -> VITE_SERVER_URL -> window.location.origin
 */
export function resolveServerOrigin({
  search = typeof window !== 'undefined' ? window.location.search : '',
  envServerUrl = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SERVER_URL || '' : '',
  bridgeServerUrl = typeof window !== 'undefined' ? window.SplendorAndroid?.getServerUrl?.() || '' : '',
  windowOrigin = typeof window !== 'undefined' ? window.location.origin : '',
  allowedServerOrigins = typeof import.meta !== 'undefined'
    ? import.meta.env?.VITE_ALLOWED_SERVER_ORIGINS || ''
    : '',
  staticEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_STATIC_MODE || '' : '',
} = {}) {
  const fromBridge = sanitizeHttpOrigin(bridgeServerUrl);
  const fromEnv = sanitizeHttpOrigin(envServerUrl);
  const fromWindow = sanitizeHttpOrigin(windowOrigin);
  const explicitAllowlist = parseAllowedOrigins(allowedServerOrigins);
  const allowSet = new Set([
    ...explicitAllowlist,
    ...(fromBridge ? [fromBridge] : []),
    ...(fromEnv ? [fromEnv] : []),
    ...(fromWindow ? [fromWindow] : []),
  ]);
  const isStaticHost =
    String(staticEnv) === '1' ||
    String(staticEnv).toLowerCase() === 'true' ||
    isStaticHostingOrigin(fromWindow);

  try {
    const params = new URLSearchParams(search || '');
    const fromQuery = sanitizeHttpOrigin(params.get('server') || '');
    // Prevent open redirection / phishing via ?server= on production server domains unless allowlisted.
    // On static-only hosts (e.g. GitHub Pages) with no explicit allowlist, permit HTTPS or loopback ?server= overrides.
    if (fromQuery) {
      if (isLoopbackOrigin(fromWindow) || !fromWindow || allowSet.has(fromQuery)) {
        return fromQuery;
      }
      if (isStaticHost && explicitAllowlist.length === 0 && isHttpsOrLoopback(fromQuery)) {
        return fromQuery;
      }
    }
  } catch {
    // Ignore malformed query strings
  }

  if (fromBridge) return fromBridge;
  if (fromEnv) return fromEnv;
  if (fromWindow) return fromWindow;

  return '';
}

/**
 * Resolves the public HTTPS base URL embedded inside QR codes (so guests on mobile scan the real k8s domain).
 * On non-loopback origins, rejects untrusted cross-origin publicBaseUrl overrides unless allowlisted.
 */
export function resolvePublicShareOrigin({
  serverPublicBaseUrl = '',
  serverOrigin = '',
  windowOrigin = typeof window !== 'undefined' ? window.location.origin : '',
  allowedShareOrigins = typeof import.meta !== 'undefined'
    ? import.meta.env?.VITE_ALLOWED_SERVER_ORIGINS || ''
    : '',
} = {}) {
  const parsedPublic = parseBaseUrl(serverPublicBaseUrl);
  const cleanPublic = parsedPublic.origin;
  const cleanServer = sanitizeHttpOrigin(serverOrigin);
  const cleanWindow = sanitizeHttpOrigin(windowOrigin);
  const allowSet = new Set([
    ...parseAllowedOrigins(allowedShareOrigins),
    ...(cleanServer ? [cleanServer] : []),
    ...(cleanWindow ? [cleanWindow] : []),
  ]);

  if (cleanPublic && (isLoopbackOrigin(cleanWindow) || !cleanWindow || allowSet.has(cleanPublic))) {
    return parsedPublic.basePath && parsedPublic.basePath !== '/'
      ? `${cleanPublic}${parsedPublic.basePath.replace(/\/+$/, '')}`
      : cleanPublic;
  }
  return cleanServer || cleanWindow || '';
}

/**
 * Builds the guest phone QR join URL (`/?view=player&room=CODE`), preserving any subpath deployment base.
 */
export function buildPartyJoinUrl(baseOrigin, roomCode, basePath = null) {
  const parsed = parseBaseUrl(baseOrigin);
  const origin = parsed.origin || sanitizeHttpOrigin(baseOrigin);
  const effectivePath =
    basePath !== null
      ? normalizeBasePath(basePath)
      : parsed.basePath && parsed.basePath !== '/'
        ? parsed.basePath
        : getDefaultBasePath();
  const code = normalizeClientRoomCode(roomCode);
  const query = code ? `?view=player&room=${code}` : '?view=player';
  if (!origin) return `${effectivePath}${query}`;
  return `${origin}${effectivePath}${query}`;
}

/**
 * Builds the Chromecast / TV full-screen board URL (`/?view=tv&room=CODE&cast=1`), preserving subpath base.
 */
export function buildCastReceiverUrl(baseOrigin, roomCode, basePath = null) {
  const parsed = parseBaseUrl(baseOrigin);
  const origin = parsed.origin || sanitizeHttpOrigin(baseOrigin);
  const effectivePath =
    basePath !== null
      ? normalizeBasePath(basePath)
      : parsed.basePath && parsed.basePath !== '/'
        ? parsed.basePath
        : getDefaultBasePath();
  const code = normalizeClientRoomCode(roomCode);
  const query = code ? `?view=tv&room=${code}&cast=1` : '?view=tv&cast=1';
  if (!origin) return `${effectivePath}${query}`;
  return `${origin}${effectivePath}${query}`;
}

/**
 * Parses an incoming Chromecast custom-channel message payload safely.
 */
export function parseCastMessage(rawData) {
  if (!rawData) return null;
  let parsed = rawData;
  if (typeof rawData === 'string') {
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;

  if (parsed.type === 'ATTACH_ROOM') {
    const roomCode = normalizeClientRoomCode(parsed.roomCode || '');
    if (!roomCode) return null;
    return { type: 'ATTACH_ROOM', roomCode };
  }
  return null;
}

/**
 * Reads the optional Android Kotlin WebView JavascriptInterface (`window.SplendorAndroid`).
 * Returns a safe wrapper in both browser and Android WebView environments.
 */
export function getAndroidBridge() {
  const native = typeof window !== 'undefined' ? window.SplendorAndroid : null;
  const available = Boolean(native && typeof native === 'object');

  return {
    available,
    getServerUrl: () => {
      try {
        return available && typeof native.getServerUrl === 'function'
          ? sanitizeHttpOrigin(native.getServerUrl())
          : '';
      } catch {
        return '';
      }
    },
    isCastConnected: () => {
      try {
        return Boolean(available && typeof native.isCastConnected === 'function' && native.isCastConnected());
      } catch {
        return false;
      }
    },
    openCastPicker: () => {
      try {
        if (available && typeof native.openCastPicker === 'function') {
          native.openCastPicker();
          return true;
        }
      } catch {
        // Ignore bridge call error
      }
      return false;
    },
    castRoom: (roomCode, tvUrl) => {
      const code = normalizeClientRoomCode(roomCode);
      if (!code) return false;
      try {
        if (available && typeof native.isCastConnected === 'function' && !native.isCastConnected()) {
          return false;
        }
        if (available && typeof native.castRoom === 'function') {
          const result = native.castRoom(code, tvUrl || '');
          return result !== false;
        }
      } catch {
        // Ignore bridge call error
      }
      return false;
    },
    notifyRoomChanged: (roomCode, tvUrl) => {
      const code = roomCode ? normalizeClientRoomCode(roomCode) : '';
      try {
        if (available && typeof native.notifyRoomChanged === 'function') {
          native.notifyRoomChanged(code, tvUrl || '');
          return true;
        }
        if (available && typeof native.onRoomChanged === 'function') {
          native.onRoomChanged(code, tvUrl || '');
          return true;
        }
      } catch {
        // Ignore bridge call error
      }
      return false;
    },
  };
}

let cafSdkLoadPromise = null;

function ensureCastCafSdkLoaded() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  if (window.cast?.framework?.CastReceiverContext) {
    return Promise.resolve(true);
  }
  if (cafSdkLoadPromise) return cafSdkLoadPromise;
  cafSdkLoadPromise = new Promise((resolve) => {
    const existing = document.querySelector(`script[src="${CAST_CAF_SDK_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.cast?.framework?.CastReceiverContext)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = CAST_CAF_SDK_URL;
    script.async = true;
    script.onload = () => resolve(Boolean(window.cast?.framework?.CastReceiverContext));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
  return cafSdkLoadPromise;
}

/**
 * Registers Google Cast Web Receiver (CAF) custom namespace listener + window hook
 * so a Chromecast TV Receiver can attach to a room dynamically when cast from Android.
 * Dynamically loads the official Google Cast CAF Receiver SDK when running in `?cast=1` mode.
 */
export function initCastReceiverListener(onAttachRoom, { loadSdk = false } = {}) {
  if (typeof window === 'undefined' || typeof onAttachRoom !== 'function') {
    return () => {};
  }

  let disposed = false;
  const handlePayload = (payload) => {
    if (disposed) return;
    const msg = parseCastMessage(payload);
    if (msg && msg.type === 'ATTACH_ROOM') {
      onAttachRoom(msg.roomCode);
    }
  };

  window.__SPLENDOR_ATTACH_CAST_ROOM__ = (roomCode) => {
    if (disposed) return;
    const clean = normalizeClientRoomCode(roomCode);
    if (clean) onAttachRoom(clean);
  };

  let castContext = null;
  const castListener = (event) => {
    handlePayload(event?.data);
  };

  const attachCafContext = () => {
    if (disposed || castContext) return false;
    try {
      const caf = window.cast?.framework;
      if (caf?.CastReceiverContext) {
        castContext = caf.CastReceiverContext.getInstance();
        castContext.addCustomMessageListener(CAST_NAMESPACE, castListener);
        if (typeof castContext.start === 'function' && !window.__SPLENDOR_CAST_STARTED__) {
          window.__SPLENDOR_CAST_STARTED__ = true;
          castContext.start({ disableIdleTimeout: true });
        }
        return true;
      }
    } catch {
      // Non-Chromecast browser environment; ignore safely
    }
    return false;
  };

  if (!attachCafContext() && loadSdk) {
    ensureCastCafSdkLoaded().then((loaded) => {
      if (loaded && !disposed) {
        attachCafContext();
      }
    });
  }

  return () => {
    disposed = true;
    delete window.__SPLENDOR_ATTACH_CAST_ROOM__;
    try {
      if (castContext && typeof castContext.removeCustomMessageListener === 'function') {
        castContext.removeCustomMessageListener(CAST_NAMESPACE, castListener);
      }
    } catch {
      // Ignore cleanup error
    }
  };
}
