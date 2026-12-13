/**
 * Phase 5 upstream commander-shared hardening regression suite:
 *   1. src/lib/commander/crossTabAuthSync.js (SSR safety, monotonic/unique eventId
 *      on same-ms bursts, allowlist, same-tab echo suppression, dual-transport
 *      deduplication, localStorage fallback, private-mode safety, clean teardown)
 *   2. src/lib/commander/audit.js (p_target_name trim/cap & p_status normalization
 *      with backward compatibility)
 *   3. src/components/commander/shared/CommanderLayout.jsx (synchronous crossTabAuthSync,
 *      zero out-of-vendor imports, full sensitive prefix sweeps, hasOverrideOrCachedPins,
 *      unconditional purpose: 'override', PIN preservation on 429/5xx vs clearing on
 *      wrong PIN / insufficient role, lockout timer cleanup ref, headerExtra /
 *      headerStatusSlot & onChangeOwnPin props, strict 4-digit PIN & --sd-* tokens)
 *   4. Zero UI-visible em-dashes, en-dashes, or emojis across tournamentTemplates.js,
 *      SEOHead.js, pushNotifications.js, and crossTabAuthSync.js.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AUTH_SYNC_CHANNEL,
  AUTH_SYNC_STORAGE_KEY,
  AUTH_SYNC_TAB_ID,
  broadcastAuthSyncEvent,
  subscribeAuthSyncEvents,
} from '../src/lib/commander/crossTabAuthSync.js';
import { pinGateOutcome } from '../src/lib/commander/pinGateResponse.js';
import { canRoleAccessRoute, sensitiveRootFor } from '../src/lib/commander/roleAccess.js';
import {
  TOURNAMENT_TEMPLATES,
  TOURNAMENT_TYPES,
} from '../src/components/commander/tournaments/tournamentTemplates.js';

const readRel = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const pkgJson = JSON.parse(readRel('../package.json'));
const crossTabSrc = readRel('../src/lib/commander/crossTabAuthSync.js');
const auditSrc = readRel('../src/lib/commander/audit.js');
const layoutSrc = readRel('../src/components/commander/shared/CommanderLayout.jsx');
const templatesSrc = readRel('../src/components/commander/tournaments/tournamentTemplates.js');
const seoHeadSrc = readRel('../src/components/seo/SEOHead.js');
const pushSrc = readRel('../src/lib/commander/pushNotifications.js');

function extractBraceBlock(src, anchor) {
  const start = src.indexOf(anchor);
  assert.ok(start > -1, `anchor not found: ${anchor}`);
  const openBrace = src.indexOf('{', start);
  assert.ok(openBrace > -1, `opening brace not found after: ${anchor}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBrace; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i++; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  assert.fail(`unterminated block for anchor: ${anchor}`);
}

function createStorageMock(initial = {}) {
  const map = new Map(Object.entries(initial));
  return new Proxy(
    {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(String(k), String(v)),
      removeItem: (k) => map.delete(k),
      clear: () => map.clear(),
    },
    {
      ownKeys: () => [...map.keys()],
      getOwnPropertyDescriptor: (_, prop) => (
        map.has(prop)
          ? { enumerable: true, configurable: true, value: map.get(prop) }
          : undefined
      ),
    },
  );
}

function withMockBrowserEnv({ withBroadcastChannel = true, throwingBc = false, throwingStorage = false } = {}, fn) {
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const prevBC = globalThis.BroadcastChannel;

  const listeners = new Map();
  const channels = new Set();
  const store = new Map();

  class FakeBroadcastChannel {
    constructor(name) {
      if (throwingBc) throw new Error('SecurityError: BroadcastChannel disabled');
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      channels.add(this);
    }
    postMessage(data) {
      if (this.closed) return;
      for (const ch of channels) {
        if (ch !== this && !ch.closed && ch.name === this.name && typeof ch.onmessage === 'function') {
          ch.onmessage({ data });
        }
      }
    }
    close() {
      this.closed = true;
      channels.delete(this);
    }
  }

  const localStorageMock = {
    getItem: (k) => {
      if (throwingStorage) throw new Error('SecurityError');
      return store.has(k) ? store.get(k) : null;
    },
    setItem: (k, v) => {
      if (throwingStorage) throw new Error('QuotaExceededError');
      store.set(k, String(v));
    },
    removeItem: (k) => {
      if (throwingStorage) throw new Error('SecurityError');
      store.delete(k);
    },
  };

  const windowObj = {
    addEventListener: (event, listener) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(listener);
    },
    removeEventListener: (event, listener) => {
      listeners.get(event)?.delete(listener);
    },
    dispatchStorageEvent: (key, newValue) => {
      for (const listener of listeners.get('storage') || []) {
        listener({ key, newValue });
      }
    },
    localStorage: localStorageMock,
    BroadcastChannel: withBroadcastChannel ? FakeBroadcastChannel : undefined,
  };

  const emitRemoteBroadcast = (channelName, data) => {
    for (const ch of channels) {
      if (!ch.closed && ch.name === channelName && typeof ch.onmessage === 'function') {
        ch.onmessage({ data });
      }
    }
  };

  globalThis.window = windowObj;
  globalThis.localStorage = localStorageMock;
  globalThis.BroadcastChannel = withBroadcastChannel ? FakeBroadcastChannel : undefined;

  try {
    return fn({ windowObj, localStorageMock, store, channels, listeners, FakeBroadcastChannel, emitRemoteBroadcast });
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
    if (prevBC === undefined) delete globalThis.BroadcastChannel;
    else globalThis.BroadcastChannel = prevBC;
  }
}

test('1. crossTabAuthSync: SSR-safe, package exported, monotonic unique eventIds on same-ms bursts', () => {
  assert.equal(pkgJson.exports['./lib/*'], './src/lib/*');
  assert.equal(AUTH_SYNC_CHANNEL, 'commander_auth_sync');
  assert.equal(AUTH_SYNC_STORAGE_KEY, 'commander_auth_sync_event');
  assert.equal(typeof AUTH_SYNC_TAB_ID, 'string');
  assert.ok(AUTH_SYNC_TAB_ID.length > 0);

  // SSR-safe when window is undefined
  const prevWindow = globalThis.window;
  delete globalThis.window;
  try {
    assert.equal(broadcastAuthSyncEvent('logout'), null);
    assert.equal(broadcastAuthSyncEvent('override_ended'), null);
    const unsub = subscribeAuthSyncEvents(() => {});
    assert.equal(typeof unsub, 'function');
    assert.doesNotThrow(() => { unsub(); unsub(); });
  } finally {
    if (prevWindow !== undefined) globalThis.window = prevWindow;
  }

  // Same-millisecond burst generates strictly monotonic ts, seq, and unique eventId
  withMockBrowserEnv({ withBroadcastChannel: true }, ({ store, FakeBroadcastChannel }) => {
    const peerEvents = [];
    const peer = new FakeBroadcastChannel(AUTH_SYNC_CHANNEL);
    peer.onmessage = (e) => peerEvents.push(e.data);

    const origNow = Date.now;
    Date.now = () => 1800000000000;
    try {
      // Disallowed event types are rejected
      assert.equal(broadcastAuthSyncEvent('arbitrary'), null);
      assert.equal(broadcastAuthSyncEvent(''), null);
      assert.equal(broadcastAuthSyncEvent(null), null);
      assert.equal(peerEvents.length, 0);

      const e1 = broadcastAuthSyncEvent('logout');
      const e2 = broadcastAuthSyncEvent('override_ended');
      const e3 = broadcastAuthSyncEvent('logout');

      assert.ok(e1 && e2 && e3);
      assert.equal(e1.sender, AUTH_SYNC_TAB_ID);
      assert.equal(e2.sender, AUTH_SYNC_TAB_ID);
      assert.equal(e3.sender, AUTH_SYNC_TAB_ID);
      assert.ok(e2.ts > e1.ts && e3.ts > e2.ts, 'timestamps must be strictly monotonic on same-ms burst');
      assert.ok(e2.seq > e1.seq && e3.seq > e2.seq, 'sequence counters must strictly increase');
      assert.equal(new Set([e1.eventId, e2.eventId, e3.eventId]).size, 3, 'eventIds must never collide');
      assert.ok(e1.eventId.includes(AUTH_SYNC_TAB_ID), 'eventId must include sender tab ID');
      assert.equal(peerEvents.length, 3);
      assert.deepEqual(JSON.parse(store.get(AUTH_SYNC_STORAGE_KEY)), e3);
    } finally {
      Date.now = origNow;
      peer.close();
    }
  });
});

test('2. crossTabAuthSync: same-tab echo suppression, dual-transport deduplication, localStorage fallback, private-mode safety & clean teardown', () => {
  // Dual-transport deduplication & same-tab echo suppression
  withMockBrowserEnv({ withBroadcastChannel: true }, ({ windowObj, channels, listeners, emitRemoteBroadcast }) => {
    const received = [];
    const unsub = subscribeAuthSyncEvents((evt) => received.push(evt));

    // Same-tab echo ignored on BOTH BroadcastChannel and storage
    const selfEvt = { type: 'logout', ts: 5000, seq: 1, eventId: `${AUTH_SYNC_TAB_ID}:5000:1`, sender: AUTH_SYNC_TAB_ID };
    emitRemoteBroadcast(AUTH_SYNC_CHANNEL, selfEvt);
    windowObj.dispatchStorageEvent(AUTH_SYNC_STORAGE_KEY, JSON.stringify(selfEvt));
    assert.equal(received.length, 0);

    // Remote event delivered via BOTH BroadcastChannel and storage fires handler ONCE
    const remoteLogout = { type: 'logout', ts: 5001, seq: 1, eventId: 'peer-1:5001:1', sender: 'peer-1' };
    emitRemoteBroadcast(AUTH_SYNC_CHANNEL, remoteLogout);
    windowObj.dispatchStorageEvent(AUTH_SYNC_STORAGE_KEY, JSON.stringify(remoteLogout));
    assert.deepEqual(received, [remoteLogout]);

    // Same-ms remote burst with distinct eventId is NOT dropped
    const remoteBurst2 = { type: 'logout', ts: 5001, seq: 2, eventId: 'peer-1:5001:2', sender: 'peer-1' };
    emitRemoteBroadcast(AUTH_SYNC_CHANNEL, remoteBurst2);
    assert.equal(received.length, 2);

    // Invalid event type, unrelated storage key, and malformed JSON are ignored safely
    emitRemoteBroadcast(AUTH_SYNC_CHANNEL, { type: 'unknown', ts: 5002, eventId: 'peer-1:5002:3', sender: 'peer-1' });
    windowObj.dispatchStorageEvent('unrelated_key', JSON.stringify({ type: 'logout', ts: 5003, eventId: 'peer-1:5003:4', sender: 'peer-1' }));
    windowObj.dispatchStorageEvent(AUTH_SYNC_STORAGE_KEY, '{not-valid-json');
    assert.equal(received.length, 2);

    // Teardown is idempotent and stops further delivery
    assert.equal(channels.size, 1);
    assert.equal(listeners.get('storage')?.size, 1);
    unsub();
    unsub();
    assert.equal(channels.size, 0);
    assert.equal(listeners.get('storage')?.size, 0);

    windowObj.dispatchStorageEvent(
      AUTH_SYNC_STORAGE_KEY,
      JSON.stringify({ type: 'override_ended', ts: 6000, eventId: 'peer-2:6000:1', sender: 'peer-2' }),
    );
    assert.equal(received.length, 2);
  });

  // localStorage fallback when BroadcastChannel is unavailable
  withMockBrowserEnv({ withBroadcastChannel: false }, ({ windowObj, store }) => {
    const received = [];
    const unsub = subscribeAuthSyncEvents((evt) => received.push(evt));
    const sent = broadcastAuthSyncEvent('override_ended');
    assert.equal(sent?.type, 'override_ended');
    assert.deepEqual(JSON.parse(store.get(AUTH_SYNC_STORAGE_KEY)), sent);

    const peerOverride = { type: 'override_ended', ts: 7000, seq: 1, eventId: 'safari-tab:7000:1', sender: 'safari-tab' };
    windowObj.dispatchStorageEvent(AUTH_SYNC_STORAGE_KEY, JSON.stringify(peerOverride));
    windowObj.dispatchStorageEvent(AUTH_SYNC_STORAGE_KEY, JSON.stringify(peerOverride));
    assert.deepEqual(received, [peerOverride]);
    unsub();
  });

  // Private-mode error resilience when both BroadcastChannel and localStorage throw
  withMockBrowserEnv({ withBroadcastChannel: true, throwingBc: true, throwingStorage: true }, () => {
    assert.doesNotThrow(() => {
      const payload = broadcastAuthSyncEvent('logout');
      assert.equal(payload?.type, 'logout');
    });
    assert.doesNotThrow(() => {
      const unsub = subscribeAuthSyncEvents(() => { throw new Error('subscriber crash'); });
      unsub();
    });
  });
});

test('3. audit.js logAudit passes normalized p_target_name and p_status with safe defaults and backward compatibility', async () => {
  assert.match(auditSrc, /status = 'success'/);
  assert.match(auditSrc, /p_target_name:/);
  assert.match(auditSrc, /p_status:/);

  const logAuditStart = auditSrc.indexOf('export async function logAudit(');
  const logAuditEnd = auditSrc.indexOf('\n/**\n * Log categories', logAuditStart);
  assert.ok(logAuditStart > -1 && logAuditEnd > logAuditStart, 'logAudit function boundaries must exist');
  const logAuditBlock = auditSrc.slice(logAuditStart, logAuditEnd).replace(/^export /, '');
  const rpcCalls = [];
  const mockGetSupabase = () => ({
    rpc: async (name, params) => {
      rpcCalls.push({ name, params });
      return { data: 'audit-row-id', error: null };
    },
  });

  const runLogAudit = new Function(
    'getSupabase', 'console',
    `${logAuditBlock}; return logAudit;`,
  )(mockGetSupabase, { warn: () => {} });

  // 1. Explicit targetName (trimmed + capped to 200 chars) and valid statuses ('success' | 'failure' | 'warning')
  const longName = `  ${'A'.repeat(240)}  `;
  await runLogAudit({
    venueId: '42',
    userId: 'u-1',
    staffId: 's-1',
    action: 'pin_verify',
    actionCategory: 'auth',
    targetType: 'staff',
    targetId: 99,
    targetName: longName,
    status: 'FAILURE',
    req: { headers: { 'x-forwarded-for': '10.0.0.1, 10.0.0.2', 'user-agent': 'TestUA', 'x-request-id': 'req-1' } },
  });
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, 'log_audit_event');
  assert.equal(rpcCalls[0].params.p_venue_id, 42);
  assert.equal(rpcCalls[0].params.p_target_id, '99');
  assert.equal(rpcCalls[0].params.p_target_name, 'A'.repeat(200));
  assert.equal(rpcCalls[0].params.p_status, 'failure');

  // 2. Warning status & normal targetName
  await runLogAudit({
    venueId: 7,
    action: 'lockout',
    actionCategory: 'auth',
    targetName: '  Dealer Desk 2  ',
    status: 'warning',
  });
  assert.equal(rpcCalls[1].params.p_target_name, 'Dealer Desk 2');
  assert.equal(rpcCalls[1].params.p_status, 'warning');

  // 3. Backward compatibility: omitted targetName & omitted/invalid status default safely
  for (const badStatus of [undefined, null, '', 'error', 'CRITICAL', 123]) {
    const idx = rpcCalls.length;
    await runLogAudit({
      venueId: 1,
      action: 'update',
      actionCategory: 'settings',
      targetName: '   ',
      status: badStatus,
    });
    assert.equal(rpcCalls[idx].params.p_target_name, null);
    assert.equal(rpcCalls[idx].params.p_status, 'success', `invalid status ${String(badStatus)} must default to success`);
  }
});

test('4. CommanderLayout: synchronous crossTabAuthSync, zero out-of-vendor imports, headerExtra & onChangeOwnPin, and strict CSS/PIN tokens', () => {
  // Synchronous import; zero lazy dynamic crossTabAuthSync import; zero ../../../../ reach-outs
  assert.match(
    layoutSrc,
    /import \{ broadcastAuthSyncEvent, subscribeAuthSyncEvents \} from '\.\.\/\.\.\/\.\.\/lib\/commander\/crossTabAuthSync';/,
  );
  assert.doesNotMatch(layoutSrc, /import\([^)]*crossTabAuthSync/);
  assert.doesNotMatch(layoutSrc, /['"]\.\.\/\.\.\/\.\.\/\.\.\//, 'CommanderLayout must have zero out-of-vendor ../../../../ imports');

  // Strict 4-digit PIN rules & input attributes
  assert.match(layoutSrc, /const PIN_DIGITS_REGEX = \/\^\\d\{4\}\$\/;/);
  assert.match(layoutSrc, /setPinError\('Enter 4-Digit PIN'\)/);
  assert.match(layoutSrc, /maxLength=\{4\}/);
  assert.match(layoutSrc, /pattern="\[0-9\]\*"/);
  assert.match(layoutSrc, /autoComplete="off"/);

  // Override bar CSS tokens preserved
  assert.match(layoutSrc, /var\(--sd-surface/);
  assert.match(layoutSrc, /var\(--sd-control/);

  // headerExtra / headerStatusSlot rendered directly above <PageHeaderSlot />
  assert.match(layoutSrc, /const resolvedHeaderExtra = headerExtra \?\? headerStatusSlot \?\? null;/);
  assert.match(layoutSrc, /\{headerExtraContent\}\s*\{\/\*[\s\S]*?\*\/\}\s*<PageHeaderSlot title=\{title\} \/>/);

  // onChangeOwnPin menu item for all signed-in staff roles, disabled & labeled during active override
  assert.match(layoutSrc, /typeof onChangeOwnPin === 'function' && staff/);
  assert.match(layoutSrc, /data-testid="cmd-change-own-pin-btn"/);
  assert.match(layoutSrc, /disabled=\{Boolean\(override\)\}/);
  assert.match(layoutSrc, /if \(override\) return;/);
  assert.match(layoutSrc, /override \? 'Change My PIN \(End Override First\)' : 'Change My PIN'/);

  // Lockout timer stored in ref and cleaned up on unmount
  assert.match(layoutSrc, /const pinLockoutTimerRef = useRef\(null\);/);
  assert.match(layoutSrc, /clearTimeout\(pinLockoutTimerRef\.current\)/);

  // Behavioral check: hasOverrideOrCachedPins returns true for every tracked key/prefix and false otherwise
  const hasPinsBlock = extractBraceBlock(layoutSrc, 'const hasOverrideOrCachedPins = () =>');
  const runHasPins = (entries) => new Function('sessionStorage', `${hasPinsBlock}; return hasOverrideOrCachedPins();`)(createStorageMock(entries));
  assert.equal(runHasPins({ unrelated_key: '1' }), false);
  assert.equal(runHasPins({ commander_staff_override: '{"session":{}}' }), true);
  assert.equal(runHasPins({ cmd_verified_pin_v1: '1' }), true);
  assert.equal(runHasPins({ 'commander.card_adj.m1': '1' }), true);
  assert.equal(runHasPins({ 'commander.bulk_time_credit.b1': '1' }), true);
  assert.equal(runHasPins({ 'pin_unlock_/commander/settings': 'true' }), true);
});

test('5. CommanderLayout PIN gate: always sends purpose: override, clears pinInput on wrong PIN / insufficient role, preserves pinInput on 429/5xx, tracks lockout timer ref', async () => {
  const pinSubmitBlock = extractBraceBlock(layoutSrc, 'const handlePinSubmit = async () =>');
  assert.match(pinSubmitBlock, /purpose:\s*'override'/);
  assert.doesNotMatch(pinSubmitBlock, /canRoleAccessRoute\([^)]*\)\s*\?\s*\{\}\s*:\s*\{\s*purpose:\s*'override'\s*\}/);

  const runPinSubmit = async ({
    staff = { venue_id: 'v1', role: 'owner' },
    asPath = '/commander/settings',
    pinInput = '1234',
    pinAttempts = 0,
    fetchImpl,
  }) => {
    let currentPin = pinInput;
    let lastError = '';
    let attempts = pinAttempts;
    let lockedOut = false;
    let loading = false;
    let gate = 'blocked';
    let reloaded = false;
    const timeouts = [];
    const clearedTimeouts = [];
    const pinLockoutTimerRef = { current: null };
    const localStore = createStorageMock({ commander_staff: JSON.stringify(staff) });
    const sessionStore = createStorageMock();
    const runner = new Function(
      'PIN_DIGITS_REGEX', 'pinLockout', 'pinInput', 'staff', 'router', 'localStorage', 'sessionStorage',
      'setPinError', 'setPinLoading', 'setPinInput', 'setPinAttempts', 'setPinLockout', 'setGateStatus',
      'pinAttempts', 'pinLockoutTimerRef', 'pinGateOutcome', 'canRoleAccessRoute', 'sensitiveRootFor',
      'saveStaffOverride', 'fetch', 'window', 'setTimeout', 'clearTimeout',
      `return (async () => { ${pinSubmitBlock}; await handlePinSubmit(); })();`,
    );
    await runner(
      /^\d{4}$/, false, pinInput, staff, { asPath }, localStore, sessionStore,
      (msg) => { lastError = msg; },
      (val) => { loading = val; },
      (val) => { currentPin = val; },
      (val) => { attempts = val; },
      (val) => { lockedOut = val; },
      (val) => { gate = val; },
      pinAttempts, pinLockoutTimerRef, pinGateOutcome, canRoleAccessRoute, sensitiveRootFor,
      () => true,
      fetchImpl,
      { location: { reload: () => { reloaded = true; } } },
      (fn, ms) => { const id = { id: timeouts.length + 1, fn, ms }; timeouts.push(id); return id; },
      (id) => { clearedTimeouts.push(id); },
    );
    return { currentPin, lastError, attempts, lockedOut, loading, gate, reloaded, timeouts, clearedTimeouts, pinLockoutTimerRef };
  };

  // 1. Authorized owner on sensitive route STILL sends purpose: 'override'
  let capturedBody = null;
  const okResult = await runPinSubmit({
    staff: { venue_id: 'v1', role: 'owner' },
    asPath: '/commander/settings',
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return { status: 200, json: async () => ({ success: true, data: { valid: true, staff: { role: 'owner' } } }) };
    },
  });
  assert.equal(capturedBody.purpose, 'override');
  assert.equal(okResult.gate, 'allowed');
  assert.equal(okResult.currentPin, '');

  // 2. 429 throttled preserves pinInput and does NOT increment attempts
  const throttled = await runPinSubmit({
    pinInput: '4321',
    fetchImpl: async () => ({ status: 429, json: async () => ({ error: { message: 'Too Many Attempts. Try Again In 30s.' } }) }),
  });
  assert.equal(throttled.currentPin, '4321', 'must preserve pinInput on 429 throttled');
  assert.equal(throttled.attempts, 0);
  assert.match(throttled.lastError, /Too Many Attempts/);

  // 3. 500 server error preserves pinInput and does NOT increment attempts
  const serverErr = await runPinSubmit({
    pinInput: '9876',
    fetchImpl: async () => ({ status: 500, json: async () => ({}) }),
  });
  assert.equal(serverErr.currentPin, '9876', 'must preserve pinInput on 5xx error');
  assert.equal(serverErr.attempts, 0);

  // 4. Wrong PIN clears pinInput and stores lockout timer in ref on 5th failed attempt
  const wrongPin5 = await runPinSubmit({
    pinInput: '1111',
    pinAttempts: 4,
    fetchImpl: async () => ({ status: 401, json: async () => ({ success: false, data: { valid: false } }) }),
  });
  assert.equal(wrongPin5.currentPin, '', 'must clear pinInput on wrong PIN');
  assert.equal(wrongPin5.attempts, 5);
  assert.equal(wrongPin5.lockedOut, true);
  assert.equal(wrongPin5.timeouts.length, 1);
  assert.equal(wrongPin5.pinLockoutTimerRef.current, wrongPin5.timeouts[0]);

  // 5. Insufficient role clears pinInput
  const lowRole = await runPinSubmit({
    staff: { venue_id: 'v1', role: 'dealer' },
    asPath: '/commander/settings',
    pinInput: '2222',
    fetchImpl: async () => ({ status: 200, json: async () => ({ success: true, data: { valid: true, staff: { role: 'dealer' } } }) }),
  });
  assert.equal(lowRole.currentPin, '', 'must clear pinInput on insufficient role');
  assert.match(lowRole.lastError, /Access Denied/);
});

test('6. Zero em-dashes, en-dashes, or emojis across tournamentTemplates.js, SEOHead.js, pushNotifications.js, and crossTabAuthSync.js', () => {
  for (const [label, src] of [
    ['tournamentTemplates.js', templatesSrc],
    ['SEOHead.js', seoHeadSrc],
    ['pushNotifications.js', pushSrc],
    ['crossTabAuthSync.js', crossTabSrc],
  ]) {
    assert.doesNotMatch(src, /[\u2014\u2013]/, `${label} must contain zero em-dashes or en-dashes`);
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, `${label} must contain zero emojis`);
  }

  // Runtime verification over exported template structures & types
  for (const typeItem of TOURNAMENT_TYPES) {
    assert.doesNotMatch(`${typeItem.label} ${typeItem.description}`, /[\u2014\u2013]|\p{Extended_Pictographic}/u);
  }
  for (const tpl of TOURNAMENT_TEMPLATES) {
    const combined = [
      tpl.name,
      tpl.description,
      tpl.structure_notes,
      tpl.estimated_duration,
      ...(tpl.blind_structure || []).map((lvl) => lvl.label || ''),
    ].filter(Boolean).join(' ');
    assert.doesNotMatch(combined, /[\u2014\u2013]|\p{Extended_Pictographic}/u, `${tpl.id} must have zero em/en-dashes or emojis`);
  }

  // Verify SEOHead fallback title uses ASCII hyphen and pushNotifications uses Title Case without emoji
  assert.match(seoHeadSrc, /\$\{SITE_NAME\} - The Future Of The Game/);
  assert.match(pushSrc, /title: `\$\{tierLabel\} Bounty In \$\{clubName\}!`/);
});
