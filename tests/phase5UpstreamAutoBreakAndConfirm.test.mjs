import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
const readSrc = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');

async function loadAutoBreak() {
  const parseBlindUrl = new URL('../src/lib/parseBlindStructure.js', import.meta.url).href;
  const src = readSrc('src/lib/commander/tournamentAutoBreak.js')
    .replace(/from ['"]@supabase\/supabase-js['"]/, `from 'data:text/javascript,export function createClient(){ throw new Error("unexpected createClient in unit test"); }'`)
    .replace(/from ['"]\.\.\/parseBlindStructure['"]/, `from '${parseBlindUrl}'`);
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}

const STRUCTURE_WITH_BREAKS = [
  { level: 1, small_blind: 100, big_blind: 200 },
  { level: 2, small_blind: 200, big_blind: 400 },
  { is_break: true, duration_minutes: 15 },
  { level: 3, small_blind: 300, big_blind: 600 },
  { level: 4, small_blind: 400, big_blind: 800 },
  { is_break: true, duration_minutes: 15 },
  { level: 5, small_blind: 500, big_blind: 1000 },
];

test('isWithinConfiguredRebuyWindow handles null, zero, invalid, and break-interleaved structures', async () => {
  const { isWithinConfiguredRebuyWindow } = await loadAutoBreak();

  assert.equal(isWithinConfiguredRebuyWindow(null), false);
  assert.equal(isWithinConfiguredRebuyWindow({}), false);
  assert.equal(isWithinConfiguredRebuyWindow({ rebuy_end_level: 0, current_level: 0 }), false);
  assert.equal(isWithinConfiguredRebuyWindow({ rebuy_end_level: -2, current_level: 0 }), false);
  assert.equal(isWithinConfiguredRebuyWindow({ rebuy_end_level: 'not-a-number', current_level: 0 }), false);

  // Without blind_structure, falls back to 1-indexed current_level + 1
  assert.equal(isWithinConfiguredRebuyWindow({ rebuy_end_level: 4, current_level: 3 }), true);
  assert.equal(isWithinConfiguredRebuyWindow({ rebuy_end_level: 4, current_level: 4 }), false);

  // With interleaved break at index 2, index 4 is playing Level 4 (still within rebuy_end_level=4)
  assert.equal(
    isWithinConfiguredRebuyWindow({
      rebuy_end_level: 4,
      current_level: 4,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    true,
  );
  // Index 5 is a break after playing Level 4 (playLevel is still 4 <= 4)
  assert.equal(
    isWithinConfiguredRebuyWindow({
      rebuy_end_level: 4,
      current_level: 5,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    true,
  );
  // Index 6 is playing Level 5 (past rebuy_end_level=4)
  assert.equal(
    isWithinConfiguredRebuyWindow({
      rebuy_end_level: 4,
      current_level: 6,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    false,
  );

  // Extended past defined blind rows: index 7 = playLevel 5 + (7 - 6) = 6
  assert.equal(
    isWithinConfiguredRebuyWindow({
      rebuy_end_level: 5,
      current_level: 7,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    false,
  );
  assert.equal(
    isWithinConfiguredRebuyWindow({
      rebuy_end_level: 6,
      current_level: 7,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    true,
  );
});

test('isReEntryPeriodOver respects both break-aware late registration and rebuy windows', async () => {
  const { isReEntryPeriodOver } = await loadAutoBreak();

  assert.equal(isReEntryPeriodOver(null), false);
  // Neither configured -> over from start
  assert.equal(isReEntryPeriodOver({ current_level: 0 }), true);

  // During break-aware late registration (index 4 = playing level 4 <= 4) -> NOT over
  assert.equal(
    isReEntryPeriodOver({
      current_level: 4,
      late_registration_levels: 4,
      rebuy_end_level: 2,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    false,
  );

  // Past both late registration (4) and rebuy (4) at index 6 (playing level 5) -> over
  assert.equal(
    isReEntryPeriodOver({
      current_level: 6,
      late_registration_levels: 4,
      rebuy_end_level: 4,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    true,
  );
});

test('withoutDealerCheck and buildAutoBreakMovePatch clear stale verification and set arrival metadata', async () => {
  const { withoutDealerCheck, buildAutoBreakMovePatch } = await loadAutoBreak();

  const cleaned = withoutDealerCheck({
    verified_at: '2026-12-28T10:00:00Z',
    verified_by: 'Dealer A',
    verified_by_staff_id: 'staff-1',
    verified_method: 'tablet_tap',
    absent_marked_at: '2026-12-28T09:50:00Z',
    absent_marked_by: 'Dealer A',
    blinded_off: true,
    incoming_move: { from_table: 1, to_table: 2 },
    bag_number: 'B-12',
  });

  assert.deepEqual(cleaned, { bag_number: 'B-12' });

  const ts = '2026-12-28T18:00:00.000Z';
  const patch = buildAutoBreakMovePatch(
    {
      table_number: 3,
      seat_number: 7,
      metadata: {
        verified_at: '2026-12-28T17:00:00Z',
        verified_by: 'Old Dealer',
        notes: 'vip',
      },
    },
    { table: 1, seat: 4 },
    ts,
  );

  assert.equal(patch.table_number, 1);
  assert.equal(patch.seat_number, 4);
  assert.equal(patch.status, 'seated');
  assert.equal(patch.metadata.verified_at, undefined);
  assert.equal(patch.metadata.verified_by, undefined);
  assert.equal(patch.metadata.notes, 'vip');
  assert.equal(patch.metadata.last_moved_at, ts);
  assert.deepEqual(patch.metadata.last_moved_from, { table: 3, seat: 7 });
  assert.equal(patch.metadata.move_reason, 'auto_table_break');
  assert.deepEqual(patch.metadata.incoming_move, {
    from_table: 3,
    from_seat: 7,
    to_table: 1,
    to_seat: 4,
    moved_at: ts,
    moved_by: 'Automatic Table Break',
    verified_at: null,
  });
});

test('checkAndExecuteAutoBreak returns null before touching Supabase when tournament is null or in break-aware rebuy window', async () => {
  const { checkAndExecuteAutoBreak } = await loadAutoBreak();

  assert.equal(await checkAndExecuteAutoBreak('t-1', null), null);
  assert.equal(
    await checkAndExecuteAutoBreak('t-1', {
      status: 'running',
      current_level: 4,
      rebuy_end_level: 4,
      blind_structure: STRUCTURE_WITH_BREAKS,
    }),
    null,
  );
});

test('ConfirmModal exports resolveVariant and supports optional custom SheetComponent while preserving default inline dialog', () => {
  const src = readSrc('src/components/commander/shared/ConfirmModal.jsx');
  assert.match(src, /export function resolveVariant\(opts\)/);
  assert.match(src, /export function useConfirmAction\(\{\s*SheetComponent = null\s*\} = \{\}\)/);
  assert.match(src, /if \(SheetComponent\)/);
  assert.match(src, /<SheetComponent/);
  // Default inline dialog remains intact for World Hub
  assert.match(src, /role="dialog"/);
  assert.match(src, /aria-modal="true"/);
});
