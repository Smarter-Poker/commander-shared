// The menu shows everything unless staff choose "Show Essentials Only".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');

test('everything is shown by default', () => {
  assert.match(src, /const \[essentialsOnly, setEssentialsOnly\] = useState\(false\);/);
  assert.match(src, /localStorage\.getItem\(MENU_ESSENTIALS_KEY\) === '1'/);
});

test('essentials mode keeps the daily screens and the screen you are on', () => {
  assert.match(src, /if \(essentialsOnly && !item\.essential && !isActive\) return null;/);
  for (const href of ['/commander/dashboard', '/commander/waitlist/desk', '/commander/tables', '/commander/tournaments', '/commander/close-day', '/commander/settings']) {
    assert.ok(src.includes(`href: '${href}', essential: true`), href);
  }
});

test('one tap brings every screen back', () => {
  assert.match(src, /\{essentialsOnly \? 'Show All Screens' : 'Show Essentials Only'\}/);
});
