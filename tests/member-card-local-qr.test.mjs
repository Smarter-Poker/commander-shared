import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getMemberCardQrPayload } from '../src/lib/commander/memberCardQrPayload.js';

test('member badge data uses the scanner identifier or member number, never the database row ID', () => {
    assert.equal(getMemberCardQrPayload({ id: 'database-key', qr_code: ' fixture-token ', member_number: '001' }), 'fixture-token');
    assert.equal(getMemberCardQrPayload({ id: 'database-key', qr_code: ' ', member_number: '001' }), '001');
    assert.equal(getMemberCardQrPayload({ id: 'database-key' }), null);
});

test('shared card surfaces generate codes locally and wait for the printable image', () => {
    const source = file => readFileSync(new URL('../src/components/commander/members/' + file, import.meta.url), 'utf8');
    assert.match(source('MemberCard.jsx'), /qrImageUrl\(token\)/);
    assert.match(source('MemberCard.jsx'), /await image\.decode\(\)/);
    assert.doesNotMatch(source('MemberCard.jsx') + source('MemberDetailPanel.jsx'), /api\.qrserver\.com/);
});

test('missing card data has an explicit status instead of an endless image placeholder', () => {
    const card = readFileSync(new URL('../src/components/commander/members/MemberCard.jsx', import.meta.url), 'utf8');
    assert.match(card, /if \(!resolvedQrUrl\) \{\s*return <p role="status">/);
    assert.doesNotMatch(card, /animate-pulse/);
});
