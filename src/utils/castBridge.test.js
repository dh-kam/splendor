import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAST_NAMESPACE,
  sanitizeRoomCodeInput,
  normalizeClientRoomCode,
  resolveServerOrigin,
  resolvePublicShareOrigin,
  buildPartyJoinUrl,
  buildCastReceiverUrl,
  parseCastMessage,
  getAndroidBridge,
} from './castBridge.js';

test('sanitizeRoomCodeInput preserves partial 1..3-char typing while stripping invalid characters', () => {
  assert.equal(sanitizeRoomCodeInput('k'), 'K');
  assert.equal(sanitizeRoomCodeInput('a8-'), 'A8');
  assert.equal(sanitizeRoomCodeInput('ab7k9m'), 'AB7K9M');
  assert.equal(sanitizeRoomCodeInput('abcdefghijklmno'), 'ABCDEFGHIJ');
  assert.equal(sanitizeRoomCodeInput(null), '');
});

test('normalizeClientRoomCode cleans uppercase room codes and rejects invalid inputs', () => {
  assert.equal(normalizeClientRoomCode(' ab-7k9m '), 'AB7K9M');
  assert.equal(normalizeClientRoomCode('xy99'), 'XY99');
  assert.equal(normalizeClientRoomCode('123'), '');
  assert.equal(normalizeClientRoomCode(''), '');
  assert.equal(normalizeClientRoomCode(null), '');
});

test('resolveServerOrigin follows query -> Android bridge -> env -> window origin priority', () => {
  assert.equal(
    resolveServerOrigin({
      search: '?server=https://k8s.splendor.example.com/',
      bridgeServerUrl: 'https://bridge.example.com',
      envServerUrl: 'https://env.example.com',
      windowOrigin: 'http://localhost:3000',
    }),
    'https://k8s.splendor.example.com'
  );

  assert.equal(
    resolveServerOrigin({
      search: '',
      bridgeServerUrl: 'https://android-k8s.example.com/',
      envServerUrl: 'https://env.example.com',
      windowOrigin: 'http://localhost:3000',
    }),
    'https://android-k8s.example.com'
  );

  assert.equal(
    resolveServerOrigin({
      search: '',
      bridgeServerUrl: '',
      envServerUrl: 'https://env-k8s.example.com/',
      windowOrigin: 'http://localhost:3000',
    }),
    'https://env-k8s.example.com'
  );

  assert.equal(
    resolveServerOrigin({
      search: '?server=javascript:alert(1)',
      bridgeServerUrl: '',
      envServerUrl: '',
      windowOrigin: 'https://play.splendor.dev',
    }),
    'https://play.splendor.dev'
  );
});

test('buildPartyJoinUrl and buildCastReceiverUrl generate clean HTTPS party and Chromecast links', () => {
  const origin = resolvePublicShareOrigin({
    serverPublicBaseUrl: 'https://splendor.mycluster.io/',
    windowOrigin: 'http://localhost:3000',
  });
  assert.equal(origin, 'https://splendor.mycluster.io');
  assert.equal(
    buildPartyJoinUrl(origin, 'a7k3m9'),
    'https://splendor.mycluster.io/?view=player&room=A7K3M9'
  );
  assert.equal(
    buildCastReceiverUrl(origin, 'a7k3m9'),
    'https://splendor.mycluster.io/?view=tv&room=A7K3M9&cast=1'
  );
});

test('parseCastMessage validates ATTACH_ROOM messages on the Chromecast custom namespace', () => {
  assert.equal(CAST_NAMESPACE, 'urn:x-cast:com.splendor.guild');
  assert.deepEqual(parseCastMessage('{"type":"ATTACH_ROOM","roomCode":"k9m4p2"}'), {
    type: 'ATTACH_ROOM',
    roomCode: 'K9M4P2',
  });
  assert.equal(parseCastMessage('{"type":"ATTACH_ROOM","roomCode":"x"}'), null);
  assert.equal(parseCastMessage('not-json'), null);
  assert.equal(parseCastMessage({ type: 'UNKNOWN' }), null);
});

