import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const PANEL_PATH = new URL('../src/components/commander/members/MemberDetailPanel.jsx', import.meta.url);
const src = fs.readFileSync(PANEL_PATH, 'utf8');

const notTitleCase = (text) => String(text || '')
    .replace(/\$\{[^}]*\}/g, ' ')
    .split(/[\s/]+/)
    .filter((word) => /^[a-z]/.test(word.replace(/^[("'`]+/, '')));

function loadPanelHelpers() {
    const startIdx = src.indexOf('function isPlainObject(');
    const endIdx = src.indexOf('function Field(');
    assert.ok(startIdx > -1 && endIdx > startIdx, 'helper block boundaries must exist');
    const helperBlock = src.slice(startIdx, endIdx);
    const factory = new Function(`
        ${helperBlock}
        return {
            CR80_PHOTO_PREF_KEY,
            INVITE_ERROR_FALLBACK,
            readCr80PhotoPref,
            writeCr80PhotoPref,
            mergeMemberPatch,
            resolveResendInviteOutcome,
            sanitizeOptionalText,
        };
    `);
    return factory();
}

test('MemberDetailPanel enforces zero em/en dashes, zero api.qrserver.com, zero window.open(, zero emoji, and zero raw .data reads', () => {
    assert.doesNotMatch(src, /[—–]/, 'MemberDetailPanel must not contain em or en dashes');
    assert.doesNotMatch(src, /api\.qrserver\.com/, 'must not use external qrserver');
    assert.doesNotMatch(src, /window\.open\s*\(/, 'must not call window.open(');
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, 'must contain zero emoji');
    assert.doesNotMatch(src, /\b\w+\.data\?\.\w+|\b\w+\.data\.[a-zA-Z_]/, 'must use apiData() instead of raw .data.<field>');
    assert.match(src, /\bSend\b[^;]*from 'lucide-react'/s, 'Send icon must be imported from lucide-react');
});

test('all new invite and CR80 UI strings strictly follow House Title Case', () => {
    const uiStrings = [
        'Smarter.Poker Account Invite',
        'Also Text Link To Phone',
        'Resend Smarter.Poker Invite',
        'Sending Invite...',
        'Could Not Send Smarter.Poker Invite',
        'Existing Smarter.Poker Account Linked & Club Added',
        'Existing Smarter.Poker Account Linked & Club Added (SMS Sent)',
        'Smarter.Poker Invite Sent By Email & SMS',
        'Smarter.Poker Invite Emailed (SMS Skipped: Number Opted Out)',
        'Smarter.Poker Invite Emailed',
        'Smarter.Poker Invite Sent By SMS',
        'Invite Link Created, But Email & SMS Providers Are Not Configured',
        'Add An Email Or Phone Number To Send A Smarter.Poker Invite',
        'Include Member Photo On CR80 Card',
    ];
    for (const label of uiStrings) {
        assert.ok(src.includes(label), `expected UI string in MemberDetailPanel.jsx: ${label}`);
        assert.deepEqual(notTitleCase(label), [], `expected House Title Case for: ${label}`);
    }
});

test('MemberDetailPanel resets invite state ONLY on member id change and preserves state on same-member updates', () => {
    assert.match(src, /const \[resendingInvite, setResendingInvite\] = useState\(false\);/);
    assert.match(src, /const \[inviteNotice, setInviteNotice\] = useState\(null\);/);
    assert.match(src, /const \[includeSmsInvite, setIncludeSmsInvite\] = useState\(true\);/);
    assert.match(src, /const \[includeCr80Photo, setIncludeCr80Photo\] = useState\(\(\) => readCr80PhotoPref\(\)\);/);

    const idChangedStart = src.indexOf('if (idChanged) {');
    const idChangedEnd = src.indexOf('if (!memberId) return undefined;', idChangedStart);
    assert.ok(idChangedStart > -1 && idChangedEnd > idChangedStart);
    const idChangedBlock = src.slice(idChangedStart, idChangedEnd);
    assert.match(idChangedBlock, /setResendingInvite\(false\);/);
    assert.match(idChangedBlock, /setInviteNotice\(null\);/);

    const sameMemberStart = src.indexOf('// Merge parent updates for the SAME member');
    const sameMemberEnd = src.indexOf('// Keep editForm synchronized', sameMemberStart);
    assert.ok(sameMemberStart > -1 && sameMemberEnd > sameMemberStart);
    const sameMemberBlock = src.slice(sameMemberStart, sameMemberEnd);
    assert.doesNotMatch(sameMemberBlock, /setResendingInvite\(/);
    assert.doesNotMatch(sameMemberBlock, /setInviteNotice\(/);
});

test('MemberDetailPanel gates invite block by editing, user_id, and banned/suspended status, and wires resend-invite POST payload', () => {
    assert.match(src, /\['banned', 'suspended'\]\.includes\(\s*String\(activeMember\.membership_status \|\| ''\)\.toLowerCase\(\)/);
    assert.match(src, /const showInviteAction = Boolean\(!editing && !activeMember\.user_id && !isMemberRestricted\);/);
    assert.match(src, /const showInviteSection = Boolean\(!editing && !isMemberRestricted && \(!activeMember\.user_id \|\| inviteNotice\)\);/);

    assert.match(src, /data-testid="member-detail-resend-sms-toggle"/);
    assert.match(src, /data-testid="member-detail-resend-invite-button"/);
    assert.match(src, /disabled=\{resendingInvite\}/);
    assert.match(src, /resendingInvite \? 'Sending Invite\.\.\.' : 'Resend Smarter\.Poker Invite'/);

    const handlerStart = src.indexOf('const handleResendInvite = async () =>');
    const handlerEnd = src.indexOf('const handleToggleCr80Photo =', handlerStart);
    assert.ok(handlerStart > -1 && handlerEnd > handlerStart);
    const handlerBody = src.slice(handlerStart, handlerEnd);
    assert.match(handlerBody, /commanderFetch\(\s*'\/api\/commander\/members\/' \+ encodeURIComponent\(targetMemberId\) \+ '\/resend-invite'/);
    assert.match(handlerBody, /method:\s*'POST'/);
    assert.match(handlerBody, /'Content-Type':\s*'application\/json'/);
    assert.match(handlerBody, /body:\s*JSON\.stringify\(\{\s*send_sms:\s*Boolean\(includeSmsInvite && sanitizeOptionalText\(activeMember\.phone\)\)\s*\}\)/);
    assert.match(handlerBody, /prevMemberIdRef\.current !== targetMemberId/);
    assert.match(handlerBody, /onUpdate\?\.\(merged\)/);
});

test('resolveResendInviteOutcome handles all error and delivery responses honestly', () => {
    const { resolveResendInviteOutcome, mergeMemberPatch } = loadPanelHelpers();

    // Error cases
    assert.deepEqual(resolveResendInviteOutcome(false, { error: { message: 'Rate Limit Reached' } }), {
        ok: false,
        notice: { tone: 'err', text: 'Rate Limit Reached' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(false, { error: 'Member Missing Email Or Phone' }), {
        ok: false,
        notice: { tone: 'err', text: 'Member Missing Email Or Phone' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(true, { success: false }), {
        ok: false,
        notice: { tone: 'err', text: 'Could Not Send Smarter.Poker Invite' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(false, null), {
        ok: false,
        notice: { tone: 'err', text: 'Could Not Send Smarter.Poker Invite' },
        linkedMember: null,
    });

    // linked_existing without and with SMS, plus partial member merge
    const linked = resolveResendInviteOutcome(true, {
        success: true,
        data: { mode: 'linked_existing', sms_sent: false, member: { id: 'm-1', user_id: 'u-42' } },
    });
    assert.deepEqual(linked, {
        ok: true,
        notice: { tone: 'ok', text: 'Existing Smarter.Poker Account Linked & Club Added' },
        linkedMember: { id: 'm-1', user_id: 'u-42' },
    });
    const merged = mergeMemberPatch(
        { id: 'm-1', first_name: 'Phil', effective_photo_url: 'https://cdn.example/a.jpg', user_id: null },
        linked.linkedMember,
    );
    assert.deepEqual(merged, {
        id: 'm-1',
        first_name: 'Phil',
        effective_photo_url: 'https://cdn.example/a.jpg',
        user_id: 'u-42',
    });

    const linkedWithSms = resolveResendInviteOutcome(true, {
        success: true,
        data: { mode: 'linked_existing', sms_sent: true, member: { id: 'm-1', user_id: 'u-42' } },
    });
    assert.equal(linkedWithSms.notice.tone, 'ok');
    assert.match(linkedWithSms.notice.text, /^Existing Smarter\.Poker Account Linked & Club Added/);
    assert.match(linkedWithSms.notice.text, /SMS/);

    // email + SMS
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: true, sms_sent: true },
    }), {
        ok: true,
        notice: { tone: 'ok', text: 'Smarter.Poker Invite Sent By Email & SMS' },
        linkedMember: null,
    });

    // email only (suppressed SMS vs normal)
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: true, sms_sent: false, sms_reason: 'sms_suppressed' },
    }), {
        ok: true,
        notice: { tone: 'ok', text: 'Smarter.Poker Invite Emailed (SMS Skipped: Number Opted Out)' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: true, sms_sent: false },
    }), {
        ok: true,
        notice: { tone: 'ok', text: 'Smarter.Poker Invite Emailed' },
        linkedMember: null,
    });

    // SMS only
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: true },
    }), {
        ok: true,
        notice: { tone: 'ok', text: 'Smarter.Poker Invite Sent By SMS' },
        linkedMember: null,
    });

    // Neither provider configured
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: false },
    }), {
        ok: true,
        notice: { tone: 'warn', text: 'Invite Link Created, But Email & SMS Providers Are Not Configured' },
        linkedMember: null,
    });
});

