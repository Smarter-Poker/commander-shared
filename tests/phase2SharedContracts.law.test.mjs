import test from 'node:test';
import assert from 'node:assert/strict';

import { EXACT_MAX, calculateICM } from '../src/lib/commander/icm-utils.js';
import { redactSensitiveText, redactErrorForLog } from '../src/lib/commander/logRedaction.js';
import { reportApiError } from '../src/lib/apiErrorHandler.js';
import {
  parseBlindStructure,
  displayPlayLevelNumber,
  isWithinConfiguredRegistrationWindow,
} from '../src/lib/parseBlindStructure.js';
import {
  shouldPreserveTvDocument,
  installVersionSkewRecovery,
} from '../src/lib/commander/versionSkew.js';
import {
  validateVenueSettingsForJurisdiction,
  validateGameConfigForJurisdiction,
} from '../src/lib/commander/jurisdictionRules.js';
import {
  normalizeIdentityAliasKey,
  verifyAamvaIntegrity,
  evaluateAgeGate,
  matchCrossAliasExclusion,
} from '../src/lib/idscan/idCompliance.mjs';
import {
  SUPPORTED_KIOSK_LOCALES,
  getKioskStrings,
  formatLocalizedSeatCallSms,
} from '../src/lib/commander/kioskI18n.js';
import {
  signBragCardPayload,
  verifyBragCardToken,
  buildBragCardReferralUrl,
} from '../src/lib/commander/bragCardContract.js';

test('icm-utils exports EXACT_MAX = 18 and reconciles penny-exact equities', () => {
  assert.equal(EXACT_MAX, 18);
  const res = calculateICM([50000, 30000, 20000], [500, 300, 200]);
  assert.equal(res.length, 3);
  assert.equal(Math.round(res.reduce((s, r) => s + r.equity, 0) * 100), 100000);
});

test('logRedaction and apiErrorHandler scrub JWTs, secret keys, PINs, and TINs', (t) => {
  const raw = 'Failed auth Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlMTIzNDU2 pin=4829 ssn=123-45-6789 sk_live_1234567890abcdef';
  const clean = redactSensitiveText(raw);
  assert.ok(!clean.includes('eyJhbGci'));
  assert.ok(!clean.includes('4829'));
  assert.ok(!clean.includes('123-45-6789'));
  assert.ok(!clean.includes('sk_live_'));
  assert.equal(redactErrorForLog({ secret: 'x' }).message, 'Unknown error');

  const log = t.mock.method(console, 'error', () => {});
  reportApiError(new Error('bad pin_code=9182'), { method: 'POST', url: '/api/staff/verify-pin?token=abc' });
  assert.equal(log.mock.callCount(), 1);
  assert.ok(!JSON.stringify(log.mock.calls[0].arguments).includes('9182'));
});

test('parseBlindStructure skips interleaved breaks in displayPlayLevelNumber', () => {
  const structure = JSON.stringify([
    { small_blind: 100, big_blind: 200 },
    { small_blind: 200, big_blind: 400 },
    { is_break: true, duration: 15 },
    { small_blind: 300, big_blind: 600 },
  ]);
  assert.equal(parseBlindStructure(structure).length, 4);
  assert.equal(displayPlayLevelNumber(structure, 3), 3);
  assert.equal(
    isWithinConfiguredRegistrationWindow({
      blind_structure: structure,
      current_level: 3,
      late_registration_levels: 3,
    }),
    true,
  );
  assert.equal(
    isWithinConfiguredRegistrationWindow({
      blind_structure: structure,
      current_level: 3,
      late_registration_levels: 2,
    }),
    false,
  );
});

test('versionSkew exports shouldPreserveTvDocument and SSR-safe installVersionSkewRecovery', () => {
  assert.equal(shouldPreserveTvDocument({ fullscreenElement: {} }, { navigator: { userAgent: 'Mozilla/5.0' } }), true);
  assert.equal(shouldPreserveTvDocument({ fullscreenElement: null }, { navigator: { userAgent: 'Mozilla/5.0' } }), false);
  const cleanup = installVersionSkewRecovery({ currentVersion: 'abc1234' });
  assert.equal(typeof cleanup, 'function');
  cleanup();
});

