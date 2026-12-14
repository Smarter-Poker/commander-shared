/**
 * 2026-11-27, Dan: the Commander header showed a green letter tile instead of
 * the profile photo, framed differently from every other Smarter.Poker header.
 * Pins: the photo comes from the profiles row with the hub's rule, never from
 * an OAuth tile, and the header uses the hub's disc + hairline geometry.
 */
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const layout = fs.readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');
const lib = fs.readFileSync(new URL('../src/lib/commander/headerPortrait.js', import.meta.url), 'utf8');

test('resolveHeaderPortrait matches the hub rule', async () => {
  const src = lib.slice(lib.indexOf('export function resolveHeaderPortrait'), lib.indexOf('function readCache'));
  // eslint-disable-next-line no-new-func
  const fn = new Function(`${src.replace('export ', '')}; return resolveHeaderPortrait;`)();
  assert.equal(fn('p', 'a', false), 'p');
  assert.equal(fn('p', 'a', true), 'a');
  assert.equal(fn(null, 'a', false), null);
  assert.equal(fn('p', null, true), 'p');
});

test('the photo is read from profiles, never from OAuth user_metadata', () => {
  assert.match(lib, /from\('profiles'\)/);
  assert.match(lib, /avatar_url, arena_avatar_url, use_avatar_as_profile_pic/);
  assert.doesNotMatch(lib.replace(/\/\*[\s\S]*?\*\//g, ''), /user_metadata/);
  // 2026-12-14: the layout passes a loader so the client is not in the first load.
  assert.match(layout, /useHeaderPortrait\(loadSupabase\)/);
  assert.match(layout, /const loadSupabase = \(\) => import\('\.\.\/\.\.\/\.\.\/lib\/supabase'\)/);
  assert.doesNotMatch(layout, /^import \{ supabase \} from/m);
  assert.doesNotMatch(layout, /user_metadata\?\.avatar_url/);
});

test('the header uses the hub disc and hairline geometry', () => {
  for (const re of [/top: 14\.58%/, /left: 66\.98%/, /width: 6\.8%/, /border: 0\.5px solid rgba\(0, 0, 0, 0\.94\)/, /width: 72%/]) {
    assert.match(layout, re);
  }
  assert.doesNotMatch(layout, /aspect-ratio: \.78/);
});
