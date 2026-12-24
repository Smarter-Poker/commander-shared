// THE-SERVER-DECIDES-THE-GATE-1 (2026-12-22).
//
// checkFeatureAccess opens a premium feature on the server's answer and on
// nothing else.
//
// What was wrong: after the 2026-08-05 fix the VIP cache in localStorage was
// still a grant "when the server is unreachable" (`degraded: true`). Whoever
// holds the browser decides whether the server is reachable: write
// `sp-vip-proof`, block two requests, and every gate opened. The function also
// read `is_vip` with no expiry check and queried the pass table from the
// browser. It now asks one authenticated route (World Hub's
// GET /api/gates/feature-access) and has three outcomes: yes, no, and
// `unknown: true` when the server did not answer. Unknown is never a yes (no
// free pass) and never a no (a paying VIP on a failed read is offered Try
// Again, not a paywall).
//
// These run the real function against a device full of forged VIP values.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const SHARED_GATE = 'src/lib/gates/premiumFeatureGate.js';
const code = (rel) => read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

test('the gate module never reads the VIP cache or auth metadata', () => {
    const src = code(SHARED_GATE);
    assert.doesNotMatch(src, /readVipProof|sp-vip-status|sp-vip-proof|VIP_CACHE_KEY|VIP_PROOF_KEY/,
        'the gate may write the display hint; it must never read it');
    assert.doesNotMatch(src, /user_metadata|app_metadata/);
    assert.doesNotMatch(src, /degraded/, 'there is no degraded grant: no answer is unknown');
    assert.match(src, /import \{ writeVipProof \} from '\.\/vipCache';/);
    const check = src.slice(src.indexOf('export async function checkFeatureAccess'), src.indexOf('export async function purchaseFeatureAccess'));
    assert.doesNotMatch(check, /supabase\./, 'checkFeatureAccess asks the route, not the tables');
});

