import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  VENUE_PULSE_EVENT,
  VENUE_PULSE_TOPIC_PREFIX,
  buildVenuePulseTopic,
  normalizePulsePayload,
  emitServerVenuePulse,
} from '../src/lib/commander/venueRealtimePulse.js';
import { createRealtimeTabMultiplexer } from '../src/lib/commander/realtimeTabMultiplexer.js';
import {
  TABLE_PRESENCE_PREFIX,
  BAG_SEAL_PREFIX,
  mintTablePresenceToken,
  verifyTablePresenceToken,
  mintDay2BagSealToken,
  verifyDay2BagSealToken,
} from '../src/lib/commander/physicalPresenceCrypto.js';
import {
  PLACEHOLDER_CLUB_NAME,
  resolveClubName,
  sanitizeLogoUrl,
} from '../src/lib/commander/clubBrandingHelpers.js';

const TEST_SECRET = crypto.randomBytes(24).toString('hex');

test('P3-03: venueRealtimePulse builds deterministic topics, strips PII, and posts REST broadcast pulses', async () => {
  assert.equal(buildVenuePulseTopic(1828), `${VENUE_PULSE_TOPIC_PREFIX}1828`);
  assert.equal(buildVenuePulseTopic(''), '');

  const cleaned = normalizePulsePayload({
    entity: 'waitlist',
    venueId: 1828,
    originTabId: 'tab-1',
    seq: 7,
    ts: 1798360000000,
    player_name: 'MUST_BE_STRIPPED',
    phone: '5125550101',
    member_id: 'secret-uuid',
  });
  assert.deepEqual(Object.keys(cleaned).sort(), ['entity', 'originTabId', 'seq', 'ts', 'venueId']);
  assert.equal(cleaned.entity, 'waitlist');
  assert.equal('player_name' in cleaned, false);
  assert.equal('phone' in cleaned, false);
  assert.equal(normalizePulsePayload({ entity: 'bad entity spaces!' }), null);

  let captured = null;
  const res = await emitServerVenuePulse({
    venueId: 1828,
    entity: 'floor_calls',
    supabaseUrl: 'https://example.supabase.co/',
    serviceRoleKey: TEST_SECRET,
    seq: 42,
    fetchImpl: async (url, init) => {
      captured = { url, method: init.method, body: JSON.parse(init.body) };
      return { ok: true, status: 202 };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(captured.url, 'https://example.supabase.co/realtime/v1/api/broadcast');
  assert.equal(captured.body.messages[0].topic, 'commander-venue-pulse:1828');
  assert.equal(captured.body.messages[0].event, VENUE_PULSE_EVENT);
  assert.equal(captured.body.messages[0].payload.entity, 'floor_calls');
});

test('P3-03: realtimeTabMultiplexer relays follower outbound pulses to the elected leader tab', () => {
  const buses = new Set();
  function createFakeChannel() {
    const listeners = new Set();
    const ch = {
      addEventListener(_ev, fn) { listeners.add(fn); },
      postMessage(data) {
        for (const other of buses) {
          if (other === ch) continue;
          for (const fn of other._listeners) fn({ data });
        }
      },
      close() { buses.delete(ch); },
      _listeners: listeners,
    };
    buses.add(ch);
    return ch;
  }

  const leaderPulses = [];
  const leader = createRealtimeTabMultiplexer({
    tabId: '000-leader',
    createChannel: createFakeChannel,
    onLeaderOutboundPulse: (v, entity, origin) => leaderPulses.push({ v, entity, origin }),
  });
  leader.joinVenue('1828', ['commander_waitlist']);
  // Force leader promotion
  const follower = createRealtimeTabMultiplexer({
    tabId: '999-follower',
    createChannel: createFakeChannel,
  });

  // Wait 80ms for initial 60ms leader election timer
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        follower.joinVenue('1828', ['commander_waitlist']);
        assert.equal(leader.getVenueRole('1828'), 'leader');
        assert.equal(follower.getVenueRole('1828'), 'follower');
        follower.requestLeaderPulse('1828', 'waitlist', '999-follower');
        assert.deepEqual(leaderPulses, [{ v: '1828', entity: 'waitlist', origin: '999-follower' }]);
        follower.destroy();
        leader.destroy();
        resolve();
      } catch (err) {
        follower.destroy();
        leader.destroy();
        reject(err);
      }
    }, 85);
  });
});

test('P3-28: rotating 5-minute Table-Presence HMAC QR verifies skew tolerance and rejects spoofing', () => {
  const now = 1_798_360_100_000;
  const minted = mintTablePresenceToken({
    venueId: 1828,
    tableNumber: 7,
    secret: TEST_SECRET,
    nowMs: now,
  });
  assert.ok(minted.token.startsWith(`${TABLE_PRESENCE_PREFIX}.1828.7.`));

  const okSame = verifyTablePresenceToken(minted.token, {
    venueId: 1828,
    tableNumber: 7,
    secret: TEST_SECRET,
    nowMs: now + 60_000,
  });
  assert.equal(okSame.valid, true);
  assert.equal(okSame.tableNumber, 7);

  // Wrong table rejected
  assert.equal(
    verifyTablePresenceToken(minted.token, {
      venueId: 1828,
      tableNumber: 8,
      secret: TEST_SECRET,
      nowMs: now,
    }).reason,
    'table_mismatch'
  );

  // Expired screenshot (+15 min) rejected
  assert.equal(
    verifyTablePresenceToken(minted.token, {
      venueId: 1828,
      tableNumber: 7,
      secret: TEST_SECRET,
      nowMs: now + 15 * 60_000,
    }).reason,
    'token_expired'
  );
});

test('P3-27: Day-2 Bag-Seal HMAC QR verifies authentic stacks and rejects tampered chip counts or swapped serials', () => {
  const tId = '11111111-2222-4333-8444-555555555555';
  const eId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const sealed = mintDay2BagSealToken({
    tournamentId: tId,
    entryId: eId,
    chipCount: 248500,
    bagSerial: 'bag-9042',
    dayNumber: 1,
    secret: TEST_SECRET,
  });
  assert.ok(sealed.token.startsWith(`${BAG_SEAL_PREFIX}.${eId}.248500.BAG-9042.1.`));

  const verified = verifyDay2BagSealToken(sealed.token, {
    tournamentId: tId,
    expectedEntryId: eId,
    expectedChips: 248500,
    expectedBagSerial: 'BAG-9042',
    secret: TEST_SECRET,
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.chipCount, 248500);

  // Altered chip count inside token string fails signature / expectedChips check
  const tamperedToken = sealed.token.replace('.248500.', '.948500.');
  assert.equal(
    verifyDay2BagSealToken(tamperedToken, {
      tournamentId: tId,
      expectedEntryId: eId,
      secret: TEST_SECRET,
    }).reason,
    'signature_mismatch'
  );
});

test('P3-08: unified useClubBranding exports resolveClubName, PLACEHOLDER_CLUB_NAME, and sanitizeLogoUrl', () => {
  assert.equal(PLACEHOLDER_CLUB_NAME, 'Poker Room');
  assert.equal(resolveClubName({ venue_profile: { name: 'Lodge Card Club' } }, null), 'Lodge Card Club');
  assert.equal(resolveClubName(null, { name: 'Texas Card House' }), 'Texas Card House');
  assert.equal(resolveClubName({}, null), null);
  assert.equal(sanitizeLogoUrl('https://cdn.smarter.poker/logo.webp'), 'https://cdn.smarter.poker/logo.webp');
  assert.equal(sanitizeLogoUrl('javascript:alert(1)'), null);
});
