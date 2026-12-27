import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  THEME_STORAGE_KEY,
  THEME_COOKIE_NAME,
  THEME_COOKIE_RESET_VALUE,
  VENUE_THEME_CACHE_KEY,
  HIGH_CONTRAST_STORAGE_KEY,
  NIGHT_DIM_STORAGE_KEY,
  TV_THEME_OVERRIDE_KEY,
  THEME_META_COLORS,
  normalizeThemeMode,
  normalizeThemeChoice,
  normalizeTimeZone,
  normalizeVenueThemeConfig,
  isWithinLightSchedule,
  describeAutoScheduleStatus,
  classifyThemeRoute,
  resolveEffectiveTheme,
  applyThemeToDocument,
  readThemeCookie,
  readStoredThemeMode,
  hasExplicitThemeOverride,
  writeStoredThemeMode,
  clearStoredThemeOverride,
  readHighContrast,
  writeHighContrast,
  readNightDim,
  writeNightDim,
  readTvThemeOverride,
  writeTvThemeOverride,
  readCachedVenueTheme,
  writeCachedVenueTheme,
  getThemeDiagnosticsSnapshot,
  buildThemeBootScript,
} from '../src/lib/commander/themeMode.js';

test('normalizes theme modes and venue configs safely with dark defaults', () => {
  assert.equal(normalizeThemeMode('light'), 'light');
  assert.equal(normalizeThemeMode('AUTO'), 'auto');
  assert.equal(normalizeThemeMode('garbage'), 'dark');
  assert.equal(normalizeThemeChoice('light'), 'light');
  assert.equal(normalizeThemeChoice('auto'), 'dark');

  const cfg = normalizeVenueThemeConfig({
    default_theme: 'light',
    kiosk_theme: 'dark',
    display_theme: 'follow',
    auto_schedule: { enabled: true, light_start: '08:00', dark_start: '19:30' },
  });
  assert.deepEqual(cfg, {
    default_theme: 'light',
    kiosk_theme: 'dark',
    display_theme: 'follow',
    auto_schedule: { enabled: true, light_start: '08:00', dark_start: '19:30' },
  });

  const dimCfg = normalizeVenueThemeConfig({ default_theme: 'dark', night_dim: true });
  assert.equal(dimCfg.night_dim, true);
});

test('evaluates daytime/nighttime venue schedules and status summaries in explicit timezone', () => {
  const schedule = { enabled: true, light_start: '07:00', dark_start: '18:00' };
  const daytime = new Date('2026-06-15T17:00:00Z'); // 12:00 PM America/Chicago
  const nighttime = new Date('2026-06-16T02:00:00Z'); // 9:00 PM America/Chicago
  assert.equal(isWithinLightSchedule(schedule, daytime, 'America/Chicago'), true);
  assert.equal(isWithinLightSchedule(schedule, nighttime, 'America/Chicago'), false);
  assert.equal(isWithinLightSchedule({ enabled: false, light_start: '07:00', dark_start: '18:00' }, daytime, 'America/Chicago'), false);

  const dayStatus = describeAutoScheduleStatus({ auto_schedule: schedule }, daytime, 'America/Chicago');
  assert.deepEqual(dayStatus, {
    enabled: true,
    effectiveNow: 'light',
    timeZone: 'America/Chicago',
    lightStart: '07:00',
    darkStart: '18:00',
    nextSwitchTheme: 'dark',
    nextSwitchTime: '18:00',
  });
  const nightStatus = describeAutoScheduleStatus({ auto_schedule: schedule }, nighttime, 'America/Chicago');
  assert.equal(nightStatus.effectiveNow, 'dark');
  assert.equal(nightStatus.nextSwitchTheme, 'light');
  assert.equal(nightStatus.nextSwitchTime, '07:00');
});

test('classifies TV, kiosk, public player, and staff routes accurately', () => {
  assert.equal(classifyThemeRoute('/commander/displays/waitlist'), 'tv');
  assert.equal(classifyThemeRoute('/commander/tournaments/abc/clock-display'), 'tv');
  assert.equal(classifyThemeRoute('/commander/kiosk'), 'kiosk');
  assert.equal(classifyThemeRoute('/commander/desk-display'), 'kiosk');
  assert.equal(classifyThemeRoute('/commander/check-in/123'), 'public');
  assert.equal(classifyThemeRoute('/commander/waitlist/status/42'), 'public');
  assert.equal(classifyThemeRoute('/commander/verify-receipt'), 'public');
  assert.equal(classifyThemeRoute('/commander/prefill'), 'public');
  assert.equal(classifyThemeRoute('/commander/dashboard'), 'staff');
  assert.equal(classifyThemeRoute('/commander/members'), 'staff');
});

