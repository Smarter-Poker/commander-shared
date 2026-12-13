/**
 * AAMVA DL/ID PARSER
 *
 * The parser behind both ID capture paths in the member form: a licence
 * photographed with a tablet and decoded in the browser, and a keyboard-wedge
 * ID scanner that types the same payload into a focused field. If this is
 * wrong, staff silently register a member under a mangled name or the wrong
 * date of birth, which in a card room is the one field that matters.
 *
 * Payloads below are shaped like the real thing, including the ways real
 * scanners mangle them: a missing header, CRLF instead of LF, a wedge prefix,
 * and the two mutually incompatible date orders in the standard.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    parseAamva,
    parseElements,
    parseHeader,
    parseAamvaDate,
    looksLikeAamva,
    looksLikeDodCac,
    parseDodCac,
    ageOn,
    isExpired,
} from '../src/lib/idscan/aamva.mjs';

const LF = '\n';
const CR = '\r';
const RS = '\x1e';

/** Build a compliant payload the way an issuer would. */
function build({ iin = '636014', version = '08', jurisdiction = '00', subfile = 'DL', elements }) {
    const body = subfile + elements.join(LF) + CR;
    const designator = `${subfile}0041${String(body.length).padStart(4, '0')}`;
    return `@${LF}${RS}${CR}ANSI ${iin}${version}${jurisdiction}01${designator}${body}`;
}

const CALIFORNIA = build({
    elements: [
        'DAQI1234562',
        'DCSPUBLIC',
        'DDEN',
        'DACJOHN',
        'DDFN',
        'DADQUINCY',
        'DDGN',
        'DBD01012020',
        'DBB03151985',
        'DBA03152030',
        'DBC1',
        'DAU070 IN',
        'DAYBRO',
        'DAG1234 MAIN ST',
        'DAIANYTOWN',
        'DAJCA',
        'DAK902100000  ',
        'DCFABCD1234',
        'DCGUSA',
    ],
});

// ---------------------------------------------------------------------------
// HEADER AND ELEMENTS
// ---------------------------------------------------------------------------

test('reads the fixed-width header', () => {
    const h = parseHeader(CALIFORNIA);
    assert.ok(h, 'header must parse');
    assert.equal(h.iin, '636014');
    assert.equal(h.version, 8);
});

test('an absent header is not an error', () => {
    assert.equal(parseHeader('DAQI1234562\nDCSPUBLIC'), null);
});

test('elements are only read at the start of a line, so values cannot fake a code', () => {
    // "DAG" appears inside the street value; it must not become an element.
    const payload = build({
        elements: ['DAQX999', 'DCSSMITH', 'DACANNE', 'DAG12 DAGGER LANE', 'DAIDAYTON', 'DAJOH'],
    });
    const el = parseElements(payload);
    assert.equal(el.DAG, '12 DAGGER LANE');
    assert.equal(el.DAI, 'DAYTON');
    assert.equal(el.DAJ, 'OH');
});

test('the subfile designator sharing a line with the first element is stripped', () => {
    const el = parseElements(CALIFORNIA);
    assert.equal(el.DAQ, 'I1234562', 'the leading DL designator must not end up in the licence number');
    assert.equal(el.DCS, 'PUBLIC');
});

// ---------------------------------------------------------------------------
// DATES: the standard contains two incompatible orders
// ---------------------------------------------------------------------------

test('US dates read as MMDDCCYY', () => {
    assert.equal(parseAamvaDate('03151985', 'USA'), '1985-03-15');
    assert.equal(parseAamvaDate('12312001', 'USA'), '2001-12-31');
});

test('Canadian dates read as CCYYMMDD', () => {
    assert.equal(parseAamvaDate('19850315', 'CAN'), '1985-03-15');
});

test('an unambiguous date is read correctly with no country hint', () => {
    // 19850315 cannot be MMDDCCYY: month 19 does not exist.
    assert.equal(parseAamvaDate('19850315', null), '1985-03-15');
    // 03151985 cannot be CCYYMMDD: year 0315 is not plausible.
    assert.equal(parseAamvaDate('03151985', null), '1985-03-15');
});

