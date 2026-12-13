import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPORTED_CURRENCIES,
  formatTournamentCurrency,
  getDefaultTableMax,
  getDefaultRedrawLevels,
  getActiveMixedGame,
  PAYOUT_CURVE_PRESETS,
  computePayoutPreset,
  simulateTournamentRun,
  calculateChipsetBreakdown,
  calculateTournamentEconomics,
  generateReverseStructure,
  parseImportedStructure,
  generateMysteryEnvelopePool,
  getMilestoneAnnouncement,
  normalizeShotClockConfig,
  buildShotClockSettingsPatch,
  validateStructurePreflight,
  calculateIcmDeal,
  calculatePkoKnockoutSplit,
  auditChipsInPlay,
  computeTableBreakingOrder,
  calculateRegistrationVelocityAndOverlay,
  detectCageChipsetOverlaps,
  estimateAlternateWaitMinutes,
  computePlayabilityCurve,
  diffTemplates,
  TDA_2024_QUICK_RULES,
  STARTER_ROOM_PACKS,
} from '../src/lib/commander/tournamentAnalytics.js';
import { validateBlindStructure } from '../src/lib/commander/structureValidation.js';
import { TOURNAMENT_TEMPLATES, formatBuyin } from '../src/components/commander/tournaments/tournamentTemplates.js';

test('multi-currency formatting covers USD, EUR, GBP, CAD, AUD cleanly', () => {
  assert.equal(SUPPORTED_CURRENCIES.length, 5);
  assert.equal(formatTournamentCurrency(1500, 'USD'), '$1,500');
  assert.equal(formatTournamentCurrency(1100, 'EUR'), '€1,100');
  assert.equal(formatTournamentCurrency(550, 'GBP'), '£550');
  assert.equal(formatTournamentCurrency(400, 'CAD'), 'C$400');
  assert.equal(formatTournamentCurrency(300, 'AUD'), 'A$300');
  assert.equal(formatBuyin(1000, 100, 0, 'EUR'), '€1,000+€100');
});

test('all 50 templates are enriched with table_max, redraw_levels, payout_preset, currency, and Limit/Stud limits', () => {
  assert.equal(TOURNAMENT_TEMPLATES.length, 50);
  for (const tpl of TOURNAMENT_TEMPLATES) {
    assert.ok(tpl.table_max >= 6 && tpl.table_max <= 10, `${tpl.id} table_max invalid`);
    assert.ok(Array.isArray(tpl.redraw_levels) && tpl.redraw_levels.length === 3, `${tpl.id} redraw_levels missing`);
    assert.ok(tpl.payout_preset, `${tpl.id} payout_preset missing`);
    assert.equal(tpl.currency, 'USD');
    assert.ok(tpl.tda_rules && tpl.tda_rules.tda_version === '2024');
  }
  const horse = TOURNAMENT_TEMPLATES.find((t) => t.id === 'wsop-horse-championship');
  assert.equal(horse.table_max, 7);
  const horseL1 = horse.blind_structure.find((r) => !r.is_break);
  assert.ok(horseL1.small_bet > 0 && horseL1.big_bet === horseL1.small_bet * 2 && horseL1.bring_in > 0);

  const lhe = TOURNAMENT_TEMPLATES.find((t) => t.id === 'wsop-limit-holdem');
  const lheL1 = lhe.blind_structure.find((r) => !r.is_break);
  assert.ok(lheL1.small_bet > 0 && lheL1.big_bet === lheL1.small_bet * 2);

  const shortDeck = TOURNAMENT_TEMPLATES.find((t) => t.id === 'club-short-deck-6plus');
  assert.equal(shortDeck.table_max, 6);
  assert.deepEqual(shortDeck.redraw_levels, [18, 12, 6]);
});

test('payout curve presets reconcile percentages to 100% and amounts to exact prize pool', () => {
  for (const preset of PAYOUT_CURVE_PRESETS) {
    const res = computePayoutPreset(preset.id, 120, 50000);
    assert.ok(res.payouts.length >= 1, `${preset.id} produced no payouts`);
    const pctSum = res.payouts.reduce((s, p) => s + p.percentage, 0);
    const amtSum = res.payouts.reduce((s, p) => s + p.amount, 0);
    assert.ok(Math.abs(pctSum - 100) <= 0.05, `${preset.id} pct sum ${pctSum} != 100`);
    assert.equal(amtSum, 50000, `${preset.id} amount sum ${amtSum} != 50000`);
  }

  const sat = computePayoutPreset('satellite_1_in_5', 50, 10500, { seatValue: 1100 });
  assert.equal(sat.payouts.filter((p) => p.label === 'Seat Awarded').length, 9);
  assert.equal(sat.payouts.reduce((s, p) => s + p.amount, 0), 10500);
});

