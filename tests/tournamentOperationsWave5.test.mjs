import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFloorDispatchTicket,
  summarizeFloorDispatchQueue,
  evaluatePlayerPenaltyState,
  evaluateAlternateSeatHoldQueue,
  planZoneAwareTableBreakOrder,
  computeMixedGameRotationState,
  auditPhysicalChipInventory,
  forecastGuaranteeOverlayAndFeeders,
  buildSeatMoveNotifications,
  findPlayerSeatAssignment,
  buildPreRegistrationFastTrackToken,
  verifyPreRegistrationFastTrackToken,
  evaluateTagTeamRosterState,
  buildPreFinalTableActionSwaps,
  buildOfficialResultsExports,
  reconcileOfflineMutationQueue,
  reconcileCageShiftHandoff,
  predictCashFloorSurgeFromTournament,
  computeSeriesLeaderboardPoints,
  buildLateRegLastCallCampaign,
  auditAndResolveSeatingConflicts,
  validateMasterTourTemplateOverride,
  buildAnnualPlayerWinLossStatement,
  evaluateTournamentHardwareReadiness,
  reconcileBreakChipCounts,
  buildFinalTableDealComparison,
  buildWinnerPressAndSocialPack,
  computeOwnerEventPnlScorecard,
} from '../src/lib/commander/tournamentOperationsWave5.js';

test('Wave 5 #1: Floor dispatch ticket & SLA queue summary', () => {
  const t1 = buildFloorDispatchTicket({ tableNumber: 4, category: 'floor_call', notes: 'String bet ruling', nowMs: 1000 });
  const t2 = buildFloorDispatchTicket({ tableNumber: 9, category: 'tda_ruling', rulingCode: 'TDA-42', rulingSummary: 'Verbal binding', nowMs: 50000 });
  const summary = summarizeFloorDispatchQueue([t1, t2], { nowMs: 200000 });
  assert.equal(summary.open_count, 2);
  assert.equal(summary.overdue_count, 2);
  assert.equal(summary.rulings_log.length, 1);
  assert.equal(summary.open_tickets[0].table_number, 4);
});

test('Wave 5 #2: TDA penalty & orbit-ban tracker', () => {
  const orbit = evaluatePlayerPenaltyState({ penaltyType: '1_orbit', tableSeats: 9, handsElapsed: 3, priorPenaltyCount: 1 });
  assert.equal(orbit.is_active, true);
  assert.equal(orbit.hands_remaining, 6);
  assert.equal(orbit.repeat_offender_flag, true);
  assert.match(orbit.sitting_out_banner, /6 Hands Left/);

  const served = evaluatePlayerPenaltyState({ penaltyType: '1_hand', handsElapsed: 1 });
  assert.equal(served.is_active, false);
});

test('Wave 5 #3: Alternate seat-hold countdown & auto-pass', () => {
  const res = evaluateAlternateSeatHoldQueue([
    { player_name: 'Alice', status: 'called', called_at_ms: 100000 },
    { player_name: 'Bob', status: 'called', called_at_ms: 300000 },
    { player_name: 'Cara', status: 'waiting', queue_position: 1 },
  ], { holdSeconds: 180, openSeats: 2, nowMs: 350000 });
  assert.equal(res.expired_holds.length, 1);
  assert.equal(res.active_holds.length, 1);
  assert.equal(res.next_alternates_to_call.length, 1);
  assert.equal(res.next_alternates_to_call[0].player_name, 'Cara');
});

test('Wave 5 #4: Zone-aware table break order & room heat map', () => {
  const res = planZoneAwareTableBreakOrder(
    [
      { id: 'ballroom_b', name: 'Ballroom B', break_priority: 1, release_deadline: '21:00' },
      { id: 'main', name: 'Main Room', break_priority: 2 },
    ],
    [
      { table_number: 1, zone_id: 'main', active_players: 6, max_seats: 9 },
      { table_number: 18, zone_id: 'ballroom_b', active_players: 8, max_seats: 9 },
    ]
  );
  assert.equal(res.next_table_to_break.table_number, 18);
  assert.equal(res.zone_heat_map[0].zone_id, 'ballroom_b');
});

