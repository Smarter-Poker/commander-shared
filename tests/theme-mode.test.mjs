import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  THEME_STORAGE_KEY,
  THEME_COOKIE_NAME,
  THEME_META_COLORS,
  normalizeThemeMode,
  normalizeThemeChoice,
  normalizeVenueThemeConfig,
  isWithinLightSchedule,
  classifyThemeRoute,
  resolveEffectiveTheme,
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
