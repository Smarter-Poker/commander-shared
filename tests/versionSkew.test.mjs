import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VERSION_HEADER,
  COMMANDER_HEALTH_PATH,
  COMMANDER_SERVICE_NAME,
  RELOAD_COOLDOWN_MS,
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  isVersionSkewed,
  canAttemptSkewReload,
  triggerSafeReload,
  extractResponseVersion,
  extractVerifiedHealthVersion,
} from '../src/lib/commander/versionSkew.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

test('constants have expected canonical values', () => {
  assert.equal(VERSION_HEADER, 'x-commander-version');
  assert.equal(COMMANDER_HEALTH_PATH, '/api/commander/health');
  assert.equal(COMMANDER_SERVICE_NAME, 'smarter-poker-commander');
  assert.equal(RELOAD_COOLDOWN_MS, 60_000);
  assert.equal(RELOAD_STORAGE_KEY, 'commander_skew_reload_at');
});

test('isChunkLoadError detects webpack, Next.js, ESM dynamic import, and CSS chunk errors', () => {
  const namedErr = new Error('Something went wrong');
  namedErr.name = 'ChunkLoadError';
  assert.equal(isChunkLoadError(namedErr), true);

  assert.equal(
    isChunkLoadError(new Error('Loading chunk 428 failed. (missing: /_next/static/chunks/428.js)')),
    true,
  );
  assert.equal(
    isChunkLoadError(new Error('Loading CSS chunk 912 failed.')),
    true,
  );
  assert.equal(
    isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://commander.smarter.poker/_next/static/chunks/foo.js')),
    true,
  );
  assert.equal(
    isChunkLoadError(new TypeError('Importing a module script failed.')),
    true,
  );
  assert.equal(
    isChunkLoadError(new TypeError('error loading dynamically imported module: /_next/static/chunks/bar.js')),
    true,
  );
  assert.equal(
    isChunkLoadError(new Error('Unable to preload CSS for /_next/static/css/abc.css')),
    true,
  );
  assert.equal(
    isChunkLoadError({ reason: new Error('Loading chunk 77 failed') }),
    true,
  );
  assert.equal(
    isChunkLoadError(new Error('Outer error', { cause: new Error('ChunkLoadError: timeout') })),
    true,
  );
  assert.equal(isChunkLoadError('ChunkLoadError: Loading chunk 12 failed'), true);
});

test('isChunkLoadError ignores unrelated runtime and network errors', () => {
  assert.equal(isChunkLoadError(null), false);
  assert.equal(isChunkLoadError(undefined), false);
  assert.equal(isChunkLoadError(''), false);
  assert.equal(isChunkLoadError(42), false);
  assert.equal(isChunkLoadError(new Error('Network error')), false);
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch')), false);
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')")), false);
  assert.equal(isChunkLoadError({ name: 'AbortError', message: 'The operation was aborted.' }), false);
});

test('isVersionSkewed detects real deployment skew and ignores empty/dev/identical versions', () => {
  assert.equal(isVersionSkewed('abc1234', 'def5678'), true);
  assert.equal(isVersionSkewed('  abc1234  ', 'def5678'), true);
  assert.equal(isVersionSkewed('abc1234', 'abc1234'), false);
  assert.equal(isVersionSkewed(' abc1234 ', 'abc1234'), false);

  // dev and local builds never skew
  assert.equal(isVersionSkewed('dev', 'abc1234'), false);
  assert.equal(isVersionSkewed('abc1234', 'dev'), false);
  assert.equal(isVersionSkewed('DEV', 'abc1234'), false);
  assert.equal(isVersionSkewed('dev', 'dev'), false);
  assert.equal(isVersionSkewed('local', 'abc1234'), false);
  assert.equal(isVersionSkewed('abc1234', 'local'), false);
  assert.equal(isVersionSkewed('LOCAL', 'abc1234'), false);

  // missing or non-string values never skew
  assert.equal(isVersionSkewed('', 'abc1234'), false);
  assert.equal(isVersionSkewed('abc1234', ''), false);
  assert.equal(isVersionSkewed('   ', 'abc1234'), false);
  assert.equal(isVersionSkewed(null, 'abc1234'), false);
  assert.equal(isVersionSkewed('abc1234', undefined), false);
  assert.equal(isVersionSkewed(123, 456), false);
});

test('canAttemptSkewReload enforces cooldown window and fails closed on missing/broken storage', () => {
  const storage = createMemoryStorage();
  const t0 = 1_700_000_000_000;

  assert.equal(canAttemptSkewReload(storage, t0), true);

  storage.setItem(RELOAD_STORAGE_KEY, String(t0));
  assert.equal(canAttemptSkewReload(storage, t0), false);
  assert.equal(canAttemptSkewReload(storage, t0 + 30_000), false);
  assert.equal(canAttemptSkewReload(storage, t0 + 59_999), false);
  assert.equal(canAttemptSkewReload(storage, t0 + 60_000), true);

  // Custom cooldown
  assert.equal(canAttemptSkewReload(storage, t0 + 4_999, 5_000), false);
  assert.equal(canAttemptSkewReload(storage, t0 + 5_000, 5_000), true);

  // Corrupt timestamp does not wedge recovery
  storage.setItem(RELOAD_STORAGE_KEY, 'not-a-timestamp');
  assert.equal(canAttemptSkewReload(storage, t0), true);

  // Missing or throwing storage fails closed to prevent reload loops
  assert.equal(canAttemptSkewReload(null, t0), false);
  assert.equal(canAttemptSkewReload(undefined, t0), false);
  assert.equal(
    canAttemptSkewReload({ getItem() { throw new Error('SecurityError'); } }, t0),
    false,
  );
});