test('junk dates return null rather than a wrong date', () => {
    assert.equal(parseAamvaDate('', 'USA'), null);
    assert.equal(parseAamvaDate('9999', 'USA'), null);
    assert.equal(parseAamvaDate('00000000', 'USA'), null);
    assert.equal(parseAamvaDate('99999999', 'USA'), null);
});

// ---------------------------------------------------------------------------
// FULL PARSE
// ---------------------------------------------------------------------------

test('a modern licence fills every field the form needs', () => {
    const r = parseAamva(CALIFORNIA);
    assert.equal(r.ok, true);
    assert.deepEqual(r.fields, {
        first_name: 'John',
        last_name: 'Public',
        middle_name: 'Quincy',
        date_of_birth: '1985-03-15',
        id_number: 'I1234562',
        id_state: 'CA',
        id_expiry: '2030-03-15',
        id_type: 'drivers_license',
        address_street: '1234 Main St',
        address_city: 'Anytown',
        address_state: 'CA',
        address_zip: '90210',
    });
    assert.equal(r.meta.sex, 'M');
    assert.equal(r.meta.country, 'USA');
    assert.equal(r.meta.aamvaVersion, 8);
});

test('names come back as names, not as the upper case on the card', () => {
    const r = parseAamva(build({
        elements: ['DAQ1', "DCSO'BRIEN-SMITH", 'DACMARY JO', 'DAJNY', 'DBB01011990'],
    }));
    assert.equal(r.fields.last_name, "O'Brien-Smith");
    assert.equal(r.fields.first_name, 'Mary Jo');
});

test('an ID card is not reported as a driver licence and preserves its first element', () => {
    const r = parseAamva(build({
        subfile: 'ID',
        elements: ['DAQZ55', 'DCSRIVERA', 'DACLUIS', 'DAJTX', 'DBB07041992'],
    }));
    assert.equal(r.ok, true);
    assert.equal(r.fields.id_type, 'state_id');
    assert.equal(r.fields.id_number, 'Z55', 'ID subfile prefix must not eat the leading DAQ element');
    assert.equal(r.fields.last_name, 'Rivera');

    // Also verify when DCS is the very first element after ID subfile prefix (IDDCS...)
    const dcsFirst = parseAamva(
        `@${LF}${RS}${CR}ANSI 636014080002ID00410200ZC02410008IDDCSRIVERA${LF}DACLUIS${LF}DAQZ9988${LF}DAJTX${LF}DBB07041992${CR}`,
    );
    assert.equal(dcsFirst.ok, true);
    assert.equal(dcsFirst.fields.id_type, 'state_id');
    assert.equal(dcsFirst.fields.last_name, 'Rivera', 'ID subfile prefix must not eat leading DCS element');
    assert.equal(dcsFirst.fields.first_name, 'Luis');
    assert.equal(dcsFirst.fields.id_number, 'Z9988');
});

test('legacy AAMVA header marker parses header, detection, and elements', () => {
    const legacy = `@${LF}${RS}${CR}AAMVA6360000102DL00390188ZV02270031DLDAAPUBLIC,JOHN,QUINCY${LF}DAQ99887766${LF}DBB03151985${LF}DAJFL${CR}`;
    assert.equal(looksLikeAamva(legacy), true);
    const h = parseHeader(legacy);
    assert.ok(h, 'AAMVA header must parse');
    assert.equal(h.iin, '636000');
    assert.equal(h.version, 1);
    const r = parseAamva(legacy);
    assert.equal(r.ok, true);
    assert.equal(r.fields.last_name, 'Public');
    assert.equal(r.fields.first_name, 'John');
    assert.equal(r.fields.middle_name, 'Quincy');
    assert.equal(r.fields.id_number, '99887766');
    assert.equal(r.fields.date_of_birth, '1985-03-15');
    assert.equal(r.fields.id_state, 'FL');
});

