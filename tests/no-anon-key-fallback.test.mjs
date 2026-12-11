// No shared server module falls back from the server key to the anon key
// (2026-12-11, security wave 2; the patch was drafted 2026-12-09 in Club
// Commander docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch).
//
// Five modules built their database client with
//   process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
// (supabaseServerClient.createClient with no key, commander/audit,
// commander/auth, commander/tournamentAutoBreak, home-games/rpcBridge). With
// the server key missing, every query silently ran as the public anon role:
// reads came back empty, writes were refused, and the apps reported "not
// found" instead of a server fault. Each now calls requireServiceRoleKey at
// call time: the key, or a logged ServiceRoleKeyMissingError
// (code SERVICE_ROLE_KEY_MISSING). Fails on the base tree (5 offenders).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FALLBACK = /SERVICE_ROLE_KEY['"]?\s*\)?\s*\|\|[^;,{}]{0,160}?ANON_KEY|ANON_KEY['"]?\s*\)?\s*\|\|[^;,{}]{0,160}?SERVICE_ROLE_KEY/;
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(jsx?|mjs|cjs|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

test('no file under src falls back from the server key to the anon key', () => {
  const offenders = walk(join(root, 'src'))
    .filter((file) => FALLBACK.test(stripComments(readFileSync(file, 'utf8'))))
    .map((file) => relative(root, file));
  assert.deepEqual(offenders, []);
});

test('the five modules that had the fallback ask requireServiceRoleKey at call time', () => {
  for (const file of ['src/lib/supabaseServerClient.js', 'src/lib/commander/audit.js', 'src/lib/commander/auth.js',
    'src/lib/commander/tournamentAutoBreak.js', 'src/lib/home-games/rpcBridge.js']) {
    const src = readFileSync(join(root, file), 'utf8');
    assert.match(src, /function requireServiceRoleKey\(label\)/, `${file} defines requireServiceRoleKey`);
    assert.match(src, /code = 'SERVICE_ROLE_KEY_MISSING'/, `${file} throws a recognisable error`);
    // Never at module load: a build with no secrets must still import the file.
    assert.doesNotMatch(src, /^(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*requireServiceRoleKey\(/m, `${file} reads the key at import`);
  }
});

test('the scan recognises the fallback shapes it guards against', () => {
  assert.ok(FALLBACK.test('const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;'));
  assert.ok(FALLBACK.test("x(process.env.SUPABASE_SERVICE_ROLE_KEY ||\n  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-key')"));
  assert.ok(!FALLBACK.test('const key = requireServiceRoleKey("x");'));
  assert.ok(walk(join(root, 'src')).length > 50, 'the walk really reads the tree');
});
