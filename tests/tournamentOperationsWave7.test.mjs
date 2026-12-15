import test from 'node:test';
import assert from 'node:assert/strict';
import * as wave7 from '../src/lib/commander/tournamentOperationsWave7.js';

test('Wave 7: every exported function survives null, undefined, and empty inputs without throwing', () => {
  for (const [name, fn] of Object.entries(wave7)) {
    if (typeof fn !== 'function') continue;
    assert.doesNotThrow(() => fn(null), `${name}(null)`);
    assert.doesNotThrow(() => fn(undefined), `${name}(undefined)`);
    assert.doesNotThrow(() => fn({}), `${name}({})`);
  }
});

test('Wave 7 #1: Lifecycle SMS/Push cadence honors quiet hours & carrier suppression', () => {
  const quiet = wave7.buildTournamentLifecycleCadencePlan({
    tournamentName: 'Sunday Deepstack',
    stageId: 'pre_event_24h',
    localHour: 23,
    recipients: [{ player_id: 'p1', phone: '+15551234567' }],
  });
  assert.equal(quiet.quiet_hours_active, true);
  assert.equal(quiet.can_dispatch_now, false);

  const day = wave7.buildTournamentLifecycleCadencePlan({
    tournamentName: 'Sunday Deepstack',
    stageId: 'day2_bag_90m',
    localHour: 11,
    recipients: [
      { player_id: 'p1', phone: '+15551234567' },
      { player_id: 'p2', phone: '+15559876543', sms_suppressed: true },
    ],
  });
  assert.equal(day.can_dispatch_now, true);
  assert.equal(day.eligible_count, 1);
  assert.equal(day.suppressed_count, 1);
});

test('Wave 7 #2: RFID Feature-Table snapshot normalizer detects eliminations & chip sanity', () => {
  const snap = wave7.normalizeRfidFeatureTableSnapshot({
    source: 'pokergfx',
    tableNumber: 1,
    handNumber: 42,
    potSize: 50000,
    totalChipsExpected: 500000,
    boardCards: ['As', 'Kd', '7c'],
    seats: [
      { seat_number: 1, player_name: 'Pro A', chips: 300000 },
      { seat_number: 2, player_name: 'Pro B', chips: 0, in_hand: false },
    ],
  });
  assert.equal(snap.sanity_ok, true);
  assert.deepEqual(snap.board_cards, ['AS', 'KD', '7C']);
  assert.deepEqual(snap.eliminations_detected, ['Pro B']);
});

test('Wave 7 #3: Unified Tournament-To-Comp wallet & tier points accrual', () => {
  const comp = wave7.computeTournamentCompAccrual({
    buyinAmount: 500,
    houseFee: 80,
    compPctOfFee: 10,
    earlyBirdCheckedIn: true,
    earlyBirdCompDollars: 5,
    finishedItm: true,
    itmBonusTierPoints: 25,
    tierPointsPerDollar: 0.5,
  });
  assert.equal(comp.base_comp_dollars, 8);
  assert.equal(comp.early_bird_comp_dollars, 5);
  assert.equal(comp.total_comp_dollars, 13);
  assert.equal(comp.total_tier_points, 315);
});

test('Wave 7 #4: Zero-Touch Tablet Kiosk Provisioning profile', () => {
  const prof = wave7.buildTabletKioskProvisioningProfile({ venueId: 'v42', tableNumber: 7, mode: 'dealer' });
  assert.equal(prof.single_app_mode, true);
  assert.match(prof.kiosk_url, /\/commander\/dealer\/7\?venue=v42&kiosk=1/);
});

test('Wave 7 #5: 1-Click Rolling Sit & Go Satellite Spawner', () => {
  const waitlist = Array.from({ length: 12 }, (_, i) => ({ player_id: `p${i + 1}`, player_name: `Player ${i + 1}` }));
  const plan = wave7.buildRollingSngSatellitePlan({
    waitlist,
    seatsPerSng: 10,
    buyinAmount: 120,
    houseFee: 20,
    targetSeatValue: 500,
    nextOpenTable: 14,
  });
  assert.equal(plan.ready_to_spawn, true);
  assert.equal(plan.seats_awarded, 2);
  assert.equal(plan.odd_chip_cash_payout, 200);
  assert.equal(plan.remaining_waitlist_count, 2);
});

test('Wave 7 #6: Phone-First Floor-Walk Companion 1-Hand Queue', () => {
  const q = wave7.buildFloorWalkQuickQueue({
    floorTickets: [{ id: 'fd1', table_number: 5, overdue: true, category_label: 'Floor Ruling' }],
    pendingChipApprovals: [{ id: 'c1', table_number: 2, player_name: 'Sam' }],
    readyTableBreaks: [{ id: 'b1', table_number: 9, active_players: 4 }],
    activePenalties: [{ id: 'p1', table_number: 3, player_name: 'Lee', is_active: true }],
  });
  assert.equal(q.total_items, 4);
  assert.equal(q.urgent_count, 2);
  assert.equal(q.items[0].urgency, 1);
});
