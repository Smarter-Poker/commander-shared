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
import nodeCrypto from 'node:crypto';
import * as limiter from '../src/lib/apiRateLimit.js';

// Read off the namespace so that, on a limiter without the export, each test
// fails on its own assertion instead of the whole file failing to load.
const { rateLimit, applyRateLimit, LIMITS, ADDRESS_HEADROOM } = limiter;
// Missing on a limiter without the verified-account rule: each test below then
// fails on its own assertion.
const verifiedAccountId = limiter.verifiedAccountId || (() => undefined);
const installSigningKeys = limiter.installSigningKeys || (() => undefined);
const resetSigningKeysForTest = limiter.resetSigningKeysForTest || (() => {});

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

// RATELIMIT-VERIFIED-ACCOUNT-1 (2026-12-21).
//
// What a person saw: "Too Many Requests" inside their own cap, because every
// signed-in person behind one address (a card room's staff on the venue's
// network) drew on one shared address allowance of ADDRESS_HEADROOM times the
// cap. A Bearer token whose signature verifies, is unexpired and names an
// account is now counted by that account alone. Everyone else is counted as
// before.
const SECRET = 'fixture-jwt-secret-0123456789abcdef';
const NOW = 1_800_000_000_000; // every time-dependent check is handed this clock
const EXP = Math.floor(NOW / 1000) + 3600;
const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const accountId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function hsToken(claims, { secret = SECRET, alg = 'HS256' } = {}) {
  const head = b64({ alg, typ: 'JWT' });
  const body = b64(claims);
  const sig = alg === 'none' ? '' : nodeCrypto.createHmac(alg === 'HS512' ? 'sha512' : 'sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
const claimsFor = (n, extra = {}) => ({ sub: accountId(n), role: 'authenticated', exp: EXP, ...extra });
function es256Pair(kid) {
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const sign = (claims, headerExtra = {}) => {
    const head = b64({ alg: 'ES256', typ: 'JWT', kid, ...headerExtra });
    const body = b64(claims);
    const sig = nodeCrypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `${head}.${body}.${sig}`;
  };
  return {
    sign,
    jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' },
    privateJwk: { ...privateKey.export({ format: 'jwk' }), kid },
  };
}

// Environment and global edits live inside a test and are put back by it.
function withEnv(t, values) {
  const saved = {};
  for (const [name, value] of Object.entries(values)) {
    saved[name] = process.env[name];
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    resetSigningKeysForTest();
  });
  resetSigningKeysForTest();
}
// rateLimit reads the wall clock, so tokens it is handed expire far ahead of it.
const liveExp = () => Math.floor(Date.now() / 1000) + 3600;

test('HS256: only a signed, unexpired token naming an account is proof of who is calling', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: SECRET });
  const good = hsToken(claimsFor(1));
  assert.equal(verifiedAccountId(request({ token: good }), NOW), accountId(1));
  assert.equal(verifiedAccountId({ headers: { Authorization: `bearer ${good}` } }, NOW), accountId(1), 'header name and scheme case do not matter');
  const [h, , sig] = good.split('.');
  const refused = {
    'made-up text': 'x'.repeat(80),
    'wrong secret': hsToken(claimsFor(1), { secret: 'another-secret-another-secret-00' }),
    'expired': hsToken(claimsFor(1, { exp: Math.floor(NOW / 1000) - 5 })),
    'expires this very second': hsToken(claimsFor(1, { exp: Math.floor(NOW / 1000) })),
    'no expiry': hsToken({ sub: accountId(1), role: 'authenticated' }),
    'expiry is not a number': hsToken(claimsFor(1, { exp: 'never' })),
    'algorithm none': hsToken(claimsFor(1), { alg: 'none' }),
    'algorithm HS512': hsToken(claimsFor(1), { alg: 'HS512' }),
    'the anon key (no account)': hsToken({ role: 'anon', exp: EXP }),
    'service role': hsToken({ role: 'service_role', exp: EXP }),
    'service role with an account id': hsToken(claimsFor(1, { role: 'service_role' })),
    'account is not an id': hsToken(claimsFor(1, { sub: 'admin' })),
    'payload swapped under a real signature': `${h}.${b64(claimsFor(2))}.${sig}`,
    'two parts': good.split('.').slice(0, 2).join('.'),
    'four parts': `${good}.extra`,
  };
  for (const [why, token] of Object.entries(refused)) {
    assert.equal(verifiedAccountId(request({ token }), NOW), null, why);
  }
  assert.equal(verifiedAccountId(request({}), NOW), null, 'no token');
  assert.equal(verifiedAccountId(undefined, NOW), null, 'never throws');
  assert.equal(verifiedAccountId({ headers: { authorization: `Basic ${good}` } }, NOW), null, 'not a Bearer header');
});

