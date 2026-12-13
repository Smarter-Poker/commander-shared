import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { getMemberCardQrPayload } from '../src/lib/commander/memberCardQrPayload.js';

const CARD_PATH = new URL('../src/components/commander/members/MemberCard.jsx', import.meta.url);
const SCAN_PATH = new URL('../src/components/commander/members/ScanMemberModal.jsx', import.meta.url);

const cardSrc = fs.readFileSync(CARD_PATH, 'utf8');
const scanSrc = fs.readFileSync(SCAN_PATH, 'utf8');

function loadMemberCardHelpers() {
    const startIdx = cardSrc.indexOf('function escapeHtml(');
    const endIdx = cardSrc.indexOf('export default function MemberCard(');
    assert.ok(startIdx > -1 && endIdx > startIdx, 'MemberCard helper block boundaries must exist');
    const helperBlock = cardSrc
        .slice(startIdx, endIdx)
        .replace(/\bexport\s+(?:async\s+)?function\s+/g, (m) => m.replace(/^export\s+/, ''));
    const factory = new Function('getMemberCardQrPayload', `
        ${helperBlock}
        return {
            DARK_TIER_NAMES,
            sanitizePortraitUrl,
            resolveCardPortraitUrl,
            resolveMemberDisplayName,
            resolveEffectiveCardTheme,
            resolveEarnedTierLabel,
            sanitizeEarnedTierColor,
            buildPrintableMemberCardHtml,
        };
    `);
    return factory(getMemberCardQrPayload);
}

function loadScanModalHelpers(defaultFetchImpl) {
    const startIdx = scanSrc.indexOf('function isPlainObject(');
    const endIdx = scanSrc.indexOf('export default function ScanMemberModal(');
    assert.ok(startIdx > -1 && endIdx > startIdx, 'ScanMemberModal helper block boundaries must exist');
    const helperBlock = scanSrc
        .slice(startIdx, endIdx)
        .replace(/\bexport\s+(?:async\s+)?function\s+/g, (m) => m.replace(/^export\s+/, ''));
    const factory = new Function('commanderFetch', `
        ${helperBlock}
        return {
            normalizeScanCode,
            isStructuredMemberScanInput,
            executeMemberScanLookup,
        };
    `);
    return factory(defaultFetchImpl);
}

test('DARK_TIER_NAMES includes all staff and premium tiers including dual_rate, brush, cashier, and security under by_tier', () => {
    const { DARK_TIER_NAMES, resolveEffectiveCardTheme } = loadMemberCardHelpers();

    const expectedDarkTiers = [
        'yearly', 'annual', 'vip', 'platinum', 'gold', 'founding', 'founder',
        'lifetime', 'staff', 'owner', 'manager', 'floor', 'dealer',
        'dualrate', 'dual_rate', 'brush', 'cashier', 'security',
    ];
    for (const tier of expectedDarkTiers) {
        assert.equal(DARK_TIER_NAMES.has(tier), true, `DARK_TIER_NAMES must include ${tier}`);
        assert.equal(
            resolveEffectiveCardTheme({ membership_tier: tier }, 'by_tier'),
            'dark',
            `by_tier membership_tier=${tier} must resolve to dark`,
        );
        assert.equal(
            resolveEffectiveCardTheme({ role: tier }, 'by_tier'),
            'dark',
            `by_tier role=${tier} must resolve to dark`,
        );
    }

    // Space-separated staff roles normalize to underscore keys
    assert.equal(resolveEffectiveCardTheme({ role: 'Dual Rate' }, 'by_tier'), 'dark');
    assert.equal(resolveEffectiveCardTheme({ membership_tier: 'Brush' }, 'by_tier'), 'dark');
    assert.equal(resolveEffectiveCardTheme({ membership_tier: 'Cashier' }, 'by_tier'), 'dark');
    assert.equal(resolveEffectiveCardTheme({ membership_tier: 'Security' }, 'by_tier'), 'dark');

    // Standard non-dark tiers remain light under by_tier
    for (const lightTier of ['daily', 'weekly', 'monthly', 'No Plan', 'standard', '']) {
        assert.equal(
            resolveEffectiveCardTheme({ membership_tier: lightTier }, 'by_tier'),
            'light',
            `by_tier membership_tier=${lightTier} must remain light`,
        );
    }
});

