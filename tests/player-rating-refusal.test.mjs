// A refused review must not say thank you (2026-12-22). The form awaited
// onSubmit and then always set `submitted`; a caller that reported failure
// with `false` was ignored. The consumer repositories render the behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/components/commander/home-games/PlayerRating.jsx', import.meta.url), 'utf8');
const submit = source.slice(source.indexOf('const handleSubmit'), source.indexOf('if (submitted && !existingReview)'));

test('thanks follows a save that was not refused, and a refusal keeps the form with an error', () => {
  assert.match(submit, /const saved = await onSubmit\?\.\(/);
  assert.ok(submit.indexOf('if (saved === false) throw') > 0);
  assert.ok(submit.indexOf('if (saved === false) throw') < submit.indexOf('setSubmitted(true)'));
  assert.match(submit, /catch \(failure\) \{\s*setError\(/);
  assert.equal(source.match(/setSubmitted\(true\)/g).length, 1);
  assert.match(source, /role="alert"/);
});

test('one press sends one review', () => {
  assert.match(submit, /savingRef\.current\) return;\s*savingRef\.current = true/);
  assert.match(submit, /finally \{\s*savingRef\.current = false/);
});

test('the form asks only for values the reviews table stores', () => {
  // The columns of commander_home_game_reviews (Club Arena 20261222220624).
  // Commander's homeGameReviews test proves its route stores each of them.
  const keys = [...source.matchAll(/key: '(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['game_quality', 'host_rating', 'location_rating']);
  assert.match(submit, /onSubmit\?\.\(\{ rating, \.\.\.Object\.fromEntries\(Object\.entries\(categories\)\.filter\(\(\[, stars\]\) => stars > 0\)\), review_text: /);
});
