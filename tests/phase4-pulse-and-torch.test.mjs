import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  emitServerVenuePulses,
  fireServerVenuePulse,
} from '../src/lib/commander/venueRealtimePulse.js';
import {
  isCameraTorchSupported,
  setCameraTorch,
} from '../src/lib/commander/cameraTorch.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('emitServerVenuePulses deduplicates non-PII entities into a single Realtime broadcast call', async () => {
  const calls = [];
  const res = await emitServerVenuePulses({
    venueId: 1823,
    entities: ['waitlist', 'tables', 'waitlist', 'bad entity!', 'tv'],
    supabaseUrl: 'https://example.supabase.co/',
    serviceRoleKey: 'srv-test-key',
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 202 };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.count, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.supabase.co/realtime/v1/api/broadcast');
  assert.deepEqual(
    calls[0].body.messages.map((m) => m.payload.entity),
    ['waitlist', 'tables', 'tv'],
  );
  for (const msg of calls[0].body.messages) {
    assert.deepEqual(Object.keys(msg.payload).sort(), ['entity', 'originTabId', 'seq', 'ts', 'venueId']);
  }
});

test('fireServerVenuePulse never rejects even when fetch throws', async () => {
  const res = await fireServerVenuePulse(1823, ['cashier'], {
    supabaseUrl: 'https://example.supabase.co',
    serviceRoleKey: 'srv-test-key',
    fetchImpl: async () => {
      throw new Error('socket reset');
    },
  });
  assert.equal(res.ok, false);
});

test('cameraTorch detects capabilities and toggles constraints safely', async () => {
  let applied = null;
  const mockTrack = {
    getCapabilities: () => ({ torch: true }),
    applyConstraints: async (c) => {
      applied = c;
    },
  };
  assert.equal(isCameraTorchSupported(mockTrack), true);
  const on = await setCameraTorch(mockTrack, true);
  assert.deepEqual(on, { ok: true, torch: true });
  assert.deepEqual(applied, { advanced: [{ torch: true }] });
  assert.equal(isCameraTorchSupported({}), false);
});

test('ScanMemberModal upstream never leaks member name in waitlist query string and wires cameraTorch', () => {
  const src = readFileSync(
    join(__dirname, '../src/components/commander/members/ScanMemberModal.jsx'),
    'utf8',
  );
  assert.ok(src.includes('/commander/waitlist/desk?member_id=${encodeURIComponent(member.id)}'));
  assert.ok(!src.includes('?member=${encodeURIComponent(name)}'));
  assert.ok(src.includes('scan-member-torch-toggle'));
});
