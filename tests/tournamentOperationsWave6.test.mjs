import test from 'node:test';
import assert from 'node:assert/strict';
import * as wave6 from '../src/lib/commander/tournamentOperationsWave6.js';

test('Wave 6: every exported function survives null, undefined, and malformed inputs without throwing', () => {
  for (const [name, fn] of Object.entries(wave6)) {
    if (typeof fn !== 'function') continue;
    assert.doesNotThrow(() => fn(null), `${name}(null)`);
    assert.doesNotThrow(() => fn(undefined), `${name}(undefined)`);
    assert.doesNotThrow(() => fn({}), `${name}({})`);
  }
});

test('Wave 6 #1: Role-based thermal printer routing & automatic failover', () => {
  const res = wave6.routeThermalPrintJobWithFailover({
    jobType: 'payout_slip',
    printers: [
      { id: 'p-cage', name: 'Cage Star TSP', role: 'cage', online: false },
      { id: 'p-reg', name: 'Reg Desk Star', role: 'registration', online: true, paper_low: false },
    ],
  });
  assert.equal(res.routed, true);
  assert.equal(res.failover_used, true);
  assert.equal(res.printer_id, 'p-reg');
});

test('Wave 6 #2: Interactive table-tablet chip-race & odd-chip reconciliation', () => {
  const race = wave6.computeChipRaceAudit({
    retiringDenom: 25,
    nextDenom: 100,
    seats: [
      { seat_number: 1, player_name: 'Alice', odd_chips: 3, drawn_cards: ['AS', '4D'] },
      { seat_number: 2, player_name: 'Bob', odd_chips: 2, drawn_cards: ['KH'] },
    ],
  });
  assert.equal(race.total_odd_value, 125);
  assert.equal(race.new_chips_awarded_count, 2);
  assert.equal(race.winners[0].seat_number, 1);
  assert.equal(race.chip_drift, 75);
});

test('Wave 6 #3: Integrity & anti-collusion anomaly detector catches double-seat, pair dumping, bounty overclaim & unapproved edits', () => {
  const audit = wave6.detectTournamentIntegrityAnomalies({
    entries: [
      { player_id: 'p1', player_name: 'Dup', status: 'active' },
      { player_id: 'p1', player_name: 'Dup', status: 'seated' },
    ],
    eliminations: [
      { eliminated_player_id: 'p2', eliminator_player_id: 'p3' },
      { eliminated_player_id: 'p2', eliminator_player_id: 'p3' },
    ],
    bountyClaims: [{ player_id: 'p4', player_name: 'Claimer', claimed_bounties: 3 }],
    manualEdits: [{ player_id: 'p5', chips_before: 10000, chips_after: 18000, during_break: false, supervisor_pin_verified: false }],
  });
  assert.equal(audit.clean, false);
  assert.equal(audit.anomaly_count, 4);
  assert.equal(audit.high_severity_count, 2);
});

test('Wave 6 #4: Best-Stack-Forward forfeiture locks smaller bag & issues min-cash bonus', () => {
  const bsf = wave6.evaluateBestStackForwardForfeiture({
    minCashBonusDollars: 500,
    bags: [
      { bag_id: 'b1', player_id: 'p1', player_name: 'Alex', flight_label: 'Day 1A', chip_count: 140000 },
      { bag_id: 'b2', player_id: 'p1', player_name: 'Alex', flight_label: 'Day 1B', chip_count: 260000 },
    ],
  });
  assert.equal(bsf.unique_day2_players, 1);
  assert.equal(bsf.forfeited_bag_count, 1);
  assert.equal(bsf.kept_bags[0].bag_id, 'b2');
  assert.equal(bsf.forfeited_bags[0].bag_id, 'b1');
  assert.equal(bsf.total_min_cash_bonus, 500);
});

test('Wave 6 #5: Break-time sponsor rotator & airtime log', () => {
  const off = wave6.selectBreakSponsorSlideAndLogAirtime({ isBreak: false, slides: [{ id: 's1', sponsor_name: 'Steakhouse' }] });
  assert.equal(off.should_display, false);
  const on = wave6.selectBreakSponsorSlideAndLogAirtime({ isBreak: true, slides: [{ id: 's1', sponsor_name: 'Steakhouse' }], slotSeconds: 25 });
  assert.equal(on.should_display, true);
  assert.equal(on.airtime_entry.seconds_displayed, 25);
});

test('Wave 6 #6: RFC 5545 .ics calendar feed & club schedule embed snippet', () => {
  const ics = wave6.buildTournamentSeriesIcsFeed({
    venueName: 'Smarter Club',
    tournaments: [{ id: 't1', name: 'Main Event', scheduled_start: '2026-12-20T18:00:00Z', buyin_amount: 500, guaranteed_pool: 50000 }],
  });
  assert.equal(ics.event_count, 1);
  assert.match(ics.ics_body, /BEGIN:VCALENDAR/);
  assert.match(ics.ics_body, /SUMMARY:Main Event/);
  const embed = wave6.buildClubScheduleEmbedSnippet({ venueId: 'v123' });
  assert.match(embed.iframe_html, /venue_id=v123/);
});

test('Wave 6 #7-12: Satisfaction pulse, seat availability meter, audit binder, IndexedDB sync, self-service win/loss & realtime envelope', () => {
  const pulse = wave6.summarizePlayerSatisfactionPulse({ responses: [{ structure_rating: 5, dealers_rating: 5, room_rating: 4 }] });
  assert.equal(pulse.response_count, 1);
  assert.equal(pulse.nps_score, 100);

  const meter = wave6.computeLiveSeatAvailabilityMeter({ totalSeatsConfigured: 90, seatedPlayers: 90, alternatesWaiting: 6, avgBustsPerHour: 12 });
  assert.equal(meter.open_seats_now, 0);
  assert.equal(meter.status, 'alternate_queue');
  assert.equal(meter.est_wait_minutes, 35);

  const binder = wave6.buildFestivalAuditBinderManifest({ festivalName: 'Winter Series', events: [{ id: 'e1', name: 'Opener', total_entries: 120, prize_pool: 36000, tax_forms_count: 3 }] });
  assert.equal(binder.total_entries, 120);
  assert.equal(binder.total_tax_forms, 3);

  const sync = wave6.evaluateIndexedDbSyncBatch({
    pendingItems: [{ idempotency_key: 'k1', entity_id: 'clock', expected_version: 1 }, { idempotency_key: 'k2', entity_id: 'seat', expected_version: 2 }],
    serverVersionMap: { clock: 1, seat: 3 },
  });
  assert.equal(sync.ready_count, 1);
  assert.equal(sync.conflict_count, 1);

  const ss = wave6.evaluatePlayerSelfServiceSession({ playerId: 'p1', taxYear: 2026, entries: [{ player_id: 'p1', event_date: '2026-08-01', buyin_amount: 300, payout_amount: 1200 }] });
  assert.equal(ss.net_profit_loss, 900);

  const rt = wave6.buildRealtimeFloorBroadcastPayload({ tournamentId: 't1', eventType: 'floor_dispatch_ticket', tableNumber: 4 });
  assert.equal(rt.priority, 'urgent');
  assert.equal(rt.channel, 'commander-tournament-floor:t1');
});