test('buildPrintableMemberCardHtml uses height: auto for multi-copy paged media and ellipsis truncation on .club-word and .tier', () => {
    const { buildPrintableMemberCardHtml } = loadMemberCardHelpers();
    const member = {
        first_name: 'Alex',
        last_name: 'Rivera',
        member_number: 'CLB-9042',
        qr_code: 'CMD-1996-a1b2c3d4',
        membership_tier: 'LEGACY VIP ACCESS',
    };
    const qrUrl = 'data:image/png;base64,iVBORw0KGgo=';

    const html = buildPrintableMemberCardHtml(member, 'SUPERLONGCLUBHOUSE POKER PALACE', qrUrl, {
        format: '80mm',
        theme: 'dark',
        density: 'crisp',
        copies: 3,
    });

    // html, body must use height: auto (never height: 100%) so multi-copy paged media never traps pages 2..N
    assert.match(html, /html,\s*body\s*\{[^}]*width:\s*100%;\s*height:\s*auto;/);
    assert.doesNotMatch(html, /html,\s*body\s*\{[^}]*height:\s*100%;/);

    // 3 copies rendered with page-break-after: always and :last-child auto
    const cardMatches = html.match(/<div class="card">/g) || [];
    assert.equal(cardMatches.length, 3);
    assert.match(html, /\.card:last-child\s*\{\s*page-break-after:\s*auto;\s*break-after:\s*auto;\s*\}/);

    // .club-word and .tier enforce single-line ellipsis truncation so long text cannot collide with centered QR
    assert.match(
        html,
        /\.club-word\s*\{[^}]*max-width:\s*100%;[^}]*white-space:\s*nowrap;\s*overflow:\s*hidden;\s*text-overflow:\s*ellipsis;/,
    );
    assert.match(
        html,
        /\.tier\s*\{[^}]*max-width:\s*100%;[^}]*white-space:\s*nowrap;\s*overflow:\s*hidden;\s*text-overflow:\s*ellipsis;/,
    );
});

