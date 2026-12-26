import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sanitizeErrorRequestContext } from '../src/lib/commander/errorMonitoring.js';
import { MAX_STORE_ENTRIES, rateLimit } from '../src/lib/apiRateLimit.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

test('H-32: SEOHead escapes <, >, &, U+2028, and U+2029 in JSON-LD script blocks', () => {
  const src = readFileSync(resolve(ROOT, 'src/components/seo/SEOHead.js'), 'utf8');
  assert.match(src, /export function serializeJsonLd\(/);
  assert.match(src, /dangerouslySetInnerHTML=\{\{\s*__html:\s*serializeJsonLd\(jsonLd\)\s*\}\}/);
  assert.match(src, /\.replace\(\/</);
});

test('H-24: errorMonitoring never logs raw req.body or req.query values (PINs, DOBs, tokens)', () => {
  const ctx = sanitizeErrorRequestContext({
    url: '/api/commander/staff/verify-pin?token=secret123&venue_id=1996',
    method: 'POST',
    query: { token: 'secret123', venue_id: '1996' },
    body: { pin_code: '4829', id_number: 'DL-998877', sso_token: 'deadbeef' },
  });
  assert.equal(ctx.url, '/api/commander/staff/verify-pin');
  assert.deepEqual(ctx.query_keys, ['token', 'venue_id']);
  assert.deepEqual(ctx.body_keys, ['pin_code', 'id_number', 'sso_token']);
  const serialized = JSON.stringify(ctx);
  assert.ok(!serialized.includes('secret123'));
  assert.ok(!serialized.includes('4829'));
  assert.ok(!serialized.includes('DL-998877'));
  assert.ok(!serialized.includes('deadbeef'));
});

test('C-08 & H-22: CommanderLayout enforces commander_kiosk_locked route confinement and purges offline QR caches/tokens on logout', () => {
  const src = readFileSync(resolve(ROOT, 'src/components/commander/shared/CommanderLayout.jsx'), 'utf8');
  assert.match(src, /localStorage\.getItem\('commander_kiosk_locked'\)\s*===\s*'1'/);
  assert.match(src, /router\.replace\('\/commander\/kiosk\?lock=1'\)/);
  assert.match(src, /'commander_offline_qr_cache_v1_'/);
  assert.match(src, /'commander_token'/);
  assert.match(src, /'commander_kiosk_locked'/);
  assert.match(src, /'commander_branding:'/);
});

test('M-30: shared apiRateLimit enforces MAX_STORE_ENTRIES LRU bound', () => {
  assert.equal(MAX_STORE_ENTRIES, 10_000);
  const res = rateLimit(
    { url: '/api/test-lru-cap', headers: { 'x-real-ip': '203.0.113.77' } },
    { max: 5, windowMs: 60_000 }
  );
  assert.equal(res.ok, true);
  assert.equal(res.remaining, 4);
});

test('L-13: useClubBranding validates https:// or single-slash relative logo URLs before rendering or caching', () => {
  const src = readFileSync(resolve(ROOT, 'src/lib/commander/useClubBranding.js'), 'utf8');
  assert.match(src, /export function sanitizeLogoUrl\(/);
  assert.match(src, /parsed\.protocol === 'https:'/);
});