test('resolves effective theme across staff, kiosk, TV (with per-TV override), and public routes', () => {
  const venueLight = { default_theme: 'light', kiosk_theme: 'follow', display_theme: 'dark' };
  assert.equal(resolveEffectiveTheme({ mode: 'dark', venueConfig: venueLight, routeKind: 'staff' }), 'dark');
  assert.equal(resolveEffectiveTheme({ mode: 'light', venueConfig: null, routeKind: 'staff' }), 'light');
  assert.equal(resolveEffectiveTheme({ mode: null, venueConfig: venueLight, routeKind: 'staff' }), 'light');
  // TV defaults dark unless per-TV hardware override, display_theme, or URL override applies
  assert.equal(resolveEffectiveTheme({ mode: 'light', venueConfig: venueLight, routeKind: 'tv' }), 'dark');
  assert.equal(resolveEffectiveTheme({ mode: 'dark', venueConfig: venueLight, routeKind: 'tv', tvDeviceOverride: 'light' }), 'light');
  assert.equal(resolveEffectiveTheme({ mode: 'light', venueConfig: { display_theme: 'light' }, routeKind: 'tv', tvDeviceOverride: 'dark' }), 'dark');
  assert.equal(resolveEffectiveTheme({ mode: 'dark', venueConfig: { display_theme: 'light' }, routeKind: 'tv' }), 'light');
  // URL query override beats per-TV hardware override too
  assert.equal(resolveEffectiveTheme({ mode: 'dark', routeKind: 'tv', tvDeviceOverride: 'dark', urlThemeOverride: 'light' }), 'light');
  // Kiosk override wins when explicitly set
  assert.equal(resolveEffectiveTheme({ mode: 'dark', venueConfig: { kiosk_theme: 'light' }, routeKind: 'kiosk' }), 'light');
  // Public player routes respect OS prefers-color-scheme when no explicit preference is saved
  assert.equal(resolveEffectiveTheme({ mode: null, osPrefersLight: true, routeKind: 'public' }), 'light');
  assert.equal(resolveEffectiveTheme({ mode: null, osPrefersLight: false, routeKind: 'public' }), 'dark');
});

test('builds syntactically valid zero-FOUC boot script using World Hub storage + cookie keys', () => {
  const script = buildThemeBootScript();
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes(THEME_STORAGE_KEY));
  assert.ok(script.includes(THEME_COOKIE_NAME));
  assert.ok(script.includes(THEME_COOKIE_RESET_VALUE));
  assert.ok(script.includes(TV_THEME_OVERRIDE_KEY));
  assert.ok(script.includes(HIGH_CONTRAST_STORAGE_KEY));
  assert.ok(script.includes(NIGHT_DIM_STORAGE_KEY));
  assert.ok(script.includes('/commander/verify-receipt'));
  assert.ok(script.includes('/commander/prefill'));
  assert.ok(script.includes('/commander/desk-display'));
  assert.ok(script.includes(THEME_META_COLORS.light));
  assert.ok(script.includes(THEME_META_COLORS.dark));
});

