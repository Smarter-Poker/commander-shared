import test from 'node:test';
import assert from 'node:assert/strict';

import * as Wave3 from '../src/lib/commander/tournamentOperationsWave3.js';
import * as Wave4 from '../src/lib/commander/tournamentOperationsWave4.js';
import * as Wave5 from '../src/lib/commander/tournamentOperationsWave5.js';
import * as Wave6 from '../src/lib/commander/tournamentOperationsWave6.js';
import * as Wave7 from '../src/lib/commander/tournamentOperationsWave7.js';
import * as Wave8 from '../src/lib/commander/tournamentOperationsWave8.js';

function assertNoNaN(value, path = 'root') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `Non-finite number at ${path}: ${value}`);
    return;
  }
  if (typeof value === 'string') {
    assert.ok(!/\bNaN\b/.test(value), `Stringified NaN at ${path}: ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoNaN(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertNoNaN(v, `${path}.${k}`);
    }
  }
}

const WAVE_MODULES = [
  { name: 'Wave3', mod: Wave3 },
  { name: 'Wave4', mod: Wave4 },
  { name: 'Wave5', mod: Wave5 },
  { name: 'Wave6', mod: Wave6 },
  { name: 'Wave7', mod: Wave7 },
  { name: 'Wave8', mod: Wave8 },
];

test('Every exported function in Wave3, Wave4, and Wave5 is null/undefined/malformed-input safe with zero throws and zero NaN leaks', () => {
  const fuzzInvocations = [
    [],
    [null],
    [undefined],
    [null, null],
    [null, null, null],
    [undefined, undefined, undefined],
    [[null, undefined, {}]],
    [[null, undefined, {}], null],
    [[null, undefined, {}], [null, undefined, {}], null],
    ['not-an-object', 'not-an-object', 'not-an-object'],
    [123, NaN, -999],
    [{}, null, undefined],
  ];

  let totalFunctionsFuzzed = 0;

  for (const { name, mod } of WAVE_MODULES) {
    const exportedFns = Object.entries(mod).filter(([, v]) => typeof v === 'function');
    assert.ok(exportedFns.length > 0, `${name} should export functions`);

    for (const [fnName, fn] of exportedFns) {
      totalFunctionsFuzzed += 1;
      for (let i = 0; i < fuzzInvocations.length; i += 1) {
        const args = fuzzInvocations[i];
        let result;
        assert.doesNotThrow(() => {
          result = fn(...args);
        }, `${name}.${fnName} threw on fuzz case #${i}: ${JSON.stringify(args)}`);
        assertNoNaN(result, `${name}.${fnName}[fuzz#${i}]`);
      }
    }
  }

  assert.ok(totalFunctionsFuzzed >= 50, `Expected at least 50 exported functions across Waves 3-5, got ${totalFunctionsFuzzed}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// WAVE 3 MATH, ROUNDING & DETERMINISM REGRESSION TESTS
// ═══════════════════════════════════════════════════════════════════════════

test('Wave3: reconcileMultiFlightBags uses deterministic identity fallback without Math.random()', () => {
  const anonymousBags = [
    { current_chips: 25000 },
    { current_chips: 40000 },
  ];
  const r1 = Wave3.reconcileMultiFlightBags(anonymousBags, null);
  const r2 = Wave3.reconcileMultiFlightBags(anonymousBags, null);
  assert.deepEqual(r1, r2);
  assert.equal(r1.advancingCount, 2);
});

test('Wave3: resolveSimultaneousBubbleBusts breaks exact stack ties deterministically by entry_id', () => {
  const orderA = [
    { entry_id: 'e-charlie', player_name: 'Charlie', pre_hand_chips: 12000 },
    { entry_id: 'e-alpha', player_name: 'Alpha', pre_hand_chips: 12000 },
    { entry_id: 'e-bravo', player_name: 'Bravo', pre_hand_chips: 12000 },
  ];
  const orderB = [orderA[1], orderA[2], orderA[0]];

  for (const tieBreakMode of ['starting_stack', 'split_bubble']) {
    const resA = Wave3.resolveSimultaneousBubbleBusts(orderA, {
      payoutSlots: [100, 50, 0],
      nextPaidPosition: 10,
      tieBreakMode,
    });
    const resB = Wave3.resolveSimultaneousBubbleBusts(orderB, {
      payoutSlots: [100, 50, 0],
      nextPaidPosition: 10,
      tieBreakMode,
    });
    assert.deepEqual(
      resA.placements.map((p) => p.entry_id),
      ['e-alpha', 'e-bravo', 'e-charlie'],
      `Mode ${tieBreakMode} must sort ties by entry_id`
    );
    assert.deepEqual(resA, resB);
  }
});

test('Wave3: calculateSatellitePayouts clamps totalChipsInPlay >= 0 and coerces milestoneChips via toNum', () => {
  const neg = Wave3.calculateSatellitePayouts({
    prizePool: 0,
    targetSeatCost: 500,
    milestoneChips: '50000',
    totalChipsInPlay: -200000,
  });
  assert.equal(neg.milestoneCapacity, 0);
  assertNoNaN(neg);

  const nanMilestone = Wave3.calculateSatellitePayouts({
    prizePool: 1000,
    targetSeatCost: 500,
    milestoneChips: 'not-a-number',
    totalChipsInPlay: 100000,
  });
  assert.equal(nanMilestone.milestoneCapacity, 0);
  assertNoNaN(nanMilestone);

  const stringCoerced = Wave3.calculateSatellitePayouts({
    prizePool: 1000,
    targetSeatCost: 500,
    milestoneChips: '25000',
    totalChipsInPlay: '100000',
  });
  assert.equal(stringCoerced.milestoneCapacity, 4);
});

test('Wave3: computeFinancialProForma coerces tablesCount and tableMax safely', () => {
  const res = Wave3.computeFinancialProForma({
    buyinAmount: 200,
    buyinFee: 30,
    expectedEntries: 50,
    tablesCount: 'invalid',
    tableMax: NaN,
  });
  assertNoNaN(res);
  assert.ok(res.base.dealerLaborCost >= 0);
});

test('Wave3: estimateTournamentFinishTime clamps finishTotalBbThreshold >= 1 and advances lastBb === 1 without stalling', () => {
  const res = Wave3.estimateTournamentFinishTime({
    totalChipsInPlay: 100,
    blindStructure: [{ level: 1, small_blind: 1, big_blind: 1, duration: 10 }],
    currentLevelIndex: 0,
    secondsRemainingInLevel: 0,
    finishTotalBbThreshold: -5,
    nowMs: 1700000000000,
  });
  assertNoNaN(res);
  // With lastBb=1 advancing via max(lastBb+1, round(lastBb*1.35)): 1->2->3->4->5->7->9->12->16->22->30->41->55->74->100 (14 steps, not 30!)
  assert.ok(res.projectedEndLevel < 25, `Expected extrapolation to finish before 30-iteration guard, got level ${res.projectedEndLevel}`);
});

test('Wave3: buildKeepApartAvoidancePlan handles null elements in candidateTables and keepApartGroups', () => {
  const res = Wave3.buildKeepApartAvoidancePlan(
    'p1',
    [null, undefined, { table_number: 2, players: [null, { player_id: 'p2' }] }],
    [null, ['p1', 'p2']]
  );
  assertNoNaN(res);
  assert.equal(res.preferredTable, 2);
  assert.deepEqual(res.remainingConflicts, ['p2']);
});

// ═══════════════════════════════════════════════════════════════════════════
// WAVE 4 MATH, ROUNDING & DETERMINISM REGRESSION TESTS
// ═══════════════════════════════════════════════════════════════════════════

test('Wave4: computeDealerStringRotationAndTokes never over-distributes on duplicate dealer_id', () => {
  const res = Wave4.computeDealerStringRotationAndTokes({
    dealers: [
      { dealer_id: 'dup-1', dealer_name: 'Dealer A', downs_dealt: 1 },
      { dealer_id: 'dup-1', dealer_name: 'Dealer B', downs_dealt: 1 },
      { dealer_id: 'dup-1', dealer_name: 'Dealer C', downs_dealt: 1 },
    ],
    activeTables: [1, 2],
    tokePool: 100,
  });
  assertNoNaN(res);
  assert.equal(res.totalDistributed, 100, 'Duplicate dealer_id must not over-distribute tokePool');
  const sum = Math.round(res.tokeSettlement.reduce((s, r) => s + r.toke_payout, 0) * 100);
  assert.equal(sum, 10000);
});

test('Wave4: buildTaxComplianceFormsSummary handles all-zero share_pct evenly, filters null recipients, and clamps remainders >= 0', () => {
  const res = Wave4.buildTaxComplianceFormsSummary({
    grossPayout: 1000,
    buyinCost: 100,
    splitRecipients: [
      null,
      { recipient_name: 'Recipient A', share_pct: 0 },
      undefined,
      { recipient_name: 'Recipient B', share_pct: 0 },
    ],
  });
  assertNoNaN(res);
  assert.equal(res.recipients.length, 2);
  assert.equal(res.recipients[0].gross_share, 500);
  assert.equal(res.recipients[1].gross_share, 500);
  assert.equal(res.totalNetDisbursed, 1000);
});

test('Wave4: computePostEventStructureAutoTune filters null rows cleanly', () => {
  const res = Wave4.computePostEventStructureAutoTune({
    plannedMinutes: 300,
    actualMinutes: 420,
    blindStructure: [null, { level: 1, small_blind: 100, big_blind: 200, duration: 20 }, undefined],
  });
  assertNoNaN(res);
  assert.equal(res.tunedStructure.length, 1);
});

// ═══════════════════════════════════════════════════════════════════════════
// WAVE 5 MATH, ROUNDING & NULL-SAFETY REGRESSION TESTS
// ═══════════════════════════════════════════════════════════════════════════

test('Wave5: buildFinalTableDealComparison clamps negative savers and never over-allocates chip_chop when fewer payouts than players', () => {
  const res = Wave5.buildFinalTableDealComparison({
    players: [
      { player_id: 'p1', player_name: 'P1', chips: 50000 },
      { player_id: 'p2', player_name: 'P2', chips: 30000 },
      { player_id: 'p3', player_name: 'P3', chips: 15000 },
      { player_id: 'p4', player_name: 'P4', chips: 5000 },
    ],
    remainingPayouts: [6000, 4000], // Only 2 paid spots for 4 remaining players!
    leftToPlayPct: 10,
    saverAmountEach: -500,
    saverCount: 2,
  });
  assertNoNaN(res);
  assert.equal(res.savers_total, 0, 'Negative saverAmountEach must clamp to 0');
  assert.equal(res.distributable_pool, 9000);
  const chipChopSum = Math.round(res.rows.reduce((s, r) => s + r.chip_chop_payout, 0) * 100);
  const icmSum = Math.round(res.rows.reduce((s, r) => s + r.icm_payout, 0) * 100);
  assert.equal(chipChopSum, 900000, 'chip_chop_payout must never over-allocate beyond distributable_pool');
  assert.equal(icmSum, 900000);
});

test('Wave5: forecastGuaranteeOverlayAndFeeders clamps guaranteedPool >= 0 and does not invent $1/entry when buyinPrizeContribution <= 0', () => {
  const zeroBuyin = Wave5.forecastGuaranteeOverlayAndFeeders({
    guaranteedPool: 10000,
    buyinPrizeContribution: 0,
    currentEntries: 50,
    flightsCompleted: 1,
    totalFlights: 3,
  });
  assertNoNaN(zeroBuyin);
  assert.equal(zeroBuyin.current_prize_pool, 0);
  assert.equal(zeroBuyin.projected_prize_pool, 0);
  assert.equal(zeroBuyin.recommended_turbo_satellite_seats, 0);

  const negGtd = Wave5.forecastGuaranteeOverlayAndFeeders({
    guaranteedPool: -5000,
    buyinPrizeContribution: -100,
    currentEntries: 20,
  });
  assertNoNaN(negGtd);
  assert.equal(negGtd.guaranteed_pool, 0);
  assert.equal(negGtd.current_prize_pool, 0);
  assert.equal(negGtd.projected_prize_pool, 0);
  assert.equal(negGtd.recommended_turbo_satellite_seats, 0);
});

test('Wave5: computeSeriesLeaderboardPoints coerces bountyPointsEach and day2BagBonus safely', () => {
  const res = Wave5.computeSeriesLeaderboardPoints(
    [{ player_id: 'p1', player_name: 'Alice', finish_position: 1, field_size: 40, buyin_amount: 200, bounties_won: 3, bagged_day2: true }],
    { formula: 'bounty_bonus', bountyPointsEach: 'bad', day2BagBonus: NaN }
  );
  assertNoNaN(res);
  assert.equal(res.total_players, 1);
  assert.ok(Number.isFinite(res.standings[0].points));
});

test('Wave5: buildPreFinalTableActionSwaps clamps negative totalPayoutDollars >= 0', () => {
  const res = Wave5.buildPreFinalTableActionSwaps(
    [{ recipient_name: 'Backer', share_pct: 25 }],
    -1000
  );
  assertNoNaN(res);
  assert.equal(res.player_retained_amount, 0);
  assert.equal(res.form_5754_recipients[0].gross_amount, 0);
});

test('Wave5: buildWinnerPressAndSocialPack clamps negative durationMinutes >= 0 and guards null input', () => {
  const neg = Wave5.buildWinnerPressAndSocialPack({
    tournamentName: 'Sunday Major',
    durationMinutes: -90,
    totalEntries: -10,
    prizePool: -500,
  });
  assertNoNaN(neg);
  assert.equal(neg.metrics_card_json.duration, '0m');
  assert.equal(neg.metrics_card_json.total_entries, 0);
  assert.equal(neg.metrics_card_json.prize_pool, 0);

  const fromNull = Wave5.buildWinnerPressAndSocialPack(null);
  assertNoNaN(fromNull);
  assert.equal(fromNull.metrics_card_json.champion, 'Champion');
});

test('Wave5: targeted null-safety checks for official exports, master template, zone break, win/loss, and hardware readiness', () => {
  const exportsRes = Wave5.buildOfficialResultsExports(null, [null, undefined]);
  assertNoNaN(exportsRes);
  assert.equal(exportsRes.result_count, 0);

  const templateRes = Wave5.validateMasterTourTemplateOverride(null, null);
  assertNoNaN(templateRes);
  assert.equal(templateRes.allowed, true);

  const zoneRes = Wave5.planZoneAwareTableBreakOrder([null], [null]);
  assertNoNaN(zoneRes);
  assert.equal(zoneRes.break_order.length, 0);

  const statementRes = Wave5.buildAnnualPlayerWinLossStatement(null);
  assertNoNaN(statementRes);
  assert.equal(statementRes.total_events, 0);

  const hwNull = Wave5.evaluateTournamentHardwareReadiness(null);
  assertNoNaN(hwNull);
  assert.equal(hwNull.total_devices, 0);
  assert.equal(hwNull.overall_ready, true);

  const hwNonArray = Wave5.evaluateTournamentHardwareReadiness({
    tablets: 'not-an-array',
    wallTvs: 42,
    printers: { length: 5 },
  });
  assertNoNaN(hwNonArray);
  assert.equal(hwNonArray.total_devices, 0);
});
