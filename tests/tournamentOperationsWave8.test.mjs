import test from 'node:test';
import assert from 'node:assert/strict';

import * as Wave8 from '../src/lib/commander/tournamentOperationsWave8.js';
import * as Analytics from '../src/lib/commander/tournamentAnalytics.js';

test('Wave8: tournamentAnalytics re-exports all Wave 8 engines', () => {
  for (const key of Object.keys(Wave8)) {
    assert.equal(Analytics[key], Wave8[key], `Missing re-export for ${key}`);
  }
});

test('Wave8: Hendon Mob export formats valid CSV with deal flag and prize pool', () => {
  const res = Wave8.buildHendonMobResultsExport(
    { name: 'Spring Main Event', buyin_amount: 1100, buyin_fee: 100, scheduled_start: '2026-05-15T18:00:00Z' },
    [
      { finish_position: 2, player_name: 'Jordan, P.', city: 'Austin', state: 'TX', payout_amount: 18500, deal_made: true },
      { finish_position: 1, player_name: 'Alex Rivera', city: 'Dallas', state: 'TX', payout_amount: 25000, bounty_payout: 5000, deal_made: true },
    ],
    { venue_name: 'Texas Poker Club' }
  );
  assert.equal(res.paid_places, 2);
  assert.equal(res.total_prize_pool, 48500);
  assert.equal(res.rows[0].player_name, 'Alex Rivera');
  assert.ok(res.csv.includes('"Jordan, P."'));
  assert.ok(res.csv.includes('25000.00'));
});

test('Wave8: Signed event webhook emits deterministic signature and headers', () => {
  const w1 = Wave8.buildTournamentWebhookEvent('final_table_reached', { id: 't1', name: 'Main' }, { remaining: 9 }, { signing_secret: 'sec-1', timestamp: '2026-05-15T20:00:00Z' });
  const w2 = Wave8.buildTournamentWebhookEvent('final_table_reached', { id: 't1', name: 'Main' }, { remaining: 9 }, { signing_secret: 'sec-1', timestamp: '2026-05-15T20:00:00Z' });
  assert.equal(w1.signature, w2.signature);
  assert.equal(w1.headers['X-Commander-Event'], 'final_table_reached');
  assert.ok(w1.signature.startsWith('sha256='));
});

test('Wave8: IRS Form 5754 staking split computes per-recipient W-2G and backup withholding', () => {
  const split = Wave8.computeForm5754StakingSplit(20000, 1000, [
    { name: 'Player A', pct: 60, tin_provided: true, role: 'player' },
    { name: 'Backer B', pct: 40, tin_provided: false, role: 'backer' },
  ]);
  assert.equal(split.valid_split, true);
  assert.equal(split.w2g_forms_required, 2);
  assert.equal(split.splits[0].net_winnings, 11400);
  assert.equal(split.splits[1].backup_withholding, Math.round(7600 * 0.24 * 100) / 100);
});

test('Wave8: Guarantee overlay velocity flags risk and recommends actionable levers', () => {
  const forecast = Wave8.computeGuaranteeOverlayVelocity({
    guaranteed_pool: 50000,
    buyin_to_pool: 200,
    current_entries: 100,
    late_reg_elapsed_minutes: 120,
    late_reg_total_minutes: 180,
  });
  assert.equal(forecast.risk_level, 'high');
  assert.ok(forecast.projected_overlay > 0);
  assert.ok(forecast.recommended_levers.length >= 2);
});

test('Wave8: Printer fleet telemetry identifies faults and plans failover replay', () => {
  const health = Wave8.evaluatePrinterFleetHealth(
    [
      { id: 'p-reg', name: 'Reg 1', role: 'registration', status: 'online', paper_out: true },
      { id: 'p-cage', name: 'Cage 1', role: 'cage', status: 'online' },
    ],
    [{ job_id: 'j-1', role: 'registration' }]
  );
  assert.equal(health.fleet_status, 'degraded');
  assert.equal(health.replayable_jobs_now, 1);
  assert.equal(health.replay_plan[0].replay_printer_id, 'p-cage');
});

test('Wave8: Alternates queue expires overdue callouts and selects next players', () => {
  const q = Wave8.evaluateAlternatesQueue(
    [
      { id: 'a1', player_name: 'Late Bob', status: 'called', called_at: '2026-01-01T00:00:00Z' },
      { id: 'a2', player_name: 'Next Sara', status: 'waiting' },
    ],
    { now_ms: Date.parse('2026-01-01T00:06:00Z'), callout_window_seconds: 300, open_seats: 1 }
  );
  assert.equal(q.expired_no_show_count, 1);
  assert.equal(q.next_to_call[0].player_name, 'Next Sara');
});

test('Wave8: Cryptographic table redraw is deterministic with audit hash', () => {
  const players = Array.from({ length: 18 }, (_, i) => ({ entry_id: `e-${i + 1}`, player_name: `P${i + 1}`, current_chips: 50000 }));
  const r1 = Wave8.generateCryptographicTableRedraw(players, [1, 2], { seed: 'ft-seed-1', table_max: 9 });
  const r2 = Wave8.generateCryptographicTableRedraw(players, [1, 2], { seed: 'ft-seed-1', table_max: 9 });
  assert.equal(r1.audit_hash, r2.audit_hash);
  assert.equal(r1.stage_label, '2-Table Redraw');
  assert.equal(r1.assignments.length, 18);
});

