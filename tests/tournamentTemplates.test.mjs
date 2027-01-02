import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  TOURNAMENT_TEMPLATES,
  TEMPLATE_TOURS,
  TEMPLATE_CATEGORIES,
  GAME_VARIANTS,
  TOURNAMENT_TYPES,
  TDA_BLIND_PROGRESSION,
  filterTournamentTemplates,
  getGameVariantLabel,
  getTourLabel,
  applyBigBlindAnte,
  extendBlindStructure,
  scaleBlindDurations,
  analyzeBlindStructure,
  estimateDuration,
  formatBuyin,
  formatChips,
} from '../src/components/commander/tournaments/tournamentTemplates.js';
import { validateBlindStructure } from '../src/lib/commander/structureValidation.js';

const root = new URL('..', import.meta.url);
const readSrc = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');

test('ships 50 industry-standard BBA templates spanning WSOP, WPT, MSPT, RunGood, and Club Standard formats', () => {
  assert.equal(TOURNAMENT_TEMPLATES.length, 50);
  const ids = new Set(TOURNAMENT_TEMPLATES.map((t) => t.id));
  assert.equal(ids.size, TOURNAMENT_TEMPLATES.length);

  // Original 12 IDs preserved
  for (const requiredId of [
    'daily-deepstack',
    'nightly-turbo',
    'weekend-major',
    'bounty-hunter',
    'rebuy-madness',
    'satellite-qualifier',
    'progressive-knockout',
    'mystery-bounty',
    'hyper-turbo-shootout',
    'plo-deepstack',
    'monster-stack-championship',
    'club-freeroll-qualifier',
  ]) {
    assert.ok(ids.has(requiredId), `Missing original template ${requiredId}`);
  }

  // Flagship tour & game templates present
  for (const tourId of [
    'wsop-main-event',
    'wsop-monster-stack',
    'wsop-mystery-millions',
    'wsop-colossus',
    'wsop-millionaire-maker',
    'wsopc-main-event',
    'wpt-main-tour-championship',
    'wpt-prime-championship',
    'wpt-milestone-satellite',
    'mspt-main-event',
    'rungood-main-event',
    'wsop-plo-championship',
    'wsop-big-o-5card',
    'wsop-horse-championship',
    'club-short-deck-6plus',
  ]) {
    assert.ok(ids.has(tourId), `Missing industry tour template ${tourId}`);
  }

  assert.ok(TEMPLATE_TOURS.length >= 6);
  assert.ok(TEMPLATE_CATEGORIES.length >= 8);
  assert.ok(GAME_VARIANTS.length >= 9);
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'mystery_bounty'));
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'plo'));
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'freeroll'));
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'survivor'));
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'mixed'));
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'reentry'));
});

test('every template passes validateBlindStructure with zero errors/warnings, 20+ monotonic BBA levels, color-ups, and clean palette', () => {
  const prohibitedHex = /#(F59E0B|F97316|A855F7|D97706|EAB308|1877F2)/i;
  const validCategories = new Set(TEMPLATE_CATEGORIES.map((c) => c.id));
  const validTours = new Set(TEMPLATE_TOURS.map((t) => t.id));
  const validVariants = new Set(GAME_VARIANTS.map((g) => g.value));

  for (const tpl of TOURNAMENT_TEMPLATES) {
    assert.doesNotMatch(tpl.color, prohibitedHex, `${tpl.id} uses prohibited color ${tpl.color}`);
    assert.ok(validCategories.has(tpl.category), `${tpl.id} has unknown category ${tpl.category}`);
    assert.ok(validTours.has(tpl.tour), `${tpl.id} has unknown tour ${tpl.tour}`);
    assert.ok(validVariants.has(tpl.game_variant), `${tpl.id} has unknown game_variant ${tpl.game_variant}`);

    const validation = validateBlindStructure(tpl.blind_structure);
    assert.deepEqual(validation.errors, [], `${tpl.id} failed validateBlindStructure`);

    const playLevels = tpl.blind_structure.filter((l) => !l.is_break);
    assert.ok(playLevels.length >= 20, `${tpl.id} has only ${playLevels.length} play levels (expected >= 20)`);

    let prevBb = 0;
    let prevSb = 0;
    for (let i = 0; i < playLevels.length; i += 1) {
      const lvl = playLevels[i];
      assert.equal(lvl.level, i + 1, `${tpl.id} level numbering mismatch at index ${i}`);
      assert.ok(lvl.small_blind >= prevSb, `${tpl.id} SB decreased at L${lvl.level}`);
      assert.ok(lvl.small_blind <= lvl.big_blind, `${tpl.id} SB > BB at L${lvl.level}`);
      assert.ok(lvl.big_blind > prevBb, `${tpl.id} BB not strictly increasing at L${lvl.level}`);
      assert.equal(lvl.ante, lvl.big_blind, `${tpl.id} L${lvl.level} must use Big Blind Ante (ante === big_blind)`);
      assert.ok(lvl.duration >= 5 && lvl.duration <= 120, `${tpl.id} L${lvl.level} duration out of bounds`);
      prevBb = lvl.big_blind;
      prevSb = lvl.small_blind;
    }

    const analysis = analyzeBlindStructure(tpl.blind_structure, tpl.starting_chips, tpl.late_registration_levels);
    assert.equal(analysis.isBba, true, `${tpl.id} analysis.isBba must be true`);
    assert.ok(analysis.startingBB >= 50, `${tpl.id} startingBB=${analysis.startingBB} too shallow`);
    assert.ok(analysis.colorUpCount >= 2, `${tpl.id} should include >= 2 color-up breaks`);
    if (tpl.dinner_break) {
      assert.ok(analysis.dinnerBreakCount >= 1, `${tpl.id} declares dinner_break but has no dinner break row`);
    }
    if (tpl.is_multi_day) {
      assert.ok(analysis.dayBreakCount >= 1, `${tpl.id} is_multi_day but has no Bag & Tag day break row`);
    }
  }
});