test('triggerSafeReload records timestamp before invoking reloadFn and blocks repeat calls within cooldown', () => {
  const storage = createMemoryStorage();
  const t0 = 1_700_000_100_000;
  let calls = 0;
  let storedDuringReload = null;

  const first = triggerSafeReload(
    storage,
    () => {
      calls += 1;
      storedDuringReload = storage.getItem(RELOAD_STORAGE_KEY);
    },
    t0,
  );
  assert.deepEqual(first, { reloaded: true, reason: 'reloaded' });
  assert.equal(calls, 1);
  assert.equal(storedDuringReload, String(t0));

  // Immediate retry blocked by cooldown
  const second = triggerSafeReload(storage, () => { calls += 1; }, t0 + 15_000);
  assert.deepEqual(second, { reloaded: false, reason: 'cooldown_active' });
  assert.equal(calls, 1);

  // After cooldown elapses, reload allowed again and timestamp updated
  const third = triggerSafeReload(storage, () => { calls += 1; }, t0 + RELOAD_COOLDOWN_MS);
  assert.deepEqual(third, { reloaded: true, reason: 'reloaded' });
  assert.equal(calls, 2);
  assert.equal(storage.getItem(RELOAD_STORAGE_KEY), String(t0 + RELOAD_COOLDOWN_MS));
});

test('triggerSafeReload handles invalid reloadFn and broken storage gracefully', () => {
  const storage = createMemoryStorage();
  const t0 = 1_700_000_200_000;

  assert.deepEqual(triggerSafeReload(storage, null, t0), {
    reloaded: false,
    reason: 'no_reload_fn',
  });
  assert.deepEqual(triggerSafeReload(null, () => {}, t0), {
    reloaded: false,
    reason: 'storage_unavailable',
  });

  const throwRead = {
    getItem() { throw new Error('denied'); },
    setItem() {},
  };
  let called = false;
  assert.deepEqual(triggerSafeReload(throwRead, () => { called = true; }, t0), {
    reloaded: false,
    reason: 'storage_unavailable',
  });
  assert.equal(called, false);

  const throwWrite = {
    getItem() { return null; },
    setItem() { throw new Error('QuotaExceededError'); },
  };
  assert.deepEqual(triggerSafeReload(throwWrite, () => { called = true; }, t0), {
    reloaded: false,
    reason: 'storage_write_failed',
  });
  assert.equal(called, false);
});

test('extractResponseVersion reads and trims x-commander-version safely', () => {
  const headers = new Headers({ 'X-Commander-Version': '  2026.12.02-abc123  ' });
  assert.equal(extractResponseVersion({ headers }), '2026.12.02-abc123');

  assert.equal(extractResponseVersion({ headers: new Headers() }), null);
  assert.equal(extractResponseVersion({ headers: new Headers({ 'x-commander-version': '   ' }) }), null);
  assert.equal(extractResponseVersion(null), null);
  assert.equal(extractResponseVersion(undefined), null);
  assert.equal(extractResponseVersion({}), null);
  assert.equal(
    extractResponseVersion({ headers: { get() { throw new Error('boom'); } } }),
    null,
  );
});

test('extractVerifiedHealthVersion requires matching service identity before returning a version', () => {
  const cmdHeaders = new Headers({ 'x-commander-version': '7ec06416' });
  const cmdBody = { status: 'ok', service: 'smarter-poker-commander', version: '7ec06416' };

  assert.equal(extractVerifiedHealthVersion({ headers: cmdHeaders }, cmdBody), '7ec06416');
  assert.equal(
    extractVerifiedHealthVersion({ headers: new Headers() }, { service: 'smarter-poker-commander', version: '  66b24029  ' }),
    '66b24029',
  );

  // World Hub /api/health payload (no service field, 40-char hub SHA) MUST be rejected
  // so proxied smarter.poker/commander/* sessions can never reload-loop against World Hub.
  const hubBody = { status: 'ok', version: '1475d113d44a035a497a500fba9890ed51b7fe9a' };
  assert.equal(extractVerifiedHealthVersion({ headers: new Headers() }, hubBody), null);
  assert.equal(extractVerifiedHealthVersion({ headers: cmdHeaders }, hubBody), null);
  assert.equal(
    extractVerifiedHealthVersion({ headers: cmdHeaders }, { service: 'world-hub', version: '1475d113' }),
    null,
  );
  assert.equal(extractVerifiedHealthVersion({ headers: cmdHeaders }, null), null);
  assert.equal(extractVerifiedHealthVersion({ headers: cmdHeaders }, []), null);
  assert.equal(extractVerifiedHealthVersion({ headers: cmdHeaders }, cmdBody, ''), null);
});
