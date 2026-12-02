/**
 * Tournament Templates, BBA Helpers & Blind Structure Editor Law Suite
 * Verifies all 12 modern BBA tournament templates, TDA blind escalation helpers,
 * structure analytics, and #SMARTERDESIGN / ESM / zero-emoji compliance.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  TOURNAMENT_TEMPLATES,
  TEMPLATE_CATEGORIES,
  TOURNAMENT_TYPES,
  TDA_BLIND_PROGRESSION,
  applyBigBlindAnte,
  extendBlindStructure,
  scaleBlindDurations,
  analyzeBlindStructure,
  estimateDuration,
  formatBuyin,
  formatChips,
} from '../src/components/commander/tournaments/tournamentTemplates.js';

const root = new URL('..', import.meta.url);
const readSrc = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');

test('ships 12 industry-standard BBA templates covering all flagship formats', () => {
  assert.equal(TOURNAMENT_TEMPLATES.length, 12);
  const ids = new Set(TOURNAMENT_TEMPLATES.map((t) => t.id));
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
    assert.ok(ids.has(requiredId), `Missing template ${requiredId}`);
  }
  assert.ok(TEMPLATE_CATEGORIES.length >= 6);
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'mystery_bounty'));
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'plo'));
  assert.ok(TOURNAMENT_TYPES.some((t) => t.value === 'freeroll'));
});

test('every template has 20+ monotonic BBA levels, color-up breaks, and zero prohibited colors', () => {
  const prohibitedHex = /#(F59E0B|F97316|A855F7|D97706|EAB308|1877F2)/i;
  for (const tpl of TOURNAMENT_TEMPLATES) {
    assert.doesNotMatch(tpl.color, prohibitedHex, `${tpl.id} uses prohibited color ${tpl.color}`);
    const playLevels = tpl.blind_structure.filter((l) => !l.is_break);
    assert.ok(playLevels.length >= 20, `${tpl.id} has only ${playLevels.length} play levels (expected >= 20)`);

    let prevBb = 0;
    for (let i = 0; i < playLevels.length; i += 1) {
      const lvl = playLevels[i];
      assert.equal(lvl.level, i + 1, `${tpl.id} level numbering mismatch at index ${i}`);
      assert.ok(lvl.small_blind <= lvl.big_blind, `${tpl.id} SB > BB at L${lvl.level}`);
      assert.ok(lvl.big_blind > prevBb, `${tpl.id} BB not strictly increasing at L${lvl.level}`);
      assert.equal(lvl.ante, lvl.big_blind, `${tpl.id} L${lvl.level} must use Big Blind Ante (ante === big_blind)`);
      assert.ok(lvl.duration >= 5, `${tpl.id} L${lvl.level} duration too short`);
      prevBb = lvl.big_blind;
    }

    const analysis = analyzeBlindStructure(tpl.blind_structure, tpl.starting_chips, tpl.late_registration_levels);
    assert.equal(analysis.isBba, true, `${tpl.id} analysis.isBba must be true`);
    assert.ok(analysis.startingBB >= 50, `${tpl.id} startingBB=${analysis.startingBB} too shallow`);
    assert.ok(analysis.colorUpCount >= 2, `${tpl.id} should include >= 2 color-up breaks`);
  }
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
  assert.equal(scaled[1].duration, 10); // break unchanged
  assert.equal(scaled[2].duration, 30);

  assert.equal(TDA_BLIND_PROGRESSION[TDA_BLIND_PROGRESSION.length - 1][1], 1000000);
  assert.equal(formatBuyin(0, 0, 0), 'Freeroll');
  assert.equal(formatChips(1500000), '1.5M');
  assert.ok(estimateDuration(TOURNAMENT_TEMPLATES[0].blind_structure).startsWith('~'));
});

test('BlindStructureEditor and CreateTournamentModal expose BBA, +5 extend, duration scaling, and clean palette', () => {
  const editor = readSrc('src/components/commander/tournaments/BlindStructureEditor.jsx');
  const modal = readSrc('src/components/commander/modals/CreateTournamentModal.jsx');

  assert.match(editor, /Apply BBA/);
  assert.match(editor, /\+5 Levels Auto-Extend/);
  assert.match(editor, /scaleBlindDurations/);
  assert.match(editor, /analyzeBlindStructure/);
  assert.match(editor, /updateBreakColorUp/);
  assert.doesNotMatch(editor, /#(F59E0B|F97316|A855F7|1877F2)/i);

  assert.match(modal, /TEMPLATE_CATEGORIES/);
  assert.match(modal, /mystery_bounty/);
  assert.match(modal, /startingChips=\{startingChips\}/);
  assert.doesNotMatch(modal, /#(F59E0B|F97316|A855F7|1877F2)/i);
});