test('resolveServerOrigin & resolvePublicShareOrigin block untrusted cross-origin overrides in production', () => {
  // On non-loopback production origin, arbitrary ?server= MUST be ignored
  assert.equal(
    resolveServerOrigin({
      search: '?server=https://attacker.evil.example',
      bridgeServerUrl: '',
      envServerUrl: '',
      windowOrigin: 'https://splendor.prod.example',
    }),
    'https://splendor.prod.example'
  );

  // Explicitly allowlisted ?server= IS permitted
  assert.equal(
    resolveServerOrigin({
      search: '?server=https://api.splendor.prod.example/',
      windowOrigin: 'https://splendor.prod.example',
      allowedServerOrigins: 'https://api.splendor.prod.example',
    }),
    'https://api.splendor.prod.example'
  );

  // Untrusted serverPublicBaseUrl cannot hijack QR invite links on production domain
  assert.equal(
    resolvePublicShareOrigin({
      serverPublicBaseUrl: 'https://phishing.evil.example',
      serverOrigin: 'https://splendor.prod.example',
      windowOrigin: 'https://splendor.prod.example',
    }),
    'https://splendor.prod.example'
  );
});

test('getAndroidBridge().notifyRoomChanged invokes documented notifyRoomChanged and falls back to legacy onRoomChanged', () => {
  const prevWindow = globalThis.window;
  try {
    const calls = [];
    globalThis.window = {
      SplendorAndroid: {
        notifyRoomChanged: (code, url) => calls.push(['notifyRoomChanged', code, url]),
        onRoomChanged: (code, url) => calls.push(['onRoomChanged', code, url]),
      },
    };
    assert.equal(getAndroidBridge().notifyRoomChanged('k8m4qx', 'https://ex.com/?view=tv&room=K8M4QX&cast=1'), true);
    assert.deepEqual(calls, [['notifyRoomChanged', 'K8M4QX', 'https://ex.com/?view=tv&room=K8M4QX&cast=1']]);

    // Legacy Android build with only onRoomChanged
    const legacyCalls = [];
    globalThis.window = {
      SplendorAndroid: {
        onRoomChanged: (code, url) => legacyCalls.push(['onRoomChanged', code, url]),
      },
    };
    assert.equal(getAndroidBridge().notifyRoomChanged('k8m4qx', 'https://ex.com/?view=tv&room=K8M4QX&cast=1'), true);
    assert.deepEqual(legacyCalls, [['onRoomChanged', 'K8M4QX', 'https://ex.com/?view=tv&room=K8M4QX&cast=1']]);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('subpath basePath, GitHub Pages ?server= override, and castRoom disconnected guard work cleanly', () => {
  // 1. Subpath URL generation for GitHub Pages / Ingress subpath deployments
  assert.equal(
    buildPartyJoinUrl('https://user.github.io', 'ab12cd', '/splendor/'),
    'https://user.github.io/splendor/?view=player&room=AB12CD'
  );
  assert.equal(
    buildCastReceiverUrl('https://user.github.io/splendor/', 'ab12cd'),
    'https://user.github.io/splendor/?view=tv&room=AB12CD&cast=1'
  );

  // 2. GitHub Pages static host accepts HTTPS ?server= override without leaving transport broken
  assert.equal(
    resolveServerOrigin({
      search: '?server=https://api.my-splendor.example/',
      windowOrigin: 'https://dh-kam.github.io',
    }),
    'https://api.my-splendor.example'
  );
  // HTTP non-loopback ?server= still blocked on static host
  assert.equal(
    resolveServerOrigin({
      search: '?server=http://insecure.evil.example',
      windowOrigin: 'https://dh-kam.github.io',
    }),
    'https://dh-kam.github.io'
  );

  // 3. Android bridge castRoom() returns false when disconnected so UI opens Cast picker instead of faking success
  const prevWindow = globalThis.window;
  try {
    let castCalled = false;
    globalThis.window = {
      SplendorAndroid: {
        isCastConnected: () => false,
        castRoom: () => {
          castCalled = true;
        },
        openCastPicker: () => true,
      },
    };
    const bridge = getAndroidBridge();
    assert.equal(bridge.isCastConnected(), false);
    assert.equal(bridge.castRoom('AB12CD', 'https://ex.com/?view=tv&room=AB12CD&cast=1'), false);
    assert.equal(castCalled, false);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
