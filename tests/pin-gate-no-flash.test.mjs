/**
 * Regression tests for the Club Commander PIN / Security Gate flash fix (2026-12-12).
 *
 * Previously CommanderLayout initialized `routeBlocked` to `true` and rendered
 * `.cmd-pin-gate-overlay` whenever `routeBlocked` was truthy, causing every
 * Commander page to emit the PIN gate in SSR HTML and flash it during hydration
 * and every client-side navigation — even when the Security Gate was turned off
 * or on non-sensitive routes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  resolveRouteGate,
  isPublicDocOrSetupRoute,
  SECURITY_GATE_STORAGE_KEY,
  SUBSCRIPTION_UPDATED_EVENT,
} from '../src/lib/commander/routeGate.js';

const layoutSrc = readFileSync(
  new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url),
  'utf8',
);

const OWNER = { user_id: 'u1', venue_id: 42, role: 'owner' };
const MANAGER = { user_id: 'u2', venue_id: 42, role: 'manager' };
const DEALER = { id: 's1', venue_id: 42, role: 'dealer' };

test('resolveRouteGate: exempt routes are allowed immediately with no settings sync', () => {
  for (const path of ['/commander/dashboard', '/commander/login', '/commander', '/commander/dashboard?x=1#top']) {
    assert.deepEqual(
      resolveRouteGate({ path, staff: null, securityGateSetting: null, unlocked: false, liveOverride: null }),
      { status: 'allowed', needsSettingsSync: false, reason: 'exempt' },
    );
  }
});

test('resolveRouteGate: when security gate is off, sensitive routes for authorized roles are allowed synchronously without flash or sync', () => {
  for (const path of ['/commander/settings', '/commander/settings#security', '/commander/reports', '/commander/reports/revenue', '/commander/staff', '/commander/close-day', '/commander/exports', '/commander/analytics']) {
    assert.deepEqual(
      resolveRouteGate({ path, staff: OWNER, securityGateSetting: 'off', unlocked: false, liveOverride: null }),
      { status: 'allowed', needsSettingsSync: false, reason: 'role_allowed' },
      `expected ${path} allowed when security gate is off`,
    );
  }
});

test('resolveRouteGate: non-sensitive routes for authorized roles are allowed synchronously regardless of security gate setting', () => {
  for (const setting of ['on', 'off', null]) {
    assert.deepEqual(
      resolveRouteGate({ path: '/commander/tables', staff: OWNER, securityGateSetting: setting, unlocked: false, liveOverride: null }),
      { status: 'allowed', needsSettingsSync: false, reason: 'role_allowed' },
    );
  }
});

test('resolveRouteGate: uncached security gate on a sensitive route holds fail-closed checking state and requests authoritative server sync (no premature PIN flash)', () => {
  for (const setting of [null, undefined, '']) {
    assert.deepEqual(
      resolveRouteGate({ path: '/commander/settings', staff: OWNER, securityGateSetting: setting, unlocked: false, liveOverride: null }),
      { status: 'checking', needsSettingsSync: true, reason: 'settings_uncached' },
    );
  }
});

test('resolveRouteGate: cached security gate ON blocks sensitive routes until unlocked, and allows immediately once unlocked', () => {
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/settings', staff: MANAGER, securityGateSetting: 'on', unlocked: false, liveOverride: null }),
    { status: 'blocked', needsSettingsSync: true, reason: 'sensitive_gate_on' },
  );
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/settings', staff: MANAGER, securityGateSetting: 'on', unlocked: true, liveOverride: null }),
    { status: 'allowed', needsSettingsSync: false, reason: 'pin_unlocked' },
  );
});

test('resolveRouteGate: unauthorized roles remain blocked even when security gate is off, unless a live manager override is active', () => {
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/settings', staff: DEALER, securityGateSetting: 'off', unlocked: false, liveOverride: null }),
    { status: 'blocked', needsSettingsSync: false, reason: 'role_denied' },
  );
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/settings', staff: DEALER, securityGateSetting: 'on', unlocked: false, liveOverride: null }),
    { status: 'blocked', needsSettingsSync: false, reason: 'role_denied' },
  );
  // Forged pin_unlock flag without role access or live override must NOT unlock
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/settings', staff: DEALER, securityGateSetting: 'on', unlocked: true, liveOverride: null }),
    { status: 'blocked', needsSettingsSync: false, reason: 'role_denied' },
  );
  // Live manager override grants access when unlocked (or gate off)
  const override = { session: { role: 'manager' }, expires_at: Date.now() + 60_000 };
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/settings', staff: DEALER, securityGateSetting: 'off', unlocked: false, liveOverride: override }),
    { status: 'allowed', needsSettingsSync: false, reason: 'role_allowed' },
  );
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/settings', staff: DEALER, securityGateSetting: 'on', unlocked: true, liveOverride: override }),
    { status: 'allowed', needsSettingsSync: false, reason: 'pin_unlocked' },
  );
});

test('resolveRouteGate: missing staff session fails closed on staff routes but allows public setup/docs routes', () => {
  assert.deepEqual(
    resolveRouteGate({ path: '/commander/tables', staff: null, securityGateSetting: 'off', unlocked: false, liveOverride: null }),
    { status: 'blocked', needsSettingsSync: false, reason: 'no_staff' },
  );
  for (const path of ['/commander/downloads', '/commander/install', '/commander/docs', '/commander/docs/staff-guide', '/commander/docs/troubleshooting?q=1#top']) {
    assert.equal(isPublicDocOrSetupRoute(path), true, path);
    assert.deepEqual(
      resolveRouteGate({ path, staff: null, securityGateSetting: null, unlocked: false, liveOverride: null }),
      { status: 'allowed', needsSettingsSync: false, reason: 'public_doc_setup' },
      `expected ${path} allowed without staff session`,
    );
  }
  assert.equal(isPublicDocOrSetupRoute('/commander/tables'), false);
  assert.equal(isPublicDocOrSetupRoute('/commander/settings'), false);
  assert.equal(SUBSCRIPTION_UPDATED_EVENT, 'commander:subscription-updated');
});

test('CommanderLayout guards sidebar tier locks with tierKnown, syncs subscription updates, and redirects logged-out staff routes to login', () => {
  assert.match(layoutSrc, /const isLocked = tierKnown && !canAccessRoute\(currentTier, item\.href\);/);
  assert.match(layoutSrc, /const allowed = !tierKnown \|\| canAccessRoute\(currentTier, item\.href\);/);
  assert.match(layoutSrc, /\{tierKnown && \(\s*<div className="cmd-menu-tier-badge">/);
  assert.match(layoutSrc, /e\.key === 'commander_subscription'/);
  assert.match(layoutSrc, /addEventListener\(SUBSCRIPTION_UPDATED_EVENT, syncTier\)/);
  assert.match(layoutSrc, /if \(isPublicDocOrSetupRoute\(path\)\)/);
  assert.match(layoutSrc, /router\.replace\('\/commander\/login'\)/);
});

test('CommanderLayout never defaults the PIN gate to visible and stays fail-closed during checking', () => {
  assert.doesNotMatch(layoutSrc, /useState\(true\)\s*;?\s*\/\/\s*Default BLOCKED/);
  assert.match(layoutSrc, /useState\(['"]checking['"]\)/);
  assert.match(layoutSrc, /gateStatus === ['"]blocked['"] && \(/);
  assert.match(layoutSrc, /gateStatus !== ['"]allowed['"] \? null : \(/);
  assert.match(layoutSrc, /useIsomorphicLayoutEffect/);
  // Slow settings sync when already blocked must not wipe pinInput or re-block an unlock
  assert.match(layoutSrc, /if \(verdict\.status === 'checking'\) blockRoute\(\);/);
  assert.match(layoutSrc, /!cancelled && verdict\.status === 'checking'/);
});

test('storeCommanderSession persists security_gate_enabled and clears stale gate cache when switching venues', async () => {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
  const sm = new Map();
  globalThis.sessionStorage = new Proxy(
    {
      getItem: (k) => (sm.has(k) ? sm.get(k) : null),
      setItem: (k, v) => sm.set(k, String(v)),
      removeItem: (k) => sm.delete(k),
    },
    {
      ownKeys: () => [...sm.keys()],
      getOwnPropertyDescriptor: (_, prop) => (sm.has(prop) ? { enumerable: true, configurable: true, value: sm.get(prop) } : undefined),
    },
  );

  const { storeCommanderSession } = await import(`../src/lib/commander/staffSession.js?pin=${Date.now()}`);

  storeCommanderSession({
    subscription: { venue_id: 10, venue: { name: 'Club A' } },
    staff_session: { user_id: 'u1', venue_id: 10, role: 'owner', session_ts: Date.now(), sig: 'sigA' },
    security_gate_enabled: false,
  });
  assert.equal(localStorage.getItem(SECURITY_GATE_STORAGE_KEY), 'off');
  sessionStorage.setItem('pin_unlock_/commander/settings', 'true');

  // Same-venue refresh without security_gate_enabled preserves current value and pin unlocks
  storeCommanderSession({
    subscription: { venue_id: 10, venue: { name: 'Club A' } },
    staff_session: { user_id: 'u1', venue_id: 10, role: 'owner', session_ts: Date.now(), sig: 'sigA2' },
  });
  assert.equal(localStorage.getItem(SECURITY_GATE_STORAGE_KEY), 'off');
  assert.equal(sessionStorage.getItem('pin_unlock_/commander/settings'), 'true');

  // Switching venues clears stale security gate cache AND prior club pin_unlock_* grants
  storeCommanderSession({
    subscription: { venue_id: 20, venue: { name: 'Club B' } },
    staff_session: { user_id: 'u1', venue_id: 20, role: 'owner', session_ts: Date.now(), sig: 'sigB' },
  });
  assert.equal(localStorage.getItem(SECURITY_GATE_STORAGE_KEY), null);
  assert.equal(sessionStorage.getItem('pin_unlock_/commander/settings'), null);

  // Explicit true writes 'on'
  storeCommanderSession({
    subscription: { venue_id: 20, venue: { name: 'Club B' } },
    staff_session: { user_id: 'u1', venue_id: 20, role: 'owner', session_ts: Date.now(), sig: 'sigB2' },
    security_gate_enabled: true,
  });
  assert.equal(localStorage.getItem(SECURITY_GATE_STORAGE_KEY), 'on');
});
