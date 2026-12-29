/**
 * Phase 11 commander-shared@0.1.13 regression law suite:
 *   1. Full 5-locale (en/es/vi/zh/ko) key-set equality across all Phase 5..11 keys
 *      in playerLocaleCatalog.js with zero U+2014/U+2013 dashes.
 *   2. CompBalanceCard.jsx & CompTransactionList.jsx optional `t` prop localization,
 *      >=44px touch targets, and #SMARTERDESIGN Cobalt/Ice-White palette compliance
 *      (zero banned cyan/baby-blue hexes).
 *   3. versionSkew.js Next.js `/_next/static/` route-script failure detection,
 *      `err.cancelled === true` immunity, and `routerEvents.on('routeChangeError')`
 *      stale-deploy target-URL hard-navigation recovery + listener cleanup.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_PLAYER_LOCALES,
  getPlayerLocaleCatalog,
  tPlayer,
} from '../src/lib/commander/playerLocaleCatalog.js';
import {
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  installVersionSkewRecovery,
} from '../src/lib/commander/versionSkew.js';

const readRel = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const PHASE11_REQUIRED_KEYS = [
  'comp_balance_title',
  'comp_balance_empty',
  'comp_balance_available',
  'comp_balance_lifetime_earned',
  'comp_balance_total_redeemed',
  'comp_balance_frozen',
  'comp_balance_redeem_btn',
  'comp_balance_history_btn',
  'comp_tx_empty',
  'comp_tx_earned',
  'comp_tx_redeemed',
  'comp_tx_bonus',
  'comp_tx_adjustment',
  'comp_tx_expired',
  'comp_tx_transfer',
  'comp_tx_load_more',
  'receipt_wallet_title',
  'receipt_wallet_subtitle',
  'receipt_verify_placeholder',
  'receipt_verify_btn',
  'receipt_verified_ok',
  'receipt_verified_fail',
  'receipt_wallet_empty',
  'pulse_card_title',
  'pulse_card_subtitle',
  'pulse_submit_btn',
  'pulse_submitted_ok',
  'concierge_card_title',
  'concierge_card_subtitle',
  'concierge_chip_runner',
  'concierge_floor_host',
  'concierge_table_change',
  'concierge_submit_btn',
  'concierge_submitted_ok',
  'linked_clubs_title',
  'linked_clubs_subtitle',
  'linked_clubs_empty',
  'promo_prefs_save_btn',
  'print_cpa_statement',
  'print_session_ledger',
];

test('playerLocaleCatalog maintains 100% 5-locale key-set parity and zero forbidden dashes', () => {
  const enKeys = Object.keys(getPlayerLocaleCatalog('en')).sort();
  assert.ok(enKeys.length >= 400, `Expected >=400 keys in en catalog, got ${enKeys.length}`);

  for (const key of PHASE11_REQUIRED_KEYS) {
    assert.ok(enKeys.includes(key), `en catalog missing Phase 11 key ${key}`);
  }

  for (const locale of SUPPORTED_PLAYER_LOCALES) {
    const dict = getPlayerLocaleCatalog(locale);
    const keys = Object.keys(dict).sort();
    assert.deepEqual(keys, enKeys, `${locale} key set diverged from en`);
    for (const [k, val] of Object.entries(dict)) {
      assert.equal(typeof val, 'string', `${locale}.${k} must be a string`);
      assert.ok(val.trim().length > 0, `${locale}.${k} must be non-empty`);
      assert.doesNotMatch(val, /[\u2013\u2014]/, `${locale}.${k} contains forbidden en/em dash`);
      assert.notEqual(tPlayer(k, locale), '', `${locale}.${k} tPlayer returned empty`);
    }
  }
});

test('CompBalanceCard and CompTransactionList wire optional t() prop, >=44px targets, and #SMARTERDESIGN palette', () => {
  const BANNED_HEX = /#(?:1981EC|00D4FF|38BDF8|60A5FA|3B82F6|22D3EE|F59E0B|EAB308|FACC15)\b/i;
  for (const rel of [
    '../src/components/commander/comps/CompBalanceCard.jsx',
    '../src/components/commander/comps/CompTransactionList.jsx',
  ]) {
    const src = readRel(rel);
    assert.match(src, /\bt\s*=\s*null\b/, `${rel} must accept optional t = null`);
    assert.match(src, /const\s+tr\s*=/, `${rel} must define tr(key, fallback)`);
    assert.match(src, /min-h-\[44px\]/, `${rel} must enforce >=44px touch targets`);
    assert.doesNotMatch(src, BANNED_HEX, `${rel} contains banned cyan/baby-blue/yellow hex`);
    assert.doesNotMatch(src, /[\u2013\u2014]/, `${rel} contains forbidden dash`);
  }
});

test('isChunkLoadError detects Next.js /_next/static/ script failures and ignores cancelled route transitions', () => {
  const nextScriptErr = new Error('Failed to load script: /_next/static/chunks/pages/commander/cashier-9a8b7c.js');
  assert.equal(isChunkLoadError(nextScriptErr), true);

  const cancelledErr = new Error('Loading chunk 42 failed');
  cancelledErr.cancelled = true;
  assert.equal(isChunkLoadError(cancelledErr), false);
});

test('installVersionSkewRecovery recovers Next.js routeChangeError chunk 404s by assigning target URL once and cleans up', async () => {
  const listeners = new Map();
  const routerEvents = {
    on(evt, fn) {
      listeners.set(evt, fn);
    },
    off(evt, fn) {
      if (listeners.get(evt) === fn) listeners.delete(evt);
    },
  };

  const storageMap = new Map();
  const assignedUrls = [];
  let reloadCount = 0;
  let fetchedHealthUrls = [];

  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;

  globalThis.document = {
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
  };
  globalThis.window = {
    navigator: { onLine: true, userAgent: 'Mozilla/5.0' },
    sessionStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
    location: {
      assign: (u) => assignedUrls.push(u),
      reload: () => { reloadCount += 1; },
    },
    addEventListener() {},
    removeEventListener() {},
    setInterval() { return 1; },
    clearInterval() {},
  };
  globalThis.fetch = async (url) => {
    fetchedHealthUrls.push(url);
    return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
  };

  try {
    const cleanup = installVersionSkewRecovery({
      currentVersion: 'local',
      disablePolling: true,
      routerEvents,
      healthPath: '/api/health',
    });

    assert.equal(typeof listeners.get('routeChangeError'), 'function');

    // 1. Cancelled navigation MUST NOT trigger reload
    const cancelled = new Error('Failed to load script: /_next/static/chunks/pages/foo.js');
    cancelled.cancelled = true;
    await listeners.get('routeChangeError')(cancelled, '/commander/cashier');
    assert.deepEqual(assignedUrls, []);
    assert.equal(reloadCount, 0);

    // 2. Real stale-deploy route chunk failure navigates directly to target URL
    const chunkErr = new Error('Failed to load script: /_next/static/chunks/pages/commander/cashier-123.js');
    await listeners.get('routeChangeError')(chunkErr, '/commander/cashier?tab=holds');
    assert.deepEqual(fetchedHealthUrls, ['/api/health']);
    assert.deepEqual(assignedUrls, ['/commander/cashier?tab=holds']);
    assert.ok(storageMap.has(RELOAD_STORAGE_KEY));

    // 3. Immediate repeat within 60s cooldown is suppressed (no infinite loop)
    await listeners.get('routeChangeError')(chunkErr, '/commander/cashier?tab=holds');
    assert.equal(assignedUrls.length, 1);

    cleanup();
    assert.equal(listeners.has('routeChangeError'), false);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
});
