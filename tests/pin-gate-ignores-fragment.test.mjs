// The PIN gate reads the path, never the fragment (2026-12-11).
// CommanderLayout stripped only the query from router.asPath, so
// '/commander/settings#anything' matched no sensitive route and the gated
// page opened without a PIN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');

test('the layout never splits asPath on the query alone', () => {
  assert.doesNotMatch(src, /asPath\.split\(\s*['"]\?['"]\s*\)/);
  assert.ok((src.match(/asPath\.split\(\/\[\?#\]\/\)\[0\]/g)?.length || 0) >= 3);
});

test('a fragment or query never survives the split', () => {
  for (const url of ['/commander/settings#security', '/commander/settings?x=1#y', '/commander/settings#y?x=1']) {
    assert.equal(url.split(/[?#]/)[0], '/commander/settings');
  }
});
