/**
 * READING THE FRONT WHEN THE BARCODE WILL NOT SCAN
 *
 * pdf417.mjs reads the barcode on the back, which is the right answer when it
 * works. It stops working on a worn card, and a worn card is the normal case
 * at a poker room desk: a licence lives in a wallet for eight years, the
 * laminate scuffs, and the barcode is the first thing to go.
 *
 * There was no fallback at all. The desk typed everything, with a member
 * standing there.
 *
 * The front is also a standard. AAMVA numbers the fields printed on the face
 * of every compliant US card and they are the same numbers in every state, so
 * this is a grammar rather than a guess. These tests hold it to the two things
 * that matter: it reads real layouts, and it NEVER invents a field, because a
 * wrong date of birth on an ID check is worse in every direction than an empty
 * box somebody fills in.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    parseLicenceFace, looksLikeLicenceFace, faceDate, findState, findIdNumber, toLines,
    registerFaceReader, hasFaceReader, resetFaceReaderForTests, readLicenceFace,
} from '../src/lib/idscan/licenceFace.mjs';
import { parseAamva } from '../src/lib/idscan/aamva.mjs';
import fs from 'node:fs';

/** Nevada, printing the AAMVA numerals, which most modern cards do. */
const NEVADA = `NEVADA
DRIVER LICENSE
4d DLN 1234567890
1 SMITH
2 DANIEL JAMES
3 DOB 08/15/1985
4b EXP 08/15/2029
4a ISS 08/15/2021
8 742 EVERGREEN TER
LAS VEGAS, NV 89109
15 SEX M`;

/** California, printing the spelled-out labels instead, on an ID card. */
const CALIFORNIA = `CALIFORNIA
IDENTIFICATION CARD
DL D1234567
LN GARCIA
FN MARIA ELENA
DOB 03/02/1990
EXP 03/02/2028
9 END NONE`;

const JUNK = `blurry card
zz 4`;

// ---------------------------------------------------------------------------
// IT READS A REAL CARD
// ---------------------------------------------------------------------------

test('a Nevada licence gives up every field the desk would type', () => {
    const out = parseLicenceFace(NEVADA);
    assert.equal(out.ok, true);
    assert.deepEqual(out.fields, {
        first_name: 'Daniel',
        last_name: 'Smith',
        middle_name: 'James',
        date_of_birth: '1985-08-15',
        id_number: '1234567890',
        id_state: 'NV',
        id_expiry: '2029-08-15',
        id_type: 'drivers_license',
        address_street: '742 Evergreen Ter',
        address_city: 'Las Vegas',
        address_state: 'NV',
        address_zip: '89109',
    });
    assert.equal(out.meta.issueDate, '2021-08-15');
    assert.equal(out.confidence, 100);
});

test('a California ID card is read from the spelled-out labels', () => {
    const out = parseLicenceFace(CALIFORNIA);
    assert.equal(out.ok, true);
    assert.equal(out.fields.last_name, 'Garcia');
    assert.equal(out.fields.first_name, 'Maria');
    assert.equal(out.fields.middle_name, 'Elena', 'given names arrive as one field');
    assert.equal(out.fields.date_of_birth, '1990-03-02');
    assert.equal(out.fields.id_number, 'D1234567');
    assert.equal(out.fields.id_type, 'state_id', 'an identification card is not a licence');
});

test('the field shape is the one parseAamva returns, so nothing downstream cares which read it', () => {
    const face = parseLicenceFace(NEVADA).fields;
    const barcode = parseAamva(
        '@\n\rANSI 636014040002DL00410288ZC03290015DLDAQ1234567890\n'
        + 'DCSSMITH\nDACDANIEL\nDADJAMES\nDBB08151985\nDBA08152029\nDBC1\n'
        + 'DAG742 EVERGREEN TER\nDAILAS VEGAS\nDAJNV\nDAK89109\nDCGUSA\n',
    ).fields;
    for (const key of Object.keys(face)) {
        assert.ok(key in barcode || key === 'id_state', `${key} is not a field the barcode path produces`);
    }
    assert.equal(face.first_name, barcode.first_name);
    assert.equal(face.last_name, barcode.last_name);
    assert.equal(face.date_of_birth, barcode.date_of_birth);
    assert.equal(face.id_number, barcode.id_number);
    assert.equal(face.id_expiry, barcode.id_expiry);
});

// ---------------------------------------------------------------------------
// IT NEVER INVENTS ONE
// ---------------------------------------------------------------------------