test('buildPrintableMemberCardHtml aligns -webkit-text-stroke density compensation with memberCardPrint.js', () => {
    const { buildPrintableMemberCardHtml } = loadMemberCardHelpers();
    const member = { name: 'Dana White', member_number: 'CLB-200', qr_code: 'CMD-1996-11223344', membership_tier: 'vip' };
    const qrUrl = 'data:image/png;base64,iVBORw0KGgo=';

    // Dark cards: bold=0.45px, crisp=0.22px, normal=0 (no stroke)
    const darkBold = buildPrintableMemberCardHtml(member, 'Club', qrUrl, { theme: 'dark', density: 'bold' });
    const darkCrisp = buildPrintableMemberCardHtml(member, 'Club', qrUrl, { theme: 'dark', density: 'crisp' });
    const darkNormal = buildPrintableMemberCardHtml(member, 'Club', qrUrl, { theme: 'dark', density: 'normal' });
    assert.match(darkBold, /-webkit-text-stroke:\s*0\.45px #fff;/);
    assert.match(darkCrisp, /-webkit-text-stroke:\s*0\.22px #fff;/);
    assert.doesNotMatch(darkNormal, /-webkit-text-stroke:/);

    // Light cards: bold=0.3px, crisp=0 (no stroke), normal=0 (no stroke)
    const lightBold = buildPrintableMemberCardHtml(member, 'Club', qrUrl, { theme: 'light', density: 'bold' });
    const lightCrisp = buildPrintableMemberCardHtml(member, 'Club', qrUrl, { theme: 'light', density: 'crisp' });
    const lightNormal = buildPrintableMemberCardHtml(member, 'Club', qrUrl, { theme: 'light', density: 'normal' });
    assert.match(lightBold, /-webkit-text-stroke:\s*0\.3px #000;/);
    assert.doesNotMatch(lightBold, /-webkit-text-stroke:\s*0\.35px/);
    assert.doesNotMatch(lightCrisp, /-webkit-text-stroke:/);
    assert.doesNotMatch(lightNormal, /-webkit-text-stroke:/);
});

test('MemberCard display name fallback chain includes member_name, player_name, and display_name and preserves displayTier DOM casing', () => {
    const { resolveMemberDisplayName, buildPrintableMemberCardHtml } = loadMemberCardHelpers();
    const qrUrl = 'data:image/png;base64,iVBORw0KGgo=';

    assert.equal(resolveMemberDisplayName({ name: 'Exact Name', first_name: 'First', last_name: 'Last' }), 'Exact Name');
    assert.equal(resolveMemberDisplayName({ first_name: 'Phil', last_name: 'Ivey', member_name: 'Fallback' }), 'Phil Ivey');
    assert.equal(resolveMemberDisplayName({ member_name: 'Member Name Only', player_name: 'Player Name' }), 'Member Name Only');
    assert.equal(resolveMemberDisplayName({ player_name: 'Player Name Only', display_name: 'Display Name' }), 'Player Name Only');
    assert.equal(resolveMemberDisplayName({ display_name: 'Display Name Only' }), 'Display Name Only');
    assert.equal(resolveMemberDisplayName({ name: '   ', member_name: '  Trimmed Member  ' }), 'Trimmed Member');
    assert.equal(resolveMemberDisplayName({}), 'Member');
    assert.equal(resolveMemberDisplayName(null), 'Member');

    for (const [field, expected] of [
        ['member_name', 'Sam Member'],
        ['player_name', 'Pat Player'],
        ['display_name', 'Chris Display'],
    ]) {
        const html = buildPrintableMemberCardHtml(
            { [field]: expected, member_number: 'M-10', qr_code: 'CMD-1996-10101010' },
            'Club',
            qrUrl,
        );
        assert.match(html, new RegExp(`<div class="top-name">${expected}</div>`));
    }

    // React preview must preserve exact DOM casing on displayTier (CSS uppercase only, never .toUpperCase())
    assert.match(cardSrc, /const displayTier = String\(member\.membership_tier \|\| member\.role \|\| 'Member'\)\.replace\(\/_\/g, ' '\);/);
    assert.doesNotMatch(cardSrc, /const displayTier =[^\n]*\.toUpperCase\(/);
    assert.match(cardSrc, /className="w-full text-\[11px\] font-black uppercase[^"]*"[\s\S]*?>[\s\S]*?\{displayTier\}/);
    assert.match(cardSrc, /className="w-full text-\[10px\] font-black uppercase[^"]*"[\s\S]*?>[\s\S]*?\{displayTier\}/);
});

test('sanitizePortraitUrl allows safe root-relative paths and http/https public URLs while rejecting //evil.com and unsafe inputs', () => {
    const { sanitizePortraitUrl, resolveCardPortraitUrl, buildPrintableMemberCardHtml } = loadMemberCardHelpers();

    // Safe root-relative paths allowed
    assert.equal(sanitizePortraitUrl('/avatars/member-77.png'), '/avatars/member-77.png');
    assert.equal(sanitizePortraitUrl('/avatars/club/u_123.webp?v=2'), '/avatars/club/u_123.webp?v=2');
    assert.equal(
        resolveCardPortraitUrl({ photo_url: '/avatars/member-77.png' }),
        '/avatars/member-77.png',
    );

    // Public https and http allowed
    assert.equal(sanitizePortraitUrl('https://cdn.smarter.poker/u/1.jpg'), 'https://cdn.smarter.poker/u/1.jpg');
    assert.equal(sanitizePortraitUrl('http://cdn.smarter.poker/u/1.jpg'), 'http://cdn.smarter.poker/u/1.jpg');

    // Protocol-relative, backslash, default avatars, private hosts, credentials, and non-image schemes rejected
    const rejected = [
        '//evil.com/avatar.png',
        '//cdn.smarter.poker/avatar.png',
        '/\\evil.com/avatar.png',
        '/avatars/table/free_ninja.png',
        '/default-avatar.png',
        '/%64efault-avatar.png',
        'http://127.0.0.1/avatar.png',
        'http://localhost/avatar.png',
        'http://169.254.169.254/latest/meta-data',
        'http://user:pass@cdn.smarter.poker/avatar.png',
        'javascript:alert(1)',
        'data:image/svg+xml;base64,PHN2Zz4=',
    ];
    for (const url of rejected) {
        assert.equal(sanitizePortraitUrl(url), '', `expected sanitizePortraitUrl to reject: ${url}`);
    }

    // CR80 print HTML renders relative /avatars/... portrait cleanly
    const html = buildPrintableMemberCardHtml(
        {
            member_name: 'Relative Portrait',
            member_number: 'CLB-55',
            qr_code: 'CMD-1996-55555555',
            photo_url: '/avatars/member-77.png',
        },
        'Club',
        'data:image/png;base64,iVBORw0KGgo=',
        { format: 'cr80', includePhoto: true },
    );
    assert.match(html, /class="card card--cr80-photo"/);
    assert.match(html, /src="\/avatars\/member-77\.png"/);
});

test('ScanMemberModal executeMemberScanLookup invokes onOfflineLookup on network errors and HTTP >= 502, fails closed on offline rejection, and stays backward-compatible when omitted', async () => {
    const { executeMemberScanLookup } = loadScanModalHelpers(async () => {
        throw new Error('default fetch should not run when fetchImpl is supplied');
    });

    const sampleMember = { id: 'm-1', first_name: 'Phil', last_name: 'Ivey', member_number: 'CLB-101', membership_tier: 'vip' };

    // 1. Online 200 success: returns member and NEVER calls onOfflineLookup
    let offlineCalls = 0;
    const onlineOk = await executeMemberScanLookup({
        qrCode: '  CMDV2.1996.m-1.1700000000.abcdef012345  ',
        venueId: 'venue-1',
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { member: sampleMember } }),
        }),
        onOfflineLookup: async () => {
            offlineCalls += 1;
            return { ok: true, member: sampleMember };
        },
    });
    assert.deepEqual(onlineOk, { ok: true, member: sampleMember, offline: false });
    assert.equal(offlineCalls, 0);

    // 2. Network error (fetch throws) + onOfflineLookup succeeds -> displays offline-verified member
    const seenCodes = [];
    const netOfflineOk = await executeMemberScanLookup({
        qrCode: 'https://commander.smarter.poker/check-in/CMDV2.1996.m-1.1700000000.abcdef012345',
        venueId: 'venue-1',
        fetchImpl: async () => {
            throw new TypeError('Failed to fetch');
        },
        onOfflineLookup: async (rawCode) => {
            seenCodes.push(rawCode);
            return { ok: true, member: sampleMember, code: 'offline_verified' };
        },
    });
    assert.deepEqual(netOfflineOk, { ok: true, member: sampleMember, offline: true, code: 'offline_verified' });
    assert.deepEqual(seenCodes, ['CMDV2.1996.m-1.1700000000.abcdef012345']);

    // 3. Network error + onOfflineLookup returns fail-closed error (e.g. banned/revoked/other-club/cache-expired)
    const netOfflineFail = await executeMemberScanLookup({
        qrCode: 'CMD-1996-BANNED1',
        venueId: 'venue-1',
        fetchImpl: async () => {
            throw new TypeError('NetworkError when attempting to fetch resource');
        },
        onOfflineLookup: async () => ({
            ok: false,
            error: 'Member Banned At This Club',
            code: 'member_banned',
        }),
    });
    assert.deepEqual(netOfflineFail, {
        ok: false,
        error: 'Member Banned At This Club',
        code: 'member_banned',
        offline: true,
    });

    // 4. HTTP 502, 503, 504 gateway outages trigger onOfflineLookup
    for (const status of [502, 503, 504]) {
        let calledForStatus = false;
        const res = await executeMemberScanLookup({
            qrCode: 'CMD-1996-OUTAGE1',
            venueId: 'venue-1',
            fetchImpl: async () => ({
                ok: false,
                status,
                json: async () => ({ error: `Gateway Error ${status}` }),
            }),
            onOfflineLookup: async (code) => {
                calledForStatus = true;
                assert.equal(code, 'CMD-1996-OUTAGE1');
                return { ok: true, member: sampleMember };
            },
        });
        assert.equal(calledForStatus, true, `HTTP ${status} must invoke onOfflineLookup`);
        assert.equal(res.ok, true);
        assert.equal(res.offline, true);
        assert.deepEqual(res.member, sampleMember);
    }

    // 5. HTTP 503 + onOfflineLookup fail-closed rejection surfaces offline error
    const err503FailClosed = await executeMemberScanLookup({
        qrCode: 'CMD-1996-EXPIRED',
        venueId: 'venue-1',
        fetchImpl: async () => ({
            ok: false,
            status: 503,
            json: async () => ({ error: 'Service Unavailable' }),
        }),
        onOfflineLookup: async () => ({
            ok: false,
            error: 'Offline Cache Expired',
            code: 'cache_expired',
        }),
    });
    assert.deepEqual(err503FailClosed, {
        ok: false,
        error: 'Offline Cache Expired',
        code: 'cache_expired',
        offline: true,
    });

    // 6. HTTP 503 + onOfflineLookup returns null -> preserves original gateway error
    const err503Null = await executeMemberScanLookup({
        qrCode: 'CMD-1996-UNKNOWN',
        venueId: 'venue-1',
        fetchImpl: async () => ({
            ok: false,
            status: 503,
            json: async () => ({ error: 'Upstream Unavailable' }),
        }),
        onOfflineLookup: async () => null,
    });
    assert.deepEqual(err503Null, {
        ok: false,
        error: 'Upstream Unavailable',
        offline: false,
    });

    // 7. Authoritative server errors (400, 403, 404, 500) must NOT fall back to offline cache
    for (const status of [400, 403, 404, 500]) {
        let called = false;
        const res = await executeMemberScanLookup({
            qrCode: 'CMD-1996-OTHERCLUB',
            venueId: 'venue-1',
            fetchImpl: async () => ({
                ok: false,
                status,
                json: async () => ({ error: `Server Rejected (${status})` }),
            }),
            onOfflineLookup: async () => {
                called = true;
                return { ok: true, member: sampleMember };
            },
        });
        assert.equal(called, false, `HTTP ${status} must NOT invoke onOfflineLookup`);
        assert.deepEqual(res, {
            ok: false,
            error: `Server Rejected (${status})`,
            offline: false,
        });
    }

    // 8. Backward compatibility when onOfflineLookup is omitted
    const noPropNetErr = await executeMemberScanLookup({
        qrCode: 'CMD-1996-LEGACY',
        venueId: 'venue-1',
        fetchImpl: async () => {
            throw new Error('Failed to fetch');
        },
    });
    assert.deepEqual(noPropNetErr, { ok: false, error: 'Failed to fetch', offline: false });

    const noProp503 = await executeMemberScanLookup({
        qrCode: 'CMD-1996-LEGACY',
        venueId: 'venue-1',
        fetchImpl: async () => ({
            ok: false,
            status: 503,
            json: async () => null,
        }),
    });
    assert.deepEqual(noProp503, { ok: false, error: 'Member Lookup Failed (503)', offline: false });

    // 9. Component prop & offline indicator wiring checks
    assert.match(scanSrc, /\bonOfflineLookup,/);
    assert.match(scanSrc, /const \[offlineVerified, setOfflineVerified\] = useState\(false\);/);
    assert.match(scanSrc, /data-testid="scan-offline-verified-badge"/);
    assert.match(scanSrc, /Offline Verified/);
});

