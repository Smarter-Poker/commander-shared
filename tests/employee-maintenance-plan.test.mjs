import assert from 'node:assert/strict';
import test from 'node:test';
import { canAccessRoute, getMinimumTier, NAV_ROUTE_FEATURES } from '../src/lib/commander/tierConfig.js';

test('Employee Maintenance is available on every plan, including Home Game', () => {
  const route = '/commander/staff';
  for (const tier of ['home_game', 'charity', 'club']) {
    assert.equal(canAccessRoute(tier, route), true, tier);
  }
  assert.equal(getMinimumTier(NAV_ROUTE_FEATURES[route]), 'home_game');
});

test('Home Game does not include staff scheduling or other higher-plan operations', () => {
  for (const route of ['/commander/schedule', '/commander/shift-handoff', '/commander/poker-room']) {
    assert.equal(canAccessRoute('home_game', route), false, route);
    assert.equal(canAccessRoute('charity', route), true, route);
  }
});
