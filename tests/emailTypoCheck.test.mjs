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

test('suggestEmailCorrection validates domain labels, prioritizes .net ISP stems, adds high-frequency typos, and preserves att.com and ccTLDs', () => {
    // Malformed domain labels MUST be rejected
    for (const malformed of [
        'user@.foo.con',
        'user@foo..bar.con',
        'user@-foo.con',
        'user@foo-.con',
        'user@.gmail.con',
        'user@att.com',
        'founder@startup.co',
        'member@company.co.uk',
    ]) {
        assert.equal(suggestEmailCorrection(malformed), null, `expected null for "${malformed}"`);
    }

    // Known .net ISP stems map mistyped TLDs to .net BEFORE generic .com fallback
    const ispCases = [
        ['sbcglobal.con', 'sbcglobal.net'],
        ['sbcglobal.cpm', 'sbcglobal.net'],
        ['comcast.cpm', 'comcast.net'],
        ['comcast.comm', 'comcast.net'],
        ['cox.vom', 'cox.net'],
        ['verizon.cmo', 'verizon.net'],
        ['earthlink.ocm', 'earthlink.net'],
        ['charter.coom', 'charter.net'],
        ['sbcglobal.nte', 'sbcglobal.net'],
        ['comcast.met', 'comcast.net'],
        ['verizon.nrt', 'verizon.net'],
        ['att.con', 'att.net'],
        ['att.nte', 'att.net'],
    ];
    for (const [bad, good] of ispCases) {
        const res = suggestEmailCorrection(`player@${bad}`);
        assert.deepEqual(res, {
            suggestedEmail: `player@${good}`,
            originalDomain: bad,
            suggestedDomain: good,
        }, `expected ${bad} -> ${good}`);
    }

    // High-frequency domain & TLD typos
    const addedCases = [
        ['yahoo.co', 'yahoo.com'],
        ['yahoo.cm', 'yahoo.com'],
        ['icloud.co', 'icloud.com'],
        ['icloud.cm', 'icloud.com'],
        ['hotmail.co', 'hotmail.com'],
        ['hotmail.cm', 'hotmail.com'],
        ['outlook.co', 'outlook.com'],
        ['outlook.cm', 'outlook.com'],
        ['gmail.comm', 'gmail.com'],
        ['gmaill.com', 'gmail.com'],
        ['gmai.com', 'gmail.com'],
        ['pokerclub.comm', 'pokerclub.com'],
        ['pokerclub.coom', 'pokerclub.com'],
        ['pokerclub.nte', 'pokerclub.net'],
        ['pokerclub.ogr', 'pokerclub.org'],
    ];
    for (const [bad, good] of addedCases) {
        const res = suggestEmailCorrection(`player@${bad}`);
        assert.deepEqual(res, {
            suggestedEmail: `player@${good}`,
            originalDomain: bad,
            suggestedDomain: good,
        }, `expected ${bad} -> ${good}`);
    }
});