test('duration simulator & chipset calculator produce exact starting stacks and realistic projections', () => {
  const wsopMain = TOURNAMENT_TEMPLATES.find((t) => t.id === 'wsop-main-event');
  const sim = simulateTournamentRun({
    startingChips: wsopMain.starting_chips,
    expectedEntries: 100,
    blindStructure: wsopMain.blind_structure,
    lateRegLevels: wsopMain.late_registration_levels,
    startTimeIso: '2026-12-15T18:00:00.000Z',
  });
  assert.equal(sim.startingBB, 300);
  assert.ok(sim.maxLateRegBB > 0);
  assert.ok(sim.projectedFinishLevel >= 10);
  assert.ok(sim.lateRegCloseTimeIso);
  assert.ok(sim.dinnerBreakTimeIso);

  for (const stack of [10000, 15000, 20000, 25000, 30000, 40000, 50000, 60000, 150000]) {
    const chips = calculateChipsetBreakdown({
      startingChips: stack,
      expectedEntries: 80,
      blindStructure: wsopMain.blind_structure,
    });
    const sum = chips.perPlayer.reduce((s, r) => s + r.subtotal, 0);
    assert.equal(sum, stack, `Chipset breakdown for ${stack} summed to ${sum}`);
    assert.ok(chips.totalRacks >= 1);
  }
});

test('economics calculator computes guarantee break-even and low/target/high scenarios', () => {
  const econ = calculateTournamentEconomics({
    buyinAmount: 1000,
    buyinFee: 110,
    staffPoolPct: 3,
    promoDropPct: 1,
    bountyAmount: 0,
    dealerBonusCost: 20,
    guarantee: 100000,
    expectedEntries: 100,
    reentryRate: 0.2,
  });
  assert.equal(econ.netPrizePerEntry, 960);
  assert.equal(econ.breakEvenEntries, 105);
  assert.ok(econ.scenarios.low.overlay > 0);
  assert.equal(econ.scenarios.target.overlay, 0);
  assert.ok(econ.scenarios.target.surplus > 0);
});

test('reverse structure generator produces TDA-valid, warning-free schedules across paces and variants', () => {
  for (const cfg of [
    { targetMinutes: 240, expectedEntries: 40, startingChips: 20000, pace: 'turbo', gameVariant: 'nlh' },
    { targetMinutes: 360, expectedEntries: 80, startingChips: 30000, pace: 'regular', gameVariant: 'plo', includeDinnerBreak: true },
    { targetMinutes: 480, expectedEntries: 120, startingChips: 40000, pace: 'deep', gameVariant: 'horse', includeDinnerBreak: true },
    { targetMinutes: 300, expectedEntries: 60, startingChips: 25000, pace: 'regular', gameVariant: 'lhe' },
  ]) {
    const res = generateReverseStructure(cfg);
    assert.ok(res.structure.length >= 22);
    const check = validateBlindStructure(res.structure);
    assert.equal(check.valid, true, `Generated structure invalid for ${cfg.gameVariant}/${cfg.pace}: ${JSON.stringify(check.errors)}`);
    assert.equal(check.errors.filter((e) => e.severity === 'error').length, 0);
  }
});

test('TTD / CSV / text / JSON structure importer parses all formats cleanly', () => {
  const rawText = [
    'Level 1: 100/200 (200) 20m',
    'Level 2: 200/400 (400) 20m',
    'Break 15m - Color Up 100s',
    'Level 3: 300/600 (600) 20m',
    'Dinner Break 60 min',
    'Level 4: 500/1000 (1000) 20m',
  ].join('\n');
  const parsed = parseImportedStructure(rawText);
  assert.equal(parsed.parsedCount, 6);
  assert.equal(parsed.structure[2].is_break, true);
  assert.equal(parsed.structure[2].color_up, 100);
  assert.equal(parsed.structure[4].is_dinner_break, true);
  assert.equal(parsed.structure[4].duration, 60);

  const csv = 'Lvl,SB,BB,Ante,Min\n1,100,200,200,15\n2,200,400,400,15\n';
  const parsedCsv = parseImportedStructure(csv);
  assert.equal(parsedCsv.parsedCount, 2);
  assert.equal(parsedCsv.structure[1].big_blind, 400);

  const json = JSON.stringify(parsedCsv.structure);
  const parsedJson = parseImportedStructure(json);
  assert.equal(parsedJson.parsedCount, 2);
});

