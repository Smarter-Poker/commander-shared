import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculateICM, calculateChipChop } from '../src/lib/commander/icm-utils.js';
import { buildFinalTableDealComparison } from '../src/lib/commander/tournamentOperationsWave5.js';
import { SENSITIVE_ROUTES, isSensitiveRoute, canRoleAccessRoute } from '../src/lib/commander/roleAccess.js';
import {
  NAV_ROUTE_FEATURES,
  canAccessRoute,
  resolveRouteFeatureKey,
  evaluateSubscriptionLiveShiftAccess,
  LIVE_SHIFT_GRACE_MS,
} from '../src/lib/commander/tierConfig.js';
import { brandingCacheKeyForVenue } from '../src/lib/commander/brandingCacheKey.js';
import {
  isSignedPlayerCardQr,
  normalizeSquadRecord,
  normalizeServiceRequestRecord,
  buildServiceRequestDetailsJson,
  normalizePlayerNotificationRow,
  normalizeSelfExclusionRequest,
} from '../src/lib/commander/playerApiContracts.js';

const sum = (arr) => arr.reduce((a, b) => a + b, 0);

test('C-06: calculateICM uses exact Malmuth-Harville DP across 3..10 handed final tables and sums to the penny', () => {
  const cases = [
    { stacks: [50000, 30000, 20000], prizes: [5000, 3000, 2000] },
    { stacks: [90000, 60000, 30000, 20000, 10000], prizes: [10000, 6000, 4000, 2500, 1500] },
    { stacks: [120000, 95000, 80000, 65000, 50000, 40000, 30000, 20000, 10000], prizes: [25000, 15000, 10000, 7000, 5200, 3900, 3000, 2300, 1800] },
    { stacks: new Array(10).fill(50000), prizes: [20000, 12000, 8000, 6000, 4500, 3500, 2700, 2100, 1700, 1500] },
  ];

  for (const c of cases) {
    const res = calculateICM(c.stacks, c.prizes);
    const totalEq = Math.round(sum(res.map((r) => r.equity)) * 100);
    const totalPool = Math.round(sum(c.prizes) * 100);
    assert.equal(totalEq, totalPool, `ICM sum must equal prize pool to the cent for ${c.stacks.length} players`);
  }

  // Slicing deeper already-busted places when full payout schedule is passed (e.g. clock-display.js)
  const threeLeftFromNinePaid = calculateICM([60000, 30000, 10000], [10000, 6000, 4000, 2500, 1500, 1000]);
  assert.equal(Math.round(sum(threeLeftFromNinePaid.map((r) => r.equity)) * 100), (10000 + 6000 + 4000) * 100);
});

test('C-06: calculateChipChop supports penny-exact min-cash floor and buildFinalTableDealComparison runs exact ICM at 9-handed', () => {
  const chopWithFloor = calculateChipChop([80000, 15000, 5000], [10000, 6000, 4000]);
  assert.equal(Math.round(sum(chopWithFloor.map((r) => r.chop)) * 100), 20000 * 100);
  // Short stack must never get less than 3rd place min-cash ($4,000) when prizes array is supplied
  assert.ok(chopWithFloor[2].chop >= 4000, `short stack chop ${chopWithFloor[2].chop} >= $4000 min-cash`);

  const deal9 = buildFinalTableDealComparison({
    players: [90, 80, 70, 60, 50, 40, 30, 20, 10].map((c, i) => ({ player_id: `p${i}`, chips: c * 1000 })),
    remainingPayouts: [25000, 15000, 10000, 7000, 5200, 3900, 3000, 2300, 1800],
    leftToPlayPct: 0,
  });
  assert.equal(deal9.penny_exact_verified, true);
  // ICM must compress big stack below raw chip chop on 9-handed table
  assert.ok(deal9.rows[0].icm_payout < deal9.rows[0].chip_chop_payout);
  assert.ok(deal9.rows[8].icm_payout > deal9.rows[8].chip_chop_payout);
});

test('H-03 & Route Registry: /commander/arena-ledger is PIN-sensitive and charity+ tier-gated, and dynamic subroutes inherit tier gates', () => {
  assert.ok(SENSITIVE_ROUTES.includes('/commander/arena-ledger'));
  assert.equal(isSensitiveRoute('/commander/arena-ledger'), true);
  assert.equal(isSensitiveRoute('/commander/system-info'), true);
  assert.equal(NAV_ROUTE_FEATURES['/commander/arena-ledger'], 'reports');
  assert.equal(canAccessRoute('home_game', '/commander/arena-ledger'), false);
  assert.equal(canAccessRoute('charity', '/commander/arena-ledger'), true);
  assert.equal(resolveRouteFeatureKey('/commander/reports/revenue?range=today'), 'reports');
  assert.equal(canAccessRoute('home_game', '/commander/reports/revenue?range=today'), false);
  assert.equal(canAccessRoute('home_game', '/commander/td/123/payouts'), true);
  assert.equal(canRoleAccessRoute('floor', '/commander/dealers'), true);
  assert.equal(canRoleAccessRoute('floor', '/commander/arena-ledger'), false);
});

