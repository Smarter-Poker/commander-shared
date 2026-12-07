// The "Create Your Club Page" reminder never opens over working screens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');
const block = source.split('// club-page-reminder:start')[1].split('// club-page-reminder:end')[0];
const shouldOffer = new Function(`${block}; return shouldOfferClubPageReminder;`)();
const NOW = Date.parse('2026-12-06T18:00:00Z');
const DAY = 86400000;

test('offered to a manager on the dashboard only', () => {
  assert.equal(shouldOffer({ role: 'manager', pathname: '/commander/dashboard', lastDismissed: null, now: NOW }), true);
  for (const pathname of ['/commander/cashier', '/commander/floor', '/commander/waitlist/desk']) {
    assert.equal(shouldOffer({ role: 'owner', pathname, lastDismissed: null, now: NOW }), false);
  }
});

test('never offered to floor, cashier or dealer roles', () => {
  for (const role of ['dealer', 'floor', 'cashier', 'staff', '', undefined]) {
    assert.equal(shouldOffer({ role, pathname: '/commander/dashboard', lastDismissed: null, now: NOW }), false);
  }
});

test('Remind Me Later holds for seven days', () => {
  const args = { role: 'owner', pathname: '/commander/dashboard', now: NOW };
  assert.equal(shouldOffer({ ...args, lastDismissed: new Date(NOW - 6 * DAY).toISOString() }), false);
  assert.equal(shouldOffer({ ...args, lastDismissed: new Date(NOW - 8 * DAY).toISOString() }), true);
});

test('the dialog opens only through the gate', () => {
  assert.equal((source.match(/setShowClubPagePopup\(true\)/g) || []).length, 1);
  assert.match(source, /if \(reminderAllowed\) setShowClubPagePopup\(true\)/);
});
