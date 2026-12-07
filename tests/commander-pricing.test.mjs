// Owner pricing (2026-12-07): $49 / $199 / $299 a month, first month $1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/lib/commander/tierConfig.js', import.meta.url), 'utf8');

test('the three monthly prices', () => {
  assert.match(src, /name: 'Home Game',\n\s+price: 49,/);
  assert.match(src, /name: 'Charity',\n\s+price: 199,/);
  assert.match(src, /name: 'Club',\n\s+price: 299,/);
});

test('pricing is live and the first month is $1', () => {
  assert.match(src, /export const COMMANDER_FREE_MODE = false;/);
  assert.match(src, /export const COMMANDER_FIRST_MONTH_PRICE = 1;/);
  assert.match(src, /export const COMMANDER_FIRST_MONTH_TAGLINE = 'First Month \$1';/);
  assert.doesNotMatch(src, /14-Day Free Trial/);
});