test('a proven token stops being proof the moment it expires, even when remembered', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: SECRET });
  const token = hsToken(claimsFor(3));
  assert.equal(verifiedAccountId(request({ token }), NOW), accountId(3));
  assert.equal(verifiedAccountId(request({ token }), EXP * 1000 - 1), accountId(3));
  assert.equal(verifiedAccountId(request({ token }), EXP * 1000), null);
});

test('with no secret, or a trivially short one, an HS256 token proves nothing', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: undefined });
  assert.equal(verifiedAccountId(request({ token: hsToken(claimsFor(4)) }), NOW), null);
  process.env.SUPABASE_JWT_SECRET = 'short';
  assert.equal(verifiedAccountId(request({ token: hsToken(claimsFor(4), { secret: 'short' }) }), NOW), null);
});

test('ES256: a token signed by a published key is proof; any other signer is not', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: SECRET });
  const real = es256Pair('kid-real');
  const stranger = es256Pair('kid-real'); // same key id, different key
  assert.equal(installSigningKeys({ keys: [real.jwk] }), 1);
  assert.equal(verifiedAccountId(request({ token: real.sign(claimsFor(900)) }), NOW), accountId(900));
  assert.equal(verifiedAccountId(request({ token: stranger.sign(claimsFor(901)) }), NOW), null, 'signed by a key that is not published');
  assert.equal(verifiedAccountId(request({ token: real.sign(claimsFor(902, { exp: Math.floor(NOW / 1000) - 1 })) }), NOW), null, 'expired');
  assert.equal(verifiedAccountId(request({ token: real.sign({ role: 'anon', exp: EXP }) }), NOW), null, 'no account');
  const [h, , s] = real.sign(claimsFor(903)).split('.');
  assert.equal(verifiedAccountId(request({ token: `${h}.${b64(claimsFor(904))}.${s}` }), NOW), null, 'payload swapped');
  // The published PUBLIC key used as an HS256 secret (algorithm confusion).
  const confused = hsToken(claimsFor(905), { secret: JSON.stringify(real.jwk) });
  assert.equal(verifiedAccountId(request({ token: confused }), NOW), null, 'a public key is never an HMAC secret');
  const der = nodeCrypto.sign('sha256', Buffer.from('x'), nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey).toString('base64url');
  const [h2, b2] = real.sign(claimsFor(906)).split('.');
  assert.equal(verifiedAccountId(request({ token: `${h2}.${b2}.${der}` }), NOW), null, 'a signature that is not 64 raw bytes');
});

test('a key set carrying private material, the wrong curve or a malformed key is not installed', (t) => {
  withEnv(t, {});
  const pair = es256Pair('kid-private');
  const p384 = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ format: 'jwk' });
  const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });
  const noKid = { ...pair.jwk }; delete noKid.kid;
  assert.equal(installSigningKeys({ keys: [
    pair.privateJwk,
    { ...p384, kid: 'p384' },
    { ...rsa, kid: 'rsa' },
    { kty: 'oct', k: b64(SECRET), kid: 'oct' },
    { kty: 'EC', crv: 'P-256', kid: 'bad', x: 'no', y: 'no' },
    noKid,
    null,
  ] }), 0);
  assert.equal(installSigningKeys(null), 0);
  assert.equal(installSigningKeys({ keys: 'nope' }), 0);
  assert.equal(verifiedAccountId(request({ token: pair.sign(claimsFor(910)) }), NOW), null, 'nothing was installed, so nothing is proven');
});