test('mixed-game rotation, mystery bounty pool reconciliation, Limit/Stud validation, and PA cues work', () => {
  const horse0 = getActiveMixedGame('horse', 0);
  assert.equal(horse0.current.code, 'LHE');
  assert.equal(horse0.next.code, 'O8');
  assert.equal(getActiveMixedGame('horse', 2).current.code, 'RAZZ');
  assert.equal(getActiveMixedGame('mixed_nlh_plo', 1).current.code, 'PLO');

  const envelopes = generateMysteryEnvelopePool(25000, 20);
  assert.equal(envelopes.reduce((s, e) => s + e.amount * e.count, 0), 25000);
  assert.equal(envelopes.reduce((s, e) => s + e.count, 0), 20);

  const badLimits = validateBlindStructure([
    { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20, small_bet: 600, big_bet: 400 },
  ]);
  assert.equal(badLimits.valid, false);
  assert.ok(badLimits.errors.some((e) => e.code === 'SMALL_BET_EXCEEDS_BIG'));

  const cue = getMilestoneAnnouncement({
    currentRow: { is_break: true, duration: 60, is_dinner_break: true, color_up: 100, label: 'Dinner Break' },
  });
  assert.equal(cue.type, 'dinner_break');
  assert.match(cue.spokenText, /60 Minute Dinner Break/i);
  assert.equal(getDefaultTableMax('horse'), 7);
  assert.deepEqual(getDefaultRedrawLevels(8), [24, 16, 8]);
});

test('shot clock normalizer unifies nested and flat table-tablet settings', () => {
  const fromFlat = normalizeShotClockConfig({ shot_clock_enabled: true, shot_clock_seconds: 25, shot_clock_time_banks: 4 });
  assert.equal(fromFlat.enabled, true);
  assert.equal(fromFlat.seconds, 25);
  assert.equal(fromFlat.time_bank_chips, 4);
  assert.equal(fromFlat.device_target, 'table_tablet');

  const patch = buildShotClockSettingsPatch({ enabled: true, seconds: 30, time_bank_chips: 6 });
  assert.equal(patch.shot_clock_enabled, true);
  assert.equal(patch.shot_clock_seconds, 30);
  assert.equal(patch.shot_clock_time_banks, 6);
  assert.equal(patch.shot_clock.enabled, true);
  assert.equal(patch.shot_clock.device_target, 'table_tablet');
});

test('structure preflight validator catches color-up chip conflicts and passes clean templates', () => {
  const broken = validateStructurePreflight({
    blindStructure: [
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { is_break: true, duration: 15, label: 'Color Up 100s', color_up: 100 },
      { level: 2, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
    ],
    startingChips: 20000,
  });
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.some((e) => e.code === 'COLOR_UP_CONFLICT'));

  for (const tpl of TOURNAMENT_TEMPLATES) {
    const clean = validateStructurePreflight({
      blindStructure: tpl.blind_structure,
      startingChips: tpl.starting_chips,
      lateRegLevels: tpl.late_registration_levels,
      gameVariant: tpl.game_variant,
      tournamentType: tpl.tournament_type,
    });
    assert.equal(clean.ok, true, `${tpl.id} failed preflight: ${JSON.stringify(clean.errors)}`);
  }
});