test('a two-digit year is refused rather than guessed', () => {
    // On a licence the same two digits could be a birth year or an expiry year
    // a century apart. Being wrong about either is worse than being absent.
    assert.equal(faceDate('DOB 08/15/85'), null);
    assert.equal(faceDate('DOB 08/15/1985'), '1985-08-15');
    assert.equal(faceDate('EXP 13/45/2029'), null, 'an impossible date is not a date');
    assert.equal(faceDate('DOB 08/15/1885'), null, 'nor one from before licences existed');
    for (const junk of ['', null, undefined, 'DOB', 'SEX M']) assert.equal(faceDate(junk), null);
});

test('a licence number is read off its label and skips non-numeric words like LICENSE', () => {
    assert.equal(findIdNumber(toLines(NEVADA)), '1234567890');
    assert.equal(findIdNumber(toLines(CALIFORNIA)), 'D1234567');
    assert.equal(findIdNumber(toLines('DL LICENSE 12345678')), '12345678');
    assert.equal(findIdNumber(toLines('4d NUMBER AB123456')), 'AB123456');
    // A discriminator or an audit number floating on the card is not it.
    assert.equal(findIdNumber(toLines('NEVADA\nDRIVER LICENSE\n0123456789ABC\n15 SEX M')), '');
    // Neither is a date that happened to sit next to the label.
    assert.equal(findIdNumber(toLines('DLN 08/15/2029')), '');
});

test('multi-line labels with values on the following line parse cleanly', () => {
    const multiline = [
        'TEXAS',
        'DRIVER LICENSE',
        '1',
        'SMITH',
        '2',
        'DANIEL JAMES',
        'DOB',
        '08/15/1985',
        'EXP',
        '08/15/2029',
        'DLN',
        '98765432',
    ].join('\n');
    const out = parseLicenceFace(multiline);
    assert.equal(out.ok, true);
    assert.equal(out.fields.last_name, 'Smith');
    assert.equal(out.fields.first_name, 'Daniel');
    assert.equal(out.fields.middle_name, 'James');
    assert.equal(out.fields.date_of_birth, '1985-08-15');
    assert.equal(out.fields.id_expiry, '2029-08-15');
    assert.equal(out.fields.id_number, '98765432');
    assert.equal(out.fields.id_state, 'TX');
});

test('an unreadable card says so instead of returning half a person', () => {
    const out = parseLicenceFace(JUNK);
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'not-enough-identity');
    assert.equal(out.confidence, 0);
    assert.equal(out.fields.first_name, undefined);
    assert.equal(out.fields.date_of_birth, undefined);
});

test('a card that yielded only an expiry date has not been read', () => {
    const out = parseLicenceFace('NEVADA\nDRIVER LICENSE\n4b EXP 08/15/2029');
    assert.equal(out.ok, false, 'an expiry alone is not an identification');
    assert.equal(out.fields.date_of_birth, undefined);
});

test('an empty field is dropped, never blanked', () => {
    // The same rule parseAamva follows. Applying a partial read must not wipe
    // something a member of staff has already typed in.
    const out = parseLicenceFace('NEVADA\nDRIVER LICENSE\n1 SMITH\n3 DOB 08/15/1985');
    assert.ok(!('first_name' in out.fields), 'an unread name must be absent, not empty');
    assert.equal(out.fields.last_name, 'Smith');
    assert.equal(out.fields.date_of_birth, '1985-08-15');
    for (const value of Object.values(out.fields)) {
        assert.notEqual(value, '', 'no empty string may survive');
        assert.notEqual(value, null);
    }
});

test('empty and hostile input never throws', () => {
    for (const input of ['', '   ', '\n\n', null, undefined, 0, {}, []]) {
        const out = parseLicenceFace(input);
        assert.equal(out.ok, false);
        assert.equal(out.confidence, 0);
    }
});

// ---------------------------------------------------------------------------
// AND IT KNOWS WHEN IT IS NOT LOOKING AT A CARD
// ---------------------------------------------------------------------------

test('a licence is recognised, and a receipt is not', () => {
    assert.equal(looksLikeLicenceFace(NEVADA), true);
    assert.equal(looksLikeLicenceFace(CALIFORNIA), true);
    assert.equal(looksLikeLicenceFace(JUNK), false);
    assert.equal(looksLikeLicenceFace('BELLAGIO POKER ROOM\nBUY-IN 300.00\nTOTAL 340.00'), false);
    assert.equal(looksLikeLicenceFace(''), false);
});