test('an unknown key is asked for in the background, at most once a minute, and the request never waits', async (t) => {
  withEnv(t, { NEXT_PUBLIC_SUPABASE_URL: 'https://fixture-project.supabase.co/', SUPABASE_URL: undefined });
  const pair = es256Pair('kid-late');
  const asked = [];
  let release;
  t.mock.method(globalThis, 'fetch', (url) => {
    asked.push(String(url));
    return new Promise((resolve) => { release = () => resolve({ ok: true, json: async () => ({ keys: [pair.jwk] }) }); });
  });
  const token = pair.sign(claimsFor(950));
  assert.equal(verifiedAccountId(request({ token }), NOW), null, 'not proven yet, and not refused');
  assert.equal(verifiedAccountId(request({ token }), NOW + 5_000), null);
  assert.equal(verifiedAccountId(request({ token: es256Pair('kid-other').sign(claimsFor(951)) }), NOW + 59_999), null);
  assert.deepEqual(asked, ['https://fixture-project.supabase.co/auth/v1/.well-known/jwks.json'], 'asked once, at the project the consumer is configured for');
  release();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(verifiedAccountId(request({ token }), NOW + 6_000), accountId(950), 'proven once the published keys arrived');
  assert.equal(verifiedAccountId(request({ token: es256Pair('kid-other').sign(claimsFor(952)) }), NOW + 60_000), null);
  assert.equal(asked.length, 2, 'a still-unknown key is asked for again only after a minute');
});

test('the key set is never asked for without a usable project address, and a failed fetch proves nothing', async (t) => {
  withEnv(t, { NEXT_PUBLIC_SUPABASE_URL: undefined, SUPABASE_URL: undefined });
  const pair = es256Pair('kid-nowhere');
  const asked = [];
  t.mock.method(globalThis, 'fetch', (url) => { asked.push(String(url)); return Promise.reject(new Error('offline')); });
  const token = pair.sign(claimsFor(960));
  assert.equal(verifiedAccountId(request({ token }), NOW), null);
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://plain.example';
  assert.equal(verifiedAccountId(request({ token }), NOW + 1), null);
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://evil.example/path?x=';
  assert.equal(verifiedAccountId(request({ token }), NOW + 2), null);
  assert.deepEqual(asked, [], 'no address, a non-https address and an address with a path are not fetched');
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.SUPABASE_URL = 'https://fixture-project.supabase.co';
  assert.equal(verifiedAccountId(request({ token }), NOW + 3), null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked, ['https://fixture-project.supabase.co/auth/v1/.well-known/jwks.json']);
  assert.equal(verifiedAccountId(request({ token }), NOW + 4), null, 'the rejected fetch left the request counted as before');
});

test('forty signed-in people behind one address each get their full cap (HS256 and ES256)', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: SECRET });
  const pair = es256Pair('kid-room');
  installSigningKeys({ keys: [pair.jwk] });
  const exp = liveExp();
  for (const [kind, sign] of [['HS256', (c) => hsToken(c)], ['ES256', (c) => pair.sign(c)]]) {
    const venue = freshAddress();
    const url = `/api/venue-${kind}`;
    const tokens = Array.from({ length: 40 }, (_, i) => sign(claimsFor(2000 + i, { exp })));
    let refused = 0;
    for (let call = 0; call < LIMITS.write.max; call++) {
      for (const token of tokens) if (!rateLimit(request({ url, address: venue, token }), LIMITS.write).ok) refused++;
    }
    assert.equal(refused, 0, `${kind}: before this rule the address allowance (${ADDRESS_HEADROOM} caps) refused the sixth person onward`);
    assert.equal(rateLimit(request({ url, address: venue, token: tokens[0] }), LIMITS.write).ok, false, `${kind}: each account still stops at its own cap`);
  }
});

