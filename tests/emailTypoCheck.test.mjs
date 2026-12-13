import test from 'node:test';
import assert from 'node:assert/strict';

import { suggestEmailCorrection } from '../src/lib/commander/emailTypoCheck.mjs';

test('suggestEmailCorrection catches every common domain typo and preserves local part', () => {
    const cases = [
        ['gmial.com', 'gmail.com'],
        ['gmal.com', 'gmail.com'],
        ['gamil.com', 'gmail.com'],
        ['gnail.com', 'gmail.com'],
        ['gmail.con', 'gmail.com'],
        ['gmail.co', 'gmail.com'],
        ['gmail.cm', 'gmail.com'],
        ['yaho.com', 'yahoo.com'],
        ['yahooo.com', 'yahoo.com'],
        ['yahoo.con', 'yahoo.com'],
        ['iclod.com', 'icloud.com'],
        ['icoud.com', 'icloud.com'],
        ['icloud.con', 'icloud.com'],
        ['hotmal.com', 'hotmail.com'],
        ['hotmial.com', 'hotmail.com'],
        ['hotmail.con', 'hotmail.com'],
        ['outlok.com', 'outlook.com'],
        ['outllok.com', 'outlook.com'],
        ['outlook.con', 'outlook.com'],
        ['comast.net', 'comcast.net'],
        ['comcast.con', 'comcast.net'],
        ['sbcglbal.net', 'sbcglobal.net'],
        ['aol.con', 'aol.com'],
        ['protonmal.com', 'protonmail.com'],
    ];

    for (const [badDomain, expectedDomain] of cases) {
        const res = suggestEmailCorrection(`  Phil.Ivey@${badDomain.toUpperCase()}  `);
        assert.deepEqual(res, {
            suggestedEmail: `Phil.Ivey@${expectedDomain}`,
            originalDomain: badDomain,
            suggestedDomain: expectedDomain,
        }, `failed for domain ${badDomain}`);
    }
});

test('suggestEmailCorrection catches generic TLD typos (.con, .cpm, .vom, .cmo, .ocm)', () => {
    const tldCases = [
        ['player@pokerclub.con', 'pokerclub.con', 'pokerclub.com'],
        ['player@pokerclub.cpm', 'pokerclub.cpm', 'pokerclub.com'],
        ['player@pokerclub.vom', 'pokerclub.vom', 'pokerclub.com'],
        ['player@pokerclub.cmo', 'pokerclub.cmo', 'pokerclub.com'],
        ['player@pokerclub.ocm', 'pokerclub.ocm', 'pokerclub.com'],
        ['vip@mail.myclub.con', 'mail.myclub.con', 'mail.myclub.com'],
    ];

    for (const [email, originalDomain, suggestedDomain] of tldCases) {
        const res = suggestEmailCorrection(email);
        assert.deepEqual(res, {
            suggestedEmail: `${email.split('@')[0]}@${suggestedDomain}`,
            originalDomain,
            suggestedDomain,
        });
    }
});

test('suggestEmailCorrection returns null for valid, unrecognized, and invalid emails', () => {
    const cleanOrInvalid = [
        'player@gmail.com',
        'player@yahoo.com',
        'player@icloud.com',
        'player@hotmail.com',
        'player@outlook.com',
        'player@comcast.net',
        'player@sbcglobal.net',
        'player@aol.com',
        'player@protonmail.com',
        'player@smarter.poker',
        'founder@startup.co',
        'member@club.org',
        'member@yahoo.co.uk',
        '',
        '   ',
        null,
        undefined,
        12345,
        'not-an-email',
        '@gmial.com',
        'user@',
        'user@localhost',
        'a@b@gmial.com',
        'bad space@gmial.com',
    ];

    for (const value of cleanOrInvalid) {
        assert.equal(suggestEmailCorrection(value), null, `expected null for "${value}"`);
    }
});