test('HRI-escaped control tokens (<RS>, <LF>, <CR>, <GS>, <FS>) normalize back to separators', () => {
    const hri = '@<LF><RS><CR>ANSI 636014080001DL00310180DLDAQI1234562<LF>DCSPUBLIC<LF>DACJOHN<LF>DBB03151985<LF>DAJCA<GS>DAK90210<FS>DAG1234 MAIN ST<CR>';
    assert.equal(looksLikeAamva(hri), true);
    const r = parseAamva(hri);
    assert.equal(r.ok, true);
    assert.equal(r.fields.id_number, 'I1234562');
    assert.equal(r.fields.last_name, 'Public');
    assert.equal(r.fields.first_name, 'John');
    assert.equal(r.fields.date_of_birth, '1985-03-15');
    assert.equal(r.fields.id_state, 'CA');
    assert.equal(r.fields.address_zip, '90210');
    assert.equal(r.fields.address_street, '1234 Main St');
});

test('a legacy payload with one combined name field still parses', () => {
    const r = parseAamva(`@${LF}${RS}${CR}ANSI 6360000100DL${LF}DAAPUBLIC,JOHN,QUINCY${LF}DAQ99887766${LF}DBB03151985${LF}DAJFL${CR}`);
    assert.equal(r.ok, true);
    assert.equal(r.fields.last_name, 'Public');
    assert.equal(r.fields.first_name, 'John');
    assert.equal(r.fields.middle_name, 'Quincy');
});

test('given names arriving in one field are split into first and middle', () => {
    const r = parseAamva(build({
        elements: ['DAQ42', 'DCSCHEN', 'DCTWEI MING', 'DAJWA', 'DBB08081988'],
    }));
    assert.equal(r.fields.first_name, 'Wei');
    assert.equal(r.fields.middle_name, 'Ming');
});

test('nine digit ZIPs are formatted and filler zeros dropped', () => {
    const zip = (v) => parseAamva(build({ elements: ['DAQ1', 'DCSA', 'DACB', 'DAJKY', `DAK${v}`] })).fields.address_zip;
    assert.equal(zip('402020000  '), '40202');
    assert.equal(zip('402021234'), '40202-1234');
    assert.equal(zip('40202'), '40202');
});

test('truncated names are reported so staff know to check the card', () => {
    const r = parseAamva(build({
        elements: ['DAQ1', 'DCSVANDERBILT-HUTCHINSO', 'DDET', 'DACCHRISTOPHER', 'DDFN', 'DAJNY', 'DBB01011990'],
    }));
    assert.deepEqual(r.meta.truncatedNames, ['last']);
});

// ---------------------------------------------------------------------------
// HOW REAL SCANNERS MANGLE IT
// ---------------------------------------------------------------------------

test('a payload with CRLF separators parses the same', () => {
    const crlf = CALIFORNIA.split(LF).join('\r\n');
    const r = parseAamva(crlf);
    assert.equal(r.fields.last_name, 'Public');
    assert.equal(r.fields.date_of_birth, '1985-03-15');
});

test('a wedge prefix before the compliance indicator is discarded', () => {
    const r = parseAamva(`  ${CALIFORNIA}`);
    assert.equal(r.ok, true);
    assert.equal(r.fields.id_number, 'I1234562');
});

test('a payload whose header the scanner ate still parses', () => {
    const headerless = ['DAQI1234562', 'DCSPUBLIC', 'DACJOHN', 'DBB03151985', 'DAJCA', 'DAG1234 MAIN ST', 'DAIANYTOWN'].join(LF);
    const r = parseAamva(headerless);
    assert.equal(r.ok, true);
    assert.equal(r.fields.first_name, 'John');
    assert.equal(r.fields.date_of_birth, '1985-03-15');
    assert.equal(r.meta.aamvaVersion, null, 'no header means no version, and that is fine');
});

