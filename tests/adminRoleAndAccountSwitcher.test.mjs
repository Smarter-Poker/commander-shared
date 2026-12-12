import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  COMP_ROLES,
  DEFAULT_PERMISSIONS,
  ROLE_ROUTE_ACCESS,
  canRoleAccessRoute,
  getEffectivePermissions,
} from '../src/lib/commander/roleAccess.js';

const here = dirname(fileURLToPath(import.meta.url));

test('admin role has manager-equivalent route access and permissions', () => {
  assert.deepEqual(ROLE_ROUTE_ACCESS.admin, ['*']);
  assert.equal(canRoleAccessRoute('admin', '/commander/floor-calls'), true);
  assert.equal(canRoleAccessRoute('admin', '/commander/tables'), true);
  assert.equal(canRoleAccessRoute('admin', '/commander/settings'), true);
  assert.equal(COMP_ROLES.includes('admin'), true);
  assert.deepEqual(DEFAULT_PERMISSIONS.admin, DEFAULT_PERMISSIONS.manager);
  assert.equal(getEffectivePermissions({ role: 'admin' }).manage_games, true);
});

test('AccountSwitcher uses Title Case for the active club suffix', () => {
  const src = readFileSync(join(here, '../src/components/commander/shared/AccountSwitcher.jsx'), 'utf8');
  assert.match(src, /' \(Current\)'/);
  assert.doesNotMatch(src, /' \(current\)'/);
});
