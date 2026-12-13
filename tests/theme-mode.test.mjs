import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  THEME_STORAGE_KEY,
  THEME_COOKIE_NAME,
  VENUE_THEME_CACHE_KEY,
  THEME_META_COLORS,
  normalizeThemeMode,
  normalizeThemeChoice,
  normalizeTimeZone,
  normalizeVenueThemeConfig,
  isWithinLightSchedule,
  classifyThemeRoute,
  resolveEffectiveTheme,
  readStoredThemeMode,
  readCachedVenueTheme,
  writeCachedVenueTheme,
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
});

test('evaluates daytime/nighttime venue schedules in explicit timezone', () => {
  const schedule = { enabled: true, light_start: '07:00', dark_start: '18:00' };
  // 2026-06-15T17:00:00Z = 12:00 PM America/Chicago (daytime -> light)
  assert.equal(isWithinLightSchedule(schedule, new Date('2026-06-15T17:00:00Z'), 'America/Chicago'), true);
  // 2026-06-16T02:00:00Z = 9:00 PM America/Chicago (night -> dark)
  assert.equal(isWithinLightSchedule(schedule, new Date('2026-06-16T02:00:00Z'), 'America/Chicago'), false);
  assert.equal(isWithinLightSchedule({ enabled: false, light_start: '07:00', dark_start: '18:00' }, new Date('2026-06-15T17:00:00Z'), 'America/Chicago'), false);
});

test('classifies TV, kiosk, public player, and staff routes accurately', () => {
  assert.equal(classifyThemeRoute('/commander/displays/waitlist'), 'tv');
  assert.equal(classifyThemeRoute('/commander/tournaments/abc/clock-display'), 'tv');
  assert.equal(classifyThemeRoute('/commander/kiosk'), 'kiosk');
  assert.equal(classifyThemeRoute('/commander/check-in/123'), 'public');
  assert.equal(classifyThemeRoute('/commander/waitlist/status/42'), 'public');
  assert.equal(classifyThemeRoute('/commander/dashboard'), 'staff');
  assert.equal(classifyThemeRoute('/commander/members'), 'staff');
});

test('resolves effective theme across staff, kiosk, TV, and public routes', () => {
  const venueLight = { default_theme: 'light', kiosk_theme: 'follow', display_theme: 'dark' };
  // Staff explicit choice always wins over venue default
  assert.equal(resolveEffectiveTheme({ mode: 'dark', venueConfig: venueLight, routeKind: 'staff' }), 'dark');
  assert.equal(resolveEffectiveTheme({ mode: 'light', venueConfig: null, routeKind: 'staff' }), 'light');
  // No user override inherits venue default
  assert.equal(resolveEffectiveTheme({ mode: null, venueConfig: venueLight, routeKind: 'staff' }), 'light');
  // TV displays stay dark by default unless explicitly set light or follow
  assert.equal(resolveEffectiveTheme({ mode: 'light', venueConfig: venueLight, routeKind: 'tv' }), 'dark');
  assert.equal(resolveEffectiveTheme({ mode: 'dark', venueConfig: { display_theme: 'light' }, routeKind: 'tv' }), 'light');
  // Kiosk override wins when explicitly set
  assert.equal(resolveEffectiveTheme({ mode: 'dark', venueConfig: { kiosk_theme: 'light' }, routeKind: 'kiosk' }), 'light');
  // Public player routes respect OS prefers-color-scheme when no explicit preference is saved
  assert.equal(resolveEffectiveTheme({ mode: null, osPrefersLight: true, routeKind: 'public' }), 'light');
  assert.equal(resolveEffectiveTheme({ mode: null, osPrefersLight: false, routeKind: 'public' }), 'dark');
  // URL query override wins everywhere
  assert.equal(resolveEffectiveTheme({ mode: 'dark', urlThemeOverride: 'light', routeKind: 'tv' }), 'light');
});

test('builds syntactically valid zero-FOUC boot script using World Hub storage + cookie keys', () => {
  const script = buildThemeBootScript();
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes(THEME_STORAGE_KEY));
  assert.ok(script.includes(THEME_COOKIE_NAME));
  assert.ok(script.includes(THEME_META_COLORS.light));
  assert.ok(script.includes(THEME_META_COLORS.dark));
});

test('CommanderLayout mounts ThemeModeToggle inside the hamburger menu drawer', () => {
  const layout = fs.readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');
  assert.match(layout, /import ThemeModeToggle from '\.\/ThemeModeToggle'/);
  assert.match(layout, /<ThemeModeToggle\s*\/>/);
});