test('Wave8: Mystery bounty podium board tracks remaining tiers and grand prize reveal', () => {
  const board = Wave8.computeMysteryBountyPodiumState(
    [
      { id: 'e1', amount: 25000, claimed: false },
      { id: 'e2', amount: 5000, claimed: true, claimed_by: 'Sam' },
      { id: 'e3', amount: 5000, claimed: false },
    ],
    { player_name: 'Alex', amount: 25000, revealed_at: '2026-05-15T22:00:00Z' }
  );
  assert.equal(board.remaining_envelopes, 2);
  assert.equal(board.top_remaining_bounty, 25000);
  assert.equal(board.active_reveal.is_grand_prize, true);
  assert.equal(board.tv_safe_no_shot_clock, true);
});

test('Wave8: TDA penalty tracker calculates orbit countdown and repeat offenders', () => {
  const res = Wave8.evaluateTdaPenaltyAndRuling(
    [
      { id: 'p1', player_id: 'u1', player_name: 'Dan', penalty_type: 'warning' },
      { id: 'p2', player_id: 'u1', player_name: 'Dan', penalty_type: '1_orbit', missed_hands_served: 3 },
    ],
    { table_players: 9 }
  );
  assert.equal(res.active_penalties.length, 1);
  assert.equal(res.active_penalties[0].remaining_missed_hands, 6);
  assert.deepEqual(res.repeat_offenders, ['Dan']);
});

test('Wave8: Staff toke pool splits dealer downs and floor points with payroll CSV', () => {
  const pool = Wave8.computeTournamentStaffTokePool(
    1000,
    [
      { staff_id: 'd1', name: 'Dealer 1', role: 'dealer', downs: 10 },
      { staff_id: 'd2', name: 'Dealer 2', role: 'dealer', downs: 5 },
      { staff_id: 'f1', name: 'Floor 1', role: 'floor', points: 10 },
    ],
    { dealer_pool_pct: 0.75 }
  );
  assert.equal(pool.dealer_pool, 750);
  assert.equal(pool.floor_pool, 250);
  assert.equal(pool.payouts[0].payout, 500);
  assert.ok(pool.csv.includes('Dealer 1'));
});

test('Wave8: Seasonal series cloner, Early-Bird bubble protection, Satellite bridge, Last Longer, Offline clock, Finisher card & Preflight gate', () => {
  const cloned = Wave8.cloneTournamentSeriesWithOffset([{ id: 'e1', name: 'Opener', scheduled_start: '2026-01-01T18:00:00Z', buyin_amount: 300 }], { offset_days: 30, buyin_delta: 50, new_series_name: 'Spring' });
  assert.equal(cloned.events[0].cloned_buyin, 350);

  const eb = Wave8.evaluateEarlyBirdAndBubbleProtection({ id: 'e1', player_name: 'Bub', registered_level: 1, finish_position: 11 }, { id: 't1', buyin_amount: 200, buyin_fee: 40, paid_places: 10 });
  assert.equal(eb.refund_voucher_triggered, true);
  assert.equal(eb.refund_credit_amount, 240);

  const sat = Wave8.evaluateSatelliteSeatBridge([{ player_id: 'p1', player_name: 'One' }, { player_id: 'p2', player_name: 'Two' }], [{ player_id: 'p1' }], { target_tournament_id: 'main-1', seat_value: 1100 });
  assert.equal(sat.auto_enrolled_count, 1);
  assert.equal(sat.converted_credit_count, 1);

  const ll = Wave8.evaluateLastLongerSidePromo({ name: 'Ladies LL', prize_amount: 500, enrolled_entry_ids: ['1', '2'] }, [{ id: '1', player_name: 'A', status: 'eliminated' }, { id: '2', player_name: 'B', status: 'active' }]);
  assert.equal(ll.status, 'winner_crowned');
  assert.equal(ll.winner.player_name, 'B');

  const clk = Wave8.computeOfflineClockContinuity({ status: 'running', captured_at_ms: 1000000, current_level: 1, time_remaining_seconds: 60, blind_structure: [{ duration_minutes: 20 }, { duration_minutes: 20 }] }, 1000000 + 120000);
  assert.equal(clk.current_level, 2);
  assert.equal(clk.levels_advanced_offline, 1);
  assert.equal(clk.needs_reconcile, true);

  const card = Wave8.buildShareableFinisherCard({ player_name: 'Champ', finish_position: 1, payout_amount: 12500 }, { id: 't1', name: 'Main', total_entries: 120 });
  assert.equal(card.badge, 'CHAMPION');
  assert.ok(card.verification_code.startsWith('VER-'));

  const pre = Wave8.evaluateTournamentPreflightReadiness({ blind_structure: [{ big_blind: 100 }, { big_blind: 200 }, { big_blind: 400 }], tables_assigned: 4, tablets_online: 4, printers_healthy: 1, wall_tv_paired: true, starting_chips: 20000, buyin_amount: 200 });
  assert.equal(pre.all_green, true);
  assert.equal(pre.ready_to_start, true);
});