test('MemberCard renders optional earned_tier_label and sanitized earned_tier_color without changing by_tier or displayTier', () => {
    const {
        resolveEarnedTierLabel,
        sanitizeEarnedTierColor,
        resolveEffectiveCardTheme,
        buildPrintableMemberCardHtml,
    } = loadMemberCardHelpers();

    // Label normalization & deduplication against base membership_tier
    assert.equal(resolveEarnedTierLabel({ membership_tier: 'monthly', earned_tier_label: '  High Roller  ' }), 'High Roller');
    assert.equal(resolveEarnedTierLabel({ membership_tier: 'monthly', earned_tier_label: 'Black\nCard\tVIP' }), 'Black Card VIP');
    assert.equal(resolveEarnedTierLabel({ membership_tier: 'vip', earned_tier_label: 'VIP' }), '');
    assert.equal(resolveEarnedTierLabel({ membership_tier: 'monthly' }), '');
    assert.equal(resolveEarnedTierLabel({ membership_tier: 'monthly', earned_tier_label: 'Silver' }, 'Diamond'), 'Diamond');

    // Color sanitization blocks CSS/HTML injection and non-hex values
    assert.equal(sanitizeEarnedTierColor('#1054AE'), '#1054AE');
    assert.equal(sanitizeEarnedTierColor('#fff'), '#fff');
    assert.equal(sanitizeEarnedTierColor('#1054AE; background:url(x)'), '');
    assert.equal(sanitizeEarnedTierColor('rgb(16,84,174)'), '');
    assert.equal(sanitizeEarnedTierColor('red'), '');
    assert.equal(sanitizeEarnedTierColor(''), '');

    // by_tier continues keying exclusively off membership_tier / role
    assert.equal(
        resolveEffectiveCardTheme({ membership_tier: 'monthly', earned_tier_label: 'VIP', earned_tier_color: '#1054AE' }, 'by_tier'),
        'light',
    );

    const qrUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const member = {
        first_name: 'Maya',
        last_name: 'Chen',
        member_number: 'CLB-5510',
        qr_code: 'CMD-1996-aabbccdd',
        membership_tier: 'monthly',
        earned_tier_label: 'Apex <VIP>',
        earned_tier_color: '#1054AE',
    };

    // 80mm thermal keeps monochrome contrast and escapes earned tier HTML
    const thermalHtml = buildPrintableMemberCardHtml(member, 'Club Commander', qrUrl, { format: '80mm', theme: 'light' });
    assert.match(thermalHtml, /<div class="earned-tier">APEX &lt;VIP&gt;<\/div>/);
    assert.match(thermalHtml, /class="flank-right flank-right--stacked"/);
    assert.doesNotMatch(thermalHtml, /box-shadow:\s*inset 0 0 0 1\.1mm #1054AE/);

    // CR80 color stock applies sanitized accent ring & border color
    const cr80Html = buildPrintableMemberCardHtml(member, 'Club Commander', qrUrl, { format: 'cr80', theme: 'light' });
    assert.match(cr80Html, /<div class="earned-tier">APEX &lt;VIP&gt;<\/div>/);
    assert.match(cr80Html, /box-shadow:\s*inset 0 0 0 1\.1mm #1054AE;/);
    assert.match(cr80Html, /print-color-adjust:\s*exact !important;/);

    // Unsafe earned_tier_color is dropped from CR80 output
    const unsafeCr80 = buildPrintableMemberCardHtml(
        { ...member, earned_tier_color: '#1054AE;} body{display:none' },
        'Club Commander',
        qrUrl,
        { format: 'cr80', theme: 'light' },
    );
    assert.doesNotMatch(unsafeCr80, /display:none/);

    // No earned-tier div when member has no earned tier or matches membership_tier
    const plainHtml = buildPrintableMemberCardHtml(
        { ...member, earned_tier_label: '' },
        'Club Commander',
        qrUrl,
        { format: '80mm', theme: 'light' },
    );
    assert.doesNotMatch(plainHtml, /<div class="earned-tier">/);

    // React preview source wiring checks
    assert.match(cardSrc, /data-testid="member-card-earned-tier"/);
    assert.match(cardSrc, /data-earned-tier=\{resolvedEarnedTierLabel \|\| undefined\}/);
    assert.match(cardSrc, /earnedTierLabel,\s*\n\s*earnedTierColor,/);
});