test('ThemeModeToggle refreshes cross-subdomain state on tab focus and visibilitychange', () => {
  const toggleSrc = fs.readFileSync(new URL('../src/components/commander/shared/ThemeModeToggle.jsx', import.meta.url), 'utf8');
  assert.match(toggleSrc, /addEventListener\('focus'/);
  assert.match(toggleSrc, /addEventListener\('visibilitychange'/);
});

test('CommanderLayout, ConnectionPill, and ErrorBoundary wire theme-safe tokens', () => {
  const layout = fs.readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');
  assert.match(layout, /(?:import ThemeModeToggle from '\.\/ThemeModeToggle'|lazy\(\(\) => import\('\.\/ThemeModeToggle'\)\))/);
  assert.match(layout, /<ThemeModeToggle(?:Lazy)?\s*\/>/);
  assert.match(layout, /data-offline-banner/);
  assert.match(layout, /cmd-status-banner--warning/);
  assert.match(layout, /(?:cmd-club-page-modal|cmd-clubpage__card)/);

  const pill = fs.readFileSync(new URL('../src/components/commander/shared/ConnectionPill.jsx', import.meta.url), 'utf8');
  assert.match(pill, /cmd-connection-pill/);
  assert.match(pill, /var\(--sd-text/);

  const errBoundary = fs.readFileSync(new URL('../src/components/commander/shared/CommanderErrorBoundary.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(errBoundary, /hover:bg-\[#132240\]/);
});

test('cookie precedence, clearStoredThemeOverride, highContrast, nightDim, tvDeviceOverride, and diagnostics work cleanly', () => {
  const store = new Map([[THEME_STORAGE_KEY, 'light']]);
  const cookieWrites = [];
  const prevDoc = globalThis.document;
  const prevLS = globalThis.localStorage;
  const prevWin = globalThis.window;
  try {
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    const root = { dataset: {}, style: {} };
    let cookieVal = `${THEME_COOKIE_NAME}=dark`;
    globalThis.document = {
      get cookie() { return cookieVal; },
      set cookie(v) {
        cookieWrites.push(v);
        if (v.includes('Max-Age=0')) cookieVal = '';
        else {
          const pair = v.split(';')[0];
          cookieVal = pair;
        }
      },
      documentElement: root,
    };
    globalThis.window = {
      location: { hostname: 'commander.smarter.poker', protocol: 'https:', pathname: '/commander/dashboard' },
      dispatchEvent: () => {},
    };

    assert.equal(readStoredThemeMode(), 'dark');
    assert.equal(hasExplicitThemeOverride(), true);
    assert.equal(store.get(THEME_STORAGE_KEY), 'dark');

    clearStoredThemeOverride();
    assert.equal(readStoredThemeMode(), null);
    assert.equal(hasExplicitThemeOverride(), false);
    assert.equal(store.has(THEME_STORAGE_KEY), false);
    assert.ok(
      cookieWrites.some((c) => c.includes(`${THEME_COOKIE_NAME}=${THEME_COOKIE_RESET_VALUE}`) && c.includes('Domain=.smarter.poker')),
      'clearStoredThemeOverride must write cross-subdomain reset sentinel so sibling subdomains purge stale localStorage'
    );

    // Simulate sibling subdomain still having stale localStorage='light' while reset sentinel cookie is present
    store.set(THEME_STORAGE_KEY, 'light');
    assert.equal(readStoredThemeMode(), null);
    assert.equal(store.has(THEME_STORAGE_KEY), false, 'sp_theme=reset sentinel must purge stale localStorage');

    writeStoredThemeMode('light');
    assert.equal(readStoredThemeMode(), 'light');

    assert.equal(readHighContrast(), false);
    writeHighContrast(true);
    assert.equal(readHighContrast(), true);
    assert.equal(store.get(HIGH_CONTRAST_STORAGE_KEY), '1');
    assert.equal(root.dataset.sdContrast, 'high');

    assert.equal(readNightDim(), false);
    writeNightDim(true);
    assert.equal(readNightDim(), true);
    assert.equal(store.get(NIGHT_DIM_STORAGE_KEY), '1');

    // High-contrast suppresses nightDim in applyThemeToDocument and diagnostics
    applyThemeToDocument('dark', 'dark', { highContrast: true, nightDim: true });
    assert.equal(root.dataset.sdContrast, 'high');
    assert.equal(root.dataset.sdNightDim, undefined);

    assert.equal(readTvThemeOverride(), null);
    writeTvThemeOverride('light');
    assert.equal(readTvThemeOverride(), 'light');
    writeTvThemeOverride('follow');
    assert.equal(readTvThemeOverride(), null);

    const diag = getThemeDiagnosticsSnapshot('/commander/dashboard');
    assert.equal(diag.storedOverride, 'light');
    assert.equal(diag.hasExplicitOverride, true);
    assert.equal(diag.highContrast, true);
    assert.equal(diag.nightDim, false, 'highContrast suppresses nightDim in diagnostics');
    assert.equal(diag.routeKind, 'staff');

    writeHighContrast(false);
    applyThemeToDocument('dark', 'dark', { highContrast: false, nightDim: true });
    assert.equal(root.dataset.sdNightDim, 'true');
    assert.equal(getThemeDiagnosticsSnapshot('/commander/dashboard').nightDim, true);
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLS;
    globalThis.window = prevWin;
  }
});

test('writeCachedVenueTheme preserves validated room time_zone while normalizeVenueThemeConfig stays 4-key', () => {
  assert.equal(normalizeTimeZone('America/Chicago'), 'America/Chicago');
  assert.equal(normalizeTimeZone('Not/A_Real_Zone'), null);
  assert.equal(normalizeTimeZone(123), null);

  const store = new Map();
  const prevLS = globalThis.localStorage;
  try {
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    };
    const saved = writeCachedVenueTheme(
      { default_theme: 'light', auto_schedule: { enabled: true, light_start: '07:00', dark_start: '18:00' } },
      'America/New_York'
    );
    assert.equal(saved.time_zone, 'America/New_York');
    const readBack = readCachedVenueTheme();
    assert.equal(readBack.time_zone, 'America/New_York');
    assert.equal(readBack.default_theme, 'light');
    assert.equal('time_zone' in normalizeVenueThemeConfig(readBack), false);
  } finally {
    globalThis.localStorage = prevLS;
  }
});

test('buildThemeBootScript matches resolveEffectiveTheme 100% across routes, cookie precedence, ?theme=reset, per-TV overrides, night_dim, and auto_schedule', () => {
  const script = buildThemeBootScript();

  function runBoot({
    pathname,
    search = '',
    cookie = '',
    lsTheme = null,
    venue = null,
    tvOverride = null,
    highContrast = false,
    nightDim = false,
    osPrefersLight = false,
    nowIso = '2026-06-15T17:00:00Z',
  }) {
    const store = new Map();
    if (lsTheme !== null) store.set(THEME_STORAGE_KEY, lsTheme);
    if (venue !== null) store.set(VENUE_THEME_CACHE_KEY, JSON.stringify(venue));
    if (tvOverride !== null) store.set(TV_THEME_OVERRIDE_KEY, tvOverride);
    if (highContrast) store.set(HIGH_CONTRAST_STORAGE_KEY, '1');
    if (nightDim) store.set(NIGHT_DIM_STORAGE_KEY, '1');
    const root = { dataset: {}, style: {} };
    const meta = { content: '#040D18', setAttribute(k, v) { if (k === 'content') this.content = v; } };
    let cookieVal = cookie;
    const cookieWrites = [];
    let replacedUrl = null;
    const FixedDate = class extends Date {
      constructor(...args) { super(...(args.length ? args : [nowIso])); }
    };
    const sandbox = {
      Date: FixedDate,
      Intl,
      URLSearchParams,
      location: { pathname, search, hash: '', hostname: 'commander.smarter.poker', protocol: 'https:' },
      history: { replaceState: (_s, _t, u) => { replacedUrl = u; } },
      document: {
        get cookie() { return cookieVal; },
        set cookie(v) {
          cookieWrites.push(v);
          if (v.includes('Max-Age=0')) cookieVal = '';
          else cookieVal = v.split(';')[0];
        },
        documentElement: root,
        querySelector: () => meta,
      },
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
      },
      window: {
        matchMedia: () => ({ matches: osPrefersLight }),
      },
    };
    vm.runInNewContext(script, sandbox);
    return {
      sdTheme: root.dataset.sdTheme,
      sdThemeMode: root.dataset.sdThemeMode,
      sdContrast: root.dataset.sdContrast || null,
      sdNightDim: root.dataset.sdNightDim || null,
      meta: meta.content,
      lsAfter: store.has(THEME_STORAGE_KEY) ? store.get(THEME_STORAGE_KEY) : null,
      cookieWrites,
      replacedUrl,
    };
  }

  const daytimeIso = '2026-06-15T17:00:00Z'; // 12:00 PM America/Chicago
  const nighttimeIso = '2026-06-16T02:00:00Z'; // 9:00 PM America/Chicago
  const schedVenue = {
    default_theme: 'dark',
    kiosk_theme: 'follow',
    display_theme: 'dark',
    auto_schedule: { enabled: true, light_start: '07:00', dark_start: '18:00' },
    time_zone: 'America/Chicago',
  };

  // ?theme=reset writes sp_theme=reset sentinel, clears localStorage, strips query param, and falls back to venue default
  const resetRes = runBoot({
    pathname: '/commander/dashboard',
    search: '?theme=reset&tab=floor',
    cookie: `${THEME_COOKIE_NAME}=light`,
    lsTheme: 'light',
    venue: { default_theme: 'dark' },
  });
  assert.equal(resetRes.sdTheme, 'dark');
  assert.equal(resetRes.lsAfter, null);
  assert.equal(resetRes.replacedUrl, '/commander/dashboard?tab=floor');
  assert.ok(
    resetRes.cookieWrites.some((c) => c.includes(`${THEME_COOKIE_NAME}=${THEME_COOKIE_RESET_VALUE}`) && c.includes('Domain=.smarter.poker')),
    'boot script ?theme=reset must write cross-subdomain sentinel cookie'
  );

  // Incoming sp_theme=reset sentinel cookie from sibling subdomain purges stale localStorage
  const sentinelPurge = runBoot({
    pathname: '/commander/dashboard',
    cookie: `${THEME_COOKIE_NAME}=${THEME_COOKIE_RESET_VALUE}`,
    lsTheme: 'light',
    venue: { default_theme: 'dark' },
  });
  assert.equal(sentinelPurge.sdTheme, 'dark');
  assert.equal(sentinelPurge.lsAfter, null);

  // Pre-paint high-contrast boot & suppression of night_dim when highContrast is active
  const hcLight = runBoot({ pathname: '/commander/dashboard', lsTheme: 'light', highContrast: true });
  assert.equal(hcLight.sdTheme, 'light');
  assert.equal(hcLight.sdContrast, 'high');
  assert.equal(hcLight.sdNightDim, null);
  const hcBeatsDim = runBoot({ pathname: '/commander/dashboard', lsTheme: 'dark', highContrast: true, nightDim: true });
  assert.equal(hcBeatsDim.sdTheme, 'dark');
  assert.equal(hcBeatsDim.sdContrast, 'high');
  assert.equal(hcBeatsDim.sdNightDim, null);

  // /commander/verify-receipt and /commander/prefill are natively classified as public (honors OS light preference)
  const verifyPublic = runBoot({ pathname: '/commander/verify-receipt', osPrefersLight: true });
  assert.equal(verifyPublic.sdTheme, 'light');
  const prefillPublic = runBoot({ pathname: '/commander/prefill', osPrefersLight: true });
  assert.equal(prefillPublic.sdTheme, 'light');

  // Night dim activates ONLY in dark mode without highContrast, never in light mode
  const dimDark = runBoot({ pathname: '/commander/dashboard', lsTheme: 'dark', nightDim: true });
  assert.equal(dimDark.sdTheme, 'dark');
  assert.equal(dimDark.sdNightDim, 'true');
  const dimLight = runBoot({ pathname: '/commander/dashboard', lsTheme: 'light', nightDim: true });
  assert.equal(dimLight.sdTheme, 'light');
  assert.equal(dimLight.sdNightDim, null);
  const dimVenueTv = runBoot({ pathname: '/commander/displays/waitlist', venue: { display_theme: 'dark', night_dim: true } });
  assert.equal(dimVenueTv.sdNightDim, 'true');

  const cases = [
    { pathname: '/commander/dashboard', cookie: `${THEME_COOKIE_NAME}=dark`, lsTheme: 'light', expectedMode: 'dark' },
    { pathname: '/commander/dashboard', cookie: `${THEME_COOKIE_NAME}=light`, lsTheme: 'dark', expectedMode: 'light' },
    { pathname: '/commander/dashboard', lsTheme: 'auto', venue: schedVenue, osPrefersLight: false, nowIso: daytimeIso },
    { pathname: '/commander/dashboard', lsTheme: 'auto', venue: schedVenue, osPrefersLight: true, nowIso: nighttimeIso },
    { pathname: '/commander/dashboard', venue: schedVenue, osPrefersLight: false, nowIso: daytimeIso },
    { pathname: '/commander/dashboard', venue: schedVenue, osPrefersLight: true, nowIso: nighttimeIso },
    { pathname: '/commander/displays/waitlist', cookie: `${THEME_COOKIE_NAME}=light`, venue: schedVenue, nowIso: daytimeIso },
    { pathname: '/commander/displays/waitlist', tvOverride: 'light', venue: schedVenue },
    { pathname: '/commander/displays/waitlist', tvOverride: 'dark', venue: { ...schedVenue, display_theme: 'light' } },
    { pathname: '/commander/displays/waitlist', search: '?theme=light', tvOverride: 'dark', cookie: `${THEME_COOKIE_NAME}=dark` },
    { pathname: '/commander/displays/waitlist', venue: { ...schedVenue, display_theme: 'light' } },
    { pathname: '/commander/displays/waitlist', lsTheme: 'auto', venue: { ...schedVenue, display_theme: 'follow' }, osPrefersLight: false, nowIso: daytimeIso },
    { pathname: '/commander/displays/waitlist', lsTheme: 'auto', venue: { ...schedVenue, display_theme: 'follow' }, osPrefersLight: true, nowIso: nighttimeIso },
    { pathname: '/commander/kiosk', cookie: `${THEME_COOKIE_NAME}=light`, venue: { ...schedVenue, kiosk_theme: 'dark' } },
    { pathname: '/commander/kiosk', cookie: `${THEME_COOKIE_NAME}=dark`, venue: { ...schedVenue, kiosk_theme: 'light' } },
    { pathname: '/commander/desk-display', cookie: `${THEME_COOKIE_NAME}=light`, venue: { ...schedVenue, kiosk_theme: 'dark' } },
    { pathname: '/commander/desk-display', cookie: `${THEME_COOKIE_NAME}=dark`, venue: { ...schedVenue, kiosk_theme: 'light' } },
    { pathname: '/commander/desk-display', lsTheme: 'auto', venue: { ...schedVenue, kiosk_theme: 'follow' }, osPrefersLight: false, nowIso: daytimeIso },
    { pathname: '/commander/desk-display', lsTheme: 'auto', venue: { ...schedVenue, kiosk_theme: 'follow' }, osPrefersLight: true, nowIso: nighttimeIso },
    { pathname: '/commander/lobby', osPrefersLight: true },
    { pathname: '/commander/lobby', osPrefersLight: false, venue: { default_theme: 'light' } },
    { pathname: '/commander/lobby', cookie: `${THEME_COOKIE_NAME}=dark`, osPrefersLight: true },
  ];

  for (const c of cases) {
    const boot = runBoot(c);
    const cookieMatch = c.cookie?.match(new RegExp(`${THEME_COOKIE_NAME}=(light|dark|auto)`));
    const effectiveMode = cookieMatch ? cookieMatch[1] : (c.lsTheme || null);
    const q = new URLSearchParams(c.search || '').get('theme');
    const expected = resolveEffectiveTheme({
      mode: effectiveMode,
      venueConfig: c.venue || null,
      osPrefersLight: Boolean(c.osPrefersLight),
      routeKind: classifyThemeRoute(c.pathname),
      urlThemeOverride: q === 'light' || q === 'dark' ? q : null,
      tvDeviceOverride: c.tvOverride || null,
      nowDate: new Date(c.nowIso || daytimeIso),
      timeZone: c.venue?.time_zone || null,
    });
    assert.equal(boot.sdTheme, expected, `boot vs resolve mismatch for ${JSON.stringify(c)}`);
    assert.equal(boot.meta, THEME_META_COLORS[expected]);
    if (c.expectedMode) {
      assert.equal(boot.lsAfter, c.expectedMode);
    }
  }
});

test('readThemeCookie and readStoredThemeMode ignore malformed percent-encoded cookies without throwing URIError', () => {
  const prevDoc = globalThis.document;
  const prevLS = globalThis.localStorage;
  try {
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    globalThis.document = { cookie: `${THEME_COOKIE_NAME}=%; ${THEME_COOKIE_NAME}=%E0%A4%A` };
    assert.equal(readThemeCookie(), null);
    assert.equal(readStoredThemeMode(), null);

    // Malformed entry followed by a valid entry must skip the malformed one and return the valid one
    globalThis.document = { cookie: `${THEME_COOKIE_NAME}=%; ${THEME_COOKIE_NAME}=light` };
    assert.equal(readThemeCookie(), 'light');
    assert.equal(readStoredThemeMode(), 'light');
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLS;
  }
});
