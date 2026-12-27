import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NAV_ROUTE_FEATURES,
  canAccessRoute,
} from '../src/lib/commander/tierConfig.js';
import {
  SENSITIVE_ROUTES,
  isSensitiveRoute,
  canRoleAccessRoute,
} from '../src/lib/commander/roleAccess.js';
import {
  SUPPORTED_PLAYER_LOCALES,
  PLAYER_LOCALE_OPTIONS,
  normalizePlayerLocale,
  tPlayer,
  formatLocalizedWaitlistSms,
  getPlayerLocaleCatalog,
  formatWaitlistEtaLabel,
  buildPostSessionFlywheelPayload,
} from '../src/lib/commander/playerApiContracts.js';
import { createRealtimeTabMultiplexer } from '../src/lib/commander/realtimeTabMultiplexer.js';

test('Phase 3 routes enforce 31 U.S.C. 5318(g)(2) SAR No-Tipping-Off isolation, dealer-portal RBAC, and tier gates', () => {
  // SAR Vault: strictly owner/manager/admin, sensitive PIN-gated, invisible to cashier/floor/dualrate/brush/dealer/security
  assert.equal(NAV_ROUTE_FEATURES['/commander/sar-vault'], 'reports');
  assert.ok(SENSITIVE_ROUTES.includes('/commander/sar-vault'));
  assert.equal(isSensitiveRoute('/commander/sar-vault'), true);
  assert.equal(canRoleAccessRoute('owner', '/commander/sar-vault'), true);
  assert.equal(canRoleAccessRoute('manager', '/commander/sar-vault'), true);
  for (const forbiddenRole of ['admin', 'dualrate', 'floor', 'brush', 'cashier', 'dealer', 'security']) {
    assert.equal(
      canRoleAccessRoute(forbiddenRole, '/commander/sar-vault'),
      false,
      `${forbiddenRole} must NEVER access /commander/sar-vault (No-Tipping-Off law)`
    );
  }

  // Competitor Switchover Wizard: owner/manager sensitive route, charity+ tier
  assert.equal(NAV_ROUTE_FEATURES['/commander/switchover'], 'member_import');
  assert.equal(isSensitiveRoute('/commander/switchover'), true);
  assert.equal(canAccessRoute('home_game', '/commander/switchover'), false);
  assert.equal(canAccessRoute('charity', '/commander/switchover'), true);
  assert.equal(canRoleAccessRoute('floor', '/commander/switchover'), false);

  // Dealer Self-Service Portal: accessible to dealers, dualrate, floor, manager, owner
  assert.equal(NAV_ROUTE_FEATURES['/commander/dealer-portal'], 'dealers');
  assert.equal(canRoleAccessRoute('dealer', '/commander/dealer-portal'), true);
  assert.equal(canRoleAccessRoute('dualrate', '/commander/dealer-portal'), true);
  assert.equal(canRoleAccessRoute('floor', '/commander/dealer-portal'), true);
  assert.equal(canRoleAccessRoute('cashier', '/commander/dealer-portal'), false);
  assert.equal(canRoleAccessRoute('brush', '/commander/dealer-portal'), false);

  // Corporate/Charity Event Mode & OBS Transparent Stream Overlay
  assert.equal(NAV_ROUTE_FEATURES['/commander/corporate-events'], 'tournaments');
  assert.equal(canAccessRoute('home_game', '/commander/corporate-events'), true);
  assert.equal(canRoleAccessRoute('floor', '/commander/corporate-events'), true);
  assert.equal(NAV_ROUTE_FEATURES['/commander/displays/stream-overlay'], 'tv_displays');
  assert.equal(canAccessRoute('charity', '/commander/displays/stream-overlay/table-1'), true);
});

