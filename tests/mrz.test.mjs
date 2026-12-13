import test from 'node:test';
import assert from 'node:assert/strict';

import { parseMrz, looksLikeMrz, computeMrzCheckDigit } from '../src/lib/idscan/mrz.mjs';
import {
    parseLicenceFace,
    looksLikeLicenceFace,
    registerFaceReader,
    readLicenceFace,
    resetFaceReaderForTests,
} from '../src/lib/idscan/licenceFace.mjs';

const REF_NOW = new Date('2026-12-13T12:00:00Z');

// Official ICAO Doc 9303 Part 4 TD3 Passport Specimen
const ICAO_TD3_L1 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<';
const ICAO_TD3_L2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';

// Official ICAO Doc 9303 Part 5 TD1 Travel ID Specimen
const ICAO_TD1_L1 = 'I<UTOD231458907<<<<<<<<<<<<<<<';
const ICAO_TD1_L2 = '7408122F1204159UTO<<<<<<<<<<<6';
const ICAO_TD1_L3 = 'ERIKSSON<<ANNA<MARIA<<<<<<<<<<';

function buildTd3({
    docCode = 'P<',
    issuing = 'USA',
    surname = 'SMITH',
    given = 'DANIEL<JAMES',
    docNum = '560123456',
    nationality = 'USA',
    dob = '850815',
    sex = 'M',
    expiry = '310815',
    optData = '<<<<<<<<<<<<<<',
    emptyOptCheck = '<',
}) {
    const l1 = `${docCode}${issuing}${surname}<<${given}`.padEnd(44, '<').slice(0, 44);
    const docField = docNum.padEnd(9, '<').slice(0, 9);
    const docCheck = String(computeMrzCheckDigit(docField));
    const dobCheck = String(computeMrzCheckDigit(dob));
    const expCheck = String(computeMrzCheckDigit(expiry));
    const optField = optData.padEnd(14, '<').slice(0, 14);
    const optCheck = /^<+$/.test(optField) ? emptyOptCheck : String(computeMrzCheckDigit(optField));
    const compositeInput = `${docField}${docCheck}${dob}${dobCheck}${expiry}${expCheck}${optField}${optCheck}`;
    const compositeCheck = String(computeMrzCheckDigit(compositeInput));
    const l2 = `${docField}${docCheck}${nationality}${dob}${dobCheck}${sex}${expiry}${expCheck}${optField}${optCheck}${compositeCheck}`;
    return `${l1}\n${l2}`;
}

function buildTd1({
    docCode = 'IP',
    issuing = 'USA',
    docNum = 'C01234567',
    opt1 = '<<<<<<<<<<<<<<<',
    dob = '920704',
    sex = 'F',
    expiry = '320704',
    nationality = 'USA',
    opt2 = '<<<<<<<<<<<',
    surname = 'RIVERA',
    given = 'SOFIA<ELENA',
}) {
    const docField = docNum.padEnd(9, '<').slice(0, 9);
    const docCheck = String(computeMrzCheckDigit(docField));
    const opt1Field = opt1.padEnd(15, '<').slice(0, 15);
    const l1 = `${docCode}${issuing}${docField}${docCheck}${opt1Field}`;

    const dobCheck = String(computeMrzCheckDigit(dob));
    const expCheck = String(computeMrzCheckDigit(expiry));
    const opt2Field = opt2.padEnd(11, '<').slice(0, 11);
    const compositeInput = `${docField}${docCheck}${opt1Field}${dob}${dobCheck}${expiry}${expCheck}${opt2Field}`;
    const compositeCheck = String(computeMrzCheckDigit(compositeInput));
    const l2 = `${dob}${dobCheck}${sex}${expiry}${expCheck}${nationality}${opt2Field}${compositeCheck}`;

    const l3 = `${surname}<<${given}`.padEnd(30, '<').slice(0, 30);
    return `${l1}\n${l2}\n${l3}`;
}