test('the state comes from its printed name or from the address line, including US territories and Canada', () => {
    assert.equal(findState(toLines(NEVADA)), 'NV');
    assert.equal(findState(toLines(CALIFORNIA)), 'CA');
    assert.equal(findState(toLines('SOMEWHERE\nAUSTIN, TX 78701')), 'TX');
    assert.equal(findState(toLines('PUERTO RICO\nDRIVER LICENSE')), 'PR');
    assert.equal(findState(toLines('ONTARIO\nDRIVER LICENCE')), 'ON');
    assert.equal(findState(toLines('BRITISH COLUMBIA\nDRIVER LICENCE')), 'BC');
    assert.equal(findState(toLines('QUEBEC\nPERMIS DE CONDUIRE')), 'QC');
    assert.equal(findState(toLines('TORONTO, ON M5V 2T6')), 'ON');
    // "IN" and "OR" are words as well as states; a bare token is never enough.
    assert.equal(findState(toLines('PAID IN FULL OR RETURN')), null);
});

test('the reader is pure: no network, no model, same answer twice', () => {
    assert.deepEqual(parseLicenceFace(NEVADA), parseLicenceFace(NEVADA));
});

// ---------------------------------------------------------------------------
// THE SEAM: THIS PACKAGE CARRIES NO ENGINE
// ---------------------------------------------------------------------------

test('with nothing registered, it says so rather than failing', () => {
    resetFaceReaderForTests();
    assert.equal(hasFaceReader(), false);
});

test('no reader is told apart from a reader that failed', async () => {
    // The difference decides whether anybody should be paged. Nothing
    // registered is a configuration fact; a reader that threw is an incident.
    resetFaceReaderForTests();
    const none = await readLicenceFace({});
    assert.equal(none.ok, false);
    assert.equal(none.reason, 'no-reader');

    registerFaceReader(() => { throw new Error('wasm exploded'); });
    const broken = await readLicenceFace({});
    assert.equal(broken.reason, 'reader-failed');
    assert.ok(broken.error instanceof Error);
    resetFaceReaderForTests();
});

test('a registered reader turns an image into fields and receives optional PSM options', async () => {
    resetFaceReaderForTests();
    let seenOpts = null;
    registerFaceReader(async (_src, opts) => {
        seenOpts = opts;
        return { text: NEVADA, confidence: 91 };
    });
    assert.equal(hasFaceReader(), true);
    const out = await readLicenceFace({ fake: 'canvas' }, { psm: '6' });
    assert.equal(out.ok, true);
    assert.deepEqual(seenOpts, { psm: '6' });
    assert.equal(out.fields.last_name, 'Smith');
    assert.equal(out.fields.date_of_birth, '1985-08-15');
    assert.equal(out.meta.engineConfidence, 91, 'how legible the photo was, kept apart from how sure the parse is');
    assert.equal(out.confidence, 100, 'and the parse confidence is its own number');
    resetFaceReaderForTests();
});

test('handles real flatbed portrait-border OCR punctuation, inline 4b/4a dates, and spaced OCR day digits', () => {
    const noisyFlatbed = `ILLINOIS DRIVER'S LICENSE
4d DLN: S530-1658-5227
— 3 DOB: 08/15/1985
: 2 4b EXP: 08/1 5/2029 4a ISS: 08/15/2021
| 1 SMITH |
~~ 2 DANIEL JAMES
~. 8 742 EVERGREEN TER
\\ SPRINGFIELD, IL 62701`;
    const out = parseLicenceFace(noisyFlatbed);
    assert.equal(out.ok, true);
    assert.equal(out.fields.last_name, 'Smith');
    assert.equal(out.fields.first_name, 'Daniel');
    assert.equal(out.fields.middle_name, 'James');
    assert.equal(out.fields.date_of_birth, '1985-08-15');
    assert.equal(out.fields.id_expiry, '2029-08-15');
    assert.equal(out.fields.id_number, 'S530-1658-5227');
    assert.equal(out.fields.id_state, 'IL');
    assert.equal(out.fields.address_street, '742 Evergreen Ter');
    assert.equal(out.fields.address_city, 'Springfield');
    assert.equal(out.fields.address_state, 'IL');
    assert.equal(out.fields.address_zip, '62701');
    assert.equal(out.meta.issueDate, '2021-08-15');
});

test('Illinois DL bug 1: "4d DLN" line with no digits falls through to next line and subsequent labels', () => {
    const wrappedIllinois = `ILLINOIS
DRIVER'S LICENSE
4d DLN
B212-1234-5678
1 SMITH
2 DANIEL
3 DOB 08/15/1985`;
    const out = parseLicenceFace(wrappedIllinois);
    assert.equal(out.ok, true);
    assert.equal(out.fields.id_number, 'B212-1234-5678');
    assert.equal(out.fields.id_state, 'IL');

    // Also continues scanning subsequent labels when the line after "4d DLN" has no ID
    assert.equal(findIdNumber(toLines('4d DLN\n1 SMITH\nDL# B212-1234-5678')), 'B212-1234-5678');
    // Handles OCR lookalikes (DL#, ID#, OLN, 40) and missing whitespace after 4d
    assert.equal(findIdNumber(toLines('ID# A12345678')), 'A12345678');
    assert.equal(findIdNumber(toLines('OLN 98765432')), '98765432');
    assert.equal(findIdNumber(toLines('40 B212-1234-5678')), 'B212-1234-5678');
    assert.equal(findIdNumber(toLines('4dB212-1234-5678')), 'B212-1234-5678');
    assert.equal(findIdNumber(toLines('4dB212-1234-5678 4b EXP 02/13/2027')), 'B212-1234-5678');
    // Does not misread street "40" + ZIP code or phone number as a licence number
    assert.equal(findIdNumber(toLines('40 OAK AVE, CHICAGO, IL 60601')), '');
    assert.equal(findIdNumber(toLines('DLN 555-123-4567')), '');
});

