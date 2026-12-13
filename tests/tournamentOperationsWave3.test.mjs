import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateSatellitePayouts,
  detectMilestoneQualifiers,
  reconcileMultiFlightBags,
  resolveSimultaneousBubbleBusts,
  summarizeMysteryBountyVault,
  computeFinancialProForma,
  evaluateFinalTableStructureAdjustment,
  computeLiveLateRegMetrics,
  estimateTournamentFinishTime,
  computeColorUpRaceOff,
  calculateDynamicPoyPoints,
  parseImportedBlindStructure,
  buildKeepApartAvoidancePlan,
  evaluateFloorCageExceptions,
  buildAccountingGlJournalCsv,
  PRESET_FLOOR_ANNOUNCEMENTS,
} from '../src/lib/commander/tournamentAnalytics.js';

test('calculateSatellitePayouts splits full seats plus odd-chip cash remainder', () => {
  const res = calculateSatellitePayouts({
    prizePool: 12400,
    targetSeatCost: 1100,
    milestoneChips: 100000,
    totalChipsInPlay: 1200000,
  });
  assert.equal(res.valid, true);
  assert.equal(res.seatsAwarded, 11);
  assert.equal(res.oddChipRemainder, 300);
  assert.equal(res.bubbleSpot, 12);
  assert.equal(res.milestoneCapacity, 12);
  assert.equal(res.payouts.length, 12);
  assert.equal(res.payouts[11].type, 'odd_chip_cash');
  assert.equal(res.payouts[11].amount, 300);
});

test('detectMilestoneQualifiers flags active un-claimed stacks >= milestoneChips', () => {
  const qualifiers = detectMilestoneQualifiers([
    { id: 'e1', player_name: 'Alice', status: 'active', current_chips: 115000, table_number: 2, seat_number: 4 },
    { id: 'e2', player_name: 'Bob', status: 'active', current_chips: 99000 },
    { id: 'e3', player_name: 'Claimed', status: 'active', current_chips: 120000, metadata: { milestone_claimed_at: '2026-12-13T00:00:00Z' } },
  ], 100000);
  assert.equal(qualifiers.length, 1);
  assert.equal(qualifiers[0].entry_id, 'e1');
  assert.equal(qualifiers[0].excess_chips, 15000);
});

test('reconcileMultiFlightBags enforces Best-Stack-Forward and tracks surrendered bags & bonus', () => {
  const res = reconcileMultiFlightBags([
    { id: 'a1', player_id: 'p1', player_name: 'Alice', current_chips: 140000, flight_label: 'Day 1A' },
    { id: 'b1', player_id: 'p1', player_name: 'Alice', current_chips: 265000, flight_label: 'Day 1B' },
    { id: 'a2', player_id: 'p2', player_name: 'Bob', current_chips: 95000, flight_label: 'Day 1A' },
  ], { mode: 'best_stack_forward', doubleBagBonus: 1000 });
  assert.equal(res.advancingCount, 2);
  assert.equal(res.surrenderedCount, 1);
  assert.equal(res.totalChipsAdvancing, 360000);
  assert.equal(res.totalChipsRemovedFromSurrender, 140000);
  assert.equal(res.totalDoubleBagBonuses, 1000);
  assert.equal(res.multiBagPlayers[0].kept_entry_id, 'b1');
});

test('resolveSimultaneousBubbleBusts applies TDA Rule #17 starting stack ranking and exact tie split', () => {
  const byStack = resolveSimultaneousBubbleBusts([
    { entry_id: 'e1', player_name: 'Short', pre_hand_chips: 12000, table_number: 1 },
    { entry_id: 'e2', player_name: 'Deep', pre_hand_chips: 45000, table_number: 2 },
  ], { payoutSlots: [600, 0], nextPaidPosition: 10, tieBreakMode: 'starting_stack' });
  assert.equal(byStack.placements[0].entry_id, 'e2');
  assert.equal(byStack.placements[0].payout_amount, 600);
  assert.equal(byStack.placements[1].payout_amount, 0);

  const tied = resolveSimultaneousBubbleBusts([
    { entry_id: 'e1', player_name: 'TieA', pre_hand_chips: 25000 },
    { entry_id: 'e2', player_name: 'TieB', pre_hand_chips: 25000 },
  ], { payoutSlots: [501, 0], nextPaidPosition: 10, tieBreakMode: 'starting_stack' });
  assert.equal(tied.totalPoolDistributed, 501);
  assert.equal(tied.placements[0].payout_amount + tied.placements[1].payout_amount, 501);
});

