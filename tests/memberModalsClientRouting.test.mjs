import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const MEMBERS_DIR = new URL('../src/components/commander/members/', import.meta.url);
const PANEL_PATH = new URL('../src/components/commander/members/MemberDetailPanel.jsx', import.meta.url);
const SCAN_PATH = new URL('../src/components/commander/members/ScanMemberModal.jsx', import.meta.url);

const panelSrc = fs.readFileSync(PANEL_PATH, 'utf8');
const scanSrc = fs.readFileSync(SCAN_PATH, 'utf8');

function extractFunction(source, name) {
    const marker = `function ${name}(`;
    const start = source.indexOf(marker);
    assert.ok(start > -1, `expected ${marker} in source`);
    const paramsEnd = source.indexOf(')', start);
    assert.ok(paramsEnd > start, `expected closing parameter paren for ${name}`);
    const braceStart = source.indexOf('{', paramsEnd);
    assert.ok(braceStart > paramsEnd, `expected opening brace for ${name}`);
    let depth = 0;
    let end = -1;
    for (let i = braceStart; i < source.length; i += 1) {
        const ch = source[i];
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                end = i + 1;
                break;
            }
        }
    }
    assert.ok(end > braceStart, `expected closing brace for ${name}`);
    return source.slice(start, end);
}

function loadNavigationHelpers(source, names) {
    const code = names.map((name) => extractFunction(source, name)).join('\n');
    const factory = new Function(`${code}\nreturn { ${names.join(', ')} };`);
    return factory();
}