test('ICM & chip-chop deal calculator reconciles exactly to prize pool with optional save-for-1st', () => {
  const players = [
    { id: 'p1', name: 'Alice', chips: 500000 },
    { id: 'p2', name: 'Bob', chips: 300000 },
    { id: 'p3', name: 'Carol', chips: 200000 },
  ];
  const payouts = [10000, 6000, 4000]; // total 20,000

  const icm = calculateIcmDeal(players, payouts, { mode: 'icm', saveForFirstPct: 10 });
  assert.equal(icm.totalPool, 20000);
  assert.equal(icm.savedForFirst, 2000);
  assert.equal(icm.distributablePool, 18000);
  assert.equal(icm.players.reduce((s, p) => s + p.dealAmount, 0), 18000);
  // Chip leader gets highest ICM, short stack gets more than pure chip-chop
  assert.ok(icm.players[0].dealAmount > icm.players[1].dealAmount);
  assert.ok(icm.players[1].dealAmount > icm.players[2].dealAmount);

  const chipChop = calculateIcmDeal(players, payouts, { mode: 'chip_chop', saveForFirstPct: 0 });
  assert.equal(chipChop.players.reduce((s, p) => s + p.dealAmount, 0), 20000);
  assert.ok(chipChop.players[2].dealAmount >= 4000);
});

test('PKO 50/50 split, chip audit typo guard, breaking order, overlay telemetry, cage overlap, ETA, curve & packs work', () => {
  const pko = calculatePkoKnockoutSplit(125, 100);
  assert.equal(pko.instantCashAward, 63);
  assert.equal(pko.addedToKillerHead, 62);
  assert.equal(pko.killerNewBounty, 162);

  const audit = auditChipsInPlay({
    startingChips: 20000,
    totalEntries: 10,
    countedStacks: [
      { id: '1', name: 'A', chips: 40000 },
      { id: '2', name: 'B', chips: 50000 },
      { id: '3', name: 'C', chips: 50000 },
      { id: '4', name: 'Typo', chips: 250000 },
    ],
  });
  assert.equal(audit.expectedTotalChips, 200000);
  assert.equal(audit.countedTotalChips, 390000);
  assert.equal(audit.status, 'discrepancy');
  assert.equal(audit.outliers.length, 1);
  assert.equal(audit.outliers[0].name, 'Typo');

  const order = computeTableBreakingOrder([
    { table_number: 1, player_count: 7, is_feature: true },
    { table_number: 4, player_count: 8 },
    { table_number: 9, player_count: 8 },
    { table_number: 6, player_count: 7 },
  ]);
  assert.deepEqual(order.map((t) => t.table_number), [6, 9, 4, 1]);

  const ov = calculateRegistrationVelocityAndOverlay({
    guarantee: 50000,
    buyinAmount: 500,
    currentEntries: 40,
    currentLevel: 6,
    lateRegLevels: 8,
  });
  assert.equal(ov.breakEvenEntries, 100);
  assert.equal(ov.riskLevel, 'overlay_risk');
  assert.ok(ov.projectedOverlay > 0);

  const wsop = TOURNAMENT_TEMPLATES.find((t) => t.id === 'wsop-main-event');
  const overlap = detectCageChipsetOverlaps([
    { name: 'Event A', scheduled_start: '2026-12-20T18:00:00Z', starting_chips: 30000, expected_entries: 100, blind_structure: wsop.blind_structure },
    { name: 'Event B', scheduled_start: '2026-12-20T20:00:00Z', starting_chips: 30000, expected_entries: 100, blind_structure: wsop.blind_structure },
  ], { 100: 500 });
  assert.equal(overlap.hasAnyShortage, true);
  assert.equal(overlap.windows.length, 1);

  const eta = estimateAlternateWaitMinutes({ alternatesCount: 6, eliminatedCount: 12, elapsedMinutes: 60 });
  assert.equal(eta.estimatedMinutesPerSeat, 5);
  assert.equal(eta.estimatedQueueClearMinutes, 30);

  const curve = computePlayabilityCurve(wsop.blind_structure, wsop.starting_chips, { lateRegLevels: wsop.late_registration_levels });
  assert.ok(curve.length >= 10);
  assert.equal(curve[0].startingStackBB, 300);

  const wpt = TOURNAMENT_TEMPLATES.find((t) => t.id === 'wpt-prime-championship');
  const cmp = diffTemplates(wsop, wpt);
  assert.equal(cmp.rows.length, 8);

  assert.ok(TDA_2024_QUICK_RULES.length >= 12);
  const catalogIds = new Set(TOURNAMENT_TEMPLATES.map((t) => t.id));
  for (const pack of STARTER_ROOM_PACKS) {
    assert.ok(pack.templateIds.length === 5);
    for (const id of pack.templateIds) {
      assert.ok(catalogIds.has(id), `Pack ${pack.id} references unknown template ${id}`);
    }
  }
});
