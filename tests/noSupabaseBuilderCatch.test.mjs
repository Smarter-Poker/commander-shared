import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const SRC_ROOT = new URL('../src', import.meta.url).pathname;

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|cjs|ts|tsx)$/.test(ent.name)) out.push(full);
  }
  return out;
}

const POSTGREST_TAIL_RE = /^(from|rpc|select|insert|update|upsert|delete|single|maybeSingle|csv|geojson|explain|eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|containedBy|rangeGt|rangeGte|rangeLt|rangeLte|rangeAdjacent|overlaps|textSearch|match|not|or|filter|order|limit|range|abortSignal|returns|throwOnError)$/;

test('no file in commander-shared chains .catch() or .finally() directly on a Supabase Postgrest query builder', () => {
  const violations = [];
  for (const file of walk(SRC_ROOT)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const mCall = lines[i].match(/\.(catch|finally)\s*\(/);
      if (!mCall) continue;
      const chunk = lines.slice(Math.max(0, i - 30), i + 1).join('\n');
      const idx = chunk.lastIndexOf(mCall[0]);
      const before = chunk.slice(0, idx).trimEnd();
      if (!before.endsWith(')')) continue;
      let depth = 0;
      let j = before.length - 1;
      for (; j >= 0; j--) {
        if (before[j] === ')') depth++;
        else if (before[j] === '(') {
          depth--;
          if (depth === 0) break;
        }
      }
      const head = before.slice(Math.max(0, j - 48), j);
      const mMethod = head.match(/\.([A-Za-z0-9_]+)\s*$/);
      if (mMethod && POSTGREST_TAIL_RE.test(mMethod[1])) {
        violations.push(`${path.relative(SRC_ROOT, file)}:${i + 1} (.${mMethod[1]}().${mCall[1]}())`);
      }
    }
  }
  assert.deepEqual(violations, [], `Direct Supabase query-builder .catch()/.finally() calls throw TypeError at runtime: ${violations.join(', ')}`);
});

test('MemberDetailPanel forwards verified staff PIN override headers and body and aligns desk roles with server', () => {
  const panelSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/commander/members/MemberDetailPanel.jsx'), 'utf8');
  assert.match(panelSrc, /override_staff_session:\s*pinData\.staff\?\.sig \? pinData\.staff : undefined/);
  assert.match(panelSrc, /putHeaders\['x-staff-override'\] = JSON\.stringify\(pinData\.staff\)/);
  assert.match(panelSrc, /allowedRoles = \['owner', 'manager', 'admin', 'gm', 'dualrate', 'floor', 'cashier'\]/);
});