test('Wave 5 #5: Mixed-game rotation engine (HORSE, 8-Game, Dealer Choice)', () => {
  const horse = computeMixedGameRotationState({ rotationKey: 'horse', mode: 'hands', handsPerGame: 8, currentHandNumber: 10 });
  assert.equal(horse.active_game, 'Omaha Hi-Lo 8');
  assert.equal(horse.next_game, 'Razz');
  assert.equal(horse.unit_in_game, 2);

  const dc = computeMixedGameRotationState({ rotationKey: 'dealers_choice', dealerSelectedGame: 'Badugi' });
  assert.equal(dc.active_game, 'Badugi');
});

test('Wave 5 #6: Physical chip-set inventory shortfall guard', () => {
  const audit = auditPhysicalChipInventory({
    projectedEntries: 200,
    projectedReentries: 50,
    startingStackBreakdown: { 100: 10, 500: 6 },
    vaultInventory: { 100: 2000, 500: 5000 },
    colorUpBufferPct: 10,
  });
  assert.equal(audit.sufficient, false);
  assert.ok(audit.shortfall_by_denom['100'] > 0);
  assert.equal(audit.shortfall_by_denom['500'], 0);
});

test('Wave 5 #7: Guarantee overlay risk & satellite feeder forecaster', () => {
  const fc = forecastGuaranteeOverlayAndFeeders({
    guaranteedPool: 100000,
    buyinPrizeContribution: 500,
    currentEntries: 40,
    flightsCompleted: 1,
    totalFlights: 3,
    satelliteSeatRatio: 10,
  });
  assert.equal(fc.risk_level, 'high');
  assert.ok(fc.projected_overlay_dollars > 0);
  assert.ok(fc.recommended_turbo_satellite_seats > 0);
});

test('Wave 5 #8: Auto-targeted Find My Seat dispatch & lookup', () => {
  const diff = buildSeatMoveNotifications(
    [{ player_id: 'p1', player_name: 'Alice', table_number: 1, seat_number: 2 }, { player_id: 'p2', player_name: 'Bob', table_number: 2, seat_number: 4 }],
    [{ player_id: 'p1', player_name: 'Alice', table_number: 1, seat_number: 2 }, { player_id: 'p2', player_name: 'Bob', table_number: 5, seat_number: 8 }],
    { eventLabel: 'Main Event Day 2' }
  );
  assert.equal(diff.moved_count, 1);
  assert.equal(diff.unchanged_count, 1);
  assert.equal(diff.notifications[0].to_table, 5);

  const found = findPlayerSeatAssignment([{ player_id: 'p2', player_name: 'Bob Smith', table_number: 5, seat_number: 8 }], 'smith');
  assert.equal(found.length, 1);
});

test('Wave 5 #9: Fast-track pre-registration token & waiver verification', () => {
  const tok = buildPreRegistrationFastTrackToken({
    venueId: 'v1',
    tournamentId: 't1',
    playerName: 'Dana Lee',
    flightLabel: 'Day 1B',
    waiverAccepted: true,
    buyinAmount: 300,
  });
  assert.equal(tok.cage_fast_track_ready, true);
  assert.equal(verifyPreRegistrationFastTrackToken(tok).valid, true);
  assert.equal(verifyPreRegistrationFastTrackToken({ ...tok, waiver_accepted: false }).valid, false);
});

test('Wave 5 #10: Tag-Team roster & Pre-Final-Table Action-Swap Form 5754 splits', () => {
  const team = evaluateTagTeamRosterState({
    teamId: 'tm1',
    members: [{ id: 'm1', name: 'A' }, { id: 'm2', name: 'B' }],
    activeMemberId: 'm2',
    swapHistory: [{ from: 'm1', to: 'm2' }],
    mandatoryMinSwaps: 1,
  });
  assert.equal(team.compliance_ok, true);
  assert.equal(team.active_player_name, 'B');

  const swaps = buildPreFinalTableActionSwaps([{ recipient_name: 'Backer 1', share_pct: 30 }], 10000);
  assert.equal(swaps.valid, true);
  assert.equal(swaps.form_5754_recipients[0].gross_amount, 3000);
  assert.equal(swaps.player_retained_amount, 7000);
});

