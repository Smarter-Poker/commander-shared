// Owner pricing (2026-12-31): Home Game free, no card and no trial;
// Charity $199 and Club $299 a month, first month $1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/lib/commander/tierConfig.js', import.meta.url), 'utf8');

test('the three monthly prices', () => {
  assert.match(src, /name: 'Home Game',\n\s+price: 0,/);
  assert.match(src, /name: 'Charity',\n\s+price: 199,/);
  assert.match(src, /name: 'Club',\n\s+price: 299,/);
});

test('pricing is live and the first month is $1', () => {
  assert.match(src, /export const COMMANDER_FREE_MODE = false;/);
  assert.match(src, /export const COMMANDER_FIRST_MONTH_PRICE = 1;/);
  assert.match(src, /export const COMMANDER_FIRST_MONTH_TAGLINE = 'First Month \$1';/);
  assert.doesNotMatch(src, /14-Day Free Trial/);
});

test('a free plan is shown as Free, with no period, no first month and no card', async () => {
  const mod = await import('data:text/javascript,' + encodeURIComponent(src));
  assert.deepEqual([mod.displayTierPrice('home_game'), mod.displayTierPeriod('home_game'), mod.displayTierTrialTagline('home_game'), mod.tierIsFree('home_game')], ['Free', '', 'No Credit Card Required', true]);
  assert.deepEqual([mod.displayTierPrice('club'), mod.displayTierPeriod('club'), mod.displayTierTrialTagline('club'), mod.tierIsFree('club')], ['$299', '/month', 'First Month $1', false]);
});