test('Illinois DL bug 2: inline expiry date and AAMVA markers on the same line never discard the DL number', () => {
    const sameLineExp = `ILLINOIS
DRIVER'S LICENSE
4d DLN B212-1234-5678 4b EXP 02/13/2027
1 SMITH
2 DANIEL
3 DOB 08/15/1985`;
    const out = parseLicenceFace(sameLineExp);
    assert.equal(out.ok, true);
    assert.equal(out.fields.id_number, 'B212-1234-5678');
    assert.equal(out.fields.id_expiry, '2027-02-13');

    assert.equal(findIdNumber(toLines('4d DLN B212-1234-5678 4a ISS 02/13/2023')), 'B212-1234-5678');
    assert.equal(findIdNumber(toLines('4d DLN B212-1234-5678 02/13/2027')), 'B212-1234-5678');
    assert.equal(findIdNumber(toLines('4d DLN 02/13/2027')), '');
});

test('Illinois DL bug 3: spaced Illinois DL numbers normalize to canonical hyphenated LNNN-NNNN-NNNN', () => {
    assert.equal(findIdNumber(toLines('4d DLN B212 1234 5678')), 'B212-1234-5678');
    assert.equal(findIdNumber(toLines('4d DLN B212 1234 5678 4b EXP 02/13/2027')), 'B212-1234-5678');
    assert.equal(findIdNumber(toLines('4d DLN\nB212 1234 5678')), 'B212-1234-5678');
    // Longer hyphenated formats (e.g. Wisconsin 14-char) are not truncated
    assert.equal(findIdNumber(toLines('4d DLN S530-1658-5227-01')), 'S530-1658-5227-01');
});

test('Illinois DL bug 4: standalone red-ink fallback recovers LNNN-NNNN-NNNN when "4d DLN" vanishes', () => {
    const missingLabelHyphen = `ILLINOIS
DRIVER'S LICENSE
B212-1234-5678
1 SMITH
2 DANIEL
3 DOB 08/15/1985`;
    const outHyphen = parseLicenceFace(missingLabelHyphen);
    assert.equal(outHyphen.ok, true);
    assert.equal(outHyphen.fields.id_number, 'B212-1234-5678');

    const missingLabelSpaced = `ILLINOIS
DRIVER'S LICENSE
B212 1234 5678 4b EXP 02/13/2027
1 SMITH
2 DANIEL
3 DOB 08/15/1985`;
    const outSpaced = parseLicenceFace(missingLabelSpaced);
    assert.equal(outSpaced.ok, true);
    assert.equal(outSpaced.fields.id_number, 'B212-1234-5678');
    assert.equal(outSpaced.fields.id_expiry, '2027-02-13');

    // Bare non-Illinois tokens (all-digit or discriminator runs) still never false-match
    assert.equal(findIdNumber(toLines('ILLINOIS\nDRIVER LICENSE\n1234-5678-9012\n0123456789ABC')), '');
});

test('a lazy loader is called once and its failure does not poison later tries', async () => {
    resetFaceReaderForTests();
    let calls = 0;
    registerFaceReader(async () => { calls += 1; throw new Error('download failed'); }, { lazy: true });
    assert.equal(hasFaceReader(), true, 'registered counts, loaded or not');
    assert.equal((await readLicenceFace({})).reason, 'no-reader');
    assert.equal(calls, 1);
    // The next card gets a fresh attempt rather than inheriting the failure.
    assert.equal((await readLicenceFace({})).reason, 'no-reader');
    assert.equal(calls, 2, 'a failed load must not be cached forever');

    resetFaceReaderForTests();
    let loads = 0;
    registerFaceReader(async () => { loads += 1; return async () => ({ text: NEVADA }); }, { lazy: true });
    assert.equal((await readLicenceFace({})).fields.last_name, 'Smith');
    assert.equal((await readLicenceFace({})).fields.last_name, 'Smith');
    assert.equal(loads, 1, 'a successful load is paid for once');
    resetFaceReaderForTests();
});

