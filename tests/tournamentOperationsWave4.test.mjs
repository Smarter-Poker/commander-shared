import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBustToCashConversionOffer,
  summarizeFestivalSeries,
  detectFestivalTableCapacityConflicts,
  generateCrossVenueSatelliteVoucher,
  verifyCrossVenueSatelliteVoucher,
  computeDealerStringRotationAndTokes,
  reconcileSplitTenderSettlement,
  computeMultiDayEscrowLedger,
  buildTaxComplianceFormsSummary,
  evaluateFreerollQualification,
  reconcilePhysicalBountyTokens,
  computePostEventStructureAutoTune,
  computeLivePaceDriftAndOverflow,
  evaluateBubbleProtectionAndVipAlerts,
  JURISDICTION_COMPLIANCE_PRESETS,
  applyJurisdictionCompliancePreset,
  generateSandboxTrainingDrillFixture,
  translatePublicTournamentLabel,
} from '../src/lib/commander/tournamentAnalytics.js';

test('buildBustToCashConversionOffer builds cash game waitlist picks, express reentry & ITM payout pass', () => {
  const offer = buildBustToCashConversionOffer({
    tournament: { id: 't-100', buyin_amount: 400, buyin_fee: 60 },
    bustedEntry: { id: 'e-55', player_id: 'p-1', player_name: 'Alex', rebuy_count: 1 },
    cashGames: [
      { id: 'g-1', game_type: 'NLH', stakes: '$1/$3', open_seats: 2, waitlist_count: 0 },
      { id: 'g-2', game_type: 'PLO', stakes: '$2/$5', open_seats: 0, waitlist_count: 4 },
    ],
    canReenter: true,
    lateRegOpen: true,
    payoutAmount: 6200,
    finishPosition: 2,
  });
  assert.equal(offer.reentry_eligible, true);
  assert.equal(offer.reentry_total_cost, 460);
  assert.ok(offer.express_reentry_code.startsWith('REENTRY-'));
  assert.equal(offer.recommended_cash_games[0].instant_seat_available, true);
  assert.equal(offer.express_payout_pass.w2g_required, true);
});

test('summarizeFestivalSeries and detectFestivalTableCapacityConflicts catch table shortages', () => {
  const events = [
    { id: '1', name: 'Event 1A', scheduled_start: '2026-12-20T18:00:00Z', expected_entries: 120, buyin_amount: 300, buyin_fee: 50, guaranteed_pool: 50000 },
    { id: '2', name: 'Nightly Turbo', scheduled_start: '2026-12-20T19:00:00Z', expected_entries: 90, buyin_amount: 150, buyin_fee: 30, guaranteed_pool: 10000 },
  ];
  const summary = summarizeFestivalSeries(events, { festivalName: 'Winter Classic' });
  assert.equal(summary.eventCount, 2);
  assert.equal(summary.totalGuarantee, 60000);

  const cap = detectFestivalTableCapacityConflicts({
    events,
    totalRoomTables: 16,
    reservedCashTables: 6,
    defaultTableMax: 9,
  });
  assert.equal(cap.availableTournamentTables, 10);
  assert.equal(cap.hasConflicts, true);
  assert.ok(cap.peakTablesRequested > 10);
});

test('generateCrossVenueSatelliteVoucher and verifyCrossVenueSatelliteVoucher enforce checksum and target venue', () => {
  const voucher = generateCrossVenueSatelliteVoucher({
    sourceVenueId: 101,
    targetVenueId: 202,
    sourceTournamentId: 'sat-1',
    playerName: 'Jordan',
    playerId: 'p-9',
    seatValue: 1100,
    issuedAt: '2026-12-14T12:00:00.000Z',
  });
  assert.equal(voucher.inter_venue_payable, 1100);

  const wrongVenue = verifyCrossVenueSatelliteVoucher(voucher, 303);
  assert.equal(wrongVenue.valid, false);

  const ok = verifyCrossVenueSatelliteVoucher(voucher, 202);
  assert.equal(ok.valid, true);
  assert.equal(ok.inter_venue_receivable, 1100);
});

test('computeDealerStringRotationAndTokes skips broken tables and conserves toke pennies', () => {
  const res = computeDealerStringRotationAndTokes({
    dealers: [
      { id: 'd1', name: 'Dana', downs_dealt: 7 },
      { id: 'd2', name: 'Eli', downs_dealt: 5 },
      { id: 'd3', name: 'Fran', downs_dealt: 3 },
    ],
    activeTables: [1, 2, 3],
    brokenTables: [2],
    tokePool: 1000.01,
  });
  assert.deepEqual(res.liveTables, [1, 3]);
  assert.equal(res.reliefCount, 1);
  assert.equal(res.totalDistributed, 1000.01);
});

