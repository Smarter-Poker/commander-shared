/**
 * Hardening regression suite for the 8 audited shared primitives:
 *   1. ConfirmModal.jsx
 *   2. MemberCard.jsx
 *   3. staffSession.js (extended in staffSession.test.mjs)
 *   4. clientAuth.js
 *   5. commanderFetch.js
 *   6. CreateTournamentModal.jsx
 *   7. MemberDetailPanel.jsx
 *   8. ScanMemberModal.jsx
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
const readSrc = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}

let fetchCalls;

beforeEach(() => {
  globalThis.localStorage = fakeStorage();
  globalThis.sessionStorage = fakeStorage();
  globalThis.window = globalThis;
  globalThis.location = { origin: 'https://commander.smarter.poker', href: '', pathname: '/commander/cashier' };
  globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail; } };
  globalThis.dispatchEvent = () => {};
  fetchCalls = [];
  globalThis.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };
});

test('clientAuth omits Authorization on PIN-only terminals and prioritizes smarter-poker-auth over legacy commander_token', async () => {
  const auth = await import(`../src/lib/commander/clientAuth.js?t=${Date.now()}${Math.random()}`);

  // PIN-only terminal: staff session present, no JWT token
  localStorage.setItem('commander_staff', JSON.stringify({ id: 'pin-1', venue_id: 77, role: 'cashier' }));
  const pinHeaders = auth.getAuthHeaders();
  assert.equal('Authorization' in pinHeaders, false, 'PIN terminal must never emit empty Bearer header');
  assert.ok(pinHeaders['x-staff-session']);

  // Stale legacy commander_token vs fresh smarter-poker-auth
  localStorage.setItem('commander_token', 'stale-legacy-token');
  localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: 'live-hub-jwt' }));
  assert.equal(auth.getToken(), 'live-hub-jwt');
  assert.equal(auth.getAuthHeaders().Authorization, 'Bearer live-hub-jwt');

  // Legacy fallback still works only when live token is absent
  localStorage.removeItem('smarter-poker-auth');
  assert.equal(auth.getToken(), 'stale-legacy-token');
});

async function loadCommanderFetch() {
  const clientAuthUrl = new URL('../src/lib/commander/clientAuth.js', import.meta.url).href;
  const staffSessionUrl = new URL('../src/lib/commander/staffSession.js', import.meta.url).href;
  const src = readSrc('src/lib/commander/commanderFetch.js')
    .replace(/from ['"]\.\/clientAuth['"]/, `from '${clientAuthUrl}'`)
    .replace(/from ['"]\.\/staffSession['"]/, `from '${staffSessionUrl}'`);
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}

test('a separate admin PIN challenge stays local and leaves the original refusal readable', async () => {
  const { commanderFetch } = await loadCommanderFetch();
  const staff = JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner', sig: 'fixture', session_ts: Date.now() });
  localStorage.setItem('commander_staff', staff);
  const events = [];
  globalThis.dispatchEvent = e => events.push(e.type);
  const challenge = () => Response.json({ error: 'Admin PIN Required' }, {
    status: 401, headers: { 'X-Commander-Admin-Pin': 'required' },
  });
  globalThis.fetch = async url => { fetchCalls.push(url); return challenge(); };
  for (const url of ['/api/commander/admin/venue-snapshots?venue_id=77', '/api/admin/venue-snapshots']) {
    const response = await commanderFetch(url);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Admin PIN Required' });
  }
  assert.equal(fetchCalls.length, 2, 'no renewal or retry on an unrelated PIN challenge');
  assert.deepEqual(events, []);
  assert.equal(sessionStorage.getItem('commander_return_url'), null);
  assert.equal(localStorage.getItem('commander_staff'), staff);
});

test('ordinary staff failures, unrelated paths and unrelated origins still announce unauthorized', async () => {
  const { commanderFetch } = await loadCommanderFetch();
  for (const [url, marker, message = 'Admin PIN Required'] of [
    ['/api/commander/admin/venue-snapshots', ''],
    ['/api/commander/admin/venue-snapshots', 'invalid'],
    ['/api/commander/admin/venue-snapshots', 'required', 'Staff Authentication Required'],
    ['/api/commander/system-info', 'required'],
    ['https://other.invalid/api/admin/venue-snapshots', 'required'],
  ]) {
    delete window.__commander_401_at;
    const events = [];
    globalThis.dispatchEvent = e => events.push(e.type);
    globalThis.fetch = async () => Response.json({ error: message }, {
      status: 401, headers: { 'X-Commander-Admin-Pin': marker },
    });
    assert.equal((await commanderFetch(url)).status, 401);
    assert.deepEqual(events, ['commander:unauthorized']);
  }
});

test('commanderFetch preserves FormData multipart boundary, deduplicates headers case-insensitively, and sets Content-Type on DELETE with JSON body', async () => {
  const { commanderFetch } = await loadCommanderFetch();
  localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: 'live-jwt' }));
  localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'u1', venue_id: 77 }));

  // 1. FormData must NOT receive Content-Type: application/json
  const fd = new FormData();
  fd.append('file', 'data');
  await commanderFetch('/api/commander/upload', { method: 'POST', body: fd });
  const fdHeaderKeys = Object.keys(fetchCalls[0].opts.headers).map((k) => k.toLowerCase());
  assert.equal(fdHeaderKeys.includes('content-type'), false, 'FormData upload must preserve browser multipart boundary');
  assert.equal(fetchCalls[0].opts.headers.Authorization, 'Bearer live-jwt');

  // 2. Lowercase caller headers must NOT duplicate Content-Type or Authorization
  fetchCalls.length = 0;
  await commanderFetch('/api/commander/test', {
    method: 'POST',
    headers: { 'content-type': 'text/plain', authorization: 'Bearer custom-jwt' },
    body: 'hello',
  });
  const keys = Object.keys(fetchCalls[0].opts.headers);
  assert.equal(keys.filter((k) => k.toLowerCase() === 'content-type').length, 1);
  assert.equal(keys.filter((k) => k.toLowerCase() === 'authorization').length, 1);
  assert.equal(fetchCalls[0].opts.headers['content-type'], 'text/plain');
  assert.equal(fetchCalls[0].opts.headers.authorization, 'Bearer custom-jwt');

  // 3. DELETE with JSON string body sets Content-Type: application/json; DELETE without body omits it
  fetchCalls.length = 0;
  await commanderFetch('/api/commander/item', { method: 'DELETE', body: JSON.stringify({ id: 123 }) });
  assert.equal(fetchCalls[0].opts.headers['Content-Type'], 'application/json');

  fetchCalls.length = 0;
  await commanderFetch('/api/commander/item', { method: 'DELETE' });
  const delNoBodyKeys = Object.keys(fetchCalls[0].opts.headers).map((k) => k.toLowerCase());
  assert.equal(delNoBodyKeys.includes('content-type'), false);
});

test('ConfirmModal supports both legacy callback and Promise/object signatures, coerces text safely, and handles Escape/timeout/unmount', () => {
  const src = readSrc('src/components/commander/shared/ConfirmModal.jsx');
  assert.match(src, /function toSafeText\(/);
  assert.match(src, /return new Promise\(\(resolve\) =>/);
  assert.match(src, /e\.key === 'Escape'/);
  assert.match(src, /settlePending\(false\)/);
  assert.match(src, /typeof messageOrOptions === 'object'/);
  assert.match(src, /opts\.confirmLabel \?\? opts\.confirmText/);
  assert.match(src, /opts\?\.variant \|\| opts\?\.tone/);
});

test('MemberCard escapes interpolated HTML, prints via hidden iframe without popups, omits premature close(), and avoids raw member.id QR fallback', () => {
  const src = readSrc('src/components/commander/members/MemberCard.jsx');
  assert.match(src, /function escapeHtml\(/);
  assert.doesNotMatch(src, /window\.open\s*\(/);
  assert.match(src, /data-commander-card-print-frame/);
  assert.match(src, /if \(!frameWin \|\| !frameDoc\)/);
  assert.doesNotMatch(src, /printWindow\.close\s*\(/);
  assert.match(src, /getMemberCardQrPayload\(member\)/);
  assert.doesNotMatch(src, /member\.id/);
});

test('CreateTournamentModal uses commanderFetch, surfaces 400 validation errors, and has zero raw .data.<field> reads', () => {
  const src = readSrc('src/components/commander/modals/CreateTournamentModal.jsx');
  assert.match(src, /import \{ commanderFetch \} from '\.\.\/\.\.\/\.\.\/lib\/commander\/commanderFetch'/);
  assert.doesNotMatch(src, /\bfetch\s*\(/);
  assert.doesNotMatch(src, /throw new Error\('API failure'\)/);
  assert.match(src, /extractError\(data/);
  assert.doesNotMatch(src, /data\.data\?\./);
});

test('MemberDetailPanel defines Field at module scope, falls back to member_number for QR, and safely formats ISO DOB', () => {
  const src = readSrc('src/components/commander/members/MemberDetailPanel.jsx');
  const fieldDeclIdx = src.indexOf('function Field(');
  const panelDeclIdx = src.indexOf('export default function MemberDetailPanel(');
  assert.ok(fieldDeclIdx > -1 && fieldDeclIdx < panelDeclIdx, 'Field must be defined outside MemberDetailPanel');
  assert.match(src, /<MemberCard member=\{activeMember\}/);
  assert.doesNotMatch(src, /date_of_birth \+ 'T00:00:00'/);
  assert.match(src, /function formatDateOfBirth\(/);
});

test('ScanMemberModal normalizes /check-in/ URLs and sends record_visit: false to prevent double visit increment', () => {
  const src = readSrc('src/components/commander/members/ScanMemberModal.jsx');
  assert.match(src, /export function normalizeScanCode\(/);
  assert.match(src, /\\\/check-in\\\/\(\[\^\/\?#\]\+\)/);
  assert.match(src, /record_visit:\s*false/);
  assert.match(src, /onAddToWaitlist \|\| onWaitlist/);
  assert.match(src, /onOpenCashier \|\| onCashier \|\| onAddComp/);
});

test('all 8 audited shared primitives are strict ESM with zero emoji and zero raw .data.<field> reads', () => {
  const files = [
    'src/components/commander/shared/ConfirmModal.jsx',
    'src/components/commander/members/MemberCard.jsx',
    'src/lib/commander/staffSession.js',
    'src/lib/commander/clientAuth.js',
    'src/lib/commander/commanderFetch.js',
    'src/components/commander/modals/CreateTournamentModal.jsx',
    'src/components/commander/members/MemberDetailPanel.jsx',
    'src/components/commander/members/ScanMemberModal.jsx',
  ];
  const emojiRe = /\p{Extended_Pictographic}/u;
  for (const rel of files) {
    const src = readSrc(rel);
    assert.doesNotMatch(src, /\brequire\s*\(|\bmodule\.exports\b/, `${rel} must be pure ESM`);
    assert.doesNotMatch(src, emojiRe, `${rel} must contain zero emoji`);
    assert.doesNotMatch(src, /\b\w+\.data\?\.\w+|\b\w+\.data\.[a-zA-Z_]/, `${rel} must not use raw .data.<field> reads`);
  }
});
