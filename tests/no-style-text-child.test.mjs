/**
 * 2026-11-28: React hydration errors #425 / #423 on 48 of 52 Commander routes
 * came from `<style>{`css`}</style>` in this package. React escapes a text
 * child on the server (`'` -> `&#x27;`, `>` -> `&gt;`), the browser keeps the
 * entities literally inside <style>, so the client's text never matches and
 * React re-renders the whole root. CSS goes in as inner HTML instead:
 * `<style dangerouslySetInnerHTML={{ __html: css }} />` (same bytes on both
 * sides). Consumers pin the same rule (Commander
 * tests/unit/hydrationSafeRender.law.test.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const walk = (dir) => fs.readdirSync(dir).flatMap((name) => {
  const p = path.join(dir, name);
  return fs.statSync(p).isDirectory() ? walk(p) : /\.(js|jsx|ts|tsx)$/.test(name) ? [p] : [];
});
const code = (p) => fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

test('no <style>{...}</style> text child anywhere in src', () => {
  const hits = walk(SRC).filter((f) => /<style>\s*\{/.test(code(f))).map((f) => path.relative(SRC, f));
  assert.deepEqual(hits, []);
});

test('the six components that had one now write their CSS as inner HTML', () => {
  for (const f of [
    'components/commander/admin/ArenaLedger.jsx',
    'components/commander/shared/CommanderEffectsProvider.jsx',
    'components/commander/shared/CommanderLayout.jsx',
    'components/commander/shared/DealerTicker.jsx',
    'components/commander/shared/FloorCallAlert.js',
    'components/ui/SkeletonDark.jsx',
  ]) {
    assert.match(fs.readFileSync(path.join(SRC, f), 'utf8'), /<style dangerouslySetInnerHTML=\{\{ __html: /, f);
  }
});
