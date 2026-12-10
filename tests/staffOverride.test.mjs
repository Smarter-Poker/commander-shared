// Manager override at a lower-role terminal (QA wave 2, 2026-12-07, D-1).
import test from 'node:test';
import assert from 'node:assert/strict';

function install(pathname) {
  const mk = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  globalThis.window = { location: { pathname }, sessionStorage: mk() };
  globalThis.localStorage = mk();
  return globalThis.window;
}

test('override speaks for its page family only, and only until it expires', async () => {
  const win = install('/commander/staff');
  const o = await import(`../src/lib/commander/staffOverride.js?t=${Math.random()}`);
  const auth = await import(`../src/lib/commander/clientAuth.js?t=${Math.random()}`);
  localStorage.setItem('commander_staff', JSON.stringify({ id: 'f', role: 'floor' }));
  assert.equal(JSON.parse(auth.getStaffSession()).role, 'floor');
  o.saveStaffOverride({ id: 'm', role: 'manager' }, '/commander/staff');
  assert.equal(JSON.parse(auth.getStaffSession()).role, 'manager');
  win.location.pathname = '/commander/cashier';
  assert.equal(JSON.parse(auth.getStaffSession()).role, 'floor');
  win.location.pathname = '/commander/staff';
  assert.equal(o.readStaffOverride('/commander/staff', Date.now() + o.OVERRIDE_TTL_MS + 1), null);
  assert.equal(JSON.parse(auth.getStaffSession()).role, 'floor');
  delete globalThis.window;
});

test('switching venue retires a manager override on the same sensitive page', async () => {
  install('/commander/staff');
  const o = await import('../src/lib/commander/staffOverride.js');
  localStorage.setItem('commander_staff', JSON.stringify({ venue_id: 10 }));
  o.saveStaffOverride({ venue_id: 10, role: 'manager' }, '/commander/staff');
  assert.equal(o.readStaffOverride().session.venue_id, 10);
  localStorage.setItem('commander_staff', JSON.stringify({ venue_id: 20 }));
  assert.equal(o.readStaffOverride(), null);
  assert.equal(window.sessionStorage.getItem(o.STAFF_OVERRIDE_KEY), null);
});