test('computeMrzCheckDigit implements ICAO 9303 [7,3,1] weighted mod-10 accurately', () => {
    assert.equal(computeMrzCheckDigit('L898902C3'), 6);
    assert.equal(computeMrzCheckDigit('740812'), 2);
    assert.equal(computeMrzCheckDigit('120415'), 9);
    assert.equal(computeMrzCheckDigit('ZE184226B<<<<<'), 1);
    assert.equal(computeMrzCheckDigit('D23145890'), 7);
    assert.equal(computeMrzCheckDigit('<<<<<<<<<<<<<<'), 0);
    assert.equal(computeMrzCheckDigit('520727'), 3);
    assert.equal(computeMrzCheckDigit('BAD*CHAR'), -1);
});

test('parseMrz decodes valid ICAO 9303 TD3 passport (including noisy VIZ page text and 88-char swipe)', () => {
    const res = parseMrz(`${ICAO_TD3_L1}\n${ICAO_TD3_L2}`, { now: REF_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.fields.id_type, 'passport');
    assert.equal(res.fields.id_number, 'L898902C3');
    assert.equal(res.fields.id_state, 'UTO');
    assert.equal(res.fields.last_name, 'Eriksson');
    assert.equal(res.fields.first_name, 'Anna');
    assert.equal(res.fields.middle_name, 'Maria');
    assert.equal(res.fields.date_of_birth, '1974-08-12');
    assert.equal(res.fields.id_expiry, '2012-04-15');
    assert.equal(res.meta.source, 'mrz');
    assert.equal(res.meta.format, 'TD3');
    assert.equal(res.meta.checkDigitsValid, true);
    assert.equal(res.meta.nationality, 'UTO');
    assert.equal(res.meta.sex, 'F');
    assert.equal(res.confidence, 100);

    // Embedded inside full passport bio-data OCR output with empty optional data ('<' check digit)
    const usPassport = buildTd3({
        issuing: 'USA',
        surname: 'O<BRIEN',
        given: 'PATRICK',
        docNum: '560123456',
        dob: '030519',
        expiry: '330519',
        emptyOptCheck: '<',
    });
    const pageOcr = `PASSPORT\nUNITED STATES OF AMERICA\nSurname: O BRIEN\nGiven Names: PATRICK\n${usPassport}`;
    const usRes = parseMrz(pageOcr, { now: REF_NOW });
    assert.equal(usRes.ok, true);
    assert.equal(usRes.fields.id_type, 'passport');
    assert.equal(usRes.fields.id_number, '560123456');
    assert.equal(usRes.fields.id_state, 'USA');
    assert.equal(usRes.fields.last_name, 'O Brien');
    assert.equal(usRes.fields.first_name, 'Patrick');
    assert.equal(usRes.fields.middle_name, undefined);
    assert.equal(usRes.fields.date_of_birth, '2003-05-19', 'DOB YY <= currentYY (26) resolves to 20YY');
    assert.equal(usRes.fields.id_expiry, '2033-05-19');
    assert.equal(usRes.meta.format, 'TD3');
    assert.equal(usRes.meta.checkDigitsValid, true);

    // Single-line 88-char concatenated MRZ swipe
    const swipe = parseMrz(`${ICAO_TD3_L1}${ICAO_TD3_L2}`, { now: REF_NOW });
    assert.equal(swipe.ok, true);
    assert.equal(swipe.fields.id_number, 'L898902C3');
});

test('parseMrz decodes valid ICAO 9303 TD1 travel ID and US passport card', () => {
    const td1 = parseMrz(`${ICAO_TD1_L1}\n${ICAO_TD1_L2}\n${ICAO_TD1_L3}`, { now: REF_NOW });
    assert.equal(td1.ok, true);
    assert.equal(td1.fields.id_type, 'id_card');
    assert.equal(td1.fields.id_number, 'D23145890');
    assert.equal(td1.fields.id_state, 'UTO');
    assert.equal(td1.fields.last_name, 'Eriksson');
    assert.equal(td1.fields.first_name, 'Anna');
    assert.equal(td1.fields.middle_name, 'Maria');
    assert.equal(td1.fields.date_of_birth, '1974-08-12');
    assert.equal(td1.fields.id_expiry, '2012-04-15');
    assert.equal(td1.meta.source, 'mrz');
    assert.equal(td1.meta.format, 'TD1');
    assert.equal(td1.meta.checkDigitsValid, true);

    const usCard = parseMrz(buildTd1({}), { now: REF_NOW });
    assert.equal(usCard.ok, true);
    assert.equal(usCard.fields.id_type, 'id_card');
    assert.equal(usCard.fields.id_number, 'C01234567');
    assert.equal(usCard.fields.id_state, 'USA');
    assert.equal(usCard.fields.last_name, 'Rivera');
    assert.equal(usCard.fields.first_name, 'Sofia');
    assert.equal(usCard.fields.middle_name, 'Elena');
    assert.equal(usCard.fields.date_of_birth, '1992-07-04');
    assert.equal(usCard.fields.id_expiry, '2032-07-04');
    assert.equal(usCard.meta.format, 'TD1');
    assert.equal(usCard.meta.checkDigitsValid, true);

    // 90-char single-line swipe
    const swipe90 = parseMrz(`${ICAO_TD1_L1}${ICAO_TD1_L2}${ICAO_TD1_L3}`, { now: REF_NOW });
    assert.equal(swipe90.ok, true);
    assert.equal(swipe90.fields.id_number, 'D23145890');
});

test('parseMrz rejects bad check digits and impossible dates across TD3 and TD1', () => {
    // Bad TD3 document check digit (6 -> 7)
    const badDoc = `${ICAO_TD3_L1}\n${ICAO_TD3_L2.slice(0, 9)}7${ICAO_TD3_L2.slice(10)}`;
    assert.equal(parseMrz(badDoc, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(badDoc, { now: REF_NOW }).meta.checkDigitsValid, false);

    // Bad TD3 DOB check digit (2 -> 3)
    const badDob = `${ICAO_TD3_L1}\n${ICAO_TD3_L2.slice(0, 19)}3${ICAO_TD3_L2.slice(20)}`;
    assert.equal(parseMrz(badDob, { now: REF_NOW }).ok, false);

    // Bad TD3 expiry check digit (9 -> 4)
    const badExp = `${ICAO_TD3_L1}\n${ICAO_TD3_L2.slice(0, 27)}4${ICAO_TD3_L2.slice(28)}`;
    assert.equal(parseMrz(badExp, { now: REF_NOW }).ok, false);

    // Bad TD3 composite check digit (0 -> 5)
    const badComp = `${ICAO_TD3_L1}\n${ICAO_TD3_L2.slice(0, 43)}5`;
    assert.equal(parseMrz(badComp, { now: REF_NOW }).ok, false);

    // Bad TD1 composite check digit (6 -> 9)
    const badTd1Comp = `${ICAO_TD1_L1}\n${ICAO_TD1_L2.slice(0, 29)}9\n${ICAO_TD1_L3}`;
    assert.equal(parseMrz(badTd1Comp, { now: REF_NOW }).ok, false);

    // Bad TD1 DOB check digit
    const badTd1Dob = `${ICAO_TD1_L1}\n${ICAO_TD1_L2.slice(0, 6)}9${ICAO_TD1_L2.slice(7)}\n${ICAO_TD1_L3}`;
    assert.equal(parseMrz(badTd1Dob, { now: REF_NOW }).ok, false);

    // Impossible calendar date (Feb 31) even with mathematically valid check digits
    const feb31 = buildTd3({ dob: '900231' });
    assert.equal(parseMrz(feb31, { now: REF_NOW }).ok, false);

    // Non-MRZ / empty / hostile inputs
    for (const junk of ['', '   ', null, undefined, 42, {}, 'NOT AN MRZ LINE']) {
        assert.equal(parseMrz(junk).ok, false);
    }
});

test('parseMrz recovers OCR confusables (O->0, I/L->1, S->5, B->8, Z->2) ONLY in check-digit-validated numeric positions', () => {
    // Base valid US passport: doc=560123458, dob=850815, exp=310215
    const clean = buildTd3({
        docNum: '560123458',
        dob: '850815',
        expiry: '310215',
        emptyOptCheck: '0',
    });
    const [l1, l2] = clean.split('\n');
    // Corrupt numeric positions with OCR confusables:
    // - docNum: '560123458' -> '56O123458' (O->0)
    // - dob:    '850815'    -> 'BSOBIS'    (B->8, S->5, O->0, B->8, I->1, S->5)
    // - expiry: '310215'    -> '3LOZLS'    (L->1, O->0, Z->2, L->1, S->5)
    const corruptedL2 = (
        '56O123458'
        + l2[9]
        + l2.slice(10, 13)
        + 'BSOBIS'
        + l2[19]
        + l2[20]
        + '3LOZLS'
        + l2[27]
        + l2.slice(28, 42)
        + 'O' // empty opt check digit '0' misread as 'O'
        + l2[43]
    );
    const recovered = parseMrz(`${l1}\n${corruptedL2}`, { now: REF_NOW });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.fields.id_number, '560123458');
    assert.equal(recovered.fields.date_of_birth, '1985-08-15');
    assert.equal(recovered.fields.id_expiry, '2031-02-15');
    assert.equal(recovered.meta.checkDigitsValid, true);

    // Check-digit positions themselves recover OCR confusables (e.g. '2' -> 'Z', '0' -> 'O', '1' -> 'I')
    const specL2ConfusedChecks = (
        ICAO_TD3_L2.slice(0, 19)
        + 'Z' // DOB check 2 -> Z
        + ICAO_TD3_L2.slice(20, 42)
        + 'I' // opt check 1 -> I
        + 'O' // composite check 0 -> O
    );
    const specRec = parseMrz(`${ICAO_TD3_L1}\n${specL2ConfusedChecks}`, { now: REF_NOW });
    assert.equal(specRec.ok, true);
    assert.equal(specRec.fields.id_number, 'L898902C3', 'legitimate letter L in valid doc number must NOT be altered to 1');

    // Non-confusable corruption (e.g. 'Q' or wrong digit) still fails verification
    const unrecoverable = `${l1}\n56Q123458${l2.slice(9)}`;
    assert.equal(parseMrz(unrecoverable, { now: REF_NOW }).ok, false);
});

test('parseLicenceFace, looksLikeLicenceFace, and readLicenceFace prioritize MRZ before US DL patterns', async () => {
    const passportText = `PASSPORT\nUNITED STATES\n${ICAO_TD3_L1}\n${ICAO_TD3_L2}`;
    assert.equal(looksLikeMrz(passportText), true);
    assert.equal(looksLikeLicenceFace(passportText), true);

    const parsed = parseLicenceFace(passportText);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.fields.id_type, 'passport');
    assert.equal(parsed.fields.id_number, 'L898902C3');
    assert.equal(parsed.meta.source, 'mrz');
    assert.equal(parsed.meta.format, 'TD3');
    assert.equal(parsed.meta.checkDigitsValid, true);

    resetFaceReaderForTests();
    try {
        registerFaceReader(async () => ({ text: passportText, confidence: 94 }));
        const readOut = await readLicenceFace({ mock: 'passport-canvas' });
        assert.equal(readOut.ok, true);
        assert.equal(readOut.fields.id_type, 'passport');
        assert.equal(readOut.fields.last_name, 'Eriksson');
        assert.equal(readOut.meta.source, 'mrz');
        assert.equal(readOut.meta.format, 'TD3');
        assert.equal(readOut.meta.checkDigitsValid, true);
        assert.equal(readOut.meta.engineConfidence, 94);
    } finally {
        resetFaceReaderForTests();
    }
});