test('cross-subdomain sp_theme cookie outranks stale origin-local localStorage and syncs it', () => {
  const store = new Map([[THEME_STORAGE_KEY, 'light']]);
  const prevDoc = globalThis.document;
  const prevLS = globalThis.localStorage;
  try {
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    };
    globalThis.document = { cookie: `${THEME_COOKIE_NAME}=dark` };
    assert.equal(readStoredThemeMode(), 'dark');
    assert.equal(store.get(THEME_STORAGE_KEY), 'dark');

    // Without a cookie, falls back cleanly to localStorage
    globalThis.document = { cookie: '' };
    store.set(THEME_STORAGE_KEY, 'light');
    assert.equal(readStoredThemeMode(), 'light');
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLS;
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

test('buildThemeBootScript matches resolveEffectiveTheme 100% across routes, cookie precedence, and auto_schedule', () => {
  const script = buildThemeBootScript();

  function runBoot({ pathname, search = '', cookie = '', lsTheme = null, venue = null, osPrefersLight = false, nowIso = '2026-06-15T17:00:00Z' }) {
    const store = new Map();
    if (lsTheme !== null) store.set(THEME_STORAGE_KEY, lsTheme);
    if (venue !== null) store.set(VENUE_THEME_CACHE_KEY, JSON.stringify(venue));
    const root = { dataset: {}, style: {} };
    const meta = { content: '#040D18', setAttribute(k, v) { if (k === 'content') this.content = v; } };
    const FixedDate = class extends Date {
      constructor(...args) { super(...(args.length ? args : [nowIso])); }
    };
    const sandbox = {
      Date: FixedDate,
      Intl,
      URLSearchParams,
      location: { pathname, search },
      document: {
        cookie,
        documentElement: root,
        querySelector: () => meta,
      },
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
      },
      window: {
        matchMedia: () => ({ matches: osPrefersLight }),
      },
    };
    vm.runInNewContext(script, sandbox);
    return { sdTheme: root.dataset.sdTheme, sdThemeMode: root.dataset.sdThemeMode, meta: meta.content, lsAfter: store.get(THEME_STORAGE_KEY) };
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

  const cases = [
    // Cross-subdomain cookie beats stale localStorage
    { pathname: '/commander/dashboard', cookie: `${THEME_COOKIE_NAME}=dark`, lsTheme: 'light', expectedMode: 'dark' },
    { pathname: '/commander/dashboard', cookie: `${THEME_COOKIE_NAME}=light`, lsTheme: 'dark', expectedMode: 'light' },
    // Auto schedule daytime vs nighttime in explicit room timezone (even when OS disagrees)
    { pathname: '/commander/dashboard', lsTheme: 'auto', venue: schedVenue, osPrefersLight: false, nowIso: daytimeIso },
    { pathname: '/commander/dashboard', lsTheme: 'auto', venue: schedVenue, osPrefersLight: true, nowIso: nighttimeIso },
    // Unset mode with auto_schedule enabled
    { pathname: '/commander/dashboard', venue: schedVenue, osPrefersLight: false, nowIso: daytimeIso },
    { pathname: '/commander/dashboard', venue: schedVenue, osPrefersLight: true, nowIso: nighttimeIso },
    // TV display isolation, explicit light, follow + auto_schedule, and URL override
    { pathname: '/commander/displays/waitlist', cookie: `${THEME_COOKIE_NAME}=light`, venue: schedVenue, nowIso: daytimeIso },
    { pathname: '/commander/displays/waitlist', search: '?theme=light', cookie: `${THEME_COOKIE_NAME}=dark` },
    { pathname: '/commander/displays/waitlist', venue: { ...schedVenue, display_theme: 'light' } },
    { pathname: '/commander/displays/waitlist', lsTheme: 'auto', venue: { ...schedVenue, display_theme: 'follow' }, osPrefersLight: false, nowIso: daytimeIso },
    { pathname: '/commander/displays/waitlist', lsTheme: 'auto', venue: { ...schedVenue, display_theme: 'follow' }, osPrefersLight: true, nowIso: nighttimeIso },
    // Kiosk explicit override vs follow
    { pathname: '/commander/kiosk', cookie: `${THEME_COOKIE_NAME}=light`, venue: { ...schedVenue, kiosk_theme: 'dark' } },
    { pathname: '/commander/kiosk', cookie: `${THEME_COOKIE_NAME}=dark`, venue: { ...schedVenue, kiosk_theme: 'light' } },
    // Public routes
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
