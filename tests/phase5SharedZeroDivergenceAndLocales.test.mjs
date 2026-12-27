/**
 * Phase 5 commander-shared@0.1.8 regression law suite:
 *   1. Zero-divergence CommanderLayout (#SMARTERDESIGN WebP <picture>, PinLockoutHeaderPill prop,
 *      zero out-of-vendor imports, zero ClubButtons bundle drag, lazy ThemeModeToggle & FloorCallAlert).
 *   2. supabaseServerClient exports both decodeSupabaseJWT and withPgrstRetry with Title Case fallback.
 *   3. playerLocaleCatalog covers all 38 Phase 5 player keys across EN/ES/VI/ZH/KO with zero U+2014/U+2013 dashes.
 *   4. RSVPManager exports submitHomeGameRsvpDecision for privacy-shielded Host RSVP Approve/Decline.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_PLAYER_LOCALES,
  tPlayer,
  getPlayerLocaleCatalog,
} from '../src/lib/commander/playerLocaleCatalog.js';

const readRel = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const PHASE5_KEYS = [
  'seat_prefs_title',
  'seat_prefs_subtitle',
  'seat_prefs_seats_label',
  'seat_prefs_position_label',
  'seat_prefs_pos_any',
  'seat_prefs_pos_dealer_left',
  'seat_prefs_pos_dealer_right',
  'seat_prefs_pos_middle',
  'seat_prefs_pos_end',
  'seat_prefs_left_handed',
  'seat_prefs_near_tv',
  'seat_prefs_away_tv',
  'seat_prefs_save',
  'seat_prefs_saved',
  'live_room_active_tables',
  'live_room_open_seats',
  'live_room_waiting',
  'live_room_next_tourney',
  'live_room_live_badge',
  'hg_privacy_shield_notice',
  'hg_rsvp_approve',
  'hg_rsvp_decline',
  'hg_matchmaker_title',
  'hg_matchmaker_subtitle',
  'hg_matchmaker_find',
  'checkin_title',
  'leaderboard_title',
  'leagues_title',
  'league_detail_title',
  'notifications_title',
  'profile_title',
  'profile_edit_title',
  'profile_settings_title',
  'squads_title',
  'squad_create_title',
  'squad_join_title',
  'squad_detail_title',
  'transactions_title',
];

test('package.json is bumped to >= 0.1.8', () => {
  const pkg = JSON.parse(readRel('../package.json'));
  assert.match(pkg.version, /^0\.1\.(?:8|9|\d{2,})$/);
});

test('supabaseServerClient exports decodeSupabaseJWT and withPgrstRetry', async () => {
  const sbSrc = readRel('../src/lib/supabaseServerClient.js');
  assert.match(sbSrc, /export \{ decodeSupabaseJWT, withPgrstRetry \};/);
  assert.match(sbSrc, /Token Verification Failed \(Both GoTrue And Local Decode\)/);

  const retryStart = sbSrc.indexOf('const PGRST_RETRYABLE =');
  const retryEnd = sbSrc.indexOf('\nexport function createClient(', retryStart);
  assert.ok(retryStart > -1 && retryEnd > retryStart);
  const withPgrstRetry = new Function(`${sbSrc.slice(retryStart, retryEnd)}; return withPgrstRetry;`)();

  let attempts = 0;
  const wrapped = withPgrstRetry(async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response(JSON.stringify({ code: 'PGRST002' }), { status: 503 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  const res = await wrapped('https://example.test/rest/v1/test');
  assert.equal(res.status, 200);
  assert.equal(attempts, 2);
});

test('CommanderLayout reconciles WebP <picture>, PinLockoutHeaderPill prop, and #SMARTERDESIGN buttons with zero out-of-vendor imports', () => {
  const layoutSrc = readRel('../src/components/commander/shared/CommanderLayout.jsx');
  assert.doesNotMatch(layoutSrc, /['"]\.\.\/\.\.\/\.\.\/\.\.\//);
  assert.doesNotMatch(layoutSrc, /from '\.\.\/\.\.\/club-buttons\/ClubButtons'/);
  assert.match(layoutSrc, /const ASSET_PREFIX = process\.env\.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX \|\| '';/);
  assert.match(layoutSrc, /<picture className="cmd-approved-header__picture">/);
  assert.match(layoutSrc, /PinLockoutHeaderPill/);
  assert.match(layoutSrc, /const ThemeModeToggleLazy = lazy\(\(\) => import\('\.\/ThemeModeToggle'\)\);/);
  assert.match(layoutSrc, /const FloorCallAlert = dynamic\(\(\) => import\('\.\/FloorCallAlert'\)\);/);
});

test('playerLocaleCatalog defines all 38 Phase 5 keys across EN/ES/VI/ZH/KO with zero U+2014/U+2013 dashes', () => {
  assert.deepEqual(SUPPORTED_PLAYER_LOCALES, ['en', 'es', 'vi', 'zh', 'ko']);
  for (const locale of SUPPORTED_PLAYER_LOCALES) {
    const dict = getPlayerLocaleCatalog(locale);
    for (const key of PHASE5_KEYS) {
      assert.ok(typeof dict[key] === 'string' && dict[key].trim().length > 0, `${locale} missing ${key}`);
      assert.doesNotMatch(dict[key], /[\u2014\u2013]/, `${locale}.${key} contains forbidden dash`);
    }
    const tablesText = tPlayer('live_room_active_tables', locale, { count: 7 });
    assert.ok(tablesText.includes('7'), `${locale} live_room_active_tables interpolation failed`);
  }
});

test('RSVPManager wires privacy-shielded Host RSVP Approve/Decline helper and >=44px touch targets', async () => {
  const rsvpSrc = readRel('../src/components/commander/home-games/RSVPManager.jsx');
  assert.doesNotMatch(rsvpSrc, /[\u2014\u2013]/);
  assert.match(rsvpSrc, /export async function submitHomeGameRsvpDecision/);
  assert.match(rsvpSrc, /\/api\/commander\/home-games\/approve-rsvp/);
  assert.match(rsvpSrc, /data-testid="rsvp-privacy-shield-banner"/);
  assert.match(rsvpSrc, /min-h-\[44px\]/);

  // Extract pure submitHomeGameRsvpDecision function and exercise all 5 outcomes
  const start = rsvpSrc.indexOf('export async function submitHomeGameRsvpDecision');
  const end = rsvpSrc.indexOf('\nexport default function RSVPManager', start);
  assert.ok(start > -1 && end > start);
  const fnCode = rsvpSrc.slice(start, end).replace(/^export /, '');
  const submitFn = new Function(`${fnCode}; return submitHomeGameRsvpDecision;`)();

  const badId = await submitFn({ rsvpId: '', action: 'approve' });
  assert.equal(badId.ok, false);
  assert.equal(badId.status, 400);

  const badAction = await submitFn({ rsvpId: '11111111-1111-4111-8111-111111111111', action: 'maybe' });
  assert.equal(badAction.ok, false);
  assert.equal(badAction.status, 400);

  let capturedReq = null;
  const approved = await submitFn({
    rsvpId: '11111111-1111-4111-8111-111111111111',
    action: 'approve',
    authToken: 'tok_host_123',
    fetchImpl: async (url, init) => {
      capturedReq = { url, init };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: 'Guest Seat Approved. Contact The Host For The Address',
          data: { action: 'approve', address_unlocked_for_guest: false },
        }),
      };
    },
  });
  assert.equal(approved.ok, true);
  assert.equal(capturedReq.url, '/api/commander/home-games/approve-rsvp');
  assert.equal(capturedReq.init.headers.Authorization, 'Bearer tok_host_123');
  assert.deepEqual(JSON.parse(capturedReq.init.body), {
    rsvp_id: '11111111-1111-4111-8111-111111111111',
    action: 'approve',
  });
  assert.equal(approved.data.address_unlocked_for_guest, false);

  const full409 = await submitFn({
    rsvpId: '11111111-1111-4111-8111-111111111111',
    action: 'approve',
    fetchImpl: async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        success: false,
        error: { code: 'GAME_FULL', message: 'This Game Is Full. Free A Seat Before Approving Another Player.' },
      }),
    }),
  });
  assert.equal(full409.ok, false);
  assert.equal(full409.status, 409);
  assert.equal(full409.code, 'GAME_FULL');
});