test('parseMrz DOB century pivot compares full UTC (year, mm, dd) so yy === currentYY future dates resolve to previous century', () => {
    const midYear = new Date('2026-06-15T12:00:00Z');

    // Future month in same YY (261120 on 2026-06-15) -> 1926-11-20 (never future!)
    const futureMonth = parseMrz(buildTd3({ dob: '261120', expiry: '310615' }), { now: midYear });
    assert.equal(futureMonth.ok, true);
    assert.equal(futureMonth.fields.date_of_birth, '1926-11-20');

    // Future day in same month & YY (260616 on 2026-06-15) -> 1926-06-16
    const futureDay = parseMrz(buildTd3({ dob: '260616', expiry: '310615' }), { now: midYear });
    assert.equal(futureDay.ok, true);
    assert.equal(futureDay.fields.date_of_birth, '1926-06-16');

    // Exact same day (260615 on 2026-06-15) -> 2026-06-15
    const sameDay = parseMrz(buildTd3({ dob: '260615', expiry: '310615' }), { now: midYear });
    assert.equal(sameDay.ok, true);
    assert.equal(sameDay.fields.date_of_birth, '2026-06-15');

    // Earlier day in same YY (260614 on 2026-06-15) -> 2026-06-14
    const pastDay = parseMrz(buildTd3({ dob: '260614', expiry: '310615' }), { now: midYear });
    assert.equal(pastDay.ok, true);
    assert.equal(pastDay.fields.date_of_birth, '2026-06-14');
});