test('filterTournamentTemplates filters accurately by tour, category, game variant, multi-day, and text query', () => {
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'wsop' }).length >= 10);
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'wpt' }).length >= 5);
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'mspt' }).length >= 4);
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'rungood' }).length >= 4);
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { gameVariant: 'plo' }).length >= 3);
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { gameVariant: 'horse' }).length >= 1);
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { multiDayOnly: true }).length >= 15);
  assert.ok(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { query: 'milestone' }).some((t) => t.id === 'wpt-milestone-satellite'));
  assert.equal(getGameVariantLabel('big_o'), 'Big O');
  assert.equal(getTourLabel('mspt'), 'MSPT');
});

test('applyBigBlindAnte, extendBlindStructure, and scaleBlindDurations work deterministically', () => {
  const base = [
    { level: 1, small_blind: 100, big_blind: 200, ante: 25, duration: 15 },
    { is_break: true, duration: 10, label: 'Break' },
    { level: 2, small_blind: 200, big_blind: 400, ante: 50, duration: 15 },
  ];

  const bba = applyBigBlindAnte(base, 1);
  assert.equal(bba[0].ante, 200);
  assert.equal(bba[1].is_break, true);
  assert.equal(bba[2].ante, 400);

  const extended = extendBlindStructure(bba, 5);
  const extendedPlay = extended.filter((l) => !l.is_break);
  assert.equal(extendedPlay.length, 7);
  assert.equal(extendedPlay[2].big_blind, 500);
  assert.equal(extendedPlay[2].ante, 500);
  for (let i = 1; i < extendedPlay.length; i += 1) {
    assert.ok(extendedPlay[i].big_blind > extendedPlay[i - 1].big_blind);
  }

  const scaled = scaleBlindDurations(bba, 30);
  assert.equal(scaled[0].duration, 30);
  assert.equal(scaled[1].duration, 10);
  assert.equal(scaled[2].duration, 30);

  assert.equal(TDA_BLIND_PROGRESSION[TDA_BLIND_PROGRESSION.length - 1][1], 1000000);
  assert.equal(formatBuyin(0, 0, 0), 'Freeroll');
  assert.equal(formatChips(1500000), '1.5M');
  assert.ok(estimateDuration(TOURNAMENT_TEMPLATES[0].blind_structure).startsWith('~'));
});

test('BlindStructureEditor and CreateTournamentModal expose BBA, +5 extend, dinner/day breaks, tour/game filters, and clean palette', () => {
  const editor = readSrc('src/components/commander/tournaments/BlindStructureEditor.jsx');
  const modal = readSrc('src/components/commander/modals/CreateTournamentModal.jsx');

  assert.match(editor, /Apply BBA/);
  assert.match(editor, /\+5 Levels Auto-Extend/);
  assert.match(editor, /\+ Dinner Break/);
  assert.match(editor, /\+ Day Break/);
  assert.match(editor, /scaleBlindDurations/);
  assert.match(editor, /analyzeBlindStructure/);
  assert.match(editor, /updateBreakColorUp/);
  assert.doesNotMatch(editor, /#(F59E0B|F97316|A855F7|1877F2)/i);

  assert.match(modal, /TEMPLATE_TOURS/);
  assert.match(modal, /TEMPLATE_CATEGORIES/);
  assert.match(modal, /GAME_VARIANTS/);
  assert.match(modal, /mystery_bounty/);
  assert.match(modal, /startingChips=\{startingChips\}/);
  assert.match(modal, /broadcast_to_smarter: postToClubPage,/);
  assert.doesNotMatch(modal, /#(F59E0B|F97316|A855F7|1877F2)/i);
});

test('no template plays longer than two hours without a break, and added breaks leave the rest alone', async () => {
  const { withScheduledBreaks } = await import('../src/lib/commander/structureValidation.js');
  const { TOURNAMENT_TEMPLATES } = await import('../src/components/commander/tournaments/tournamentTemplates.js');
  for (const template of TOURNAMENT_TEMPLATES) {
    let played = 0;
    for (const row of template.blind_structure) {
      played = row.is_break ? 0 : played + Number(row.duration);
      assert.ok(played <= 120, `${template.id} plays ${played} minutes without a break`);
    }
    assert.ok(!template.blind_structure.at(-1).is_break, `${template.id} ends on a level`);
  }
  const levels = Array.from({ length: 16 }, (_, i) => ({ level: i + 1, small_blind: 100, big_blind: 200, duration_minutes: 15 }));
  const out = withScheduledBreaks(levels);
  assert.deepEqual(out.map((row, i) => (row.is_break ? i : -1)).filter((i) => i >= 0), [8]);
  assert.deepEqual(out.filter((row) => !row.is_break), levels);
  assert.deepEqual(withScheduledBreaks(out), out);
  assert.deepEqual(withScheduledBreaks([]), []);
});
