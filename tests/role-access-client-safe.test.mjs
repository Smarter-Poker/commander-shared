// Role and route access is a pure module (2026-11-28). CommanderLayout runs in
// the browser on every staff page; importing canRoleAccessRoute from
// lib/commander/auth.js pulled that server module (node crypto in the
// consumer's hardened copy, @supabase/auth-helpers-nextjs) into the client
// bundle: about 125 kB of First Load JS per page in Club Commander.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('roleAccess.js imports nothing', () => {
  const src = read('src/lib/commander/roleAccess.js');
  assert.doesNotMatch(src, /^\s*import\b/m);
  assert.doesNotMatch(src, /require\(/);
  for (const name of ['COMP_ROLES', 'DEFAULT_PERMISSIONS', 'SENSITIVE_ROUTES', 'isSensitiveRoute', 'ROLE_ROUTE_ACCESS', 'canRoleAccessRoute', 'getEffectivePermissions']) {
    assert.match(src, new RegExp(`export (const|function) ${name}\\b`));
  }
});

test('auth.js re-exports roleAccess and CommanderLayout imports the pure module', () => {
  assert.match(read('src/lib/commander/auth.js'), /\} from '\.\/roleAccess';/);
  const layout = read('src/components/commander/shared/CommanderLayout.jsx');
  assert.match(layout, /from '\.\.\/\.\.\/\.\.\/lib\/commander\/roleAccess'/);
  assert.doesNotMatch(layout, /from '\.\.\/\.\.\/\.\.\/lib\/commander\/auth'/);
});

test('canRoleAccessRoute still answers as before', async () => {
  const { canRoleAccessRoute, isSensitiveRoute } = await import('../src/lib/commander/roleAccess.js');
  assert.equal(canRoleAccessRoute('owner', '/commander/cashier'), true);
  assert.equal(typeof isSensitiveRoute('/commander/settings'), 'boolean');
});

test('floor roles reach the screens their lists link to', async () => {
  const { canRoleAccessRoute } = await import('../src/lib/commander/roleAccess.js');
  for (const role of ['floor', 'dualrate']) {
    assert.equal(canRoleAccessRoute(role, '/commander/td/abc/clock'), true);
    assert.equal(canRoleAccessRoute(role, '/commander/td/abc'), true);
    assert.equal(canRoleAccessRoute(role, '/commander/table/abc'), true);
    assert.equal(canRoleAccessRoute(role, '/commander/reports'), false);
    assert.equal(canRoleAccessRoute(role, '/commander/staff'), false);
  }
  for (const role of ['dealer', 'cashier', 'brush', 'security']) {
    assert.equal(canRoleAccessRoute(role, '/commander/td/abc'), false);
    assert.equal(canRoleAccessRoute(role, '/commander/table/abc'), false);
  }
});

test('unlocking a sensitive section unlocks its sub-pages', async () => {
  const { sensitiveRootFor } = await import('../src/lib/commander/roleAccess.js');
  assert.equal(sensitiveRootFor('/commander/reports/revenue?range=today'), '/commander/reports');
  assert.equal(sensitiveRootFor('/commander/reports'), '/commander/reports');
  assert.equal(sensitiveRootFor('/commander/reportsx'), null);
  assert.equal(sensitiveRootFor('/commander/cashier'), null);
  const layout = read('src/components/commander/shared/CommanderLayout.jsx');
  assert.match(layout, /sessionStorage\.getItem\(`pin_unlock_\$\{sensitiveRoot\}`\)/);
  assert.match(layout, /sessionStorage\.setItem\(`pin_unlock_\$\{unlockedRoot\}`, 'true'\)/);
});
