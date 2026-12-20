// RATELIMIT-ONE-COUNTER-PER-CAP-1 (2026-12-20).
//
// What a person saw: "Too many requests" on a first save. A page that polls
// an address (reads, 120 a minute) had already spent the save allowance
// (30 a minute) on the SAME address, because the counter was named by caller
// and address only. Three more faults sat in the same function: every
// signed-in user shared one counter (the name was the JWT header), a made-up
// leftmost X-Forwarded-For minted a fresh counter per request, and with a
// Bearer header present the address was not counted at all.
//
// These drive the real limiter. Each test uses its own address and path, so
// the module-level store cannot leak a count from one test into another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as limiter from '../src/lib/apiRateLimit.js';

// Read off the namespace so that, on a limiter without the export, each test
// fails on its own assertion instead of the whole file failing to load.
const { rateLimit, applyRateLimit, LIMITS, ADDRESS_HEADROOM } = limiter;

// Two different sessions of one issuer: the same JWT header, different
// payload and signature. Characters 7 to 39 of "Bearer <jwt>" are identical.
const JWT_HEADER = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
const jwt = (who) => `${JWT_HEADER}.${Buffer.from(JSON.stringify({ sub: who })).toString('base64url')}.sig-${who}`;

let serial = 0;
const freshAddress = () => `203.0.113.${++serial}`;

function request({ url = '/api/thing', address, token, forwarded, socket } = {}) {
  const headers = {};
  if (address) headers['x-real-ip'] = address;
  if (forwarded) headers['x-forwarded-for'] = forwarded;
  if (token) headers.authorization = `Bearer ${token}`;
  return { url, headers, socket: socket ? { remoteAddress: socket } : undefined };
}