test('Tier 1 Billing Shield: 72-hour Live-Shift Grace Mode never locks live cashier, close-day, or running TD screens mid-shift', () => {
  const now = Date.parse('2026-12-25T22:00:00Z');
  const twoHoursPastDue = new Date(now - 2 * 3600 * 1000).toISOString();
  const fiveDaysPastDue = new Date(now - (LIVE_SHIFT_GRACE_MS + 48 * 3600 * 1000)).toISOString();

  const withinGrace = evaluateSubscriptionLiveShiftAccess({
    subscriptionStatus: 'past_due',
    pastDueSince: twoHoursPastDue,
    route: '/commander/promotions',
    nowMs: now,
  });
  assert.equal(withinGrace.allowed, true);
  assert.equal(withinGrace.inGrace, true);
  assert.equal(withinGrace.showBillingBanner, true);

  const expiredNonShift = evaluateSubscriptionLiveShiftAccess({
    subscriptionStatus: 'past_due',
    pastDueSince: fiveDaysPastDue,
    route: '/commander/promotions',
    nowMs: now,
  });
  assert.equal(expiredNonShift.allowed, false);

  for (const criticalRoute of ['/commander/cashier', '/commander/close-day', '/commander/td/abc/payouts', '/commander/reports/tax-compliance']) {
    const shiftCont = evaluateSubscriptionLiveShiftAccess({
      subscriptionStatus: 'past_due',
      pastDueSince: fiveDaysPastDue,
      route: criticalRoute,
      nowMs: now,
    });
    assert.equal(shiftCont.allowed, true, `${criticalRoute} must never lock mid-shift`);
    assert.equal(shiftCont.protectedShiftContinuity, true);
  }
});

test('H-26, L-12, M-02 & Shared Cross-Origin Player Contracts', () => {
  const venueCardSrc = readFileSync(new URL('../src/components/commander/player/VenueCard.jsx', import.meta.url), 'utf8');
  assert.match(venueCardSrc, /\/hub\/commander\/venues\/\$\{venue\.id\}/);
  assert.doesNotMatch(venueCardSrc, /\/hub\/commander\/venue\/\$\{venue\.id\}/);

  const lbSrc = readFileSync(new URL('../src/components/commander/leaderboards/LeaderboardDisplay.jsx', import.meta.url), 'utf8');
  assert.match(lbSrc, /is_me === true/);

  assert.equal(brandingCacheKeyForVenue(42), 'commander_branding:42');
  assert.equal(brandingCacheKeyForVenue(null), 'commander_branding');

  assert.equal(isSignedPlayerCardQr('CMDPLR1.11111111-2222-3333-4444-555555555555.1766700000.0123456789abcdef0123456789abcdef'), true);
  assert.equal(isSignedPlayerCardQr('eyJwaWQiOiIxMjMifQ=='), false);

  const detailsJson = buildServiceRequestDetailsJson({ details: 'Black coffee, no sugar', table_number: 7, seat_number: 3 });
  assert.deepEqual(detailsJson, { note: 'Black coffee, no sugar', table_number: 7, seat_number: 3 });
  const normReq = normalizeServiceRequestRecord({ id: 'r1', details: detailsJson });
  assert.equal(normReq.detail_text, 'Black coffee, no sugar');
  assert.equal(normReq.table_number, 7);
  assert.equal(normReq.seat_number, 3);

  const squad = normalizeSquadRecord({ id: 's1', leader_id: 'u1', group_status: 'forming', poker_venues: { name: 'Texas Card House' }, members: [{ user_id: 'u1', member_status: 'confirmed' }] }, 'u1');
  assert.equal(squad.status, 'forming');
  assert.equal(squad.is_leader, true);
  assert.equal(squad.venue_name, 'Texas Card House');
  assert.equal(squad.members[0].status, 'confirmed');

  const perm = normalizeSelfExclusionRequest({ exclusion_type: 'permanent', duration_days: null });
  assert.equal(perm.ok, true);
  assert.equal(perm.expires_at, null);

  const notif = normalizePlayerNotificationRow({ id: 'n1', notification_type: 'seat_called', poker_venues: { name: 'Lodge' } });
  assert.equal(notif.type, 'seat_called');
  assert.equal(notif.venue_name, 'Lodge');
});

test('Player card accepts the Commander 24-character base64url signature shape', () => {
  const prefix = 'CMDPLR1.11111111-2222-3333-4444-555555555555.1234567.';
  const signature = 'aZ_-0123456789abcdefghij';
  assert.equal(isSignedPlayerCardQr(prefix + signature), true);
  for (const invalid of ['', signature.slice(1), signature + 'a', signature.replace('_', '/')]) {
    assert.equal(isSignedPlayerCardQr(prefix + invalid), false);
  }
  assert.equal(isSignedPlayerCardQr(prefix.replace('11111111', '--------') + signature), false);
});
