import test from 'node:test';
import assert from 'node:assert/strict';
import { TIERS, TIER_NAMES, hasFeature, getMinimumTier } from '../src/lib/commander/tierConfig.js';

test('hard_stop feature is enabled exclusively for charity accounts', () => {
  assert.equal(TIERS[TIER_NAMES.CHARITY].features.hard_stop, true);
  assert.equal(TIERS[TIER_NAMES.CLUB].features.hard_stop, false);
  assert.equal(TIERS[TIER_NAMES.HOME_GAME].features.hard_stop, false);

  assert.equal(hasFeature('charity', 'hard_stop'), true);
  assert.equal(hasFeature('club', 'hard_stop'), false);
  assert.equal(hasFeature('enterprise', 'hard_stop'), false);
  assert.equal(hasFeature('pro', 'hard_stop'), false);
  assert.equal(hasFeature('home_game', 'hard_stop'), false);
  assert.equal(hasFeature(null, 'hard_stop'), false);
  assert.equal(getMinimumTier('hard_stop'), TIER_NAMES.CHARITY);
});