test('Wave 5 #11: Hendon Mob & GPI official results export respects privacy opt-out', () => {
  const exp = buildOfficialResultsExports(
    { name: 'Summer Main', event_date: '2026-12-14', currency: 'USD', prize_pool: 50000 },
    [
      { finish_position: 1, player_name: 'Jane Doe', payout_amount: 15000, privacy_opt_out: false },
      { finish_position: 2, player_name: 'Secret Pro', payout_amount: 10000, privacy_opt_out: true },
    ]
  );
  assert.equal(exp.anonymized_count, 1);
  assert.match(exp.hendon_mob_csv, /Anonymous Player #2/);
  assert.doesNotMatch(exp.hendon_mob_csv, /Secret Pro/);
});

test('Wave 5 #12: Offline mutation queue deduplication & conflict isolation', () => {
  const rec = reconcileOfflineMutationQueue([
    { idempotency_key: 'k1', action: 'bust', client_ts: 200 },
    { idempotency_key: 'k1', action: 'bust', client_ts: 205 },
    { idempotency_key: 'k2', action: 'move', client_ts: 100, expected_version: 2, server_version: 3 },
  ]);
  assert.equal(rec.deduplicated_count, 1);
  assert.equal(rec.conflict_count, 1);
  assert.equal(rec.replay_batch.length, 1);
});

test('Wave 5 #13: Cage shift-handoff dual-custody reconciliation', () => {
  const ok = reconcileCageShiftHandoff({
    openingCash: 10000,
    buyinsCash: 5000,
    payoutsCash: 2000,
    physicalCountedCash: 13000,
    outgoingCashier: 'AM-1',
    incomingCashier: 'PM-2',
  });
  assert.equal(ok.dual_custody_verified, true);
  assert.equal(ok.variance_dollars, 0);

  const bad = reconcileCageShiftHandoff({
    openingCash: 10000,
    physicalCountedCash: 9900,
    outgoingCashier: 'AM-1',
    incomingCashier: 'PM-2',
    varianceThreshold: 5,
  });
  assert.equal(bad.requires_supervisor_override, true);
  assert.equal(bad.status, 'supervisor_override_required');
});

test('Wave 5 #14: Proactive cash-floor surge predictor', () => {
  const surge = predictCashFloorSurgeFromTournament({
    activePlayers: 120,
    totalEntries: 200,
    minutesToLateRegClose: 15,
    playersToBubble: 4,
  });
  assert.ok(surge.projected_bust_wave_30m >= 30);
  assert.ok(surge.recommended_cash_tables_to_open >= 1);
});

test('Wave 5 #15: Configurable POTS/POY leaderboard points & tiebreakers', () => {
  const lb = computeSeriesLeaderboardPoints([
    { player_id: 'p1', player_name: 'Alpha', finish_position: 1, field_size: 100, buyin_amount: 500, payout_amount: 12000 },
    { player_id: 'p2', player_name: 'Beta', finish_position: 2, field_size: 100, buyin_amount: 500, payout_amount: 8000 },
  ]);
  assert.equal(lb.standings[0].player_id, 'p1');
  assert.equal(lb.standings[0].wins, 1);
});

test('Wave 5 #16: Last-Call late-reg campaign & regular-player filter', () => {
  const camp = buildLateRegLastCallCampaign({
    minutesRemaining: 15,
    guaranteedPool: 50000,
    currentPrizePool: 42000,
    startingStack: 30000,
    currentBigBlind: 600,
    eligibleRegularIds: ['r1', 'r2', 'r3'],
    alreadyEnteredIds: ['r2'],
  });
  assert.equal(camp.should_trigger_15m, true);
  assert.equal(camp.starting_bb_depth, 50);
  assert.deepEqual(camp.targeted_player_ids, ['r1', 'r3']);
});

test('Wave 5 #17: Seating conflict-of-interest & mutual-separation guard', () => {
  const res = auditAndResolveSeatingConflicts(
    [
      { player_id: 'a', table_number: 1, seat_number: 1 },
      { player_id: 'b', table_number: 1, seat_number: 5 },
      { player_id: 'c', table_number: 2, seat_number: 3 },
    ],
    [['a', 'b']],
    { totalOpenTables: 2 }
  );
  assert.equal(res.conflicts_detected, 1);
  assert.equal(res.resolved_swaps.length, 1);
  const newB = res.updated_seats.find((s) => s.player_id === 'b');
  assert.equal(newB.table_number, 2);
});

test('Wave 5 #18: Master tour template governance guardrails', () => {
  const blocked = validateMasterTourTemplateOverride(
    { starting_chips: 30000, locked_fields: ['starting_chips'], min_house_fee: 40, max_house_fee: 80 },
    { starting_chips: 20000, house_fee: 60 }
  );
  assert.equal(blocked.allowed, false);
  assert.deepEqual(blocked.locked_fields_violated, ['starting_chips']);

  const ok = validateMasterTourTemplateOverride(
    { starting_chips: 30000, locked_fields: ['starting_chips'], min_house_fee: 40, max_house_fee: 80 },
    { house_fee: 65 }
  );
  assert.equal(ok.allowed, true);
});

test('Wave 5 #19: Annual player win/loss statement & W-2G count', () => {
  const stmt = buildAnnualPlayerWinLossStatement({
    playerName: 'Sam Player',
    taxYear: 2026,
    entries: [
      { event_date: '2026-06-01', tournament_name: 'Main', buyin_amount: 500, payout_amount: 6000 },
      { event_date: '2026-07-01', tournament_name: 'Daily', buyin_amount: 200, payout_amount: 0 },
    ],
  });
  assert.equal(stmt.net_profit_loss, 5300);
  assert.equal(stmt.w2g_qualifying_count, 1);
  assert.match(stmt.csv_export, /Main/);
});

test('Wave 5 #20: Pre-flight hardware readiness evaluator', () => {
  const hw = evaluateTournamentHardwareReadiness({
    tablets: [{ id: 't1', battery_pct: 80, heartbeat_age_sec: 10 }, { id: 't2', battery_pct: 12, heartbeat_age_sec: 10 }],
    wallTvs: [{ id: 'tv1', online: true, heartbeat_age_sec: 15 }],
    printers: [{ id: 'p1', online: true, paper_low: true }],
  });
  assert.equal(hw.overall_ready, false);
  assert.equal(hw.low_battery_tablets.length, 1);
  assert.equal(hw.printer_alerts.length, 1);
});

test('Wave 5 #21: Live break chip-count verification queue', () => {
  const q = reconcileBreakChipCounts(
    [
      { player_name: 'A', table_number: 1, chip_count: 100000, dealer_verified: true },
      { player_name: 'B', table_number: 2, chip_count: 99000, dealer_verified: false },
    ],
    { totalChipsInPlay: 200000, tolerancePct: 2 }
  );
  assert.equal(q.verified_count, 1);
  assert.equal(q.pending_count, 1);
  assert.equal(q.within_tolerance, true);
});

test('Wave 5 #22: Final-table deal negotiation (ICM + Chip-Chop + 10% Left + Savers)', () => {
  const deal = buildFinalTableDealComparison({
    players: [
      { player_id: '1', player_name: 'Big', chips: 600000 },
      { player_id: '2', player_name: 'Mid', chips: 300000 },
      { player_id: '3', player_name: 'Short', chips: 100000 },
    ],
    remainingPayouts: [50000, 30000, 20000],
    leftToPlayPct: 10,
    saverAmountEach: 0,
    saverCount: 0,
  });
  assert.equal(deal.left_to_play_amount, 10000);
  assert.equal(deal.distributable_pool, 90000);
  assert.equal(deal.penny_exact_verified, true);
  assert.ok(deal.rows[0].icm_payout > deal.rows[1].icm_payout);
});

test('Wave 5 #23: Winner press release & social media pack', () => {
  const pack = buildWinnerPressAndSocialPack({
    tournamentName: 'Fall Championship',
    venueName: 'Smarter Club',
    totalEntries: 350,
    prizePool: 175000,
    durationMinutes: 540,
    payouts: [{ finish_position: 1, player_name: 'Alex Rivera', payout_amount: 42000 }],
  });
  assert.match(pack.headline, /Alex Rivera/);
  assert.equal(pack.metrics_card_json.duration, '9h 0m');
});

test('Wave 5 #24: Owner event Net P&L & table-hour yield scorecard', () => {
  const pnl = computeOwnerEventPnlScorecard({
    totalEntries: 200,
    adminFeePerEntry: 50,
    overlayAbsorbed: 0,
    addedMoney: 500,
    dealerDownCost: 2500,
    floorCageLaborCost: 1500,
    estimatedCashCrossoverRake: 3000,
    totalTableHours: 100,
  });
  assert.equal(pnl.gross_revenue, 13000);
  assert.equal(pnl.net_margin, 8500);
  assert.equal(pnl.net_per_table_hour, 85);
  assert.equal(pnl.grade, 'A');
});