test('an account over its own cap is refused, wherever it calls from and however many tokens it mints', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: SECRET });
  const exp = liveExp();
  let allowed = 0;
  let last;
  for (let i = 0; i < LIMITS.auth.max * 4; i++) {
    const token = hsToken(claimsFor(3000, { exp, iat: exp - 3600 + i, session_id: `s${i}` }));
    last = rateLimit(request({ url: '/api/one-account', address: freshAddress(), token }), LIMITS.auth);
    if (last.ok) allowed++;
  }
  assert.equal(allowed, LIMITS.auth.max);
  assert.equal(last.headers['X-RateLimit-Limit'], String(LIMITS.auth.max));
  assert.ok(last.retryAfter >= 1 && last.retryAfter <= 60);
  // The account id is one caller whatever its letter case.
  const upper = hsToken({ ...claimsFor(3000, { exp }), sub: accountId(3000).toUpperCase() });
  assert.equal(rateLimit(request({ url: '/api/one-account', address: freshAddress(), token: upper }), LIMITS.auth).ok, false);
});

test('unproven callers are counted exactly as before: by token and by address', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: SECRET });
  const exp = liveExp();
  const cap = LIMITS.auth;
  // A forged token naming a real account: one token counter, and the address allowance.
  const forged = hsToken(claimsFor(3100, { exp }), { secret: 'another-secret-another-secret-00' });
  const address = freshAddress();
  let allowed = 0;
  for (let i = 0; i < cap.max * 3; i++) if (rateLimit(request({ url: '/api/forged', address, token: forged }), cap).ok) allowed++;
  assert.equal(allowed, cap.max, 'a forged token is a token, not an account');
  // A different forged account on every request from one address: the address allowance stops it.
  const spray = freshAddress();
  allowed = 0;
  for (let i = 0; i < cap.max * ADDRESS_HEADROOM + 25; i++) {
    const token = hsToken(claimsFor(3200 + i, { exp }), { secret: 'another-secret-another-secret-00' });
    if (rateLimit(request({ url: '/api/forged-spray', address: spray, token }), cap).ok) allowed++;
  }
  assert.equal(allowed, cap.max * ADDRESS_HEADROOM);
  // An expired real token is unproven too.
  const stale = hsToken(claimsFor(3300, { exp: Math.floor(Date.now() / 1000) - 60 }));
  const staleAddress = freshAddress();
  allowed = 0;
  for (let i = 0; i < cap.max * ADDRESS_HEADROOM + 5; i++) {
    const token = i === 0 ? stale : hsToken(claimsFor(3300, { exp: Math.floor(Date.now() / 1000) - 60 - i }));
    if (rateLimit(request({ url: '/api/expired', address: staleAddress, token }), cap).ok) allowed++;
  }
  assert.equal(allowed, cap.max * ADDRESS_HEADROOM, 'expired tokens draw on the address allowance');
});

test('a proven account neither spends nor needs the allowance of other callers on its address', (t) => {
  withEnv(t, { SUPABASE_JWT_SECRET: SECRET });
  const exp = liveExp();
  const cap = LIMITS.auth;
  const address = freshAddress();
  const url = '/api/mixed-proven';
  assert.equal(spend(request({ url, address, token: hsToken(claimsFor(3400, { exp })) }), cap, cap.max).ok, true);
  assert.equal(spend(request({ url, address }), cap, cap.max).ok, true, 'signed-out callers keep their own cap');
  assert.equal(rateLimit(request({ url, address }), cap).ok, false);
  // Unproven tokens fill the address allowance; a proven account there is still served.
  for (let i = 0; i < cap.max * ADDRESS_HEADROOM + 5; i++) rateLimit(request({ url, address, token: `made-up-${i}-${'y'.repeat(60)}` }), cap);
  assert.equal(rateLimit(request({ url, address, token: `made-up-last-${'y'.repeat(60)}` }), cap).ok, false);
  assert.equal(rateLimit(request({ url, address, token: hsToken(claimsFor(3401, { exp })) }), cap).ok, true);
});

test('the verified-account rule adds no static node import and names no project', () => {
  const source = readFileSync(new URL('../src/lib/apiRateLimit.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^import\s/m, 'the limiter imports nothing');
  assert.doesNotMatch(source, /[a-z0-9]{20}\.supabase\.co/i, 'no project is hard-coded');
  assert.match(source, /alg === 'ES256'/);
  assert.match(source, /alg === 'HS256'/);
});
