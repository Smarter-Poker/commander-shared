/**
 * Forensic hardening regression tests for:
 *   1. CommanderLayout.jsx:
 *      - `x-staff-session` attachment on POST /api/commander/staff/verify-pin
 *      - `cmd_verified_pin_` & `commander.card_adj.` sweep on override expiry & endOverride
 *      - Full hardened `handleLogout` (pin-logout, signOut `{ error }` check,
 *        platform auth + Commander localStorage/sessionStorage purge,
 *        `commander_explicit_logout = '1'`, IndexedDB & SW cache purge)
 *   2. MemberDetailPanel.jsx:
 *      - `purpose: 'override'` on POST /api/commander/staff/verify-pin
 *      - HTTP >= 500 handling preserving entered PIN digits & House Title Case copy
 *      - HTTP === 429 rate-limit error surfacing
 *      - Accurate PIN modal heading ('Verify Staff PIN' vs 'Manager PIN Required')
 *        and pre-submit `MANAGER_ROLES` enforcement on tier/banned/suspended/balance edits
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const LAYOUT_PATH = fileURLToPath(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url));
const PANEL_PATH = fileURLToPath(new URL('../src/components/commander/members/MemberDetailPanel.jsx', import.meta.url));

const layoutSrc = fs.readFileSync(LAYOUT_PATH, 'utf8');
const panelSrc = fs.readFileSync(PANEL_PATH, 'utf8');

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
      PIN_SERVER_ERROR_MESSAGE,
      PIN_RATE_LIMIT_FALLBACK,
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

test('CommanderLayout attaches x-staff-session on verify-pin and uses isolated staff budget', () => {
  const pinSubmitBlock = extractBraceBlock(layoutSrc, 'const handlePinSubmit = async () =>');
  assert.match(pinSubmitBlock, /localStorage\.getItem\('commander_staff'\)/);
  assert.match(pinSubmitBlock, /pinHeaders\['x-staff-session'\] = rawStaff/);
  assert.match(pinSubmitBlock, /fetch\('\/api\/commander\/staff\/verify-pin',\s*\{\s*method:\s*'POST',\s*headers:\s*pinHeaders,/);
  assert.match(pinSubmitBlock, /purpose:\s*'override'/);
});

test('CommanderLayout sweeps cmd_verified_pin_ and commander.card_adj. in both override expiry and endOverride', () => {
  const sweepBlock = extractBraceBlock(layoutSrc, 'const clearOverridePinCaches = () =>');
  assert.match(sweepBlock, /k\.startsWith\('cmd_verified_pin_'\)/);
  assert.match(sweepBlock, /k\.startsWith\('commander\.card_adj\.'\)/);
  assert.match(sweepBlock, /sessionStorage\.removeItem\(k\)/);

  const expiryEffectStart = layoutSrc.indexOf('if (!override?.expires_at) return undefined;');
  assert.ok(expiryEffectStart > -1, 'override expiry effect must exist');
  const expiryEffectSlice = layoutSrc.slice(expiryEffectStart, layoutSrc.indexOf('const endOverride = () =>', expiryEffectStart));
  assert.match(expiryEffectSlice, /clearStaffOverride\(\)/);
  assert.match(expiryEffectSlice, /clearOverridePinCaches\(\)/);

  const endOverrideBlock = extractBraceBlock(layoutSrc, 'const endOverride = () =>');
  assert.match(endOverrideBlock, /clearStaffOverride\(\)/);
  assert.match(endOverrideBlock, /clearOverridePinCaches\(\)/);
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

  const runner = new Function(
    'signingOutRef', 'fetch', 'supabase', 'localStorage', 'sessionStorage', 'window', 'navigator', 'console',
    `return (async () => { ${logoutBlock}; await handleLogout(); await handleLogout(); })();`,
  );
  await runner(signingOutRef, mockFetch, mockSupabase, localStore, sessionStore, mockWindow, mockNavigator, mockConsole);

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

  // IndexedDB, Cache Storage, Service Worker, and redirect all ran
  assert.deepEqual(deletedDbs, ['commander_offline_v1']);
  assert.deepEqual(deletedCaches, ['commander-v1', 'static-v2']);
  assert.deepEqual(swMessages, [{ type: 'COMMANDER_PURGE_CACHES' }]);
  assert.equal(mockWindow.location.href, '/commander/login');
});

test('MemberDetailPanel sends purpose: override on verify-pin, distinguishes 5xx/429, preserves digits on 5xx, and renders accurate House Title Case PIN headings', () => {
  assert.doesNotMatch(panelSrc, /[\u2014\u2013]/, 'MemberDetailPanel must have zero em/en dashes');
  assert.doesNotMatch(panelSrc, /\p{Extended_Pictographic}/u, 'MemberDetailPanel must have zero emoji');
  assert.doesNotMatch(panelSrc, /window\.open\s*\(/, 'MemberDetailPanel must not call window.open(');

  const verifyBlock = extractBraceBlock(panelSrc, 'const verifyPinAndSave = async () =>');
  assert.match(verifyBlock, /\/api\/commander\/staff\/verify-pin/);
  assert.match(verifyBlock, /purpose:\s*'override'/);
  assert.match(verifyBlock, /classifyMemberPinResponse\(pinRes\.status,\s*pinJson\)/);
  assert.match(verifyBlock, /if \(!pinCheck\.preservePin\) setPinValue\(''\)/);
  assert.match(verifyBlock, /const allowedRoles = managerPinRequired \? MANAGER_ROLES : CASHIER_VIEW_ROLES/);

  // Modal heading distinguishes Verify Staff PIN vs Manager PIN Required
  assert.match(panelSrc, /managerPinRequired \? 'Manager PIN Required' : 'Verify Staff PIN'/);

  // House Title Case verification for all new PIN copy
  const newUiStrings = [
    'Verify Staff PIN',
    'Manager PIN Required',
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