test('CR80 photo preference safely persists to localStorage and forwards onPrintCard(activeMember, { includePhoto })', () => {
    const { CR80_PHOTO_PREF_KEY, readCr80PhotoPref, writeCr80PhotoPref } = loadPanelHelpers();
    assert.equal(CR80_PHOTO_PREF_KEY, 'commander_card_cr80_photo');

    const origStorage = globalThis.localStorage;
    try {
        // Missing storage fails open to true without throwing
        delete globalThis.localStorage;
        assert.equal(readCr80PhotoPref(), true);
        assert.doesNotThrow(() => writeCr80PhotoPref(false));

        // Throwing storage fails open to true without throwing
        globalThis.localStorage = {
            getItem() { throw new Error('security-error'); },
            setItem() { throw new Error('quota-exceeded'); },
        };
        assert.equal(readCr80PhotoPref(), true);
        assert.doesNotThrow(() => writeCr80PhotoPref(false));

        // Standard storage behavior: missing -> true, 'false' -> false, anything else -> true
        const store = new Map();
        globalThis.localStorage = {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
        };
        assert.equal(readCr80PhotoPref(), true);
        store.set(CR80_PHOTO_PREF_KEY, 'false');
        assert.equal(readCr80PhotoPref(), false);
        store.set(CR80_PHOTO_PREF_KEY, 'unexpected');
        assert.equal(readCr80PhotoPref(), true);

        writeCr80PhotoPref(false);
        assert.equal(store.get(CR80_PHOTO_PREF_KEY), 'false');
        assert.equal(readCr80PhotoPref(), false);
        writeCr80PhotoPref(true);
        assert.equal(store.get(CR80_PHOTO_PREF_KEY), 'true');
        assert.equal(readCr80PhotoPref(), true);
    } finally {
        if (origStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = origStorage;
    }

    // Prop & JSX wiring verification
    assert.match(src, /onPrintCard,\s*\}\)/);
    assert.match(src, /data-testid="member-detail-cr80-photo-toggle"/);
    assert.match(src, /Include Member Photo On CR80 Card/);
    const cardMatch = src.match(/<MemberCard member=\{activeMember\} venueName=\{venueName\} onPrint=\{(.+?)\} \/>/);
    assert.ok(cardMatch, 'MemberCard must receive conditional onPrint prop');

    // Evaluate the exact onPrint forwarding expression
    const buildOnPrint = new Function('onPrintCard', 'activeMember', 'includeCr80Photo', `return (${cardMatch[1]});`);
    assert.equal(buildOnPrint(undefined, { id: 'm1' }, true), undefined);

    const calls = [];
    const member = { id: 'm-99', first_name: 'Pat' };
    const fnFalse = buildOnPrint((m, opts) => calls.push({ m, opts }), member, false);
    assert.equal(typeof fnFalse, 'function');
    fnFalse();
    assert.deepEqual(calls, [{ m: member, opts: { includePhoto: false } }]);

    const fnTrue = buildOnPrint((m, opts) => calls.push({ m, opts }), member, true);
    fnTrue();
    assert.deepEqual(calls[1], { m: member, opts: { includePhoto: true } });
});
