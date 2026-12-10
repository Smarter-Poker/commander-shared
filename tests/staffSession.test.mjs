/**
 * Client staff-session lifecycle (src/lib/commander/staffSession.js).
 * node:test, no dependencies - `npm test` runs it. Mirrors the consumer-side
 * suite in smarter-poker-commander/tests/unit/clientStaffSession.test.js so the
 * canonical copy of this module can never silently regress behind the vendored
 * one (the drift that let the 2026-09-03 login outage ship).
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}
let calls; let response; let events;
beforeEach(() => {
  globalThis.localStorage = fakeStorage();
  globalThis.sessionStorage = fakeStorage();
  globalThis.window = globalThis;
  globalThis.location = { origin: 'https://commander.smarter.poker', href: '', pathname: '/commander/dashboard' };
  globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail; } };
  events = []; globalThis.dispatchEvent = (e) => events.push(e);
  calls = [];
  response = () => ({ ok: true, status: 200, json: async () => ({ subscription: { venue_id: 77, venue: { name: 'Test Room' } }, staff_session: { user_id: 'u1', venue_id: 77, role: 'owner', session_ts: Date.now(), sig: 'server-sig' } }) });
  globalThis.fetch = async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization }); if (url.includes('/staff-session/renew')) return { ok: false, status: 401, json: async () => ({}) }; return response(); };
});
const load = () => import(`../src/lib/commander/staffSession.js?t=${Date.now()}${Math.random()}`);
const hub = () => localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: 'tok', user: { id: 'u1', email: 'a@b.c' } }));

test('unsigned / near-TTL sessions are unhealthy, signed fresh ones healthy, PIN sessions untouched', async () => {
  const m = await load();
  assert.equal(m.isStaffSessionHealthy(), false);
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner' }));
  assert.equal(m.isStaffSessionHealthy(), false);
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner', sig: 'x', session_ts: Date.now() - 6.6 * 86400e3 }));
  assert.equal(m.isStaffSessionHealthy(), false);
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner', sig: 'x', session_ts: Date.now() }));
  assert.equal(m.isStaffSessionHealthy(), true);
  localStorage.setItem('commander_staff', JSON.stringify({ id: 'row', venue_id: 77, role: 'floor', sig: 'x', session_ts: 1 }));
  assert.equal(m.isStaffSessionHealthy(), true);
});

test('refreshStaffSession re-mints once for concurrent callers and stores the server-signed session', async () => {
  const m = await load(); hub();
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner' }));
  const r = await Promise.all([m.refreshStaffSession(), m.refreshStaffSession(), m.refreshStaffSession()]);
  assert.deepEqual(r, [true, true, true]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/commander/check-subscription');
  assert.equal(calls[0].auth, 'Bearer tok');
  assert.equal(JSON.parse(localStorage.getItem('commander_staff')).sig, 'server-sig');
  assert.equal(events.length, 1);
  assert.equal(await m.refreshStaffSession(), false, 'cooldown');
  assert.equal(await m.refreshStaffSession({ force: true }), true);
});

test('refresh honours the venue the client is on, and never touches PIN sessions', async () => {
  const m = await load(); hub();
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 99, role: 'owner', sig: 'bad', session_ts: Date.now() }));
  await m.refreshStaffSession();
  // renew is attempted first (mock refuses), then the full path
  const sub = calls.find((c) => c.url.includes('check-subscription'));
  assert.equal(sub.body.preferred_venue_id, 99);
  localStorage.setItem('commander_staff', JSON.stringify({ id: 'row', venue_id: 77, role: 'floor', sig: 'x', session_ts: 1 }));
  assert.equal(await m.refreshStaffSession({ force: true }), false);
  assert.equal(calls.filter((c) => c.url.includes('check-subscription')).length, 1);
});

test('completeCommanderLogin stores and navigates; surfaces server errors; refuses without a token', async () => {
  const m = await load();
  assert.equal(await m.completeCommanderLogin({ id: 'u1', email: 'a@b.c' }, 'tok'), true);
  assert.equal(location.href, '/commander/dashboard');
  assert.equal(JSON.parse(localStorage.getItem('commander_staff')).sig, 'server-sig');
  response = () => ({ ok: false, status: 404, json: async () => ({}) });
  const r = await m.completeCommanderLogin({ id: 'u1' }, 'tok');
  assert.equal(r.ok, false); assert.match(r.error, /No Active Club Commander Subscription/);
  const r2 = await m.completeCommanderLogin({ id: 'u1' }, '');
  assert.equal(r2.ok, false);
});

test('a registered access-token provider beats the cached token; failures fall back', async () => {
  const m = await load(); hub();
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner' }));
  m.setAccessTokenProvider(async () => 'fresh-tok');
  assert.equal(await m.currentAccessToken(), 'fresh-tok');
  assert.equal(await m.refreshStaffSession({ force: true }), true);
  assert.equal(calls[0].auth, 'Bearer fresh-tok');
  m.setAccessTokenProvider(async () => { throw new Error('sdk not ready'); });
  assert.equal(await m.currentAccessToken(), 'tok');
  m.setAccessTokenProvider(null);
  assert.equal(await m.currentAccessToken(), 'tok');
});

test('refresh tries the DB-free renew first and falls back to check-subscription', async () => {
  const m = await load(); hub();
  const routes = { renew: () => ({ ok: true, status: 200, json: async () => ({ staff_session: { user_id: 'u1', venue_id: 77, role: 'owner', session_ts: Date.now(), sig: 'renewed' } }) }) };
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization }); return url.includes('/staff-session/renew') ? routes.renew() : response(); };
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner', sig: 'authentic', session_ts: Date.now() - 25 * 3600e3, venue_name: 'Room' }));
  assert.equal(await m.refreshStaffSession({ force: true }), true);
  assert.deepEqual(calls.map((c) => c.url), ['/api/commander/staff-session/renew']);
  assert.equal(JSON.parse(localStorage.getItem('commander_staff')).sig, 'renewed');
  assert.equal(JSON.parse(localStorage.getItem('commander_staff')).venue_name, 'Room');
  calls.length = 0; routes.renew = () => ({ ok: false, status: 401, json: async () => ({}) });
  assert.equal(await m.refreshStaffSession({ force: true }), true);
  assert.deepEqual(calls.map((c) => c.url), ['/api/commander/staff-session/renew', '/api/commander/check-subscription']);
  globalThis.fetch = orig;
});

test('storeCommanderSession preserves non-owner permissions and display_name without clobbering commander_remember', async () => {
  const m = await load();
  const nonOwner = m.storeCommanderSession({
    subscription: { venue_id: 77, billing_name: 'Club Owner LLC', venue: { name: 'Test Room' } },
    staff_session: {
      id: 'staff-1',
      user_id: 'u-floor',
      venue_id: 77,
      role: 'floor',
      display_name: 'Jane Floor',
      permissions: { manage_waitlist: true, manage_staff: false },
      session_ts: Date.now(),
      sig: 'sig-floor',
    },
    user: { id: 'u-floor', email: 'jane@club.test' },
  });
  assert.equal(nonOwner.display_name, 'Jane Floor');
  assert.deepEqual(nonOwner.permissions, { manage_waitlist: true, manage_staff: false });
  assert.equal(localStorage.getItem('commander_remember'), null, 'remember must not be forced on without remember: true');

  // Owner session falls back to OWNER_PERMISSIONS and subscription.billing_name
  const owner = m.storeCommanderSession({
    subscription: { venue_id: 77, billing_name: 'Club Owner LLC', venue: { name: 'Test Room' } },
    staff_session: { user_id: 'u-owner', venue_id: 77, role: 'owner', session_ts: Date.now(), sig: 'sig-owner' },
    user: { id: 'u-owner', email: 'owner@club.test' },
    remember: true,
  });
  assert.equal(owner.display_name, 'Club Owner LLC');
  assert.equal(owner.permissions.manage_staff, true);
  assert.equal(localStorage.getItem('commander_remember'), 'true');
});

test('background refreshStaffSession never overwrites an unticked commander_remember', async () => {
  const m = await load(); hub();
  localStorage.removeItem('commander_remember');
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner' }));
  assert.equal(await m.refreshStaffSession({ force: true }), true);
  assert.equal(localStorage.getItem('commander_remember'), null);

  // Explicit login sets commander_remember by default, and honours { remember: false }
  assert.equal(await m.completeCommanderLogin({ id: 'u1', email: 'a@b.c' }, 'tok'), true);
  assert.equal(localStorage.getItem('commander_remember'), 'true');
  assert.equal(await m.completeCommanderLogin({ id: 'u1', email: 'a@b.c' }, 'tok', { remember: false }), true);
  assert.equal(localStorage.getItem('commander_remember'), null);
});

test('an explicit account switch only stores the selected venue', async () => {
  const m = await load();
  localStorage.setItem('commander_active_venue_id', '12');
  const attempt = (id) => m.mintStaffSession('tok', { preferredVenueId: id, requirePreferredVenue: true });
  assert.equal((await attempt(99)).ok, false);
  assert.equal(localStorage.getItem('commander_active_venue_id'), '12');
  assert.equal(m.readStaffSession(), null);
  assert.equal((await attempt(77)).ok, true);
  assert.equal(m.readStaffSession().venue_id, 77);
});

test('a delayed silent refresh cannot overwrite a later club switch', async () => {
  const m = await load(); hub();
  const initial = { venue_id: 77, user_id: 'u1', role: 'owner', sig: 'initial', session_ts: Date.now() };
  for (const slowRoute of ['renew', 'check-subscription']) {
    localStorage.setItem('commander_staff', JSON.stringify(initial));
    let release, started;
    const pending = new Promise(resolve => { started = resolve; });
    globalThis.fetch = async url => {
      if (!url.endsWith(slowRoute)) return { ok: false };
      started();
      await new Promise(resolve => { release = resolve; });
      return { ok: true, json: async () => ({ subscription: { venue_id: 77 }, staff_session: initial }) };
    };
    const refresh = m.refreshStaffSession({ force: true });
    await pending;
    localStorage.setItem('commander_staff', JSON.stringify({ ...initial, venue_id: 88, sig: 'switched' }));
    release();
    assert.equal(await refresh, false);
    assert.equal(m.readStaffSession().venue_id, 88);
  }
});

test('silent refresh refuses a fallback account after access to the current club ends', async () => {
  const m = await load(); hub();
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 99 }));
  assert.equal(await m.refreshStaffSession({ force: true }), false);
  assert.equal(m.readStaffSession().venue_id, 99);
});