test('an empty read is not a card that could not be parsed', async () => {
    resetFaceReaderForTests();
    registerFaceReader(async () => ({ text: '   ' }));
    const out = await readLicenceFace({});
    assert.equal(out.reason, 'no-text');
    resetFaceReaderForTests();
});

test('no image at all is refused before an engine is even loaded', async () => {
    resetFaceReaderForTests();
    let loaded = false;
    registerFaceReader(async () => { loaded = true; return async () => ({ text: NEVADA }); }, { lazy: true });
    assert.equal((await readLicenceFace(null)).reason, 'no-image');
    assert.equal(loaded, false, 'megabytes must not be downloaded for a missing image');
    resetFaceReaderForTests();
});

// ---------------------------------------------------------------------------
// AND THE CAPTURE FLOW ACTUALLY USES IT
// ---------------------------------------------------------------------------

const MODAL = 'src/components/commander/members/IdCaptureModal.jsx';
const modalSource = () => fs.readFileSync(new URL(`../${MODAL}`, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

test('a barcode that will not scan falls back to the front, on both failure paths', () => {
    const src = modalSource();
    // decodePdf417 failing, AND decoding to something parseAamva refuses.
    // A card can fail either way and the desk should not care which.
    assert.equal((src.match(/const read = await readFrontFace\(\);/g) || []).length, 2,
        'both failure paths must try the front');
    assert.match(src, /setDecodeState\('face'\)/);
});

test('the front is kept for exactly as long as it is needed', () => {
    const src = modalSource();
    assert.match(src, /frontCropRef\.current = \{/, 'the front must survive the move to the back');
    // And obeys the rule the file states about itself.
    const destroy = src.slice(src.indexOf('const destroyImages'), src.indexOf('const startCamera'));
    assert.match(destroy, /wipe\(frontCropRef\.current\.data\)/, 'no path out may leave a licence in memory');
    // Retaking the front must drop it, or a stale copy is read against a card
    // the operator has already replaced.
    const retake = src.slice(src.indexOf('const retake = useCallback'), src.indexOf('const goToBack'));
    assert.match(retake, /side === 'front' && frontCropRef\.current/);
});

test('nothing is offered that is not an identification', () => {
    const src = modalSource();
    assert.match(src, /return read && read\.ok \? read : null/,
        'a read with no identity in it must not be shown as one');
    assert.match(src, /if \(!front \|\| !hasFaceReader\(\)\) return null/,
        'and no engine means no fallback, not a broken one');
});

test('the operator is told the fields came from the printed side', () => {
    const src = fs.readFileSync(new URL(`../${MODAL}`, import.meta.url), 'utf8');
    assert.match(src, /Read From The Front Of The Card/);
    assert.match(src, /Check Them Against The Card Before You Continue/);
    // The button must not claim barcode certainty for a face read.
    assert.match(src, /Use These Details After Checking/);
});

// ---------------------------------------------------------------------------
// HARDENING REGRESSION SUITE (2026-12-13)
// ---------------------------------------------------------------------------

test('state false-match guard: street names and person names never override city/state/ZIP address state', () => {
    // Street name containing a full state name ("123 CALIFORNIA AVE") in Illinois
    assert.equal(findState(toLines('123 CALIFORNIA AVE, CHICAGO, IL 60601')), 'IL');
    assert.equal(findState(toLines('ILLINOIS\nDRIVER LICENSE\n8 123 CALIFORNIA AVE\nCHICAGO, IL 60601')), 'IL');

    const streetCollisionCard = `ILLINOIS
DRIVER'S LICENSE
4d DLN B212-1234-5678
1 WASHINGTON
2 VIRGINIA
3 DOB 08/15/1985
4b EXP 08/15/2029
8 123 CALIFORNIA AVE
CHICAGO, IL 60601`;
    const parsed = parseLicenceFace(streetCollisionCard);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.fields.id_state, 'IL');
    assert.equal(parsed.fields.address_state, 'IL');
    assert.equal(parsed.fields.address_street, '123 California Ave');

    // Missing header state + person named Virginia + street named California Ave -> still IL from address
    const noHeaderCard = `DRIVER'S LICENSE
4d DLN B212-1234-5678
1 WASHINGTON
2 VIRGINIA
3 DOB 08/15/1985
8 123 CALIFORNIA AVE
CHICAGO, IL 60601`;
    assert.equal(parseLicenceFace(noHeaderCard).fields.id_state, 'IL');

    // Without an address line, AAMVA name lines and lines below the top 4 header lines must not match STATE_NAMES
    assert.equal(findState(toLines('DRIVER LICENSE\n1 WASHINGTON\n2 VIRGINIA\n3 DOB 08/15/1985\n8 123 CALIFORNIA AVE')), null);

    // Longest-name-first matching resolves WEST VIRGINIA as WV rather than VA
    assert.equal(findState(toLines('WEST VIRGINIA\nDRIVER LICENSE\n1 SMITH\n2 JOHN')), 'WV');

    // "ID 12345" licence-number text must never false-match Idaho
    assert.equal(findState(toLines('NEW YORK\nDRIVER LICENSE\nID 12345\n1 SMITH')), 'NY');
});

test('dateFor truncates before adjacent AAMVA labels and never skips to line i+2 when a label sits alone', () => {
    // Side-by-side: garbled DOB followed by valid 4a ISS on the same line
    const sideBySide = `ILLINOIS
DRIVER'S LICENSE
4d DLN B212-1234-5678
1 SMITH
2 DANIEL
3 DOB [garbled] 4a ISS 08/15/2021
4b EXP 08/15/2029`;
    const out1 = parseLicenceFace(sideBySide);
    assert.equal(out1.fields.date_of_birth, undefined, 'garbled 3 DOB must never steal 4a ISS date');
    assert.equal(out1.meta.issueDate, '2021-08-15');
    assert.equal(out1.fields.id_expiry, '2029-08-15');

    // Side-by-side: garbled 4b EXP followed by valid 4a ISS
    const garbledExp = `NEVADA
DRIVER LICENSE
1 SMITH
2 DANIEL
3 DOB 08/15/1985
4b EXP --- 4a ISS 08/15/2021`;
    const out2 = parseLicenceFace(garbledExp);
    assert.equal(out2.fields.id_expiry, undefined, 'garbled 4b EXP must never steal 4a ISS date');
    assert.equal(out2.meta.issueDate, '2021-08-15');

    // Side-by-side: garbled 4a ISS followed by 3 DOB
    const garbledIss = `NEVADA
DRIVER LICENSE
1 SMITH
2 DANIEL
4a ISS --- 3 DOB 08/15/1985`;
    const out3 = parseLicenceFace(garbledIss);
    assert.equal(out3.meta.issueDate, null, 'garbled 4a ISS must never steal 3 DOB date');
    assert.equal(out3.fields.date_of_birth, '1985-08-15');

    // Single-digit month "3/02/2028" is not mistakenly truncated as field label "3"
    const marchExp = `CALIFORNIA
DRIVER LICENSE
1 SMITH
2 DANIEL
3 DOB 08/15/1985
4b EXP 3/02/2028`;
    assert.equal(parseLicenceFace(marchExp).fields.id_expiry, '2028-03-02');

    // Label alone on a line followed by non-date line must NEVER skip to i+2
    const standaloneSkip = `TEXAS
DRIVER LICENSE
1 SMITH
2 DANIEL
DOB
[unreadable]
08/15/2029`;
    assert.equal(parseLicenceFace(standaloneSkip).fields.date_of_birth, undefined);

    const standaloneLabelBeforeExp = `TEXAS
DRIVER LICENSE
1 SMITH
2 DANIEL
DOB
1 SMITH
4b EXP 08/15/2029`;
    const out5 = parseLicenceFace(standaloneLabelBeforeExp);
    assert.equal(out5.fields.date_of_birth, undefined);
    assert.equal(out5.fields.id_expiry, '2029-08-15');

    // Valid wrapped label ("4b EXP\n08/15/2029") still parses cleanly
    const validWrap = `NEVADA
DRIVER LICENSE
1 SMITH
2 DANIEL
3 DOB 08/15/1985
4b EXP
08/15/2029`;
    assert.equal(parseLicenceFace(validWrap).fields.id_expiry, '2029-08-15');
});

test('id_number guard rejects DL CLASS / DL RESTR fallthrough and 40 street-address lines', () => {
    // DL CLASS D / DL RESTR: NONE must never fall through to next line's number
    assert.equal(findIdNumber(toLines('DL CLASS D\n12345678')), '');
    assert.equal(findIdNumber(toLines('DL RESTR: NONE\n98765432')), '');
    assert.equal(findIdNumber(toLines('DL CLASS D\n12345 OAK ST')), '');
    // When a real DL line follows DL CLASS D, the real DL line still matches
    assert.equal(findIdNumber(toLines('DL CLASS D\nDL D1234567')), 'D1234567');

    // Lookalike "40" must reject street addresses and ordinals like "40 W 123RD ST"
    const streetCases = [
        '40 W 123RD ST',
        '40 E 105TH AVE',
        '40 123456 MAIN RD',
        '40 123456 OAK DR',
        '40 123456 SUNSET BLVD',
        '40 123456 ELM CT',
        '40 123456 MAPLE LN',
        '40 123456 STATE HWY',
        '40 123456 PARK PL',
        '40 123456 HARBOR WAY',
        '40 123456 LAKE PKWY',
    ];
    for (const street of streetCases) {
        assert.equal(findIdNumber(toLines(street)), '', `street "${street}" must never be extracted as id_number`);
    }
    // Real OCR lookalike "40 B212-1234-5678" still extracts cleanly
    assert.equal(findIdNumber(toLines('40 B212-1234-5678')), 'B212-1234-5678');
});

test('address label 8 skips earlier date lines like 8/15/2029 and reads 8 123 MAIN ST', () => {
    const cardWithEarlyEightDate = `ILLINOIS
DRIVER'S LICENSE
4d DLN B212-1234-5678
1 SMITH
2 DANIEL
3 DOB 08/15/1985
8/15/2029
8-15-1990
8/15/2029 EXP
8 123 MAIN ST
CHICAGO, IL 60601`;
    const out = parseLicenceFace(cardWithEarlyEightDate);
    assert.equal(out.ok, true);
    assert.equal(out.fields.address_street, '123 Main St');
    assert.equal(out.fields.address_city, 'Chicago');
    assert.equal(out.fields.address_state, 'IL');
    assert.equal(out.fields.address_zip, '60601');
});

test('supports spaced multi-group DL numbers (NY/PA/FL/WI), careful ID label, and uppercase looksLikeLicenceFace', () => {
    // New York: ID 123 456 789
    assert.equal(findIdNumber(toLines('NEW YORK\nDRIVER LICENSE\nID 123 456 789')), '123456789');
    assert.equal(findIdNumber(toLines('NEW YORK\nDRIVER LICENSE\nID: 123 456 789 4b EXP 08/15/2029')), '123456789');
    assert.equal(findIdNumber(toLines('NEW YORK\nDRIVER LICENSE\nID 123 456 789 15 SEX M')), '123456789');
    assert.equal(findIdNumber(toLines('NEW YORK\nDRIVER LICENSE\nID\n123 456 789')), '123456789');
    assert.equal(findIdNumber(toLines('NEW YORK\nDRIVER LICENSE\n4d ID 123 456 789')), '123456789');

    // Pennsylvania: 12 345 678
    assert.equal(findIdNumber(toLines('PENNSYLVANIA\nDRIVER LICENSE\nDLN 12 345 678')), '12345678');

    // Florida & Wisconsin spaced alphanumeric groups
    assert.equal(findIdNumber(toLines('FLORIDA\nDRIVER LICENSE\n4d S530 123 85 123 0')), 'S530-123-85-123-0');
    assert.equal(findIdNumber(toLines('WISCONSIN\nDRIVER LICENSE\n4d S530 1658 5227 01')), 'S530-1658-5227-01');

    // Disallowed bare ID contexts, phones, and spaced dates are rejected
    assert.equal(findIdNumber(toLines('TEXAS STATE ID\n987654321')), '');
    assert.equal(findIdNumber(toLines('REAL ID\n987654321')), '');
    assert.equal(findIdNumber(toLines('ID CARD\n987654321')), '');
    assert.equal(findIdNumber(toLines('BOISE, ID 83702')), '');
    assert.equal(findIdNumber(toLines('DLN 555 123 4567')), '');
    assert.equal(findIdNumber(toLines('DLN 08 15 2029')), '');

    // looksLikeLicenceFace matches 4d/4b numeral-only cards after uppercasing
    assert.equal(looksLikeLicenceFace('4d 12345678\n4b 08/15/2029\n1 SMITH'), true);
    assert.equal(looksLikeLicenceFace('1 SMITH\n4D 12345678\n4B 08/15/2029'), true);
});

// ---------------------------------------------------------------------------
// NON-STANDARD IDS: INTERNATIONAL DATES & DOD / UNIFORMED SERVICES IDS
// ---------------------------------------------------------------------------

test('faceDate parses ISO, named-month, compact military YYYYMMMDD, and unambiguous DD/MM/YYYY while strictly refusing 2-digit years', () => {
    // ISO / year-first numeric
    assert.equal(faceDate('DOB 1985-08-15'), '1985-08-15');
    assert.equal(faceDate('EXP 2028/01/15'), '2028-01-15');
    assert.equal(faceDate('ISS 2024.06.05'), '2024-06-05');

    // Compact DoD / military YYYYMMMDD
    assert.equal(faceDate('EXP 2028JAN15'), '2028-01-15');
    assert.equal(faceDate('DOB 1985AUG05'), '1985-08-05');

    // Named-month forms: DD MMM YYYY, MMM DD YYYY, YYYY MMM DD
    assert.equal(faceDate('15 JAN 2028'), '2028-01-15');
    assert.equal(faceDate('05-AUG-1985'), '1985-08-05');
    assert.equal(faceDate('JAN 15 2028'), '2028-01-15');
    assert.equal(faceDate('JAN 15, 2028'), '2028-01-15');
    assert.equal(faceDate('AUGUST 15, 1985'), '1985-08-15');
    assert.equal(faceDate('2028 JAN 15'), '2028-01-15');
    assert.equal(faceDate('1985-AUG-15'), '1985-08-15');

    // Unambiguous international DD/MM/YYYY (first 13..31, second 1..12)
    assert.equal(faceDate('DOB 15/08/1985'), '1985-08-15');
    assert.equal(faceDate('EXP 31.12.2029'), '2029-12-31');
    assert.equal(faceDate('DOB 25-03-1990'), '1990-03-25');

    // US MM/DD/YYYY remains unchanged when first <= 12
    assert.equal(faceDate('DOB 03/04/1990'), '1990-03-04');

    // Strictly refuse 2-digit years and impossible calendar dates
    assert.equal(faceDate('15 JAN 28'), null);
    assert.equal(faceDate('28JAN15'), null);
    assert.equal(faceDate('15/08/85'), null);
    assert.equal(faceDate('85-08-15'), null);
    assert.equal(faceDate('2028-02-30'), null);
    assert.equal(faceDate('31 APR 2028'), null);
    assert.equal(faceDate('31/02/2028'), null);
});

test('parseLicenceFace and looksLikeLicenceFace recognize DoD Military / Uniformed Services IDs and extract 10-digit DOD ID / EDIPI', () => {
    const usidCard = `UNITED STATES UNIFORMED SERVICES
IDENTIFICATION AND PRIVILEGE CARD
1 RIVERA
2 MARIA ELENA
DOB 1988NOV22
EXPIRATION DATE 2029JUN01
ISSUE DATE 2024JUN01
DOD ID NUMBER 1234567890`;
    assert.equal(looksLikeLicenceFace(usidCard), true);
    const parsedUsid = parseLicenceFace(usidCard);
    assert.equal(parsedUsid.ok, true);
    assert.equal(parsedUsid.fields.id_type, 'military_id');
    assert.equal(parsedUsid.fields.id_state, 'US');
    assert.equal(parsedUsid.fields.id_number, '1234567890');
    assert.equal(parsedUsid.fields.last_name, 'Rivera');
    assert.equal(parsedUsid.fields.first_name, 'Maria');
    assert.equal(parsedUsid.fields.middle_name, 'Elena');
    assert.equal(parsedUsid.fields.date_of_birth, '1988-11-22');
    assert.equal(parsedUsid.fields.id_expiry, '2029-06-01');
    assert.equal(parsedUsid.meta.issueDate, '2024-06-01');

    // DoD CAC front with GENEVA CONVENTIONS / DEPARTMENT OF DEFENSE / EDIPI (and no printed DOB)
    const cacFront = `DEPARTMENT OF DEFENSE
GENEVA CONVENTIONS IDENTIFICATION CARD
NAME SMITH, DANIEL J
EDIPI 0123 456 789
EXP 2028JAN15`;
    assert.equal(looksLikeLicenceFace(cacFront), true);
    const parsedCac = parseLicenceFace(cacFront);
    assert.equal(parsedCac.ok, true);
    assert.equal(parsedCac.fields.id_type, 'military_id');
    assert.equal(parsedCac.fields.id_state, 'US');
    assert.equal(parsedCac.fields.id_number, '0123456789');
    assert.equal(parsedCac.fields.last_name, 'Smith');
    assert.equal(parsedCac.fields.first_name, 'Daniel');
    assert.equal(parsedCac.fields.middle_name, 'J');
    assert.equal(parsedCac.fields.id_expiry, '2028-01-15');

    // USID header & DOD ID on separate line
    assert.equal(looksLikeLicenceFace('USID\nDOD ID\n9876543210'), true);
    assert.equal(findIdNumber(toLines('USID\nDOD ID\n9876543210')), '9876543210');
});


test('OCR joined name labels and joined expiration label populate all three missing identity fields', () => {
    const text = 'ILLINOIS DRIVER LICENSE\n1SAMPLE 2JANE\n3 DOB 01/01/1990\n4d DLN S123-4567-8901\n4bEXP 01/01/2030';
    const record = parseLicenceFace(text);
    assert.equal(record.ok, true);
    assert.equal(record.fields.first_name, 'Jane');
    assert.equal(record.fields.last_name, 'Sample');
    assert.equal(record.fields.id_expiry, '2030-01-01');
});