function response() {
  return {
    code: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function spend(req, cap, times) {
  let last;
  for (let i = 0; i < times; i++) last = rateLimit(req, cap);
  return last;
}

test('the exported tiers are unchanged', () => {
  assert.equal(ADDRESS_HEADROOM, 5);
  assert.deepEqual(LIMITS, {
    ai:        { max: 5,   windowMs: 60_000 },
    upload:    { max: 10,  windowMs: 60_000 },
    financial: { max: 20,  windowMs: 60_000 },
    auth:      { max: 10,  windowMs: 60_000 },
    write:     { max: 30,  windowMs: 60_000 },
    read:      { max: 120, windowMs: 60_000 },
    default:   { max: 60,  windowMs: 60_000 },
  });
});

test('reads never spend the write allowance on the same address (signed out)', () => {
  const req = request({ url: '/api/dual-anon', address: freshAddress() });
  assert.equal(spend(req, LIMITS.read, LIMITS.read.max).ok, true, 'all 120 reads are allowed');
  for (let i = 1; i <= LIMITS.write.max; i++) {
    assert.equal(rateLimit(req, LIMITS.write).ok, true, `write ${i} of ${LIMITS.write.max} after 120 reads`);
  }
});

test('reads never spend the write allowance on the same address (signed in)', () => {
  const req = request({ url: '/api/dual-user', address: freshAddress(), token: jwt('ann') });
  assert.equal(spend(req, LIMITS.read, LIMITS.read.max).ok, true);
  for (let i = 1; i <= LIMITS.write.max; i++) {
    assert.equal(rateLimit(req, LIMITS.write).ok, true, `write ${i} of ${LIMITS.write.max} after 120 reads`);
  }
});

test('each cap still refuses at its own limit', () => {
  const req = request({ url: '/api/own-limit', address: freshAddress(), token: jwt('bob') });
  assert.equal(spend(req, LIMITS.write, LIMITS.write.max).ok, true);
  const overWrite = rateLimit(req, LIMITS.write);
  assert.equal(overWrite.ok, false, 'write 31 is refused');
  assert.ok(overWrite.retryAfter >= 1 && overWrite.retryAfter <= 60);
  assert.equal(overWrite.headers['X-RateLimit-Limit'], '30');
  assert.equal(overWrite.headers['X-RateLimit-Remaining'], '0');

  // The refused writes did not touch the read count: exactly 120 reads fit.
  assert.equal(spend(req, LIMITS.read, LIMITS.read.max).ok, true);
  assert.equal(rateLimit(req, LIMITS.read).ok, false, 'read 121 is refused');
  assert.equal(rateLimit(req, LIMITS.write).ok, false, 'and the write cap is still spent');
});

test('a signed-out caller is refused at the cap too', () => {
  const req = request({ url: '/api/anon-limit', address: freshAddress() });
  assert.equal(spend(req, LIMITS.auth, LIMITS.auth.max).ok, true);
  assert.equal(rateLimit(req, LIMITS.auth).ok, false);
});

test('two signed-in users do not share a counter', () => {
  const url = '/api/two-users';
  const ann = request({ url, address: freshAddress(), token: jwt('ann') });
  const bob = request({ url, address: freshAddress(), token: jwt('bob') });
  assert.equal(
    ann.headers.authorization.slice(7, 39),
    bob.headers.authorization.slice(7, 39),
    'the fixture reproduces the old collision: both tokens start with the same 32 characters',
  );
  spend(ann, LIMITS.write, LIMITS.write.max);
  assert.equal(rateLimit(ann, LIMITS.write).ok, false, 'ann is over her own cap');
  for (let i = 1; i <= LIMITS.write.max; i++) {
    assert.equal(rateLimit(bob, LIMITS.write).ok, true, `bob write ${i} is unaffected by ann`);
  }
});

test('one user is the same caller from two addresses', () => {
  const url = '/api/roaming';
  const token = jwt('cat');
  spend(request({ url, address: freshAddress(), token }), LIMITS.write, LIMITS.write.max);
  assert.equal(rateLimit(request({ url, address: freshAddress(), token }), LIMITS.write).ok, false);
});

test('a made-up leftmost X-Forwarded-For does not mint a fresh counter', () => {
  const edge = freshAddress();
  const url = '/api/spoofed-forwarded';
  let allowed = 0;
  for (let i = 0; i < LIMITS.auth.max * 3; i++) {
    const req = request({ url, forwarded: `10.${i >> 8}.${i & 255}.9, ${edge}` });
    if (rateLimit(req, LIMITS.auth).ok) allowed++;
  }
  assert.equal(allowed, LIMITS.auth.max, 'only the cap gets through, whatever the client typed');
});

test('x-real-ip wins over anything in X-Forwarded-For', () => {
  const real = freshAddress();
  const url = '/api/real-ip';
  let allowed = 0;
  for (let i = 0; i < LIMITS.auth.max * 2; i++) {
    const req = request({ url, address: real, forwarded: `198.51.100.${i}, 198.51.100.${200 - i}` });
    if (rateLimit(req, LIMITS.auth).ok) allowed++;
  }
  assert.equal(allowed, LIMITS.auth.max);
});

test('a made-up Bearer token per request does not mint a fresh counter either', () => {
  const address = freshAddress();
  const url = '/api/token-spray';
  const addressCap = LIMITS.auth.max * ADDRESS_HEADROOM;
  let allowed = 0;
  for (let i = 0; i < addressCap + 25; i++) {
    if (rateLimit(request({ url, address, token: `made-up-token-${i}-${'x'.repeat(40)}` }), LIMITS.auth).ok) allowed++;
  }
  assert.equal(allowed, addressCap, 'one address stops at the cap times the headroom');
});

test('signed-in people behind one address each get their full cap', () => {
  const office = freshAddress();
  const url = '/api/office';
  for (let person = 0; person < ADDRESS_HEADROOM; person++) {
    const req = request({ url, address: office, token: jwt(`office-${person}`) });
    assert.equal(spend(req, LIMITS.write, LIMITS.write.max).ok, true, `person ${person} gets all 30 writes`);
  }
});

test('signed-in and signed-out traffic from one address are counted apart', () => {
  const address = freshAddress();
  const url = '/api/mixed';
  spend(request({ url, address, token: jwt('dee') }), LIMITS.write, LIMITS.write.max);
  assert.equal(spend(request({ url, address }), LIMITS.write, LIMITS.write.max).ok, true);
});

test('scope and path still separate counters, and the socket address is the last resort', () => {
  const socket = freshAddress();
  const a = request({ url: '/api/scoped?x=1', socket });
  spend(a, { ...LIMITS.ai, scope: ':one' }, LIMITS.ai.max);
  assert.equal(rateLimit(a, { ...LIMITS.ai, scope: ':one' }).ok, false);
  assert.equal(rateLimit(a, { ...LIMITS.ai, scope: ':two' }).ok, true);
  assert.equal(rateLimit(request({ url: '/api/scoped-other', socket }), { ...LIMITS.ai, scope: ':one' }).ok, true);
  assert.equal(rateLimit(request({ url: '/api/scoped?y=2', socket }), { ...LIMITS.ai, scope: ':one' }).ok, false, 'the query string is not part of the name');
});

test('the window resets the count', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const req = request({ url: '/api/window', address: freshAddress(), token: jwt('eve') });
  spend(req, LIMITS.ai, LIMITS.ai.max);
  assert.equal(rateLimit(req, LIMITS.ai).ok, false);
  t.mock.timers.tick(60_001);
  assert.equal(rateLimit(req, LIMITS.ai).ok, true);
});

test('applyRateLimit answers 429 with Retry-After at the cap and lets a dual-cap route save after its reads', () => {
  // The shape 165 Commander routes use: one address, reads on LIMITS.read and
  // saves on LIMITS.write.
  const handler = (req, res) => {
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return res;
    return res.status(200).json({ success: true });
  };
  const address = freshAddress();
  const call = (method) => handler({ ...request({ url: '/api/floor-calls', address, token: jwt('fay') }), method }, response());

  for (let i = 0; i < LIMITS.read.max; i++) assert.equal(call('GET').code, 200);
  assert.equal(call('POST').code, 200, 'the first save after 120 reads is allowed');
  for (let i = 1; i < LIMITS.write.max; i++) assert.equal(call('POST').code, 200);
  const refused = call('POST');
  assert.equal(refused.code, 429);
  assert.equal(refused.body.error, 'Too Many Requests');
  assert.ok(Number(refused.headers['Retry-After']) >= 1);
  assert.equal(refused.body.retryAfter, Number(refused.headers['Retry-After']));
});

test('the token itself is never part of a counter name', () => {
  const source = readFileSync(new URL('../src/lib/apiRateLimit.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\.slice\(\s*7\s*,\s*39\s*\)/, 'the JWT-header slice is gone');
  assert.doesNotMatch(source, /split\(','\)\[0\]/, 'the leftmost forwarded value is not read');
  assert.doesNotMatch(source, /^import\s.*node:crypto|from\s+['"]crypto['"]/m, 'no static node import in the public surface');
});