test('reconcileSplitTenderSettlement and computeMultiDayEscrowLedger reconcile exactly', () => {
  const split = reconcileSplitTenderSettlement({
    totalDue: 1100,
    tenders: [
      { type: 'cash', amount: 400 },
      { type: 'chips', amount: 200 },
      { type: 'voucher', amount: 500, reference: 'XVSAT-1' },
    ],
  });
  assert.equal(split.balanced, true);
  assert.equal(split.byType.voucher, 500);

  const escrow = computeMultiDayEscrowLedger({
    flights: [
      { id: 'f1', flight_label: 'Day 1A', entries: 100, buyin_amount: 500, buyin_fee: 65, payouts_paid: 5000 },
      { id: 'f2', flight_label: 'Day 1B', entries: 140, buyin_amount: 500, buyin_fee: 65, payouts_paid: 7000 },
    ],
    day2PayoutsPaid: 108000,
    seriesGuarantee: 100000,
  });
  assert.equal(escrow.totalCollectedPool, 120000);
  assert.equal(escrow.totalEscrowCarried, 108000);
  assert.equal(escrow.settled, true);
});

test('buildTaxComplianceFormsSummary handles W-2G, 1042-S, and IRS Form 5754 multi-recipient splits', () => {
  const chop = buildTaxComplianceFormsSummary({
    grossPayout: 18000,
    buyinCost: 1000,
    splitRecipients: [
      { recipient_name: 'Player A', share_pct: 60, tin_provided: true, is_foreign: false },
      { recipient_name: 'Player B', share_pct: 40, tin_provided: false, is_foreign: false },
    ],
  });
  assert.equal(chop.requiresForm5754, true);
  assert.equal(chop.recipients[0].form_type, 'W-2G');
  assert.equal(chop.recipients[0].withholding_amount, 0);
  assert.equal(chop.recipients[1].form_type, 'W-2G');
  assert.equal(chop.recipients[1].withholding_rate_pct, 24);
  assert.equal(chop.totalWithholding + chop.totalNetDisbursed, 18000);

  const foreign = buildTaxComplianceFormsSummary({
    playerName: 'Visitor',
    isForeignPlayer: true,
    grossPayout: 4000,
    buyinCost: 500,
  });
  assert.equal(foreign.recipients[0].form_type, '1042-S');
  assert.equal(foreign.recipients[0].withholding_rate_pct, 30);
});

test('freeroll hours gate, bounty token audit, structure auto-tune, pace drift, bubble protection, jurisdiction, sandbox & bilingual work', () => {
  const free = evaluateFreerollQualification({
    cashMinutesPlayed: 1320,
    baseBuyin: 200,
    rules: { min_cash_hours: 20, discount_tier_hours: 10, discount_pct: 50 },
  });
  assert.equal(free.tier, 'full_freeroll');
  assert.equal(free.effectiveBuyin, 0);

  const partial = evaluateFreerollQualification({
    cashMinutesPlayed: 720,
    baseBuyin: 200,
    rules: { min_cash_hours: 20, discount_tier_hours: 10, discount_pct: 50 },
  });
  assert.equal(partial.tier, 'partial_discount');
  assert.equal(partial.effectiveBuyin, 100);

  const tokens = reconcilePhysicalBountyTokens({
    totalPaidBountyEntries: 84,
    redeemedTokensAtCage: 70,
    activeSurvivingPlayers: 12,
    unredeemedPlayerHeldTokens: 0,
    bountyPerToken: 100,
  });
  assert.equal(tokens.balanced, false);
  assert.equal(tokens.varianceTokens, -2);
  assert.equal(tokens.status, 'missing_tokens');

  const tune = computePostEventStructureAutoTune({
    plannedMinutes: 300,
    actualMinutes: 420,
    finalTableAvgBb: 12,
    targetFtAvgBb: 25,
    blindStructure: Array.from({ length: 10 }, (_, i) => ({ level: i + 1, small_blind: 100 * (i + 1), big_blind: 200 * (i + 1), duration: 25 })),
  });
  assert.equal(tune.needsTuning, true);
  assert.ok(tune.tunedStructure[8].duration < 25);

  const drift = computeLivePaceDriftAndOverflow({
    totalEntries: 100,
    activePlayers: 78,
    elapsedMinutes: 90,
    plannedTotalMinutes: 360,
    allocatedTables: 8,
    tableMax: 9,
    lateRegOpen: true,
    entriesPer30Min: 18,
    bustsPer30Min: 6,
  });
  assert.equal(drift.overflowAlert, true);
  assert.ok(drift.overflowTablesNeeded >= 2);

  const bubble = evaluateBubbleProtectionAndVipAlerts({
    bustedPosition: 10,
    payingPlaces: 9,
    entryMeta: { early_bird_applied: true },
    bubbleProtectionEnabled: true,
    buyinAmount: 300,
    regularPlayersInCashGames: [{ player_id: 'vip-1', player_name: 'Sam', table_number: 4 }],
    registeredPlayerIds: [],
    minutesToLateRegClose: 30,
  });
  assert.equal(bubble.bubbleProtectionAwarded, true);
  assert.equal(bubble.bubbleVoucherValue, 300);
  assert.equal(bubble.vipLateRegNudges.length, 1);

  assert.ok(JURISDICTION_COMPLIANCE_PRESETS.length >= 5);
  const tx = applyJurisdictionCompliancePreset('texas_social', {});
  assert.equal(tx.jurisdiction_code, 'TX');

  const drill = generateSandboxTrainingDrillFixture({ venueId: 99, playerCount: 27, tableMax: 9 });
  assert.equal(drill.tournament.is_test_data, true);
  assert.equal(drill.entries.length, 27);

  assert.equal(translatePublicTournamentLabel('Prize Pool', 'es'), 'Pozo De Premios');
});
