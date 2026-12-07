// The menu carries a staff language switch (English or Spanish). It stores the
// choice on the device and tells the page-level translator with an event.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');

test('the switch stores the choice and announces it', () => {
  assert.match(src, /const STAFF_LANG_KEY = 'commander_staff_lang';/);
  assert.match(src, /localStorage\.setItem\(STAFF_LANG_KEY, next\)/);
  assert.match(src, /window\.dispatchEvent\(new Event\('commander:staff-lang'\)\)/);
});

test('the switch shows the OTHER language by its own name and is never translated itself', () => {
  assert.match(src, /<span data-no-translate="true">\{staffLang === 'es' \? 'English' : 'Español'\}<\/span>/);
});

test('every tag the menu row uses is imported', () => {
  assert.match(src, /import \{[^}]*\bClubNavItem\b[^}]*\} from '\.\.\/\.\.\/club-buttons\/ClubButtons';/);
  assert.match(src, /\bGlobe\b[^;]*from 'lucide-react'/s);
});