test('no file in src/components/commander/members/ uses full-page window.location navigation', () => {
    const entries = fs.readdirSync(MEMBERS_DIR).filter((name) => /\.(js|jsx|mjs)$/.test(name));
    assert.ok(entries.length >= 5, 'expected member components under src/components/commander/members/');

    for (const file of entries) {
        const fullPath = path.join(MEMBERS_DIR.pathname, file);
        const src = fs.readFileSync(fullPath, 'utf8');
        assert.doesNotMatch(src, /window\.location\.href\s*=/, `${file} must not assign window.location.href`);
        assert.doesNotMatch(src, /window\.location\.assign\s*\(/, `${file} must not call window.location.assign(`);
        assert.doesNotMatch(src, /window\.location\.replace\s*\(/, `${file} must not call window.location.replace(`);
    }
});

test('MemberDetailPanel uses Next.js useRouter and client-side navigation for all account status actions', () => {
    assert.match(panelSrc, /import\s*\{\s*useRouter\s*\}\s*from\s*'next\/router';/);
    assert.match(panelSrc, /const\s+router\s*=\s*useRouter\(\);/);
    assert.match(panelSrc, /router\.push\(url\)/);
    assert.match(panelSrc, /\bonNavigate,/);
    assert.doesNotMatch(panelSrc, /window\.location\.href\s*=/);
    assert.doesNotMatch(panelSrc, /window\.location\.assign\s*\(/);
    assert.doesNotMatch(panelSrc, /[\u2014\u2013]/, 'MemberDetailPanel must contain zero em or en dashes');
    assert.doesNotMatch(panelSrc, /\p{Extended_Pictographic}/u, 'MemberDetailPanel must contain zero emoji');

    assert.match(
        panelSrc,
        /navigateToRoute\(`\/commander\/cashier\?action=membership&member=\$\{encodeURIComponent\(formatMemberRouteName\(activeMember\)\)\}&member_id=\$\{encodeURIComponent\(activeMember\.id \?\? ''\)\}`\)/,
    );
    assert.match(
        panelSrc,
        /navigateToRoute\(`\/commander\/cashier\?action=addtime&member=\$\{encodeURIComponent\(formatMemberRouteName\(activeMember\)\)\}&member_id=\$\{encodeURIComponent\(activeMember\.id \?\? ''\)\}`\)/,
    );
    assert.match(
        panelSrc,
        /navigateToRoute\(`\/commander\/comps\?member=\$\{encodeURIComponent\(formatMemberRouteName\(activeMember\)\)\}&member_id=\$\{encodeURIComponent\(activeMember\.id \?\? ''\)\}`\)/,
    );
});

test('ScanMemberModal uses Next.js useRouter and client-side navigation for waitlist, profile, and cashier fallbacks', () => {
    assert.match(scanSrc, /import\s*\{\s*useRouter\s*\}\s*from\s*'next\/router';/);
    assert.match(scanSrc, /const\s+router\s*=\s*useRouter\(\);/);
    assert.match(scanSrc, /router\.push\(url\)/);
    assert.match(scanSrc, /\bonNavigate,/);
    assert.doesNotMatch(scanSrc, /window\.location\.href\s*=/);
    assert.doesNotMatch(scanSrc, /window\.location\.assign\s*\(/);
    assert.doesNotMatch(scanSrc, /[\u2014\u2013]/, 'ScanMemberModal must contain zero em or en dashes');
    assert.doesNotMatch(scanSrc, /\p{Extended_Pictographic}/u, 'ScanMemberModal must contain zero emoji');

    const waitlistIdx = scanSrc.indexOf('const handleAddToWaitlist =');
    const profileIdx = scanSrc.indexOf('const handleViewProfile =');
    const cashierIdx = scanSrc.indexOf('const handleOpenCashier =');
    const openCheckIdx = scanSrc.indexOf('if (!isOpen) return null;');
    assert.ok(waitlistIdx > -1 && profileIdx > waitlistIdx && cashierIdx > profileIdx && openCheckIdx > cashierIdx);

    const waitlistBody = scanSrc.slice(waitlistIdx, profileIdx);
    const profileBody = scanSrc.slice(profileIdx, cashierIdx);
    const cashierBody = scanSrc.slice(cashierIdx, openCheckIdx);

    assert.match(waitlistBody, /navigateCommanderRoute\(\s*`\/commander\/waitlist\/desk\?member=\$\{encodeURIComponent\(name\)\}&member_id=\$\{encodeURIComponent\(member\.id\)\}`,\s*\{\s*router,\s*onNavigate\s*\}/);
    assert.match(profileBody, /navigateCommanderRoute\(\s*`\/commander\/members\/\$\{encodeURIComponent\(member\.id\)\}`,\s*\{\s*router,\s*onNavigate\s*\}/);
    assert.match(cashierBody, /navigateCommanderRoute\(\s*`\/commander\/cashier\?action=addtime&member=\$\{encodeURIComponent\(name\)\}&member_id=\$\{encodeURIComponent\(member\.id\)\}`,\s*\{\s*router,\s*onNavigate\s*\}/);
});

test('MemberDetailPanel and ScanMemberModal navigateCommanderRoute behavior covers router.push, onNavigate fallback, async rejection safety, and internal-route guard', async () => {
    const panelHelpers = loadNavigationHelpers(panelSrc, ['formatMemberRouteName', 'navigateCommanderRoute']);
    const scanHelpers = loadNavigationHelpers(scanSrc, ['navigateCommanderRoute']);

    assert.equal(panelHelpers.formatMemberRouteName({ first_name: 'Phil', last_name: 'Ivey' }), 'Phil Ivey');
    assert.equal(panelHelpers.formatMemberRouteName({ first_name: 'Phil', last_name: null }), 'Phil');
    assert.equal(panelHelpers.formatMemberRouteName({ first_name: undefined, last_name: 'Ivey' }), 'Ivey');
    assert.equal(panelHelpers.formatMemberRouteName(null), '');

    for (const { label, navigateCommanderRoute } of [
        { label: 'MemberDetailPanel', navigateCommanderRoute: panelHelpers.navigateCommanderRoute },
        { label: 'ScanMemberModal', navigateCommanderRoute: scanHelpers.navigateCommanderRoute },
    ]) {
        const pushed = [];
        const router = {
            push(url) {
                pushed.push(url);
                return Promise.resolve(true);
            },
        };
        const target = '/commander/cashier?action=addtime&member=Phil%20Ivey&member_id=m-42';

        // Default Next.js router.push path
        assert.equal(navigateCommanderRoute(target, { router }), true, `${label}: router.push should succeed`);
        assert.deepEqual(pushed, [target]);

        // Rejected router.push promise is caught without causing an unhandled rejection
        const rejectingRouter = {
            push() {
                return Promise.reject(new Error('route cancelled'));
            },
        };
        assert.equal(navigateCommanderRoute(target, { router: rejectingRouter }), true, `${label}: rejected router.push must not throw`);
        await new Promise((resolve) => setImmediate(resolve));

        // Optional onNavigate prop works both without router and as an explicit override
        const navigated = [];
        const onNavigate = (url) => navigated.push(url);
        assert.equal(navigateCommanderRoute(target, { router: null, onNavigate }), true, `${label}: onNavigate fallback when router is null`);
        assert.equal(navigateCommanderRoute(target, { router, onNavigate }), true, `${label}: explicit onNavigate override`);
        assert.deepEqual(navigated, [target, target]);
        assert.equal(pushed.length, 1, `${label}: router.push not invoked when onNavigate override is supplied`);

        // Missing router and missing onNavigate fails safely without throwing
        assert.equal(navigateCommanderRoute(target, { router: null }), false, `${label}: null router returns false`);
        assert.equal(navigateCommanderRoute(target, { router: {} }), false, `${label}: router without push returns false`);
        assert.equal(navigateCommanderRoute(target), false, `${label}: omitted options returns false`);

        // Only internal /commander/ routes are accepted
        assert.equal(navigateCommanderRoute('https://evil.example/commander/cashier', { router }), false, `${label}: external URL rejected`);
        assert.equal(navigateCommanderRoute('javascript:alert(1)', { router }), false, `${label}: javascript URL rejected`);
        assert.equal(navigateCommanderRoute('', { router }), false, `${label}: empty string rejected`);
        assert.equal(navigateCommanderRoute(null, { router }), false, `${label}: null rejected`);
        assert.equal(pushed.length, 1, `${label}: rejected inputs never reach router.push`);
    }
});

test('ScanMemberModal supports no-Enter CMDV2 idle auto-lookup, duplicate-on-error debounce, and iPad camera recovery', () => {
    const helpers = loadNavigationHelpers(scanSrc, ['isStructuredMemberScanInput']);
    assert.equal(helpers.isStructuredMemberScanInput('CMDV2.1996.mem_123.17340000.abcdef0123456789'), true);
    assert.equal(helpers.isStructuredMemberScanInput('CMD-1996-ABC12345'), true);
    assert.equal(helpers.isStructuredMemberScanInput('https://commander.smarter.poker/commander/check-in/CMD-1996-ABC12345'), true);
    assert.equal(helpers.isStructuredMemberScanInput('https://commander.smarter.poker/commander/kiosk?qr=CMD-1996-ABC12345'), true);
    assert.equal(helpers.isStructuredMemberScanInput('CMDV2.1996.mem_123'), false, 'incomplete CMDV2 prefix must wait');
    assert.equal(helpers.isStructuredMemberScanInput('Marcus'), false, 'plain name typing must not auto-trigger');
    assert.match(scanSrc, /lastAttemptRef/);
    assert.match(scanSrc, /visibilitychange/);
    assert.match(scanSrc, /track\.onended|videoTrack\.onended/);
    assert.match(scanSrc, /FACING_STORAGE_KEY/);
    assert.match(scanSrc, /effective_photo_url/);
    assert.match(scanSrc, /Resume Camera/);
});
