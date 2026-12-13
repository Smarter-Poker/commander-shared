/**
 * Forensic hardening regression tests for:
 *   1. CommanderLayout.jsx:
 *      - `x-staff-session` attachment on POST /api/commander/staff/verify-pin
 *      - Strict 4-digit PIN enforcement (`maxLength={4}`, `/^\d{4}$/`, `'Enter 4-Digit PIN'`)
 *      - `cmd_verified_pin_` & `commander.card_adj.` sweep on override expiry & endOverride
 *      - Cross-tab logout & override-end synchronization (`BroadcastChannel('commander_auth_sync')`
 *        + `storage` fallback via `commander_auth_sync_event`, private-mode safe, teardown clean)
 *      - Full hardened `handleLogout` (pin-logout, signOut `{ error }` check,
 *        platform auth + Commander localStorage/sessionStorage purge,
 *        `commander_explicit_logout = '1'`, cross-tab broadcast, IndexedDB & SW cache purge)
 *   2. MemberDetailPanel.jsx:
 *      - 4 to 6-digit numeric PIN compatibility (`maxLength={6}`, `/^\d{4,6}$/`, legacy bcrypt PIN safe)
 *      - Touch-friendly 0-9 numeric keypad + PIN dots synced with hardware keyboard entry (edit save AND ID view unlock)
 *      - `purpose: 'override'` on POST /api/commander/staff/verify-pin
 *      - HTTP >= 500 & 429 handling preserving entered PIN digits & House Title Case copy
 *      - Accurate PIN modal heading ('Verify Staff PIN' vs 'Manager PIN Required')
 *        and pre-submit `MANAGER_ROLES` enforcement on tier/banned/suspended/balance edits
 *      - C2 protection: cashier terminal never sends `id_number: null` on save
 *      - C5 monotonic ABA request-ID race guard on `verifyPinAndSave`
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pinGateOutcome } from '../src/lib/commander/pinGateResponse.js';

const LAYOUT_PATH = fileURLToPath(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url));
const PANEL_PATH = fileURLToPath(new URL('../src/components/commander/members/MemberDetailPanel.jsx', import.meta.url));
const AUTH_PATH = fileURLToPath(new URL('../src/lib/commander/auth.js', import.meta.url));

const layoutSrc = fs.readFileSync(LAYOUT_PATH, 'utf8');
const panelSrc = fs.readFileSync(PANEL_PATH, 'utf8');
const authSrc = fs.readFileSync(AUTH_PATH, 'utf8');

const notTitleCase = (text) => String(text || '')
  .replace(/\$\{[^}]*\}/g, ' ')
  .split(/[\s/]+/)
  .filter((word) => /^[a-z]/.test(word.replace(/^[("'`]+/, '')));

function createStorageMock(initial = {}) {
  const map = new Map(Object.entries(initial));
  return new Proxy(
    {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(String(k), String(v)),
      removeItem: (k) => map.delete(k),
      clear: () => map.clear(),
      _keys: () => [...map.keys()],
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

function loadMemberPanelHelpers() {
  const startIdx = panelSrc.indexOf('function isPlainObject(');
  const endIdx = panelSrc.indexOf('function Field(');
  assert.ok(startIdx > -1 && endIdx > startIdx, 'MemberDetailPanel helper block boundaries must exist');
  const helperBlock = panelSrc.slice(startIdx, endIdx);
  const factory = new Function(`
    ${helperBlock}
    return {
      buildEditForm,
      CASHIER_VIEW_ROLES,
      MANAGER_ROLES,
      RESTRICTED_MEMBER_STATUSES,
      PIN_MIN_LENGTH,
      PIN_MAX_LENGTH,
      PIN_DIGITS_REGEX,
      PIN_REQUIRED_MESSAGE,
      ID_VIEW_PIN_REQUIRED_MESSAGE,
      PIN_SERVER_ERROR_MESSAGE,
      PIN_RATE_LIMIT_FALLBACK,
      sanitizePinDigits,
      isValidStaffPin,
      requiresManagerPinForEdit,
      classifyMemberPinResponse,
    };
  `);
  return factory();
}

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

test('CommanderLayout attaches x-staff-session on verify-pin, enforces strict 4-digit PIN, and rejects non-4-digit input', async () => {
  assert.doesNotMatch(layoutSrc, /maxLength=\{6\}/, 'CommanderLayout must never allow 6-digit PINs');
  assert.match(layoutSrc, /const PIN_DIGITS_REGEX = \/\^\\d\{4\}\$\/;/);
  assert.match(layoutSrc, /maxLength=\{4\}/);
  assert.match(layoutSrc, /e\.target\.value\.replace\(\/\\D\/g, ''\)\.slice\(0, 4\)/);
  assert.match(layoutSrc, /disabled=\{pinLoading \|\| pinInput\.length !== 4\}/);

  const pinSubmitBlock = extractBraceBlock(layoutSrc, 'const handlePinSubmit = async () =>');
  assert.match(pinSubmitBlock, /!PIN_DIGITS_REGEX\.test\(pinInput\) \|\| pinInput\.length !== 4/);
  assert.match(pinSubmitBlock, /setPinError\('Enter 4-Digit PIN'\)/);
  assert.match(pinSubmitBlock, /localStorage\.getItem\('commander_staff'\)/);
  assert.match(pinSubmitBlock, /pinHeaders\['x-staff-session'\] = rawStaff/);
  assert.match(pinSubmitBlock, /fetch\('\/api\/commander\/staff\/verify-pin',\s*\{\s*method:\s*'POST',\s*headers:\s*pinHeaders,/);
  assert.match(pinSubmitBlock, /purpose:\s*'override'/);

  // Behavioral validation: reject empty, 3-digit, 5-digit, 6-digit, and non-numeric PINs before calling fetch
  for (const badPin of ['', '1', '123', '12345', '123456', '12ab']) {
    let errMsg = '';
    let fetchCalled = false;
    const runSubmit = new Function(
      'PIN_DIGITS_REGEX', 'pinLockout', 'pinInput', 'staff', 'setPinError', 'fetch',
      `return (async () => { ${pinSubmitBlock}; await handlePinSubmit(); })();`,
    );
    await runSubmit(
      /^\d{4}$/,
      false,
      badPin,
      { venue_id: 'v1', role: 'floor' },
      (msg) => { errMsg = msg; },
      async () => { fetchCalled = true; },
    );
    assert.equal(errMsg, 'Enter 4-Digit PIN', `expected rejection for PIN "${badPin}"`);
    assert.equal(fetchCalled, false, `must not call verify-pin for invalid PIN "${badPin}"`);
  }

  // pinGateResponse 400 fallback & auth.js verifyPin also enforce strict 4-digit PIN rules
  const badReqOutcome = pinGateOutcome(400, {});
  assert.equal(badReqOutcome.outcome, 'error');
  assert.equal(badReqOutcome.message, 'Enter A 4-Digit PIN To Continue');
  assert.deepEqual(notTitleCase(badReqOutcome.message), []);
  assert.match(authSrc, /if \(!\/\^\\d\{4\}\$\/\.test\(normalizedPin\)\) return null;/);
});

test('CommanderLayout sweeps cmd_verified_pin_ and commander.card_adj. and broadcasts override_ended in both override expiry and endOverride', () => {
  const sweepBlock = extractBraceBlock(layoutSrc, 'const clearOverridePinCaches = () =>');
  assert.match(sweepBlock, /k\.startsWith\('cmd_verified_pin_'\)/);
  assert.match(sweepBlock, /k\.startsWith\('commander\.card_adj\.'\)/);
  assert.match(sweepBlock, /sessionStorage\.removeItem\(k\)/);

  const expiryEffectStart = layoutSrc.indexOf('if (!override?.expires_at) return undefined;');
  assert.ok(expiryEffectStart > -1, 'override expiry effect must exist');
  const expiryEffectSlice = layoutSrc.slice(expiryEffectStart, layoutSrc.indexOf('const endOverride = () =>', expiryEffectStart));
  assert.match(expiryEffectSlice, /clearStaffOverride\(\)/);
  assert.match(expiryEffectSlice, /clearOverridePinCaches\(\)/);
  assert.match(expiryEffectSlice, /broadcastAuthSync\('override_ended'\)/);

  const endOverrideBlock = extractBraceBlock(layoutSrc, 'const endOverride = () =>');
  assert.match(endOverrideBlock, /clearStaffOverride\(\)/);
  assert.match(endOverrideBlock, /clearOverridePinCaches\(\)/);
  assert.match(endOverrideBlock, /broadcastAuthSync\('override_ended'\)/);
  assert.match(endOverrideBlock, /window\.location\.reload\(\)/);

  // Execute the extracted clearOverridePinCaches function against mock sessionStorage
  const mockSessionStorage = createStorageMock({
    cmd_verified_pin_venue_1: '{"pin":"cached"}',
    'commander.card_adj.member_42': '{"mgr":"cached"}',
    unrelated_ui_pref: 'keep',
  });
  const runSweep = new Function('sessionStorage', `${sweepBlock}; clearOverridePinCaches();`);
  runSweep(mockSessionStorage);
  assert.equal(mockSessionStorage.getItem('cmd_verified_pin_venue_1'), null);
  assert.equal(mockSessionStorage.getItem('commander.card_adj.member_42'), null);
  assert.equal(mockSessionStorage.getItem('unrelated_ui_pref'), 'keep');
});

test('CommanderLayout cross-tab auth sync broadcasts & handles logout and override_ended via BroadcastChannel + storage fallback with clean teardown', () => {
  assert.match(layoutSrc, /const AUTH_SYNC_CHANNEL = 'commander_auth_sync';/);
  assert.match(layoutSrc, /const AUTH_SYNC_STORAGE_KEY = 'commander_auth_sync_event';/);

  const broadcastBlock = extractBraceBlock(layoutSrc, 'const broadcastAuthSync = (type) =>');
  const syncEffectAnchor = '// Cross-tab logout & override-end synchronization';
  const syncEffectStart = layoutSrc.indexOf(syncEffectAnchor);
  assert.ok(syncEffectStart > -1, 'cross-tab auth sync effect must exist');
  const syncEffectBlock = extractBraceBlock(layoutSrc.slice(syncEffectStart), 'useEffect(() =>');
  assert.doesNotMatch(syncEffectBlock, /[\u2014\u2013]/, 'auth sync effect must have zero em/en dashes');
  assert.doesNotMatch(syncEffectBlock, /\p{Extended_Pictographic}/u, 'auth sync effect must have zero emoji');

  // 1. Test broadcastAuthSync via active BroadcastChannel + localStorage signal key
  const posted = [];
  const localStore = createStorageMock();
  const mockChannel = { postMessage: (msg) => posted.push(msg), close: () => {} };
  const runBroadcast = new Function(
    'AUTH_SYNC_CHANNEL', 'AUTH_SYNC_STORAGE_KEY', 'authSyncChannelRef', 'BroadcastChannel', 'localStorage',
    `${broadcastBlock}; broadcastAuthSync('logout'); broadcastAuthSync('override_ended'); broadcastAuthSync('ignored');`,
  );
  runBroadcast('commander_auth_sync', 'commander_auth_sync_event', { current: mockChannel }, undefined, localStore);
  assert.equal(posted.length, 2);
  assert.equal(posted[0].type, 'logout');
  assert.equal(typeof posted[0].ts, 'number');
  assert.equal(posted[1].type, 'override_ended');
  const storedPayload = JSON.parse(localStore.getItem('commander_auth_sync_event'));
  assert.equal(storedPayload.type, 'override_ended');
  assert.equal(typeof storedPayload.ts, 'number');

  // 2. Test private-mode resilience when both BroadcastChannel and localStorage throw
  const throwingStorage = { setItem: () => { throw new Error('QuotaExceededError'); } };
  class ThrowingBroadcastChannel {
    constructor() { throw new Error('SecurityError'); }
  }
  assert.doesNotThrow(() => {
    runBroadcast('commander_auth_sync', 'commander_auth_sync_event', { current: null }, ThrowingBroadcastChannel, throwingStorage);
  });

  // 3. Test cross-tab receiver effect (BroadcastChannel + storage fallback + deduplication + teardown)
  const mountSyncEffect = (opts = {}) => {
    let cleanupFn = null;
    const channels = [];
    const storageListeners = new Set();
    let overrideClears = 0;
    let overrideVal = { session: { role: 'manager' } };
    let staffVal = { id: 's1', role: 'floor' };
    let reloadCount = 0;
    const sessionStore = createStorageMock({
      cmd_verified_pin_v1: '{"ok":true}',
      'commander.card_adj.m1': '{"ok":true}',
      'pin_unlock_/commander/settings': 'true',
      unrelated_pref: 'keep',
    });
    const mockWindow = {
      location: {
        href: '/commander/settings',
        reload: () => { reloadCount += 1; },
      },
      addEventListener: (evt, fn) => { if (evt === 'storage') storageListeners.add(fn); },
      removeEventListener: (evt, fn) => { if (evt === 'storage') storageListeners.delete(fn); },
    };
    class MockBroadcastChannel {
      constructor(name) {
        if (opts.throwOnBc) throw new Error('BroadcastChannel disabled');
        this.name = name;
        this.onmessage = null;
        this.closed = false;
        channels.push(this);
      }
      postMessage() {}
      close() { this.closed = true; }
    }
    const sweepBlock = extractBraceBlock(layoutSrc, 'const clearOverridePinCaches = () =>');
    const authSyncChannelRef = { current: null };
    const handledAuthSyncRef = { current: new Set() };
    const signingOutRef = { current: false };
    const overrideReloadingRef = { current: false };
    const effectBody = syncEffectBlock.replace(/^useEffect\(/, '');
    const runner = new Function(
      'AUTH_SYNC_CHANNEL', 'AUTH_SYNC_STORAGE_KEY', 'authSyncChannelRef', 'handledAuthSyncRef',
      'signingOutRef', 'overrideReloadingRef', 'clearStaffOverride', 'sessionStorage',
      'setOverride', 'setStaff', 'window', 'BroadcastChannel',
      `${sweepBlock}; const runEffect = ${effectBody}; return runEffect();`,
    );
    cleanupFn = runner(
      'commander_auth_sync', 'commander_auth_sync_event', authSyncChannelRef, handledAuthSyncRef,
      signingOutRef, overrideReloadingRef, () => { overrideClears += 1; }, sessionStore,
      (v) => { overrideVal = v; }, (v) => { staffVal = v; }, mockWindow, MockBroadcastChannel,
    );
    return {
      cleanup: cleanupFn,
      channels,
      storageListeners,
      sessionStore,
      mockWindow,
      authSyncChannelRef,
      getState: () => ({ overrideClears, overrideVal, staffVal, reloadCount }),
    };
  };

  // 3a. Receiving logout via BroadcastChannel clears caches & redirects; duplicate storage event is ignored
  const tabLogout = mountSyncEffect();
  assert.equal(tabLogout.channels.length, 1);
  assert.equal(tabLogout.channels[0].name, 'commander_auth_sync');
  assert.equal(tabLogout.storageListeners.size, 1);
  const logoutTs = 1797180000001;
  tabLogout.channels[0].onmessage({ data: { type: 'logout', ts: logoutTs } });
  // Duplicate delivery via storage fallback for same event must be deduplicated
  for (const fn of tabLogout.storageListeners) {
    fn({ key: 'commander_auth_sync_event', newValue: JSON.stringify({ type: 'logout', ts: logoutTs }) });
  }
  assert.equal(tabLogout.getState().overrideClears, 1);
  assert.equal(tabLogout.getState().overrideVal, null);
  assert.equal(tabLogout.getState().staffVal, null);
  assert.equal(tabLogout.sessionStore.getItem('cmd_verified_pin_v1'), null);
  assert.equal(tabLogout.sessionStore.getItem('commander.card_adj.m1'), null);
  assert.equal(tabLogout.sessionStore.getItem('pin_unlock_/commander/settings'), null);
  assert.equal(tabLogout.sessionStore.getItem('commander_explicit_logout'), '1');
  assert.equal(tabLogout.sessionStore.getItem('unrelated_pref'), 'keep');
  assert.equal(tabLogout.mockWindow.location.href, '/commander/login');
  tabLogout.cleanup();
  assert.equal(tabLogout.storageListeners.size, 0);
  assert.equal(tabLogout.channels[0].closed, true);
  assert.equal(tabLogout.channels[0].onmessage, null);
  assert.equal(tabLogout.authSyncChannelRef.current, null);

  // 3b. Receiving override_ended via storage fallback (when BroadcastChannel is unavailable) clears caches & reloads once
  const tabOverride = mountSyncEffect({ throwOnBc: true });
  assert.equal(tabOverride.channels.length, 0);
  assert.equal(tabOverride.storageListeners.size, 1);
  const ovTs = 1797180000002;
  for (const fn of tabOverride.storageListeners) {
    fn({ key: 'unrelated_key', newValue: JSON.stringify({ type: 'override_ended', ts: ovTs }) });
    fn({ key: 'commander_auth_sync_event', newValue: '{malformed-json' });
    fn({ key: 'commander_auth_sync_event', newValue: JSON.stringify({ type: 'override_ended', ts: ovTs }) });
    fn({ key: 'commander_auth_sync_event', newValue: JSON.stringify({ type: 'override_ended', ts: ovTs }) });
  }
  assert.equal(tabOverride.getState().overrideClears, 1);
  assert.equal(tabOverride.getState().overrideVal, null);
  assert.equal(tabOverride.getState().reloadCount, 1);
  assert.equal(tabOverride.sessionStore.getItem('cmd_verified_pin_v1'), null);
  assert.equal(tabOverride.sessionStore.getItem('commander.card_adj.m1'), null);
  assert.equal(tabOverride.sessionStore.getItem('pin_unlock_/commander/settings'), null);
  assert.equal(tabOverride.sessionStore.getItem('unrelated_pref'), 'keep');
  tabOverride.cleanup();
  assert.equal(tabOverride.storageListeners.size, 0);
});

test('CommanderLayout handleLogout enforces server pin-logout, signOut error read, full token/session sweep, explicit logout flag, and cache purge', async () => {
  assert.match(layoutSrc, /import \{[^}]*\buseRef\b[^}]*\} from 'react';/);
  assert.match(layoutSrc, /const signingOutRef = useRef\(false\);/);
  assert.doesNotMatch(layoutSrc, /window\.open\s*\(/);

  const logoutBlock = extractBraceBlock(layoutSrc, 'const handleLogout = async () =>');
  assert.doesNotMatch(logoutBlock, /[\u2014\u2013]/, 'handleLogout must contain zero em/en dashes');
  assert.doesNotMatch(logoutBlock, /\p{Extended_Pictographic}/u, 'handleLogout must contain zero emoji');

  assert.match(logoutBlock, /fetch\('\/api\/commander\/admin\/pin-logout'/);
  assert.match(logoutBlock, /credentials:\s*'include'/);
  assert.match(logoutBlock, /keepalive:\s*true/);
  assert.match(logoutBlock, /const \{ error \} = \(await supabase\?\.auth\?\.signOut\(\)\) \|\| \{\}/);
  assert.match(logoutBlock, /localStorage\.removeItem\('smarter-poker-auth'\)/);
  assert.match(logoutBlock, /localStorage\.removeItem\('smarter-poker-auth-backup'\)/);
  assert.match(logoutBlock, /k\.startsWith\('sb-'\) && k\.endsWith\('-auth-token'\)/);
  assert.match(logoutBlock, /'commander_active_venue_id'/);

  const requiredSessionPrefixes = [
    'pin_unlock_',
    'cmd_verified_pin_',
    'commander.card_adj.',
    'commander.prepaid.',
    'commander.membership.',
    'cmd_cage_bank_',
    'commander_tournament_list_',
    'commander_op_key_',
    'commander_director_',
    'commander_ticket_',
  ];
  for (const prefix of requiredSessionPrefixes) {
    assert.ok(logoutBlock.includes(`'${prefix}'`), `handleLogout must sweep sessionStorage prefix ${prefix}`);
  }
  assert.ok(logoutBlock.includes("'commander_staff_override'"), 'handleLogout must clear commander_staff_override');
  assert.ok(logoutBlock.includes("'commander_accounts_v2_cache'"), 'handleLogout must clear commander_accounts_v2_cache');
  assert.match(logoutBlock, /sessionStorage\.setItem\('commander_explicit_logout',\s*'1'\)/);
  assert.match(logoutBlock, /broadcastAuthSync\('logout'\)/);
  assert.match(logoutBlock, /deleteDatabase\('commander_offline_v1'\)/);
  assert.match(logoutBlock, /COMMANDER_PURGE_CACHES/);

  // Behavioral test: execute handleLogout even when supabase.auth.signOut resolves with { error }
  const localStore = createStorageMock({
    'smarter-poker-auth': '{"access_token":"secret"}',
    'smarter-poker-auth-backup': '{"access_token":"backup"}',
    'sb-projref-auth-token': '{"access_token":"sb"}',
    commander_staff: '{"role":"manager"}',
    commander_active_venue_id: 'venue-1',
    'commander_cashier_customer_snapshot:42': 'sensitive',
    unrelated_theme_pref: 'dark',
  });
  const sessionStore = createStorageMock({
    'pin_unlock_/commander/settings': 'true',
    cmd_verified_pin_99: 'cached',
    'commander.card_adj.1': 'cached',
    'commander.prepaid.1': 'cached',
    'commander.membership.1': 'cached',
    cmd_cage_bank_1: 'cached',
    commander_tournament_list_1: 'cached',
    commander_op_key_1: 'cached',
    commander_director_1: 'cached',
    commander_ticket_1: 'cached',
    commander_staff_override: '{"session":{"role":"manager"}}',
    commander_accounts_v2_cache: '[{"venue_id":1}]',
    unrelated_session_key: 'keep',
  });

  const fetchCalls = [];
  const deletedDbs = [];
  const deletedCaches = [];
  const swMessages = [];
  const warnings = [];
  const mockWindow = {
    location: { href: '/commander/settings' },
    indexedDB: {
      deleteDatabase: (name) => {
        deletedDbs.push(name);
        const req = {};
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
    caches: {
      keys: async () => ['commander-v1', 'static-v2'],
      delete: async (k) => { deletedCaches.push(k); return true; },
    },
  };
  const mockNavigator = {
    serviceWorker: {
      controller: { postMessage: (msg) => swMessages.push(msg) },
    },
  };
  const mockSupabase = {
    auth: {
      signOut: async () => ({ error: new Error('GoTrue 429') }),
    },
  };
  const signingOutRef = { current: false };
  const mockFetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return { ok: true };
  };
  const mockConsole = { warn: (...args) => warnings.push(args) };
  const broadcastBlock = extractBraceBlock(layoutSrc, 'const broadcastAuthSync = (type) =>');
  const bcMessages = [];
  const authSyncChannelRef = { current: { postMessage: (msg) => bcMessages.push(msg), close: () => {} } };

  const runner = new Function(
    'AUTH_SYNC_CHANNEL', 'AUTH_SYNC_STORAGE_KEY', 'authSyncChannelRef', 'BroadcastChannel',
    'signingOutRef', 'fetch', 'supabase', 'localStorage', 'sessionStorage', 'window', 'navigator', 'console',
    `return (async () => { ${broadcastBlock}; ${logoutBlock}; await handleLogout(); await handleLogout(); })();`,
  );
  await runner(
    'commander_auth_sync', 'commander_auth_sync_event', authSyncChannelRef, undefined,
    signingOutRef, mockFetch, mockSupabase, localStore, sessionStore, mockWindow, mockNavigator, mockConsole,
  );

  // Re-entrancy guard prevented duplicate pin-logout call
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/api/commander/admin/pin-logout');
  assert.equal(fetchCalls[0].opts.method, 'POST');
  assert.equal(fetchCalls[0].opts.credentials, 'include');
  assert.equal(fetchCalls[0].opts.keepalive, true);

  // signOut { error } was observed and logged
  assert.ok(warnings.some((args) => String(args[0]).includes('signOut reported')));

  // Platform and Commander localStorage tokens wiped despite GoTrue error
  assert.equal(localStore.getItem('smarter-poker-auth'), null);
  assert.equal(localStore.getItem('smarter-poker-auth-backup'), null);
  assert.equal(localStore.getItem('sb-projref-auth-token'), null);
  assert.equal(localStore.getItem('commander_staff'), null);
  assert.equal(localStore.getItem('commander_active_venue_id'), null);
  assert.equal(localStore.getItem('commander_cashier_customer_snapshot:42'), null);
  assert.equal(localStore.getItem('unrelated_theme_pref'), 'dark');

  // All sensitive sessionStorage keys swept and explicit logout marker set
  for (const k of [
    'pin_unlock_/commander/settings',
    'cmd_verified_pin_99',
    'commander.card_adj.1',
    'commander.prepaid.1',
    'commander.membership.1',
    'cmd_cage_bank_1',
    'commander_tournament_list_1',
    'commander_op_key_1',
    'commander_director_1',
    'commander_ticket_1',
    'commander_staff_override',
    'commander_accounts_v2_cache',
  ]) {
    assert.equal(sessionStore.getItem(k), null, `expected sessionStorage key removed: ${k}`);
  }
  assert.equal(sessionStore.getItem('commander_explicit_logout'), '1');
  assert.equal(sessionStore.getItem('unrelated_session_key'), 'keep');

  // Cross-tab logout broadcast fired on both BroadcastChannel and localStorage fallback
  assert.equal(bcMessages.length, 1);
  assert.equal(bcMessages[0].type, 'logout');
  assert.equal(typeof bcMessages[0].ts, 'number');
  const syncEvent = JSON.parse(localStore.getItem('commander_auth_sync_event'));
  assert.equal(syncEvent.type, 'logout');
  assert.equal(typeof syncEvent.ts, 'number');

  // IndexedDB, Cache Storage, Service Worker, and redirect all ran
  assert.deepEqual(deletedDbs, ['commander_offline_v1']);
  assert.deepEqual(deletedCaches, ['commander-v1', 'static-v2']);
  assert.deepEqual(swMessages, [{ type: 'COMMANDER_PURGE_CACHES' }]);
  assert.equal(mockWindow.location.href, '/commander/login');
});

test('MemberDetailPanel supports 4-6 digit PIN compatibility, touch 0-9 keypad on both edit save and ID view unlock, hardware keyboard sync, purpose: override, 5xx/429 preservation, and House Title Case copy', () => {
  assert.doesNotMatch(panelSrc, /[\u2014\u2013]/, 'MemberDetailPanel must have zero em/en dashes');
  assert.doesNotMatch(panelSrc, /\p{Extended_Pictographic}/u, 'MemberDetailPanel must have zero emoji');
  assert.doesNotMatch(panelSrc, /window\.open\s*\(/, 'MemberDetailPanel must not call window.open(');

  const verifyBlock = extractBraceBlock(panelSrc, 'const verifyPinAndSave = async () =>');
  assert.match(verifyBlock, /!isValidStaffPin\(pinValue\)/);
  assert.match(verifyBlock, /setPinError\(PIN_REQUIRED_MESSAGE\)/);
  assert.match(verifyBlock, /\/api\/commander\/staff\/verify-pin/);
  assert.match(verifyBlock, /purpose:\s*'override'/);
  assert.match(verifyBlock, /classifyMemberPinResponse\(pinRes\.status,\s*pinJson\)/);
  assert.match(verifyBlock, /if \(!pinCheck\.preservePin\) setPinValue\(''\)/);
  assert.match(verifyBlock, /const allowedRoles = managerPinRequired \? MANAGER_ROLES : CASHIER_VIEW_ROLES/);
  assert.match(verifyBlock, /override_staff_session:\s*pinData\.staff\?\.sig \? pinData\.staff : undefined/);
  assert.match(verifyBlock, /putHeaders\['x-staff-override'\] = JSON\.stringify\(pinData\.staff\)/);

  // Touch-friendly 0-9 keypad + PIN dots + hardware keyboard listener + synced input on BOTH edit modal AND ID view unlock
  assert.match(panelSrc, /data-testid="member-detail-pin-dots"/);
  assert.match(panelSrc, /data-testid=\{`member-detail-pin-dot-\$\{idx\}`\}/);
  assert.match(panelSrc, /data-testid="member-detail-pin-input"/);
  assert.match(panelSrc, /data-testid="member-detail-pin-keypad"/);
  assert.match(panelSrc, /\[1, 2, 3, 4, 5, 6, 7, 8, 9\]\.map/);
  assert.match(panelSrc, /data-testid="member-detail-pin-key-0"/);
  assert.match(panelSrc, /data-testid="member-detail-pin-clear"/);
  assert.match(panelSrc, /data-testid="member-detail-pin-backspace"/);
  assert.match(panelSrc, /data-testid="member-detail-pin-confirm"/);
  assert.match(panelSrc, /disabled=\{pinLoading \|\| !isValidStaffPin\(pinValue\)\}/);
  assert.match(panelSrc, /data-testid="member-detail-id-view-pin-keypad"/);
  assert.match(panelSrc, /data-testid="member-detail-id-view-pin-key-0"/);
  assert.match(panelSrc, /data-testid="member-detail-id-view-pin-clear"/);
  assert.match(panelSrc, /data-testid="member-detail-id-view-pin-backspace"/);
  assert.match(panelSrc, /disabled=\{idViewPinLoading \|\| !isValidStaffPin\(idViewPin\)\}/);
  assert.match(panelSrc, /window\.addEventListener\('keydown', onPinModalKeyDown\)/);
  assert.match(panelSrc, /window\.removeEventListener\('keydown', onPinModalKeyDown\)/);
  assert.match(panelSrc, /maxLength=\{6\}/);

  // Modal heading distinguishes Verify Staff PIN vs Manager PIN Required
  assert.match(panelSrc, /managerPinRequired \? 'Manager PIN Required' : 'Verify Staff PIN'/);

  // House Title Case verification for all PIN copy
  const newUiStrings = [
    'Verify Staff PIN',
    'Manager PIN Required',
    'Enter Your 4 To 6-Digit Staff PIN',
    'Enter 4 To 6-Digit Owner / Supervisor PIN',
    '4-6 Digit PIN',
    'Clear',
    'Delete Digit',
    'Confirm',
    'Server Error Checking PIN. Try Again.',
    'Too Many Attempts. Try Again Shortly.',
    'Manager Or Owner PIN Required For Restricted Changes',
    'Authorized Desk Staff PIN Required To Save Changes',
    'Insufficient Permissions - Manager Role Required For Restricted Changes',
    'Insufficient Permissions - Authorized Desk Role Required',
  ];
  for (const label of newUiStrings) {
    assert.ok(panelSrc.includes(label), `expected UI string in MemberDetailPanel.jsx: ${label}`);
    assert.deepEqual(notTitleCase(label), [], `expected House Title Case for: ${label}`);
  }
});

test('MemberDetailPanel sanitizePinDigits & isValidStaffPin accept 4-6 numeric digits for legacy bcrypt PIN compatibility', () => {
  const {
    PIN_MIN_LENGTH,
    PIN_MAX_LENGTH,
    PIN_REQUIRED_MESSAGE,
    ID_VIEW_PIN_REQUIRED_MESSAGE,
    sanitizePinDigits,
    isValidStaffPin,
  } = loadMemberPanelHelpers();

  assert.equal(PIN_MIN_LENGTH, 4);
  assert.equal(PIN_MAX_LENGTH, 6);
  assert.equal(PIN_REQUIRED_MESSAGE, 'Enter Your 4 To 6-Digit Staff PIN');
  assert.equal(ID_VIEW_PIN_REQUIRED_MESSAGE, 'Enter 4 To 6-Digit Owner / Supervisor PIN');

  assert.equal(sanitizePinDigits(''), '');
  assert.equal(sanitizePinDigits('12ab34'), '1234');
  assert.equal(sanitizePinDigits('123456'), '123456');
  assert.equal(sanitizePinDigits('12345678'), '123456');
  assert.equal(sanitizePinDigits('9-8-7-6-5'), '98765');
  assert.equal(sanitizePinDigits(null), '');

  for (const good of ['0000', '4829', '12345', '123456']) {
    assert.equal(isValidStaffPin(good), true, `expected valid 4-6 digit PIN for ${good}`);
  }
  for (const bad of ['', '1', '12', '123', '1234567', '123a', ' 1234', null, undefined, 1234]) {
    assert.equal(isValidStaffPin(bad), false, `expected invalid PIN for ${JSON.stringify(bad)}`);
  }
});

test('MemberDetailPanel verifyPinAndSave accepts 4-6 digit PINs, preserves digits on 5xx/429, never wipes id_number on cashier terminal (C2), and guards stale ABA races (C5)', async () => {
  const {
    PIN_REQUIRED_MESSAGE,
    isValidStaffPin,
    classifyMemberPinResponse,
    MANAGER_ROLES,
    CASHIER_VIEW_ROLES,
  } = loadMemberPanelHelpers();
  const verifyBlock = extractBraceBlock(panelSrc, 'const verifyPinAndSave = async () =>');

  const execVerify = async ({
    pinValue,
    fetchImpl,
    managerPinRequired = false,
    canViewIdImages = false,
    activeMember = { id: 'm-1', venue_id: 'v-1' },
    editForm = {},
    detailLoaded = true,
    mountedRef = { current: true },
    prevMemberIdRef = { current: 'm-1' },
    pinSaveReqIdRef = { current: 0 },
  }) => {
    let currentPin = pinValue;
    let errMsg = '';
    let loading = false;
    let saving = false;
    let fetchCalls = [];
    let fullMemberUpdated = null;
    let editingState = true;
    let modalOpen = true;
    const runner = new Function(
      'pinLoading', 'isValidStaffPin', 'PIN_REQUIRED_MESSAGE', 'pinValue', 'setPinError', 'setPinLoading', 'setSaving',
      'activeMember', 'getVenueId', 'commanderFetch', 'classifyMemberPinResponse', 'setPinValue',
      'managerPinRequired', 'MANAGER_ROLES', 'CASHIER_VIEW_ROLES', 'sanitizeDateField', 'sanitizeOptionalText',
      'editForm', 'detailLoaded', 'canViewIdImages', 'mountedRef', 'prevMemberIdRef', 'pinSaveReqIdRef',
      'extractError', 'apiData', 'setFullMember', 'onUpdate', 'setEditing', 'setShowPinModal',
      `return (async () => { ${verifyBlock}; await verifyPinAndSave(); })();`,
    );
    await runner(
      false,
      isValidStaffPin,
      PIN_REQUIRED_MESSAGE,
      pinValue,
      (m) => { errMsg = m; },
      (v) => { loading = v; },
      (v) => { saving = v; },
      activeMember,
      () => 'v-1',
      async (url, opts) => { fetchCalls.push({ url, opts }); return fetchImpl(url, opts); },
      classifyMemberPinResponse,
      (v) => { currentPin = v; },
      managerPinRequired,
      MANAGER_ROLES,
      CASHIER_VIEW_ROLES,
      (v) => (typeof v === 'string' && v.trim() ? v.trim() : null),
      (v) => (typeof v === 'string' && v.trim() ? v.trim() : null),
      editForm,
      detailLoaded,
      canViewIdImages,
      mountedRef,
      prevMemberIdRef,
      pinSaveReqIdRef,
      (_j, f) => f,
      (j) => j?.data || {},
      (m) => { fullMemberUpdated = m; },
      null,
      (v) => { editingState = v; },
      (v) => { modalOpen = v; },
    );
    return { currentPin, errMsg, loading, saving, fetchCalls, fullMemberUpdated, editingState, modalOpen };
  };

  // Rejects <4, >6, and non-numeric PINs before any network call
  for (const bad of ['', '12', '123', '1234567', '12ab']) {
    const out = await execVerify({ pinValue: bad, fetchImpl: async () => { throw new Error('must not fetch'); } });
    assert.equal(out.errMsg, 'Enter Your 4 To 6-Digit Staff PIN');
    assert.equal(out.fetchCalls.length, 0);
  }

  // Preserves entered 4-6 digits on HTTP 503 and HTTP 429 (including legacy 6-digit PIN)
  for (const [pin, status, body, expectedMsg] of [
    ['4829', 503, { success: false }, 'Server Error Checking PIN. Try Again.'],
    ['482915', 429, { success: false, error: 'Too Many PIN Attempts' }, 'Too Many PIN Attempts'],
  ]) {
    const out = await execVerify({
      pinValue: pin,
      fetchImpl: async () => ({ status, json: async () => body }),
    });
    assert.equal(out.fetchCalls.length, 1);
    assert.equal(out.currentPin, pin, `expected PIN preserved on HTTP ${status}`);
    assert.equal(out.errMsg, expectedMsg);
    assert.equal(out.loading, false);
    assert.equal(out.saving, false);
  }

  // Clears entered PIN on invalid PIN (401)
  const invalidOut = await execVerify({
    pinValue: '48291',
    fetchImpl: async () => ({ status: 401, json: async () => ({ success: false, error: 'Invalid PIN' }) }),
  });
  assert.equal(invalidOut.fetchCalls.length, 1);
  assert.equal(invalidOut.currentPin, '');
  assert.equal(invalidOut.errMsg, 'Invalid PIN');

  // C2 REGRESSION: Cashier terminal (canViewIdImages: false) with detailLoaded: true and blank editForm.id_number
  // saving with a manager override PIN MUST NOT send id_number: null in the PUT payload!
  const cashierOut = await execVerify({
    pinValue: '123456',
    canViewIdImages: false,
    detailLoaded: true,
    activeMember: { id: 'm-1', venue_id: 'v-1', id_number_masked: '****5227', has_id_on_file: true },
    editForm: { first_name: 'Alex', last_name: 'River', id_number: '', membership_tier: 'monthly' },
    managerPinRequired: true,
    fetchImpl: async (url) => {
      if (url.includes('/verify-pin')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ success: true, data: { valid: true, staff: { id: 'mgr-1', role: 'manager', sig: 'sig1' } } }),
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ success: true, data: { member: { id: 'm-1', first_name: 'Alex' } } }),
      };
    },
  });
  assert.equal(cashierOut.fetchCalls.length, 2);
  const putBody = JSON.parse(cashierOut.fetchCalls[1].opts.body);
  assert.equal('id_number' in putBody, false, 'cashier terminal must NEVER send id_number: null to wipe stored ID');
  assert.equal(cashierOut.editingState, false);
  assert.equal(cashierOut.modalOpen, false);

  // C5 REGRESSION: Switching members while verify-pin is in flight aborts PUT and never mutates new member state
  const prevMemberIdRef = { current: 'm-1' };
  const pinSaveReqIdRef = { current: 0 };
  const raceOut = await execVerify({
    pinValue: '4829',
    prevMemberIdRef,
    pinSaveReqIdRef,
    fetchImpl: async () => {
      // Simulate member switch before fetch settles
      prevMemberIdRef.current = 'm-2';
      pinSaveReqIdRef.current += 1;
      return {
        status: 200,
        ok: true,
        json: async () => ({ success: true, data: { valid: true, staff: { id: 's-1', role: 'manager', sig: 'sig1' } } }),
      };
    },
  });
  assert.equal(raceOut.fetchCalls.length, 1, 'stale member switch must abort before issuing PUT');
  assert.equal(raceOut.fullMemberUpdated, null);
});

test('MemberDetailPanel classifyMemberPinResponse and requiresManagerPinForEdit enforce 5xx digit preservation, 429 surfacing, and MANAGER_ROLES gating', () => {
  const {
    buildEditForm,
    CASHIER_VIEW_ROLES,
    MANAGER_ROLES,
    PIN_SERVER_ERROR_MESSAGE,
    requiresManagerPinForEdit,
    classifyMemberPinResponse,
  } = loadMemberPanelHelpers();

  // Role lists match server roleGuard.js
  assert.deepEqual(MANAGER_ROLES, ['owner', 'manager', 'admin']);
  assert.deepEqual(CASHIER_VIEW_ROLES, ['owner', 'manager', 'admin', 'gm', 'dualrate', 'floor', 'cashier']);

  // 5xx responses preserve digits and never treat 5xx as invalid PIN
  for (const status of [500, 502, 503, 504]) {
    const out = classifyMemberPinResponse(status, { success: false, error: 'Database Down' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'server_error');
    assert.equal(out.preservePin, true);
    assert.equal(out.error, PIN_SERVER_ERROR_MESSAGE);
    assert.equal(out.error, 'Server Error Checking PIN. Try Again.');
  }

  // 429 surfaces server rate-limit error message and preserves digits
  const rlWithMsg = classifyMemberPinResponse(429, {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too Many PIN Attempts - Wait 15 Minutes' },
  });
  assert.equal(rlWithMsg.ok, false);
  assert.equal(rlWithMsg.kind, 'rate_limited');
  assert.equal(rlWithMsg.preservePin, true);
  assert.equal(rlWithMsg.error, 'Too Many PIN Attempts - Wait 15 Minutes');

  const rlFallback = classifyMemberPinResponse(429, null);
  assert.equal(rlFallback.ok, false);
  assert.equal(rlFallback.kind, 'rate_limited');
  assert.equal(rlFallback.preservePin, true);
  assert.equal(rlFallback.error, 'Too Many Attempts. Try Again Shortly.');

  // Invalid PIN clears digits
  const invalidPin = classifyMemberPinResponse(200, { success: true, data: { valid: false, staff: null } });
  assert.equal(invalidPin.ok, false);
  assert.equal(invalidPin.kind, 'invalid_pin');
  assert.equal(invalidPin.preservePin, false);
  assert.equal(invalidPin.error, 'Invalid PIN');

  // Valid override PIN succeeds
  const validPin = classifyMemberPinResponse(200, {
    success: true,
    data: { valid: true, staff: { id: 's1', role: 'cashier', sig: 'abc', override: true } },
  });
  assert.equal(validPin.ok, true);
  assert.equal(validPin.kind, 'valid');
  assert.equal(validPin.pinData.staff.role, 'cashier');

  // Manager-only profile mutation detection
  const baseMember = {
    id: 'm1',
    first_name: 'Alex',
    last_name: 'River',
    phone: '555-0100',
    membership_tier: 'daily',
    membership_status: 'active',
  };
  const baseForm = buildEditForm(baseMember);

  // Ordinary desk edits do NOT require manager PIN
  assert.equal(requiresManagerPinForEdit(baseMember, { ...baseForm, phone: '555-0199', notes: 'VIP' }), false);

  // Reactivating an expired member does NOT require manager PIN
  const expiredMember = { ...baseMember, membership_status: 'expired' };
  assert.equal(
    requiresManagerPinForEdit(expiredMember, { ...buildEditForm(expiredMember), membership_status: 'active' }),
    false,
  );

  // Editing phone on an already-suspended member without touching status or tier does NOT require manager PIN
  const suspendedMember = { ...baseMember, membership_status: 'suspended' };
  assert.equal(
    requiresManagerPinForEdit(suspendedMember, { ...buildEditForm(suspendedMember), phone: '555-0200' }),
    false,
  );

  // Changing membership_tier DOES require manager PIN
  assert.equal(requiresManagerPinForEdit(baseMember, { ...baseForm, membership_tier: 'monthly' }), true);

  // Changing status to banned, suspended, or self_excluded DOES require manager PIN
  assert.equal(requiresManagerPinForEdit(baseMember, { ...baseForm, membership_status: 'banned' }), true);
  assert.equal(requiresManagerPinForEdit(baseMember, { ...baseForm, membership_status: 'suspended' }), true);
  assert.equal(requiresManagerPinForEdit(baseMember, { ...baseForm, membership_status: 'self_excluded' }), true);

  // Lifting a ban, suspension, or self-exclusion DOES require manager PIN
  const bannedMember = { ...baseMember, membership_status: 'banned' };
  assert.equal(
    requiresManagerPinForEdit(bannedMember, { ...buildEditForm(bannedMember), membership_status: 'active' }),
    true,
  );
  assert.equal(
    requiresManagerPinForEdit(suspendedMember, { ...buildEditForm(suspendedMember), membership_status: 'active' }),
    true,
  );
  const excludedMember = { ...baseMember, membership_status: 'self_excluded' };
  assert.equal(
    requiresManagerPinForEdit(excludedMember, { ...buildEditForm(excludedMember), membership_status: 'active' }),
    true,
  );

  // Direct balance mutations require manager PIN
  assert.equal(requiresManagerPinForEdit(baseMember, { ...baseForm, time_balance_minutes: 600 }), true);
  assert.equal(requiresManagerPinForEdit(baseMember, { ...baseForm, comp_balance: 25 }), true);

  // Confirm cashier/floor/dualrate/gm are rejected by MANAGER_ROLES for restricted edits
  for (const nonMgr of ['cashier', 'floor', 'dualrate', 'gm', 'dealer', 'brush', 'security']) {
    assert.equal(MANAGER_ROLES.includes(nonMgr), false, `${nonMgr} must not pass MANAGER_ROLES`);
  }
  for (const mgr of ['owner', 'manager', 'admin']) {
    assert.equal(MANAGER_ROLES.includes(mgr), true, `${mgr} must pass MANAGER_ROLES`);
  }
});
