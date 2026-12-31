import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseBlindStructureText,
  extractBlindSheetMetadata,
} from '../src/lib/commander/blindStructurePasteParser.js';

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