test('summarizeMysteryBountyVault calculates remaining pool, live Pull EV, and activation gate', () => {
  const vault = summarizeMysteryBountyVault(
    [
      { label: 'Grand', amount: 10000, count: 1, drawn: 0 },
      { label: 'Mid', amount: 1000, count: 4, drawn: 2 },
    ],
    [{}, {}],
    { activationMode: 'itm', isItm: false }
  );
  assert.equal(vault.totalRemainingEnvelopes, 3);
  assert.equal(vault.remainingPoolValue, 12000);
  assert.equal(vault.livePullEv, 4000);
  assert.equal(vault.topRemainingBounty, 10000);
  assert.equal(vault.isActivated, false);
});

test('computeFinancialProForma returns break-even, net profit, and 4 sensitivity scenarios', () => {
  const pf = computeFinancialProForma({
    buyinAmount: 200,
    buyinFee: 40,
    staffFee: 10,
    guarantee: 10000,
    expectedEntries: 60,
    dealerHourlyRate: 25,
    estimatedHours: 6,
  });
  assert.equal(pf.breakEvenForGuarantee, 50);
  assert.equal(pf.effectiveRakePct, 20);
  assert.equal(pf.sensitivity.length, 4);
  assert.equal(pf.sensitivity[0].entries, 36);
  assert.equal(pf.sensitivity[0].overlayAmount, 2800);
});

test('evaluateFinalTableStructureAdjustment recommends blind rollback and heads-up halving', () => {
  const structure = [
    { level: 1, small_blind: 100, big_blind: 200, duration: 30 },
    { level: 2, small_blind: 200, big_blind: 400, duration: 30 },
    { level: 3, small_blind: 500, big_blind: 1000, duration: 30 },
    { level: 4, small_blind: 1000, big_blind: 2000, duration: 30 },
  ];
  const adj = evaluateFinalTableStructureAdjustment({
    playersRemaining: 9,
    totalChipsInPlay: 270000,
    blindStructure: structure,
    currentLevelIndex: 3,
    ftMinAvgBb: 25,
    ftTargetAvgBb: 30,
  });
  assert.equal(adj.isFinalTable, true);
  assert.equal(adj.rollbackRecommended, true);
  assert.equal(adj.recommendedLevelIndex, 2);
  assert.equal(adj.projectedAvgBb, 30);

  const hu = evaluateFinalTableStructureAdjustment({
    playersRemaining: 2,
    totalChipsInPlay: 500000,
    blindStructure: structure,
    currentLevelIndex: 3,
    headsUpHalveMinutes: true,
  });
  assert.equal(hu.headsUpHalvingRecommended, true);
  assert.equal(hu.headsUpRecommendedMinutes, 15);
});

test('computeLiveLateRegMetrics and estimateTournamentFinishTime produce valid wall-clock ETAs', () => {
  const structure = [
    { level: 1, small_blind: 100, big_blind: 200, duration: 20 },
    { level: 2, small_blind: 200, big_blind: 400, duration: 20 },
    { level: 3, small_blind: 500, big_blind: 1000, duration: 20 },
    { level: 4, small_blind: 1000, big_blind: 2000, duration: 20 },
  ];
  const nowMs = Date.parse('2026-12-13T18:00:00.000Z');
  const lr = computeLiveLateRegMetrics({
    startingChips: 15000,
    blindStructure: structure,
    currentLevelIndex: 3,
    secondsRemainingInLevel: 600,
    lateRegLevels: 4,
    nowMs,
    lowStackBbThreshold: 10,
  });
  assert.equal(lr.startingStackBb, 7.5);
  assert.equal(lr.isLowStackWarning, true);
  assert.equal(lr.secondsUntilLateRegClose, 600);

  const eta = estimateTournamentFinishTime({
    totalChipsInPlay: 200000,
    blindStructure: structure,
    currentLevelIndex: 0,
    secondsRemainingInLevel: 1200,
    nowMs,
  });
  assert.ok(eta.estimatedMinutesRemaining > 40);
  assert.ok(typeof eta.estimatedFinishIso === 'string');
});

