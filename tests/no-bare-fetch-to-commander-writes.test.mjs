// No shared component writes to a Commander API with a bare fetch (2026-12-11).
//
// The unused AddBuyinModal posted a seated player's buy-in to
// /api/commander/sessions/<id>/buyin with plain fetch(): no staff session
// header, no bearer token, no 401 self-heal. Nothing imported it, so it was
// deleted rather than fixed. This guard keeps a buy-in write from coming back
// through bare fetch; staff writes go through commanderFetch. (Other shared
// modals still use bare fetch for other routes; see the PR for the list.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(jsx?|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

test('the unauthenticated AddBuyinModal is gone', () => {
  assert.equal(existsSync(join(root, 'src/components/commander/modals/AddBuyinModal.jsx')), false);
});

test('no component posts a session buy-in through bare fetch', () => {
  const offenders = [];
  for (const file of walk(join(root, 'src/components'))) {
    const src = readFileSync(file, 'utf8');
    const re = /(?<![A-Za-z_.])fetch\(\s*[`'"]\/api\/commander\/sessions\/[^,]*\/buyin/g;
    if (re.test(src)) offenders.push(relative(root, file));
  }
  assert.deepEqual(offenders, []);
});