test('parseMrz maps reverse numeric-to-alpha OCR confusables (0->O, 1->I, 2->Z, 5->S, 8->B) in name sections', () => {
    const td3CorruptName = buildTd3({
        surname: 'R0DRIGUE2',
        given: 'CARL05',
    });
    const td3Res = parseMrz(td3CorruptName, { now: REF_NOW });
    assert.equal(td3Res.ok, true);
    assert.equal(td3Res.fields.last_name, 'Rodriguez');
    assert.equal(td3Res.fields.first_name, 'Carlos');

    const td1CorruptName = buildTd1({
        surname: '8R0WN',
        given: '15AAC<LUI5',
    });
    const td1Res = parseMrz(td1CorruptName, { now: REF_NOW });
    assert.equal(td1Res.ok, true);
    assert.equal(td1Res.fields.last_name, 'Brown');
    assert.equal(td1Res.fields.first_name, 'Isaac');
    assert.equal(td1Res.fields.middle_name, 'Luis');
});

test('parseMrz supports bidirectional digit-to-letter OCR confusable recovery in document numbers while rejecting ambiguity', () => {
    // True doc numbers containing letters that OCR misreads as digits (0->O, 1->I, 2->Z, 5->S, 8->B).
    // Each vector is constructed with non-confusable digits elsewhere so the 1-sub repair is strictly unique.
    const cases = [
        ['O94346793', '094346793'], // 0 -> O
        ['I94346793', '194346793'], // 1 -> I
        ['Z94346793', '294346793'], // 2 -> Z
        ['S94346793', '594346793'], // 5 -> S
        ['B94346793', '894346793'], // 8 -> B
    ];
    for (const [trueDoc, ocrDoc] of cases) {
        const clean = buildTd3({ docNum: trueDoc });
        const [l1, l2] = clean.split('\n');
        const corrupted = `${l1}\n${ocrDoc}${l2.slice(9)}`;
        const res = parseMrz(corrupted, { now: REF_NOW });
        assert.equal(res.ok, true, `expected unique bidirectional recovery ${ocrDoc} -> ${trueDoc}`);
        assert.equal(res.fields.id_number, trueDoc);
    }

    // Ambiguous bidirectional candidate: I52345678 read as 152345678 has TWO valid 1-sub repairs
    // (1->I at pos 0 [w=7, delta=119≡9] AND 5->S at pos 1 [w=3, delta=69≡9]) -> MUST reject!
    const ambigClean = buildTd3({ docNum: 'I52345678' });
    const [ambigL1, ambigL2] = ambigClean.split('\n');
    const ambigCorrupted = `${ambigL1}\n152345678${ambigL2.slice(9)}`;
    assert.equal(parseMrz(ambigCorrupted, { now: REF_NOW }).ok, false);
});

