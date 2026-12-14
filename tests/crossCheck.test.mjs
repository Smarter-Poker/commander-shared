import test from 'node:test';
import assert from 'node:assert/strict';

import { compareFrontAndBackId, missingIdScanFields, scoreIdScan, supplementIdScanFromFront } from '../src/lib/idscan/crossCheck.mjs';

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

test('compareFrontAndBackId closes surname particle bypass while supporting generational suffixes, diacritics, leading zeros, 2/Z, date formats, and split first+middle names', () => {
    // 1. Surname particle & divergent compound surname security bypasses MUST return mismatch
    const bypassPairs = [
        ['De La Cruz', 'De Leon'],
        ['Van Der Berg', 'Van Halen'],
        ['San Martin', 'San Jose'],
        ['St James', 'St Claire'],
        ['O Brien', 'O Connor'],
        ['Garcia-Lopez', 'Garcia-Martinez'],
        ['De La Cruz', 'De'],
        ['Van Der Berg', 'Van'],
        ['Santa Maria', 'Santa'],
        ['Mc Donald', 'Mc'],
        ['Mac Arthur', 'Mac'],
        ['Al Mansoor', 'Al'],
    ];
    for (const [frontLast, backLast] of bypassPairs) {
        const res = compareFrontAndBackId({ last_name: frontLast }, { last_name: backLast });
        assert.equal(res.status, 'mismatch', `expected "${frontLast}" vs "${backLast}" to mismatch`);
    }

    // Short (<3 char) single-token prefix also rejected
    assert.equal(compareFrontAndBackId({ first_name: 'J' }, { first_name: 'J Michael' }).status, 'mismatch');

    // Legitimate strict prefix & generational suffixes still match
    assert.equal(compareFrontAndBackId({ last_name: 'Garcia-Lopez' }, { last_name: 'Garcia' }).status, 'match');
    assert.equal(compareFrontAndBackId({ last_name: 'De La Cruz Jr' }, { last_name: 'De La Cruz' }).status, 'match');
    assert.equal(compareFrontAndBackId({ last_name: 'De La Cruz Jr.' }, { last_name: 'DELACRUZ' }).status, 'match');
    for (const suffix of ['Jr', 'Sr', 'II', 'III', 'IV', 'V']) {
        assert.equal(
            compareFrontAndBackId({ last_name: `Smith ${suffix}` }, { last_name: 'SMITH' }).status,
            'match',
            `expected surname suffix ${suffix} to strip cleanly`,
        );
    }

    // 2. Diacritic folding (NFD)
    assert.equal(
        compareFrontAndBackId(
            { first_name: 'José', last_name: 'Peña' },
            { first_name: 'JOSE', last_name: 'PENA' },
        ).status,
        'match',
    );

    // 3. Leading-zero tolerance for purely numeric DLNs (>= 6 significant digits)
    assert.equal(compareFrontAndBackId({ id_number: '01234567' }, { id_number: '1234567' }).status, 'match');
    assert.equal(compareFrontAndBackId({ id_number: '00123456' }, { id_number: '123456' }).status, 'match');
    assert.equal(compareFrontAndBackId({ id_number: '012345' }, { id_number: '12345' }).status, 'mismatch');
    assert.equal(compareFrontAndBackId({ id_number: '0A123456' }, { id_number: 'A123456' }).status, 'mismatch');

    // 4. 2 <-> Z confusable group on id_number
    assert.equal(compareFrontAndBackId({ id_number: 'Z1234567' }, { id_number: '21234567' }).status, 'match');

    // 5. Additional DOB formats (YYYY/MM/DD, YYYY.MM.DD, YYYYMMDD)
    for (const dobFmt of ['1985/08/15', '1985.08.15', '19850815']) {
        assert.equal(
            compareFrontAndBackId({ date_of_birth: dobFmt }, { date_of_birth: '1985-08-15' }).status,
            'match',
            `expected DOB format ${dobFmt} to match ISO`,
        );
    }

    // 6. Split first_name + middle_name vs concatenated AAMVA DAC (both directions)
    assert.equal(
        compareFrontAndBackId(
            { first_name: 'Mary', middle_name: 'Anne' },
            { first_name: 'MARYANNE' },
        ).status,
        'match',
    );
    assert.equal(
        compareFrontAndBackId(
            { first_name: 'MARYANNE' },
            { first_name: 'Mary', middle_name: 'Anne' },
        ).status,
        'match',
    );
    assert.equal(
        compareFrontAndBackId(
            { first_name: 'Mary', middle_name: 'Anne' },
            { first_name: 'Sarah' },
        ).status,
        'mismatch',
    );
});


test('partial barcode recovers name and expiry only from a corroborated front', () => {
    const back = { ok: true, fields: { id_number: 'S12345678901', date_of_birth: '1990-01-01', id_state: 'IL', id_type: 'drivers_license' }, meta: {} };
    const front = { ok: true, fields: { ...back.fields, id_number: 'S123-4567-8901', first_name: 'Jane', last_name: 'Sample', id_expiry: '2030-01-01' } };
    assert.deepEqual(missingIdScanFields(back.fields), ['first_name', 'last_name', 'id_expiry']);
    assert.equal(scoreIdScan(back), 2);
    const resolved = supplementIdScanFromFront(back, front);
    assert.equal(scoreIdScan(resolved), 5);
    assert.deepEqual(resolved.meta.frontSupplementedFields, ['first_name', 'last_name', 'id_expiry']);
    assert.equal(resolved.fields.first_name, 'Jane');
    assert.equal(resolved.fields.last_name, 'Sample');
    assert.equal(resolved.fields.id_expiry, '2030-01-01');
    assert.equal(resolved.fields.id_number, back.fields.id_number);
    assert.equal(supplementIdScanFromFront(back, { ...front, fields: { ...front.fields, id_number: 'OTHER123' } }), back);
    assert.equal(supplementIdScanFromFront(back, { ...front, fields: { ...front.fields, date_of_birth: '1991-01-01' } }), back);
    const conflict = { ...back, fields: { ...back.fields, first_name: 'Different' } };
    assert.equal(supplementIdScanFromFront(conflict, front), conflict);
});