test('jurisdictionRules enforces Texas zero-rake, California fixed-collection, and Charity buy-in caps', () => {
  const txBad = validateVenueSettingsForJurisdiction({
    jurisdiction_preset: 'texas_social_club',
    default_rake_percent: 10,
  });
  assert.equal(txBad.valid, false);

  const txGood = validateGameConfigForJurisdiction(
    { rake_percent: 0, rake_cap: 0, time_rate: 12 },
    { jurisdiction_preset: 'texas_social_club' },
  );
  assert.equal(txGood.valid, true);

  const caBad = validateGameConfigForJurisdiction(
    { rake_percent: 5 },
    { jurisdiction_preset: 'california_cardroom' },
  );
  assert.equal(caBad.valid, false);

  const charityBad = validateGameConfigForJurisdiction(
    { max_buyin: 500 },
    { jurisdiction_preset: 'charity_poker', charity_max_buyin: 200 },
  );
  assert.equal(charityBad.valid, false);
});

test('idCompliance validates AAMVA barcodes, jurisdiction age gates, and cross-alias ban keys', () => {
  const aliasA = normalizeIdentityAliasKey({
    firstName: 'José-Luis',
    lastName: "O'Connor Jr.",
    dateOfBirth: '1991-04-15',
  });
  const aliasB = normalizeIdentityAliasKey({
    firstName: 'Jose',
    lastName: 'OConnor',
    dateOfBirth: '1991-04-15',
  });
  assert.equal(aliasA, '1991-04-15|OCONNOR|JOSE');
  assert.equal(aliasA, aliasB);

  const sampleBarcode = [
    '@',
    'ANSI 636015090002DL00410280ZT03210008DLDAQ12345678',
    'DCSDOE',
    'DACJOHN',
    'DBB05141990',
    'DBA05142030',
    'DBD05142024',
    'DAJTX',
  ].join('\n');
  const check = verifyAamvaIntegrity(sampleBarcode, new Date('2026-12-26T12:00:00Z'));
  assert.equal(check.valid, true);
  assert.equal(check.aliasKey, '1990-05-14|DOE|JOHN');

  const underageCa = evaluateAgeGate('2007-06-01', {
    jurisdictionPreset: 'california_cardroom',
    now: new Date('2026-12-26T12:00:00Z'),
  });
  assert.equal(underageCa.allowed, false);
  assert.equal(underageCa.requiredAge, 21);

  const hit = matchCrossAliasExclusion(
    { first_name: 'John', last_name: 'Doe Jr', date_of_birth: '1990-05-14', phone: '5550009999' },
    [{ first_name: 'JOHN', last_name: 'DOE', date_of_birth: '1990-05-14', phone: '5551112222' }],
  );
  assert.equal(hit.matched, true);
  assert.equal(hit.matchType, 'dob_name_alias');
});

test('kioskI18n covers EN/ES/ZH/VI/PT locales and localized SMS seat calls', () => {
  assert.equal(SUPPORTED_KIOSK_LOCALES.length, 5);
  for (const { code } of SUPPORTED_KIOSK_LOCALES) {
    const dict = getKioskStrings(code);
    assert.ok(dict.welcomeTitle.length > 0);
    assert.ok(dict.checkInButton.length > 0);
    const sms = formatLocalizedSeatCallSms({
      locale: code,
      playerName: 'Alex',
      venueName: 'Lodge Card Club',
      gameType: 'NLH',
      stakes: '1/3',
      tableNumber: 7,
      holdMinutes: 5,
    });
    assert.ok(sms.includes('Lodge Card Club'));
    assert.ok(sms.includes('STOP'));
  }
});

test('bragCardContract signs and verifies tamper-proof tokens and referral URLs', () => {
  const secret = 'test-brag-card-hmac-secret-key-2026';
  const { token, payload } = signBragCardPayload(
    {
      kind: 'tournament_finish',
      venueId: 1828,
      venueName: 'Texas Card House',
      playerAlias: 'Dan B.',
      headline: '1st Place - Friday Night $25K GTD',
      statPrimary: '$8,450 Payout',
      statSecondary: '184 Entries',
      referenceId: 'mtt-2026-12-26-001',
      referralCode: 'TCH1828',
    },
    secret,
  );
  const verified = verifyBragCardToken(token, secret);
  assert.equal(verified.valid, true);
  assert.equal(verified.payload.venueId, 1828);

  const tampered = verifyBragCardToken(`${token}x`, secret);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, 'invalid_signature');

  const url = buildBragCardReferralUrl('https://smarter.poker', payload);
  assert.equal(url, 'https://smarter.poker/hub/commander/venues/1828?src=brag_card&kind=tournament_finish&ref=TCH1828');
});