test('the first occurrence of a code wins, so jurisdiction subfiles cannot overwrite the licence', () => {
    const payload = CALIFORNIA + `ZCZCAOVERWRITTEN${LF}DAQTAMPERED${CR}`;
    assert.equal(parseAamva(payload).fields.id_number, 'I1234562');
});

// ---------------------------------------------------------------------------
// REFUSING WHAT IS NOT AN ID
// ---------------------------------------------------------------------------

test('non-AAMVA input is refused rather than half-parsed', () => {
    for (const junk of ['', null, undefined, 'hello', 'CMD-1996-abc12345', '{"json":true}']) {
        const r = parseAamva(junk);
        assert.equal(r.ok, false, `${JSON.stringify(junk)} must not parse`);
        assert.deepEqual(r.fields, {});
    }
});

test('looksLikeAamva separates a licence from a member QR code', () => {
    assert.equal(looksLikeAamva(CALIFORNIA), true);
    assert.equal(looksLikeAamva('CMD-1996-abc12345'), false);
    assert.equal(looksLikeAamva('https://smarter.poker/hub'), false);
    assert.equal(looksLikeAamva(''), false);
    // Header eaten, but enough element codes to be sure.
    assert.equal(looksLikeAamva(['DAQX1', 'DCSSMITH', 'DBB01011990'].join(LF)), true);
});

test('empty fields are dropped so applying a scan never blanks typed input', () => {
    const r = parseAamva(build({ elements: ['DAQ1', 'DCSSMITH', 'DACJANE', 'DAJKY'] }));
    assert.ok(!('address_city' in r.fields), 'a missing city must be absent, not an empty string');
    assert.ok(!('date_of_birth' in r.fields), 'a missing DOB must be absent, not null');
    assert.equal(r.fields.last_name, 'Smith');
});

// ---------------------------------------------------------------------------
// WHAT THE DOOR ACTUALLY NEEDS
// ---------------------------------------------------------------------------

test('age is computed on the day, including the birthday edge', () => {
    assert.equal(ageOn('1985-03-15', new Date('2026-03-14T12:00:00')), 40);
    assert.equal(ageOn('1985-03-15', new Date('2026-03-15T00:01:00')), 41);
    assert.equal(ageOn(null), null);
});

test('an expired document is detected', () => {
    assert.equal(isExpired('2020-01-01', new Date('2026-09-08T12:00:00')), true);
    assert.equal(isExpired('2030-01-01', new Date('2026-09-08T12:00:00')), false);
    assert.equal(isExpired(null), false, 'no expiry on the card is not an expired card');
});

// ---------------------------------------------------------------------------
// SERIAL FRAMING & AAMVA MAGNETIC STRIPE (E-SEEK M280 / USB-COM READERS)
// ---------------------------------------------------------------------------

test('serial STX/ETX control framing and long status prefixes before ANSI still parse', () => {
    const framed = `\x02M280V2_OK_FRAME_PREFIX_001:${CALIFORNIA}\x03\x04`;
    assert.equal(looksLikeAamva(framed), true);
    const r = parseAamva(framed);
    assert.equal(r.ok, true);
    assert.equal(r.fields.first_name, 'John');
    assert.equal(r.fields.last_name, 'Public');
    assert.equal(r.fields.id_number, 'I1234562');
    assert.equal(r.fields.date_of_birth, '1985-03-15');
});

test('AAMVA magnetic stripe Tracks 1, 2 and 3 parse into member fields', () => {
    const swipe = '%CAANYTOWN^PUBLIC$JOHN$QUINCY^1234 MAIN ST?;63601412345678=300319850315?%01902100000  ?';
    assert.equal(looksLikeAamva(swipe), true);
    const r = parseAamva(swipe);
    assert.equal(r.ok, true);
    assert.equal(r.meta.format, 'magstripe');
    assert.equal(r.meta.iin, '636014');
    assert.equal(r.fields.first_name, 'John');
    assert.equal(r.fields.last_name, 'Public');
    assert.equal(r.fields.middle_name, 'Quincy');
    assert.equal(r.fields.date_of_birth, '1985-03-15');
    assert.equal(r.fields.id_number, '12345678');
    assert.equal(r.fields.id_state, 'CA');
    assert.equal(r.fields.id_expiry, '2030-03-31');
    assert.equal(r.fields.address_street, '1234 Main St');
    assert.equal(r.fields.address_city, 'Anytown');
    assert.equal(r.fields.address_zip, '90210');
});

