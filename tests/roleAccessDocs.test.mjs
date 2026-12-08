import test from 'node:test';
import assert from 'node:assert/strict';
import { ROLE_ROUTE_ACCESS, canRoleAccessRoute, isSensitiveRoute } from '../src/lib/commander/roleAccess.js';
import { pinGateOutcome } from '../src/lib/commander/pinGateResponse.js';
import { readFileSync } from 'node:fs';

test('every role can read the docs, including the Staff Guide', () => {
  for (const role of Object.keys(ROLE_ROUTE_ACCESS)) {
    for (const p of ['/commander/docs', '/commander/docs/staff-guide', '/commander/docs/troubleshooting']) {
      assert.equal(canRoleAccessRoute(role, p), true, `${role} ${p}`);
    }
  }
  assert.equal(isSensitiveRoute('/commander/docs/staff-guide'), false);
});

test('station-setup roles reach Downloads', () => {
  for (const role of ['owner', 'manager', 'dualrate', 'floor']) assert.equal(canRoleAccessRoute(role, '/commander/downloads'), true, role);
});

test('the PIN gate tells a wrong PIN, a rate limit and a fault apart', () => {
  assert.equal(pinGateOutcome(200, { data: { staff: { role: 'manager' } } }).outcome, 'granted');
  assert.equal(pinGateOutcome(200, { data: { valid: false, staff: null } }).outcome, 'wrong_pin');
  const t = pinGateOutcome(429, { error: { code: 'RATE', message: 'Too Many Attempts. Try Again In 40s.' } });
  assert.deepEqual(t, { outcome: 'throttled', message: 'Too Many Attempts. Try Again In 40s.' });
  assert.equal(pinGateOutcome(500, {}).outcome, 'error');
  for (const s of [200, 401, 429, 500]) assert.equal(typeof pinGateOutcome(s, { error: { message: 'x' } }).message, 'string');
});

test('CommanderLayout routes verify-pin answers through pinGateOutcome and never renders data.error raw', () => {
  const src = readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');
  assert.match(src, /pinGateOutcome\(res\.status, data\)/);
  assert.doesNotMatch(src, /if \(!res\.ok\) throw new Error\(`Request Failed/);
  assert.doesNotMatch(src, /setPinError\(data\.error/);
});
