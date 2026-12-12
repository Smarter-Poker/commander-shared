/**
 * THE ONE COMMANDER BLUE (2026-12-11, owner direction: no baby blue; use the
 * blue inside the "+ Add Table" key everywhere in Club Commander).
 *
 * The consumer (smarter-poker-commander) scans every Commander screen for baby
 * blue in tests/unit/noBabyBlue.law.test.js. Here: the shared helper, and the
 * shared components that consumer renders carry none of the banned values.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SD_BLUE, SD_TEXT, isSdBlue, legibleText } from '../src/lib/commander/sdBlue.js';

test('legibleText turns the Add Player blue into light text and keeps every other colour', () => {
  assert.equal(SD_BLUE, '#1054AE');
  assert.equal(legibleText('#1054AE'), SD_TEXT);
  assert.equal(legibleText('#1054ae40'), SD_TEXT);
  assert.equal(legibleText('rgba(16, 84, 174, 0.4)'), SD_TEXT);
  assert.equal(legibleText('#EF4444'), '#EF4444');
  assert.equal(legibleText(null), null);
  assert.equal(isSdBlue('#0B3672'), false);
});

test('the shared Commander components use no baby blue', () => {
  const BANNED = /#(?:22D3EE|5AA9FF|86DAFF|1981EC|38BDF8|60A5FA|93C5FD|7DD3FC|00D4FF|06B6D4|3B82F6|3A8FC0)(?![0-9A-F])|rgba?\(\s*(?:34,\s*211,\s*238|90,\s*169,\s*255|134,\s*218,\s*255|25,\s*129,\s*236)\b/i;
  const offenders = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(jsx?|css)$/.test(e)) {
        readFileSync(p, 'utf8').split('\n').forEach((l, i) => {
          if (/cmd-approved-header|cmd-clubbuttons/.test(l)) return;
          if (BANNED.test(l)) offenders.push(`${p}:${i + 1}`);
        });
      }
    }
  };
  walk(new URL('../src/components/commander', import.meta.url).pathname);
  assert.deepEqual(offenders, []);
});
