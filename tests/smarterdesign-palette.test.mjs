/**
 * #SMARTERDESIGN (Dan, 2026-11-27): Commander moved off the Facebook palette
 * and never uses yellow, gold, amber, purple, violet, pink or magenta. The
 * migration script must report nothing left to change, and CommanderLayout
 * must keep the image-header slot.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const root = new URL('..', import.meta.url);

test('the palette migration has nothing left to change in src', () => {
  const out = execFileSync(process.execPath, ['scripts/smarterdesign-palette.mjs', '--check', 'src'], { cwd: root, encoding: 'utf8' });
  assert.match(out, /would change 0 file/);
});

test('CommanderLayout renders the page image header slot above the page content', () => {
  const layout = fs.readFileSync(new URL('src/components/commander/shared/CommanderLayout.jsx', root), 'utf8');
  assert.match(layout, /import PageHeaderSlot from '\.\/PageHeaderSlot'/);
  // Between the slot and the page: only the manager-override bar; the plan-lock
  // card replaces the page (QA wave 2, 2026-12-07).
  assert.match(layout, /<PageHeaderSlot title=\{title\} \/>\s*\{override && \([\s\S]*?\)\}\s*\{planLocked \? \([\s\S]*?\) : children\}/);
});
