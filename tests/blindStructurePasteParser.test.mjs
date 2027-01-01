import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseBlindStructureText,
  parseBlindStructureFlyer,
  extractBlindSheetMetadata,
} from '../src/lib/commander/blindStructurePasteParser.js';
import { validateBlindStructure } from '../src/lib/commander/structureValidation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('blindStructurePasteParser parses flyer blinds, breaks, CSV rows, and tournament metadata deterministically', () => {
  const flyer = [
    '$150 Buy-In ($125 + $25)',
    '20,000 Starting Stack | $10,000 Guaranteed',
    'Late Reg Through Level 8',
    'Level 1: 100/200 (200) 20m',
    'Level 2: 200/400 (400) 20m',
    'Break 15 min',
    '3, "300", "600", "600", 20',
  ].join('\n');

  const levels = parseBlindStructureText(flyer);
  assert.ok(Array.isArray(levels));
  assert.ok(levels.length >= 4);
  assert.equal(levels[0].small_blind, 100);
  assert.equal(levels[0].big_blind, 200);
  assert.equal(levels[0].ante, 200);
  assert.equal(levels[2].is_break, true);

  const meta = extractBlindSheetMetadata(flyer);
  assert.equal(meta.startingStack, 20000);
  assert.equal(meta.guarantee, 10000);
  assert.equal(meta.buyIn, 150);
  assert.equal(meta.lateRegLevels, 8);
});

test('BlindStructureEditor import drawer preserves Import From TTD heading contract and distinct Import Schedule CTA', () => {
  const editorPath = path.resolve(
    __dirname,
    '../src/components/commander/tournaments/BlindStructureEditor.jsx',
  );
  const src = fs.readFileSync(editorPath, 'utf8');
  assert.match(src, /Import From TTD/i);
  assert.match(src, /Paste Blind Sheet \(15-Sec Import\)/);
  assert.doesNotMatch(src, /Auto-Build Structure/);
  assert.match(src, /Import Schedule/);
});

test('#214.1 flyer header duration hints (15 Minute Blind Levels, 30 Min Levels) override fallback defaultDuration unless forceDefaultDuration is set', () => {
  const fifteenMinFlyer = [
    '$200 Buy-In | 25,000 Starting Stack',
    '15 Minute Blind Levels',
    'Level 1: 100/200',
    'Level 2: 200/400 (400)',
  ].join('\n');

  const res15 = parseBlindStructureFlyer(fifteenMinFlyer, { defaultDuration: 20 });
  assert.equal(res15.metadata.defaultDurationMinutes, 15);
  assert.equal(res15.levels.length, 2);
  assert.equal(res15.levels[0].duration, 15);
  assert.equal(res15.levels[0].duration_minutes, 15);
  assert.equal(res15.levels[1].duration, 15);

  const thirtyMinFlyer = [
    '30 Min Levels',
    'Level 1: 100/200',
    'Level 2: 200/400 (400) 25m',
  ].join('\n');
  const res30 = parseBlindStructureFlyer(thirtyMinFlyer, { fallbackDuration: 20 });
  assert.equal(res30.levels[0].duration, 30);
  assert.equal(res30.levels[1].duration, 25);

  // Forced override still works when forceDefaultDuration === true
  const forced = parseBlindStructureFlyer(fifteenMinFlyer, {
    defaultDuration: 20,
    forceDefaultDuration: true,
  });
  assert.equal(forced.levels[0].duration, 20);

  // Falls back to 20m when no flyer header duration hint is present
  const noHeader = parseBlindStructureFlyer('Level 1: 100/200', { fallbackDuration: 20 });
  assert.equal(noHeader.levels[0].duration, 20);
});

test('#214.2 annotated playing levels and breaks mentioning Rebuy / Add-On / Bounty are never dropped by FLYER_MONEY_LINE_RE', () => {
  const flyer = [
    '$100 Buy-In + $50 Rebuy / $50 Add-On',
    'Level 5: 200/400 (400) 20m',
    'Level 6: 300/600 (600) 20m - Last Rebuy / Add-On',
    'Break - 15 Min (Color Up 100s & End Of Rebuy / Add-On)',
    '400/800 (800) 20m - Bounty Envelopes Active',
  ].join('\n');

  const res = parseBlindStructureFlyer(flyer);
  assert.equal(res.playLevelCount, 3);
  assert.equal(res.breakCount, 1);
  assert.equal(res.levels.length, 4);
  assert.deepEqual(
    res.levels.map((r) => (r.is_break ? r.label : `${r.small_blind}/${r.big_blind}`)),
    ['200/400', '300/600', 'Break + Color Up 100s', '400/800'],
  );
  assert.equal(validateBlindStructure(res.levels).valid, true);
});

test('#214.3 ante candidates are capped at ante <= bb and parenthesized/trailing duration numbers > bb pass structureValidation.js', () => {
  const schedule = [
    'Level 1: 10/20 (30)',
    'Level 2: 15/30 (30) 30m',
    'Level 3: 25/50/60',
    '4, 50, 100, 150, 25',
    'Level 5: 100/200 Ante 300 20m',
  ].join('\n');

  const levels = parseBlindStructureText(schedule);
  assert.equal(levels.length, 5);
  // Level 1: (30) > bb=20 without ante keyword -> duration 30m, ante 0
  assert.equal(levels[0].small_blind, 10);
  assert.equal(levels[0].big_blind, 20);
  assert.equal(levels[0].ante, 0);
  assert.equal(levels[0].duration, 30);

  // Level 2: (30) <= bb=30 -> ante 30, duration 30
  assert.equal(levels[1].ante, 30);
  assert.equal(levels[1].duration, 30);

  // Level 3: 25/50/60 -> 60 > 50 -> duration 60m, ante 0
  assert.equal(levels[2].ante, 0);
  assert.equal(levels[2].duration, 60);

  // Level 4 & 5: explicit ante > bb clamped to bb so structureValidation passes
  assert.equal(levels[3].ante, 100);
  assert.equal(levels[4].ante, 200);

  const verdict = validateBlindStructure(levels);
  assert.equal(verdict.valid, true, JSON.stringify(verdict.errors));
});

test('#214.4 CreateTournamentModal increments openPasteRequest counter so Paste Blind Sheet drawer re-opens after closing', () => {
  const modalSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/commander/modals/CreateTournamentModal.jsx'),
    'utf8',
  );
  const editorSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/commander/tournaments/BlindStructureEditor.jsx'),
    'utf8',
  );

  assert.match(modalSrc, /openPasteRequest/);
  assert.match(modalSrc, /setOpenPasteRequest\(\(n\)\s*=>\s*n\s*\+\s*1\)/);
  assert.match(modalSrc, /openPasteRequest=\{openPasteRequest\}/);
  assert.match(editorSrc, /openPasteRequest\s*=\s*0/);
  assert.match(editorSrc, /\[initialTool,\s*openPasteRequest,\s*initialToolRequest\]/);
  assert.match(editorSrc, /fallbackDuration:\s*20/);
});
