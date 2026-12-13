import test from 'node:test';
import assert from 'node:assert/strict';

import { compareFrontAndBackId } from '../src/lib/idscan/crossCheck.mjs';

test('compareFrontAndBackId matches consistent front and back ID fields including middle names, punctuation, and AAMVA truncation', () => {
    const front = {
        last_name: "O'Brien",
        first_name: 'Daniel James',
        date_of_birth: '1985-08-15',
        id_number: 'S530-1658-5227',
    };
    const back = {
        last_name: 'OBRIEN',
        first_name: 'Daniel',
        date_of_birth: '1985-08-15',
        id_number: 'S53016585227',
    };

    const res = compareFrontAndBackId(front, back);
    assert.equal(res.status, 'match');
    assert.deepEqual(res.checkedFields, ['last_name', 'first_name', 'date_of_birth', 'id_number']);
    assert.deepEqual(res.mismatches, []);

    // Hyphenated compound surname vs primary surname & AAMVA-truncated long given name
    const compound = compareFrontAndBackId(
        { last_name: 'Garcia-Lopez', first_name: 'Christopher', date_of_birth: '03/02/1990', id_number: 'D1234567' },
        { last_name: 'Garcia', first_name: 'Christoph', date_of_birth: '1990-03-02', id_number: 'D1234567' },
    );
    assert.equal(compound.status, 'match');
    assert.deepEqual(compound.mismatches, []);
});

test('compareFrontAndBackId surfaces surname, first name, DOB, and DL number mismatches', () => {
    const baseFront = {
        last_name: 'Smith',
        first_name: 'Daniel',
        date_of_birth: '1985-08-15',
        id_number: 'D1234567',
    };

    // Surname mismatch
    const badLast = compareFrontAndBackId(baseFront, { ...baseFront, last_name: 'Jones' });
    assert.equal(badLast.status, 'mismatch');
    assert.deepEqual(badLast.mismatches, [
        { field: 'last_name', label: 'Last Name', front: 'Smith', back: 'Jones' },
    ]);

    // DOB mismatch
    const badDob = compareFrontAndBackId(baseFront, { ...baseFront, date_of_birth: '1985-08-16' });
    assert.equal(badDob.status, 'mismatch');
    assert.deepEqual(badDob.mismatches, [
        { field: 'date_of_birth', label: 'Date Of Birth', front: '1985-08-15', back: '1985-08-16' },
    ]);

    // DL number mismatch (non-confusable digit difference)
    const badDl = compareFrontAndBackId(baseFront, { ...baseFront, id_number: 'D1234569' });
    assert.equal(badDl.status, 'mismatch');
    assert.deepEqual(badDl.mismatches, [
        { field: 'id_number', label: 'ID Number', front: 'D1234567', back: 'D1234569' },
    ]);

    // Short prefix collisions must NOT false-match ("John" vs "Johnson", "Smith" vs "Smithson")
    assert.equal(compareFrontAndBackId({ last_name: 'John' }, { last_name: 'Johnson' }).status, 'mismatch');
    assert.equal(compareFrontAndBackId({ last_name: 'Smith' }, { last_name: 'Smithson' }).status, 'mismatch');
});

test('compareFrontAndBackId allows edit distance <= 1 for OCR-only confusables on id_number of length >= 6 ONLY', () => {
    // 0/O, 1/I/L, 5/S, 8/B single-char confusables pass when length >= 6
    const allowedPairs = [
        ['S530-1658-5227', 'S53O-1658-5227'], // 0 <-> O
        ['D1234567', 'DI234567'],             // 1 <-> I
        ['D1234567', 'DL234567'],             // 1 <-> L
        ['S53016585227', '553016585227'],     // S <-> 5
        ['B212-1234-5678', '8212-1234-5678'], // B <-> 8
    ];
    for (const [frontId, backId] of allowedPairs) {
        const res = compareFrontAndBackId({ id_number: frontId }, { id_number: backId });
        assert.equal(res.status, 'match', `expected confusable pair ${frontId} vs ${backId} to match`);
    }

    // Two confusable diffs (edit distance 2) -> mismatch
    const twoDiffs = compareFrontAndBackId(
        { id_number: 'S530-1658-5227' },
        { id_number: '553O-1658-5227' },
    );
    assert.equal(twoDiffs.status, 'mismatch');

    // Length < 6 refuses confusable relaxation
    const shortId = compareFrontAndBackId({ id_number: 'A1230' }, { id_number: 'A123O' });
    assert.equal(shortId.status, 'mismatch');

    // Non-confusable 1-char diff (7 vs 8) -> mismatch
    const nonConfusable = compareFrontAndBackId({ id_number: 'D1234567' }, { id_number: 'D1234568' });
    assert.equal(nonConfusable.status, 'mismatch');

    // Confusable tolerance NEVER applies to DOB
    const dobConfusable = compareFrontAndBackId(
        { date_of_birth: '198O-08-15' },
        { date_of_birth: '1980-08-15' },
    );
    assert.equal(dobConfusable.status, 'mismatch');
});

test('compareFrontAndBackId returns insufficient_data when inputs are missing or have no overlapping fields', () => {
    assert.deepEqual(compareFrontAndBackId(null, { last_name: 'Smith' }), {
        status: 'insufficient_data',
        checkedFields: [],
        mismatches: [],
    });
    assert.deepEqual(compareFrontAndBackId({}, {}), {
        status: 'insufficient_data',
        checkedFields: [],
        mismatches: [],
    });
    assert.deepEqual(
        compareFrontAndBackId({ address_street: '123 Main St' }, { last_name: 'Smith', id_number: 'D1234567' }),
        {
            status: 'insufficient_data',
            checkedFields: [],
            mismatches: [],
        },
    );
});