/** The browser's checkFeatureAccess, lifted out of its module and run with fakes. */
function loadCheckFeatureAccess({ fetchImpl, storage, proofWrites }) {
    const src = read(SHARED_GATE);
    const start = src.indexOf('export const FEATURE_ACCESS_ROUTE');
    const end = src.indexOf('/** The request id of a purchase nobody has answered yet');
    assert.ok(start > 0 && end > start, 'checkFeatureAccess block not found');
    const body = src.slice(start, end).replace(/^export /gm, '');
    const reads = [];
    const localStorage = {
        getItem: (k) => { reads.push(k); return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
        setItem: () => {},
        removeItem: () => {},
    };
    const factory = new Function(
        'fetch', 'localStorage', 'writeVipProof', 'setTimeout', 'clearTimeout', 'AbortController', 'console',
        `${body}\nreturn checkFeatureAccess;`
    );
    const fastTimeout = (fn) => { Promise.resolve().then(fn); return 0; };
    const fn = factory(fetchImpl, localStorage, (u, v) => proofWrites.push([u, v]), fastTimeout, () => {}, AbortController,
        { warn() {}, debug() {}, log() {} });
    return { checkFeatureAccess: fn, reads };
}

const USER = '11111111-1111-4111-8111-111111111111';
const HOSTILE_STORAGE = {
    'sp-vip-status': 'true',
    'vip_status': 'true',
    'sp-vip-tier': 'lifetime',
    'sp-vip-proof': JSON.stringify({ u: USER, v: true, exp: Date.now() + 86_400_000, ts: Date.now() }),
    'smarter-poker-auth': JSON.stringify({ access_token: 'tok', user: { id: USER, user_metadata: { is_vip: true } } }),
};
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('with the server down, a device full of VIP values gets unknown: no pass, no paywall', async () => {
    const proofWrites = [];
    let calls = 0;
    const { checkFeatureAccess, reads } = loadCheckFeatureAccess({
        fetchImpl: async () => { calls++; throw new Error('network down'); },
        storage: HOSTILE_STORAGE,
        proofWrites,
    });
    const result = await checkFeatureAccess(USER, 'bankroll_pro');
    assert.equal(result.hasAccess, false, 'a failed read must not grant');
    assert.equal(result.isVip, false);
    assert.equal(result.unknown, true, 'a failed read must be reported as unknown, not as a server no');
    assert.equal(calls, 3, 'it asks three times before giving up');
    assert.deepEqual(proofWrites, [], 'nothing is written without a server answer');
    assert.deepEqual([...new Set(reads)], ['smarter-poker-auth'], 'the only storage read is the session token to send');
});

test('a server that refuses to answer (503, 401, 429) is unknown too', async () => {
    for (const status of [503, 401, 429, 500]) {
        const { checkFeatureAccess } = loadCheckFeatureAccess({
            fetchImpl: async () => json(status, { status: 'unknown', hasAccess: true, isVip: true }),
            storage: HOSTILE_STORAGE,
            proofWrites: [],
        });
        const result = await checkFeatureAccess(USER, 'lives');
        assert.equal(result.hasAccess, false, `HTTP ${status} must not grant`);
        assert.equal(result.unknown, true, `HTTP ${status} must be unknown`);
    }
});

test('the server no beats everything on the device', async () => {
    const proofWrites = [];
    const { checkFeatureAccess } = loadCheckFeatureAccess({
        fetchImpl: async () => json(200, { status: 'denied', hasAccess: false, isVip: false, reason: 'not-entitled', diamonds: 40 }),
        storage: HOSTILE_STORAGE,
        proofWrites,
    });
    const result = await checkFeatureAccess(USER, 'bankroll_pro');
    assert.equal(result.hasAccess, false);
    assert.equal(result.unknown, undefined, 'a server no is a real no');
    assert.equal(result.diamonds, 40);
    assert.deepEqual(proofWrites, [[USER, false]], 'the device hint is corrected from the server answer');
});

test('the server yes grants, and asks the one authenticated route', async () => {
    const seen = [];
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const { checkFeatureAccess } = loadCheckFeatureAccess({
        fetchImpl: async (url, init) => {
            seen.push([url, init?.headers?.Authorization]);
            return json(200, { status: 'granted', hasAccess: true, isVip: false, reason: 'daily-pass', expiresAt, diamonds: 7 });
        },
        storage: { 'smarter-poker-auth': JSON.stringify({ access_token: 'tok' }) },
        proofWrites: [],
    });
    const result = await checkFeatureAccess(USER, 'poker_near_me');
    assert.deepEqual(seen, [['/api/gates/feature-access?featureKey=poker_near_me', 'Bearer tok']]);
    assert.equal(result.hasAccess, true);
    assert.equal(result.isVip, false);
    assert.equal(result.isDailyUnlock, true);
    assert.equal(result.expiresAt.toISOString(), expiresAt);
    assert.ok(!seen[0][0].includes(USER), 'the user id is never sent: the server reads the session');
});

test('a slow start is retried and then answered: a VIP is not refused for one failed read', async () => {
    let calls = 0;
    const { checkFeatureAccess } = loadCheckFeatureAccess({
        fetchImpl: async () => {
            calls++;
            if (calls < 3) return json(503, {});
            return json(200, { status: 'granted', hasAccess: true, isVip: true, reason: 'vip', expiresAt: '2099-01-01T00:00:00Z', diamonds: 1 });
        },
        storage: {},
        proofWrites: [],
    });
    const result = await checkFeatureAccess(USER, 'bankroll_pro');
    assert.equal(result.hasAccess, true);
    assert.equal(result.isVip, true);
    assert.equal(result.expiresAt, null, 'VIP shows no pass countdown');
});

test('a malformed 200 is not a yes', async () => {
    const { checkFeatureAccess } = loadCheckFeatureAccess({
        fetchImpl: async () => json(200, { hasAccess: true, isVip: true }),
        storage: HOSTILE_STORAGE,
        proofWrites: [],
    });
    const result = await checkFeatureAccess(USER, 'bankroll_pro');
    assert.equal(result.hasAccess, false);
    assert.equal(result.unknown, true);
});

test('no shared browser code debits Diamonds, writes a pass, grants VIP or holds a pass price', () => {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? walk(p) : /\.(js|jsx|ts|tsx|mjs)$/.test(e.name) ? [p] : [];
    });
    const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    const files = walk(path.join(ROOT, 'src'));
    assert.ok(files.length > 50);
    const offenders = files.filter((f) => {
        const src = strip(fs.readFileSync(f, 'utf8'));
        return /['"`](?:deduct_diamonds|add_diamonds_to_balance|award_diamonds)['"`]/.test(src)
            || /from\(\s*['"`]premium_feature_access['"`]\s*\)\s*\.\s*(?:insert|upsert|update|delete)\s*\(/.test(src);
    });
    assert.deepEqual(offenders, [], 'the server sells a pass: POST /api/gates/purchase-pass');
    const gate = strip(read(SHARED_GATE));
    assert.doesNotMatch(gate, /purchaseVipWithDiamonds|VIP_DIAMOND_COST|DAILY_UNLOCK_ALL_COST|\bis_vip\b/);
    assert.doesNotMatch(gate.slice(gate.indexOf('export const FEATURE_CONFIG')), /cost: \d/);
});

test('the week pass is the same server purchase, and its length is the server answer', () => {
    const gate = read(SHARED_GATE);
    assert.match(gate, /export async function purchaseWeeklyUnlockAll\(userId\) \{\s+return purchaseFeatureAccess\(userId, 'weekly_unlock_all'\);\s+\}/);
    assert.match(gate, /durationHours: body\.durationHours,/);
    assert.doesNotMatch(gate, /168|\b600\b/, 'a pass length or price is typed in the browser');
});