test('parseMrz parses TD1 extended (>9 char) document numbers with ICAO optional data after < separator', () => {
    // Extended 13-char doc number 'D23145890ABCD', check digit appended, followed by '<OPT99<<<<'
    const extDoc = 'D23145890ABCD';
    const extCheck = String(computeMrzCheckDigit(extDoc));
    const opt1 = `${extDoc.slice(9)}${extCheck}<OPT99<<<<`; // 4 + 1 + 10 = 15 chars
    assert.equal(opt1.length, 15);
    const l1 = `I<UTO${extDoc.slice(0, 9)}<${opt1}`;
    assert.equal(l1.length, 30);

    const dob = '920704';
    const dobCheck = String(computeMrzCheckDigit(dob));
    const exp = '320704';
    const expCheck = String(computeMrzCheckDigit(exp));
    const opt2 = '<<<<<<<<<<<';
    const compositeInput = `${l1.slice(5, 30)}${dob}${dobCheck}${exp}${expCheck}${opt2}`;
    const compositeCheck = String(computeMrzCheckDigit(compositeInput));
    const l2 = `${dob}${dobCheck}F${exp}${expCheck}USA${opt2}${compositeCheck}`;
    const l3 = 'RIVERA<<SOFIA<ELENA<<<<<<<<<<<';

    const res = parseMrz(`${l1}\n${l2}\n${l3}`, { now: REF_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.fields.id_number, extDoc);
    assert.equal(res.fields.last_name, 'Rivera');
    assert.equal(res.fields.first_name, 'Sofia');
    assert.equal(res.meta.format, 'TD1');
    assert.equal(res.meta.checkDigitsValid, true);
});

test('parseMrz splits bare \\r swipe lines and normalizes 1-2 trailing < fillers ONLY on valid non-check-digit lines', () => {
    // Bare \r line endings on both TD3 and TD1
    const td3Cr = `${ICAO_TD3_L1}\r${ICAO_TD3_L2}`;
    const td3CrRes = parseMrz(td3Cr, { now: REF_NOW });
    assert.equal(td3CrRes.ok, true);
    assert.equal(td3CrRes.fields.id_number, 'L898902C3');

    const td1Cr = `${ICAO_TD1_L1}\r${ICAO_TD1_L2}\r${ICAO_TD1_L3}`;
    const td1CrRes = parseMrz(td1Cr, { now: REF_NOW });
    assert.equal(td1CrRes.ok, true);
    assert.equal(td1CrRes.fields.id_number, 'D23145890');

    // TD3 Line 1 trailing '<' drift of -2, -1, +1, +2 (lengths 42, 43, 45, 46)
    for (const l1Variant of [
        ICAO_TD3_L1.slice(0, 42),
        ICAO_TD3_L1.slice(0, 43),
        `${ICAO_TD3_L1}<`,
        `${ICAO_TD3_L1}<<`,
    ]) {
        const res = parseMrz(`${l1Variant}\n${ICAO_TD3_L2}`, { now: REF_NOW });
        assert.equal(res.ok, true, `expected TD3 L1 len ${l1Variant.length} to parse`);
        assert.equal(res.fields.last_name, 'Eriksson');
        assert.equal(res.fields.id_number, 'L898902C3');
    }

    // TD1 Line 3 trailing '<' drift of -2, -1, +1, +2 (lengths 28, 29, 31, 32)
    for (const l3Variant of [
        ICAO_TD1_L3.slice(0, 28),
        ICAO_TD1_L3.slice(0, 29),
        `${ICAO_TD1_L3}<`,
        `${ICAO_TD1_L3}<<`,
    ]) {
        const res = parseMrz(`${ICAO_TD1_L1}\n${ICAO_TD1_L2}\n${l3Variant}`, { now: REF_NOW });
        assert.equal(res.ok, true, `expected TD1 L3 len ${l3Variant.length} to parse`);
        assert.equal(res.fields.last_name, 'Eriksson');
        assert.equal(res.fields.id_number, 'D23145890');
    }

    // Strictly reject: >2 char drift, non-'<' trailing excess, check-digit line length drift, or invalid check digit
    assert.equal(parseMrz(`${ICAO_TD3_L1.slice(0, 41)}\n${ICAO_TD3_L2}`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD3_L1}<<<\n${ICAO_TD3_L2}`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD3_L1}A\n${ICAO_TD3_L2}`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD3_L1}\n${ICAO_TD3_L2}<`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD3_L1.slice(0, 43)}\n${ICAO_TD3_L2.slice(0, 43)}5`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD1_L1}\n${ICAO_TD1_L2}\n${ICAO_TD1_L3.slice(0, 27)}`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD1_L1}\n${ICAO_TD1_L2}\n${ICAO_TD1_L3}X`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD1_L1.slice(0, 29)}\n${ICAO_TD1_L2}\n${ICAO_TD1_L3}`, { now: REF_NOW }).ok, false);
});

// ---------------------------------------------------------------------------
// ICAO DOC 9303 PART 6 TD2 (2 LINES x 36 CHARS) TRAVEL / NATIONAL ID CARDS
// ---------------------------------------------------------------------------

// Official ICAO Doc 9303 Part 6 TD2 Specimen
const ICAO_TD2_L1 = 'I<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<';
const ICAO_TD2_L2 = 'D231458907UTO7408122F1204159<<<<<<<6';

function buildTd2({
    docCode = 'ID',
    issuing = 'FRA',
    surname = 'MOREAU',
    given = 'CLAIRE<SOPHIE',
    docNum = 'A94346793',
    nationality = 'FRA',
    dob = '910514',
    sex = 'F',
    expiry = '310514',
    optData = '<<<<<<<',
} = {}) {
    const l1 = `${docCode}${issuing}${surname}<<${given}`.padEnd(36, '<').slice(0, 36);
    const docField = docNum.padEnd(9, '<').slice(0, 9);
    const docCheck = String(computeMrzCheckDigit(docField));
    const dobCheck = String(computeMrzCheckDigit(dob));
    const expCheck = String(computeMrzCheckDigit(expiry));
    const optField = optData.padEnd(7, '<').slice(0, 7);
    const compositeInput = `${docField}${docCheck}${dob}${dobCheck}${expiry}${expCheck}${optField}`;
    const compositeCheck = String(computeMrzCheckDigit(compositeInput));
    const l2 = `${docField}${docCheck}${nationality}${dob}${dobCheck}${sex}${expiry}${expCheck}${optField}${compositeCheck}`;
    assert.equal(l1.length, 36);
    assert.equal(l2.length, 36);
    return `${l1}\n${l2}`;
}

test('parseMrz decodes ICAO 9303 TD2 (2x36) official specimen, 72-char swipe, trailing filler drift, OCR confusables, and extended doc numbers', () => {
    // 1. Official ICAO Doc 9303 Part 6 specimen
    const spec = parseMrz(`${ICAO_TD2_L1}\n${ICAO_TD2_L2}`, { now: REF_NOW });
    assert.equal(spec.ok, true);
    assert.equal(spec.fields.id_type, 'id_card');
    assert.equal(spec.fields.id_number, 'D23145890');
    assert.equal(spec.fields.id_state, 'UTO');
    assert.equal(spec.fields.last_name, 'Eriksson');
    assert.equal(spec.fields.first_name, 'Anna');
    assert.equal(spec.fields.middle_name, 'Maria');
    assert.equal(spec.fields.date_of_birth, '1974-08-12');
    assert.equal(spec.fields.id_expiry, '2012-04-15');
    assert.equal(spec.meta.source, 'mrz');
    assert.equal(spec.meta.format, 'TD2');
    assert.equal(spec.meta.checkDigitsValid, true);
    assert.equal(spec.meta.nationality, 'UTO');
    assert.equal(spec.meta.sex, 'F');
    assert.equal(spec.confidence, 100);

    // 2. Single-line 72-char concatenated swipe & bare \r
    const swipe72 = parseMrz(`${ICAO_TD2_L1}${ICAO_TD2_L2}`, { now: REF_NOW });
    assert.equal(swipe72.ok, true);
    assert.equal(swipe72.meta.format, 'TD2');
    assert.equal(swipe72.fields.id_number, 'D23145890');
    assert.equal(parseMrz(`${ICAO_TD2_L1}\r${ICAO_TD2_L2}`, { now: REF_NOW }).ok, true);

    // 3. Embedded in national ID VIZ OCR via parseLicenceFace & looksLikeLicenceFace
    const fraCard = `CARTE NATIONALE D'IDENTITE\n${buildTd2({})}`;
    assert.equal(looksLikeMrz(fraCard), true);
    assert.equal(looksLikeLicenceFace(fraCard), true);
    const fraParsed = parseLicenceFace(fraCard);
    assert.equal(fraParsed.ok, true);
    assert.equal(fraParsed.fields.id_type, 'id_card');
    assert.equal(fraParsed.fields.id_state, 'FRA');
    assert.equal(fraParsed.fields.id_number, 'A94346793');
    assert.equal(fraParsed.fields.last_name, 'Moreau');
    assert.equal(fraParsed.fields.first_name, 'Claire');
    assert.equal(fraParsed.fields.middle_name, 'Sophie');
    assert.equal(fraParsed.fields.date_of_birth, '1991-05-14');
    assert.equal(fraParsed.fields.id_expiry, '2031-05-14');
    assert.equal(fraParsed.meta.format, 'TD2');

    // 4. Trailing '<' filler drift on TD2 Line 1 (len 34..38)
    for (const l1Variant of [ICAO_TD2_L1.slice(0, 34), ICAO_TD2_L1.slice(0, 35), `${ICAO_TD2_L1}<`, `${ICAO_TD2_L1}<<`]) {
        const res = parseMrz(`${l1Variant}\n${ICAO_TD2_L2}`, { now: REF_NOW });
        assert.equal(res.ok, true, `expected TD2 L1 len ${l1Variant.length} to parse`);
        assert.equal(res.meta.format, 'TD2');
    }

    // 5. OCR confusable recovery on TD2 numeric fields
    const [fl1, fl2] = buildTd2({ docNum: '560123458', dob: '850815', expiry: '310215' }).split('\n');
    const corruptFl2 = `56O123458${fl2[9]}${fl2.slice(10, 13)}BSOBIS${fl2[19]}${fl2[20]}3LOZLS${fl2.slice(27)}`;
    const rec = parseMrz(`${fl1}\n${corruptFl2}`, { now: REF_NOW });
    assert.equal(rec.ok, true);
    assert.equal(rec.fields.id_number, '560123458');
    assert.equal(rec.fields.date_of_birth, '1985-08-15');
    assert.equal(rec.fields.id_expiry, '2031-02-15');

    // 6. Extended >9 char TD2 document number (docCheck === '<' + overflow in optional data 28..34)
    const extDoc = 'D23145890ABC';
    const extCheck = String(computeMrzCheckDigit(extDoc));
    const optExt = `${extDoc.slice(9)}${extCheck}<<<`; // 3 + 1 + 3 = 7 chars
    const dob = '910514';
    const dobCheck = String(computeMrzCheckDigit(dob));
    const exp = '310514';
    const expCheck = String(computeMrzCheckDigit(exp));
    const compIn = `${extDoc.slice(0, 9)}<${dob}${dobCheck}${exp}${expCheck}${optExt}`;
    const compCheck = String(computeMrzCheckDigit(compIn));
    const extL2 = `${extDoc.slice(0, 9)}<FRA${dob}${dobCheck}F${exp}${expCheck}${optExt}${compCheck}`;
    const extRes = parseMrz(`${fl1}\n${extL2}`, { now: REF_NOW });
    assert.equal(extRes.ok, true);
    assert.equal(extRes.fields.id_number, extDoc);
    assert.equal(extRes.meta.format, 'TD2');

    // 7. Rejects bad check digits, impossible dates, and invalid line lengths
    assert.equal(parseMrz(`${ICAO_TD2_L1}\n${ICAO_TD2_L2.slice(0, 9)}8${ICAO_TD2_L2.slice(10)}`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD2_L1}\n${ICAO_TD2_L2.slice(0, 19)}9${ICAO_TD2_L2.slice(20)}`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD2_L1}\n${ICAO_TD2_L2.slice(0, 27)}4${ICAO_TD2_L2.slice(28)}`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD2_L1}\n${ICAO_TD2_L2.slice(0, 35)}9`, { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(buildTd2({ dob: '900231' }), { now: REF_NOW }).ok, false);
    assert.equal(parseMrz(`${ICAO_TD2_L1.slice(0, 33)}\n${ICAO_TD2_L2}`, { now: REF_NOW }).ok, false);
});