test('AAMVA magnetic stripe birthday expiry (MM=77) and non-expiring (MM=99) are handled cleanly', () => {
    const bdayExp = '%TXAUSTIN^DOE$JANE^500 CONGRESS AVE?;63601598765432=317719900615?';
    const r1 = parseAamva(bdayExp);
    assert.equal(r1.ok, true);
    assert.equal(r1.fields.id_expiry, '2031-06-15');

    const nonExp = '%TXAUSTIN^DOE$JANE^500 CONGRESS AVE?;63601598765432=319919900615?';
    const r2 = parseAamva(nonExp);
    assert.equal(r2.ok, true);
    assert.ok(!('id_expiry' in r2.fields), 'non-expiring card must omit expiry date');
});

test('payment / credit card magnetic stripes are strictly rejected as IDs', () => {
    const visa = '%B4111111111111111^DOE/JOHN^28051010000000000000?;4111111111111111=2805101123456789?';
    assert.equal(looksLikeAamva(visa), false);
    assert.equal(parseAamva(visa).ok, false);
});

// ---------------------------------------------------------------------------
// DOD MILITARY CAC PDF417 BARCODE (VERSION 1 = 88 CHARS, VERSION N = 89 CHARS)
// ---------------------------------------------------------------------------

function buildDodCac({
    version = 'N',
    pdi = '000000',
    pdiType = 'S',
    edipi = '1234567890',
    firstName = 'DANIEL',
    lastName = 'SMITH',
    dobIso = '1985-08-15',
    category = 'A',
    branch = 'N',
    entitlement = '00',
    rank = 'LT',
    payPlan = 'MO',
    payGrade = '03',
    issueIso = '2024-01-15',
    expiryIso = '2028-01-15',
    cardInstance = 'A',
    middleInitial = 'J',
    radix = 32,
} = {}) {
    const epochMs = Date.UTC(1000, 0, 1);
    const encodeDate = (iso) => {
        if (!iso) return '0000';
        const [y, m, d] = iso.split('-').map(Number);
        const days = Math.round((Date.UTC(y, m - 1, d) - epochMs) / 86400000);
        return days.toString(radix).toUpperCase().padStart(4, '0');
    };
    const edipiEnc = Number(edipi).toString(radix).toUpperCase().padStart(7, '0');
    const base88 = (
        version
        + pdi.padEnd(6, '0').slice(0, 6)
        + pdiType.slice(0, 1)
        + edipiEnc
        + firstName.padEnd(20, ' ').slice(0, 20)
        + lastName.padEnd(26, ' ').slice(0, 26)
        + encodeDate(dobIso)
        + category.padEnd(1, ' ').slice(0, 1)
        + branch.padEnd(1, ' ').slice(0, 1)
        + entitlement.padEnd(2, ' ').slice(0, 2)
        + rank.padEnd(6, ' ').slice(0, 6)
        + payPlan.padEnd(2, ' ').slice(0, 2)
        + payGrade.padEnd(2, ' ').slice(0, 2)
        + encodeDate(issueIso)
        + encodeDate(expiryIso)
        + cardInstance.padEnd(1, ' ').slice(0, 1)
    );
    assert.equal(base88.length, 88);
    return version === 'N' ? `${base88}${(middleInitial || ' ').slice(0, 1)}` : base88;
}

