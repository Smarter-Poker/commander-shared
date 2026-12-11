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

test('Commander renderers keep literal and utility status colors in the satin palette', () => {
  const dir = new URL('src/components/commander/', root);
  const failures = [];
  for (const path of fs.readdirSync(dir, { recursive: true })) {
    if (!/\.(?:css|jsx?|tsx?)$/.test(path)) continue;
    const source = fs.readFileSync(new URL(path, dir), 'utf8');
    const greens = source.match(/\b(?:bg|text|border|ring|fill|stroke|shadow|from|via|to|outline)-(?:green|emerald|lime|teal)-\d+|(?:color|fill|stroke|background)\s*:\s*['"]?(?:green|lime|teal|seagreen)\b/gi) || [];
    for (const match of source.matchAll(/#([\da-f]{6})(?:[\da-f]{2})?\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/gi)) {
      const [r, g, b] = match[1]
        ? match[1].match(/../g).map(channel => parseInt(channel, 16))
        : match.slice(2, 5).map(Number);
      if (g > r && g > b && g - Math.min(r, b) >= 12) greens.push(match[0]);
    }
    if (greens.length) failures.push(path + ': ' + [...new Set(greens)].join(', '));
  }
  assert.deepEqual(failures, []);
});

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
