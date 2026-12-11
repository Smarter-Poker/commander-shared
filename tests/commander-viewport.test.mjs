import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Commander permits zoom and asks mobile browsers to resize content above the keyboard', () => {
    const layout = readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');
    const viewport = layout.match(/<meta name="viewport" content="([^"]+)"/)[1];
    assert.match(viewport, /interactive-widget=resizes-content/);
    assert.doesNotMatch(viewport, /maximum-scale|user-scalable=no/);
});