test('parseDodCac and parseAamva decode DoD CAC Version 1 (88-char) and Version N (89-char) Base32 & Base36 payloads', () => {
    // 1. Version N (89 chars, Base32, with middle initial and leading-zero EDIPI)
    const cacN = buildDodCac({
        version: 'N',
        edipi: '0123456789',
        firstName: 'MARIA ELENA',
        lastName: "O'CONNOR",
        middleInitial: 'R',
        dobIso: '1988-11-22',
        issueIso: '2024-06-01',
        expiryIso: '2029-06-01',
        branch: 'F',
        rank: 'MAJ',
        payPlan: 'MO',
        payGrade: '04',
        radix: 32,
    });
    assert.equal(cacN.length, 89);
    assert.equal(looksLikeDodCac(cacN), true);
    assert.equal(looksLikeAamva(cacN), true);

    const parsedN = parseAamva(cacN);
    assert.equal(parsedN.ok, true);
    assert.deepEqual(parsedN.fields, {
        id_type: 'military_id',
        id_number: '0123456789',
        first_name: 'Maria Elena',
        last_name: "O'Connor",
        middle_name: 'R',
        date_of_birth: '1988-11-22',
        id_expiry: '2029-06-01',
        id_state: 'US',
    });
    assert.equal(parsedN.meta.source, 'dod_cac');
    assert.equal(parsedN.meta.format, 'CAC');
    assert.equal(parsedN.meta.version, 'N');
    assert.equal(parsedN.meta.issueDate, '2024-06-01');
    assert.equal(parsedN.meta.branchCode, 'F');
    assert.equal(parsedN.meta.rank, 'MAJ');

    // 2. Version 1 (88 chars, Base32, no middle initial, with serial framing + CRLF)
    const cac1 = `\x02${buildDodCac({ version: '1', edipi: '1498765432', firstName: 'JOHN', lastName: 'DOE', dobIso: '1979-03-04', expiryIso: '2030-03-04' })}\r\n\x03`;
    assert.equal(looksLikeDodCac(cac1), true);
    const parsed1 = parseDodCac(cac1);
    assert.equal(parsed1.ok, true);
    assert.equal(parsed1.fields.id_type, 'military_id');
    assert.equal(parsed1.fields.id_number, '1498765432');
    assert.equal(parsed1.fields.first_name, 'John');
    assert.equal(parsed1.fields.last_name, 'Doe');
    assert.equal('middle_name' in parsed1.fields, false);
    assert.equal(parsed1.fields.date_of_birth, '1979-03-04');
    assert.equal(parsed1.fields.id_expiry, '2030-03-04');
    assert.equal(parsed1.fields.id_state, 'US');
    assert.equal(parsed1.meta.version, '1');

    // 3. Base36 encoding variant (e.g. contains W/X/Y/Z characters)
    const cac36 = buildDodCac({
        version: 'N',
        edipi: '9876543210',
        firstName: 'ALEX',
        lastName: 'RIVERA',
        middleInitial: ' ',
        dobIso: '1985-08-15',
        issueIso: '2025-01-10',
        expiryIso: '2029-08-15',
        radix: 36,
    });
    const parsed36 = parseDodCac(cac36);
    assert.equal(parsed36.ok, true);
    assert.equal(parsed36.fields.id_number, '9876543210');
    assert.equal(parsed36.fields.date_of_birth, '1985-08-15');
    assert.equal(parsed36.fields.id_expiry, '2029-08-15');
    assert.equal('middle_name' in parsed36.fields, false, 'blank middle initial must be omitted');
    assert.equal(parsed36.meta.encoding, 'base36');

    // 4. Rejects non-CAC 88-char inputs (such as TD3 passport swipe, junk, bad dates, bad version)
    const td3Swipe88 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<L898902C36UTO7408122F1204159ZE184226B<<<<<10';
    assert.equal(td3Swipe88.length, 88);
    assert.equal(looksLikeDodCac(td3Swipe88), false);
    assert.equal(parseDodCac(td3Swipe88).ok, false);
    assert.equal(looksLikeDodCac('1' + 'X'.repeat(87)), false);
    assert.equal(looksLikeDodCac('2' + cacN.slice(1)), false);
    assert.equal(looksLikeDodCac(cacN.slice(0, 61) + 'ZZZZ' + cacN.slice(65)), false);
});
