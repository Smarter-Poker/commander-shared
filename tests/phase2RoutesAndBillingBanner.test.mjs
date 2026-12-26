import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  NAV_ROUTE_FEATURES,
  canAccessRoute,
  evaluateSubscriptionLiveShiftAccess,
} from '../src/lib/commander/tierConfig.js';
import {
  SENSITIVE_ROUTES,
  isSensitiveRoute,
  sensitiveRootFor,
} from '../src/lib/commander/roleAccess.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LAYOUT_SRC = readFileSync(
  join(HERE, '..', 'src/components/commander/shared/CommanderLayout.jsx'),
  'utf8'
);

test('Phase 2 routes are registered in NAV_ROUTE_FEATURES and SENSITIVE_ROUTES', () => {
  assert.equal(NAV_ROUTE_FEATURES['/commander/enterprise'], 'reports');
  assert.equal(NAV_ROUTE_FEATURES['/commander/reports/loss-prevention'], 'reports');
  assert.equal(NAV_ROUTE_FEATURES['/commander/displays/service-queue'], 'tv_displays');

  assert.equal(canAccessRoute('home_game', '/commander/enterprise'), false);
  assert.equal(canAccessRoute('charity', '/commander/enterprise'), true);
  assert.equal(canAccessRoute('club', '/commander/reports/loss-prevention'), true);
  assert.equal(canAccessRoute('charity', '/commander/displays/service-queue'), true);

  assert.ok(SENSITIVE_ROUTES.includes('/commander/enterprise'));
  assert.equal(isSensitiveRoute('/commander/enterprise'), true);
  assert.equal(isSensitiveRoute('/commander/reports/loss-prevention'), true);
  assert.equal(sensitiveRootFor('/commander/reports/loss-prevention'), '/commander/reports');
});

test('CommanderLayout wires 72-hour Live-Shift Billing Grace banner via evaluateSubscriptionLiveShiftAccess', () => {
  assert.match(LAYOUT_SRC, /evaluateSubscriptionLiveShiftAccess/);
  assert.match(LAYOUT_SRC, /data-testid="live-shift-billing-grace-banner"/);
  assert.match(LAYOUT_SRC, /72h Live-Shift Protection Active/);

  const nowMs = Date.parse('2026-12-26T18:00:00Z');
  const pastDue2hAgo = new Date(nowMs - 2 * 3600 * 1000).toISOString();
  const verdict = evaluateSubscriptionLiveShiftAccess({
    subscriptionStatus: 'past_due',
    pastDueSince: pastDue2hAgo,
    route: '/commander/tables',
    nowMs,
  });
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.inGrace, true);
  assert.equal(verdict.showBillingBanner, true);
});