test('Multilingual player catalog (#19) covers EN/ES/VI/ZH/KO with zero U+2014 em-dashes', () => {
  assert.deepEqual(SUPPORTED_PLAYER_LOCALES, ['en', 'es', 'vi', 'zh', 'ko']);
  assert.equal(PLAYER_LOCALE_OPTIONS.length, 5);
  assert.equal(normalizePlayerLocale('es-MX'), 'es');
  assert.equal(normalizePlayerLocale('zh-Hans'), 'zh');
  assert.equal(normalizePlayerLocale('VI_VN'), 'vi');
  assert.equal(normalizePlayerLocale('ko-KR'), 'ko');
  assert.equal(normalizePlayerLocale('fr-FR'), 'en');

  const enKeys = Object.keys(getPlayerLocaleCatalog('en'));
  assert.ok(enKeys.length >= 18);

  for (const locale of SUPPORTED_PLAYER_LOCALES) {
    const dict = getPlayerLocaleCatalog(locale);
    for (const key of enKeys) {
      assert.equal(typeof dict[key], 'string', `Missing key ${key} in locale ${locale}`);
      assert.ok(dict[key].length > 0);
      assert.equal(dict[key].includes('\u2014'), false, `Rule 0 violation (em-dash) in ${locale}.${key}`);
    }
  }

  const esSms = formatLocalizedWaitlistSms('sms_waitlist_joined', {
    locale: 'es-MX',
    venueName: 'Texas Card House',
    gameLabel: '1/3 NLH',
    position: 4,
    etaText: '~12-18 min',
  });
  assert.match(esSms, /Texas Card House/);
  assert.match(esSms, /#4 \(~12-18 min\)/);
  assert.match(esSms, /STATUS/);
});

test('Waitlist ETA formatter (#6) & Post-Session Flywheel payload (#22) produce deterministic contracts', () => {
  assert.equal(formatWaitlistEtaLabel(null), null);
  assert.equal(formatWaitlistEtaLabel({ min_minutes: 2, max_minutes: 4 }), '~2-5 min');
  assert.equal(formatWaitlistEtaLabel({ min_minutes: 12, max_minutes: 18 }), '~12-18 min');

  const fw = buildPostSessionFlywheelPayload({
    session_id: 'sess-101',
    venue_id: 42,
    venue_name: 'Lodge Card Club',
    game_type: 'PLO',
    stakes: '2/5',
    duration_minutes: 180,
    embargo_cleared_hand_ids: ['hand-a', 'hand-b'],
  });
  assert.equal(fw.loyalty_xp_earned, 55); // 3h * 15 + 2 * 5
  assert.match(fw.gto_analyzer_url, /variant=plo/);
  assert.match(fw.gto_analyzer_url, /hand_id=hand-a/);
  assert.match(fw.leak_drill_url, /source=commander_live/);
  assert.match(fw.club_arena_url, /venue_id=42/);
});

test('Cross-tab Realtime multiplexer (#10) elects 1 leader across 4 tabs, unions tables, fans events, and fails over on leader close', async () => {
  // Deterministic in-memory BroadcastChannel bus
  const channelsByTopic = new Map();
  function createMockChannel(topic) {
    if (!channelsByTopic.has(topic)) channelsByTopic.set(topic, new Set());
    const peers = channelsByTopic.get(topic);
    const self = {
      listeners: new Set(),
      addEventListener(_evt, fn) {
        this.listeners.add(fn);
      },
      postMessage(data) {
        for (const peer of peers) {
          if (peer === self) continue;
          for (const fn of peer.listeners) fn({ data });
        }
      },
      close() {
        peers.delete(self);
        this.listeners.clear();
      },
    };
    peers.add(self);
    return self;
  }

  const upstreamConnections = new Map(); // tabId -> string[]
  const receivedEvents = []; // { tabId, entity }
  const receivedStatuses = []; // { tabId, status }

  const makeTab = (id) =>
    createRealtimeTabMultiplexer({
      tabId: id,
      createChannel: createMockChannel,
      heartbeatMs: 5000,
      leaseTimeoutMs: 12000,
      onLeaderConnect: (_venueKey, unionTables) => {
        upstreamConnections.set(id, unionTables);
      },
      onLeaderDisconnect: () => {
        upstreamConnections.delete(id);
      },
      onRemoteEntityEvent: (_venueKey, entity) => {
        receivedEvents.push({ tabId: id, entity });
      },
      onRemoteStatus: (_venueKey, state) => {
        receivedStatuses.push({ tabId: id, status: state.status });
      },
    });

  const tab1 = makeTab('tab-1');
  const tab2 = makeTab('tab-2');
  const tab3 = makeTab('tab-3');
  const tab4 = makeTab('tab-4');

  tab1.joinVenue('77', ['commander_tables']);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(tab1.getVenueRole('77'), 'leader');
  assert.equal(upstreamConnections.size, 1);

  // Follower tabs 2, 3, 4 join with additional tables - physical connection count stays 1!
  tab2.joinVenue('77', ['commander_waitlist']);
  tab3.joinVenue('77', ['commander_games']);
  tab4.joinVenue('77', ['commander_floor_calls']);
  await new Promise((r) => setTimeout(r, 90));

  assert.equal(upstreamConnections.size, 1, '4 tabs must share 1 physical upstream Realtime socket (75% reduction)');
  assert.equal(tab2.getVenueRole('77'), 'follower');
  assert.equal(tab3.getVenueRole('77'), 'follower');
  assert.equal(tab4.getVenueRole('77'), 'follower');
  assert.deepEqual(upstreamConnections.get('tab-1'), [
    'commander_floor_calls',
    'commander_games',
    'commander_tables',
    'commander_waitlist',
  ]);

  // Leader publishes status & entity event -> all 3 follower tabs receive them immediately
  tab1.publishLeaderStatus('77', 'SUBSCRIBED', 12345);
  tab1.publishLeaderEntityEvent('77', 'waitlist', 'commander_waitlist', 12346);
  assert.equal(receivedEvents.length, 3);
  assert.ok(receivedStatuses.some((s) => s.tabId === 'tab-2' && s.status === 'SUBSCRIBED'));

  // Leader tab-1 closes cleanly -> surviving follower immediately promotes to leader!
  tab1.destroy();
  assert.equal(upstreamConnections.size, 1, 'A surviving follower must immediately take over leadership on leader close');
  const newLeaders = [tab2, tab3, tab4].filter((t) => t.getVenueRole('77') === 'leader');
  assert.equal(newLeaders.length, 1);

  tab2.destroy();
  tab3.destroy();
  tab4.destroy();
});