test('computeColorUpRaceOff enforces TDA Rule #24 minimum 1 chip protection', () => {
  const race = computeColorUpRaceOff([
    { seat_number: 1, player_name: 'Shorty', small_chips_count: 2, has_larger_chips: false },
    { seat_number: 2, player_name: 'Deep', small_chips_count: 7, has_larger_chips: true },
    { seat_number: 3, player_name: 'Mid', small_chips_count: 3, has_larger_chips: true },
  ], { fromDenom: 25, toDenom: 100 });
  assert.equal(race.seats[0].protected_by_tda_24, true);
  assert.equal(race.seats[0].guaranteed_new_chips, 1);
  assert.equal(race.seats[0].race_off_cards, 0);
  assert.equal(race.seats[1].guaranteed_new_chips, 1);
  assert.equal(race.seats[1].race_off_cards, 3);
  assert.equal(race.totalNewChipsToIssue, 3);
});

test('calculateDynamicPoyPoints, parseImportedBlindStructure, keep-apart, exception radar, GL CSV & announcements work', () => {
  const gpi1 = calculateDynamicPoyPoints({ finishPosition: 1, totalEntries: 200, buyinAmount: 1000, formula: 'wsop_gpi' });
  const gpi5 = calculateDynamicPoyPoints({ finishPosition: 5, totalEntries: 200, buyinAmount: 1000, formula: 'wsop_gpi' });
  assert.ok(gpi1 > gpi5);

  const parsed = parseImportedBlindStructure('Level,SB,BB,Ante,Duration\n1,100,200,200,20\n2,200,400,400,20\n15m Break\n3,300,600,600,20');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.levels.length, 4);
  assert.equal(parsed.levels[2].is_break, true);

  const keepApart = buildKeepApartAvoidancePlan(
    'p1',
    [
      { table_number: 1, player_count: 5, players: [{ player_id: 'p2' }] },
      { table_number: 2, player_count: 6, players: [{ player_id: 'p9' }] },
    ],
    [['p1', 'p2']]
  );
  assert.equal(keepApart.preferredTable, 2);
  assert.equal(keepApart.avoidedConflicts, true);

  const nowMs = Date.parse('2026-12-13T19:00:00.000Z');
  const radar = evaluateFloorCageExceptions({
    nowMs,
    entries: [
      { id: 'u1', player_name: 'Waiter', status: 'registered', table_number: null, created_at: '2026-12-13T18:50:00.000Z' },
      { id: 'u2', player_name: 'Unpaid', status: 'eliminated', finish_position: 3, payout_amount: 1200, payout_paid: false },
    ],
  });
  assert.equal(radar.healthy, false);
  assert.equal(radar.unseatedPaid.length, 1);
  assert.equal(radar.unpaidItm.length, 1);

  const gl = buildAccountingGlJournalCsv(
    { id: 'evt-1', name: '=Dangerous Formula Event' },
    { prize_pool_collected: 8000, house_fees_collected: 1600, dealer_bonus_toke_pool: 400, overlay_amount: 2000 }
  );
  assert.equal(gl.balanced, true);
  assert.equal(gl.totalDebit, 12000);
  assert.equal(gl.totalCredit, 12000);
  assert.ok(!gl.csv.includes('"=Dangerous'));
  assert.ok(PRESET_FLOOR_ANNOUNCEMENTS.length >= 8);
});
