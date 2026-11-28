/**
 * 2026-11-28, #SmarterDesign polish: the PIN gate shouted "ACCESS RESTRICTED"
 * and spoke in sentence case ("This page requires elevated permissions.",
 * "Enter at least 4 digits"). Dan's rule is Title Case on every UI label.
 * Pins every fixed string the gate shows: its title, subtitle and each
 * setPinError message. Consumer copies (Commander vendor) carry the same pin.
 */
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const layout = fs.readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');

/** Every word that starts with a letter starts with a capital. */
const notTitleCase = (text) => text
  .replace(/\$\{[^}]*\}/g, ' ')
  .split(/[\s/]+/)
  .filter((w) => /^[a-z]/.test(w.replace(/^[("'`]+/, '')));

test('the gate title is Title Case, not all caps', () => {
  const m = layout.match(/<h2 className="cmd-pin-gate-title">([^<]+)<\/h2>/);
  assert.ok(m, 'PIN gate title not found');
  assert.equal(m[1], 'Access Restricted');
  assert.deepEqual(notTitleCase(m[1]), []);
});

test('the gate subtitle is Title Case', () => {
  const m = layout.match(/<p className="cmd-pin-gate-subtitle">([\s\S]*?)<\/p>/);
  assert.ok(m, 'PIN gate subtitle not found');
  const text = m[1].replace(/<br\s*\/>/g, ' ').trim();
  assert.ok(text.length > 0);
  assert.deepEqual(notTitleCase(text), [], `sentence-case words in: ${text}`);
});

test('every fixed PIN error message is Title Case', () => {
  const messages = [...layout.matchAll(/setPinError\((?:[^'`)]*\|\|\s*)?(['`])((?:(?!\1).)+)\1\)/g)].map((x) => x[2]);
  assert.ok(messages.length >= 6, `expected the gate's error messages, found ${messages.length}`);
  for (const msg of messages) {
    assert.deepEqual(notTitleCase(msg), [], `sentence-case words in PIN error: ${msg}`);
  }
});
