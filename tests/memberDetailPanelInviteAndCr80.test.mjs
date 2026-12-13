import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { getMemberCardQrPayload } from '../src/lib/commander/memberCardQrPayload.js';

const PANEL_PATH = new URL('../src/components/commander/members/MemberDetailPanel.jsx', import.meta.url);
const CARD_PATH = new URL('../src/components/commander/members/MemberCard.jsx', import.meta.url);
const src = fs.readFileSync(PANEL_PATH, 'utf8');
const cardSrc = fs.readFileSync(CARD_PATH, 'utf8');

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
            DUPLICATE_LINK_ERROR_FALLBACK,
            PRINT_CARD_ERROR_FALLBACK,
            RESTRICTED_MEMBER_STATUSES,
            SMS_REASON_LABELS,
            describeSmsReason,
            hasActiveSelfExclusionNote,
            isMemberInviteRestricted,
            readCr80PhotoPref,
            writeCr80PhotoPref,
            mergeMemberPatch,
            resolveResendInviteOutcome,
            sanitizeOptionalText,
            extractError,
            isPlainObject,
        };
    `);
    return factory();
}

function loadCardHelpers() {
    const startIdx = cardSrc.indexOf('function escapeHtml(');
    const endIdx = cardSrc.indexOf('export default function MemberCard(');
    assert.ok(startIdx > -1 && endIdx > startIdx, 'MemberCard helper block boundaries must exist');
    const helperBlock = cardSrc
        .slice(startIdx, endIdx)
        .replace(/\bexport\s+function\s+/g, 'function ');
    const factory = new Function('getMemberCardQrPayload', `
        ${helperBlock}
        return {
            escapeHtml,
            sanitizeImageUrl,
            isPrivateOrLoopbackHost,
            isDefaultAvatarUrl,
            sanitizePortraitUrl,
            resolveCardPortraitUrl,
            resolveEffectiveCardTheme,
            buildPrintableMemberCardHtml,
        };
    `);
    return factory(getMemberCardQrPayload);
}

test('MemberDetailPanel enforces zero em/en dashes, zero api.qrserver.com, zero window.open(, zero emoji, and zero raw .data reads', () => {
    assert.doesNotMatch(src, /[—–]/, 'MemberDetailPanel must not contain em or en dashes');
    assert.doesNotMatch(src, /api\.qrserver\.com/, 'must not use external qrserver');
    assert.doesNotMatch(src, /window\.open\s*\(/, 'must not call window.open(');
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, 'must contain zero emoji');
    assert.doesNotMatch(src, /\b\w+\.data\?\.\w+|\b\w+\.data\.[a-zA-Z_]/, 'must use apiData() instead of raw .data.<field>');
    assert.match(src, /\bSend\b[^;]*from 'lucide-react'/s, 'Send icon must be imported from lucide-react');
});

test('all invite, SMS reason, print error, and CR80 UI strings strictly follow House Title Case', () => {
    const uiStrings = [
        'Smarter.Poker Account Invite',
        'Also Text Link To Phone',
        'Resend Smarter.Poker Invite',
        'Sending Invite...',
        'Could Not Send Smarter.Poker Invite',
        'That Smarter.Poker Account Is Already Linked To Another Member In This Room',
        'Could Not Print Member Card. Please Try Again.',
        'Carrier Refused This Number',
        'Player Opted Out Of SMS',
        'Hourly SMS Limit Reached',
        'Venue SMS Disabled In Settings',
        'Destination Country Not Supported',
        'Invalid Phone Number',
        'No Phone Number On File',
        'SMS Provider Not Configured',
        'SMS Safety Check Unavailable',
        'SMS Preference Check Unavailable',
        'SMS Rate Limiter Unavailable',
        'SMS Delivery Failed',
        'Existing Smarter.Poker Account Linked & Club Added (Email & SMS Sent)',
        'Existing Smarter.Poker Account Linked & Club Added (Email Sent)',
        'Existing Smarter.Poker Account Linked & Club Added (SMS Sent; Email Delivery Failed)',
        'Existing Smarter.Poker Account Linked & Club Added (Notification Delivery Failed)',
        'Smarter.Poker Invite Sent By Email & SMS',
        'Smarter.Poker Invite Emailed',
        'Smarter.Poker Invite Texted (Email Delivery Failed)',
        'Invite Link Created, But Email & SMS Providers Are Not Configured',
        'Invite Link Could Not Be Delivered Right Now',
        'Add An Email Address To Send A Smarter.Poker Invite',
        'Include Member Photo On CR80 Card',
    ];
    for (const label of uiStrings) {
        assert.ok(src.includes(label), `expected UI string in MemberDetailPanel.jsx: ${label}`);
        assert.deepEqual(notTitleCase(label), [], `expected House Title Case for: ${label}`);
    }
    assert.ok(!src.includes('Number Opted Out'), 'must never mislabel sms_suppressed as Number Opted Out');
    assert.ok(!src.includes('Add An Email Or Phone Number To Send A Smarter.Poker Invite'), 'must not promise phone-only invites work');
});

test('MemberDetailPanel resets invite & print state ONLY on member id change, preserves state on same-member updates, and clears inviteNotice in startEdit', () => {
    assert.match(src, /const \[resendingInvite, setResendingInvite\] = useState\(false\);/);
    assert.match(src, /const \[inviteNotice, setInviteNotice\] = useState\(null\);/);
    assert.match(src, /const \[includeSmsInvite, setIncludeSmsInvite\] = useState\(true\);/);
    assert.match(src, /const \[includeCr80Photo, setIncludeCr80Photo\] = useState\(\(\) => readCr80PhotoPref\(\)\);/);
    assert.match(src, /const \[printCardError, setPrintCardError\] = useState\(''\);/);
    assert.match(src, /const resendingInviteRef = useRef\(false\);/);
    assert.match(src, /const resendReqIdRef = useRef\(0\);/);

    const idChangedStart = src.indexOf('if (idChanged) {');
    const idChangedEnd = src.indexOf('if (!memberId) return undefined;', idChangedStart);
    assert.ok(idChangedStart > -1 && idChangedEnd > idChangedStart);
    const idChangedBlock = src.slice(idChangedStart, idChangedEnd);
    assert.match(idChangedBlock, /resendReqIdRef\.current \+= 1;/);
    assert.match(idChangedBlock, /resendingInviteRef\.current = false;/);
    assert.match(idChangedBlock, /setResendingInvite\(false\);/);
    assert.match(idChangedBlock, /setInviteNotice\(null\);/);
    assert.match(idChangedBlock, /setIncludeSmsInvite\(true\);/);
    assert.match(idChangedBlock, /setPrintCardError\(''\);/);

    const sameMemberStart = src.indexOf('// Merge parent updates for the SAME member');
    const sameMemberEnd = src.indexOf('// Keep editForm synchronized', sameMemberStart);
    assert.ok(sameMemberStart > -1 && sameMemberEnd > sameMemberStart);
    const sameMemberBlock = src.slice(sameMemberStart, sameMemberEnd);
    assert.doesNotMatch(sameMemberBlock, /setResendingInvite\(/);
    assert.doesNotMatch(sameMemberBlock, /setInviteNotice\(/);
    assert.doesNotMatch(sameMemberBlock, /setIncludeSmsInvite\(/);

    const startEditIdx = src.indexOf('const startEdit = () => {');
    const requestSaveIdx = src.indexOf('const requestSave = () => {', startEditIdx);
    assert.ok(startEditIdx > -1 && requestSaveIdx > startEditIdx);
    const startEditBody = src.slice(startEditIdx, requestSaveIdx);
    assert.match(startEditBody, /setInviteNotice\(null\);/);
    assert.match(startEditBody, /setPrintCardError\(''\);/);
});

test('MemberDetailPanel enforces self-exclusion, role gate, email-required honesty, synchronous lock, and monotonic ABA race guard', () => {
    assert.match(src, /isExcluded = false,/);
    assert.match(src, /canResendInvite = true,/);
    assert.match(src, /printFormat = '80mm',/);
    assert.match(src, /cardTheme = 'light',/);
    assert.match(src, /const isMemberRestricted = isMemberInviteRestricted\(activeMember, isExcluded\);/);
    assert.match(src, /const canSendInvite = canResendInvite !== false;/);
    assert.match(src, /const showInviteAction = Boolean\(!editing && canSendInvite && !activeMember\.user_id && !isMemberRestricted\);/);
    assert.match(src, /const showInviteSection = Boolean\(!editing && canSendInvite && !isMemberRestricted && \(!activeMember\.user_id \|\| inviteNotice\)\);/);

    // Invite action gated strictly on hasInviteEmail (never phone-only)
    assert.match(src, /\{showInviteAction && \(\s*hasInviteEmail \? \(/);
    assert.doesNotMatch(src, /hasInviteContact/);
    assert.match(src, /Add An Email Address To Send A Smarter\.Poker Invite/);

    assert.match(src, /data-testid="member-detail-resend-sms-toggle"/);
    assert.match(src, /data-testid="member-detail-resend-invite-button"/);
    assert.match(src, /disabled=\{resendingInvite\}/);
    assert.match(src, /resendingInvite \? 'Sending Invite\.\.\.' : 'Resend Smarter\.Poker Invite'/);

    const handlerStart = src.indexOf('const handleResendInvite = async () =>');
    const handlerEnd = src.indexOf('const handleToggleCr80Photo =', handlerStart);
    assert.ok(handlerStart > -1 && handlerEnd > handlerStart);
    const handlerBody = src.slice(handlerStart, handlerEnd);
    assert.match(handlerBody, /resendingInviteRef\.current/);
    assert.match(handlerBody, /!hasInviteEmail/);
    assert.match(handlerBody, /!canSendInvite/);
    assert.match(handlerBody, /isMemberRestricted/);
    assert.match(handlerBody, /resendingInviteRef\.current = true;/);
    assert.match(handlerBody, /const reqId = \+\+resendReqIdRef\.current;/);
    assert.match(handlerBody, /commanderFetch\(\s*'\/api\/commander\/members\/' \+ encodeURIComponent\(targetMemberId\) \+ '\/resend-invite'/);
    assert.match(handlerBody, /method:\s*'POST'/);
    assert.match(handlerBody, /'Content-Type':\s*'application\/json'/);
    assert.match(handlerBody, /body:\s*JSON\.stringify\(\{\s*send_sms:\s*Boolean\(includeSmsInvite && sanitizeOptionalText\(activeMember\.phone\)\)\s*\}\)/);
    assert.match(handlerBody, /!mountedRef\.current \|\| prevMemberIdRef\.current !== targetMemberId \|\| resendReqIdRef\.current !== reqId/);
    assert.match(handlerBody, /mountedRef\.current && prevMemberIdRef\.current === targetMemberId && resendReqIdRef\.current === reqId/);
    assert.match(handlerBody, /resendingInviteRef\.current = false;\s*setResendingInvite\(false\);/);
    assert.match(handlerBody, /onUpdate\?\.\(merged\)/);
});

test('hasActiveSelfExclusionNote and isMemberInviteRestricted guard status, active/expired/malformed tags, and isExcluded prop', () => {
    const { hasActiveSelfExclusionNote, isMemberInviteRestricted } = loadPanelHelpers();
    const nowMs = Date.parse('2026-12-13T12:00:00Z');

    // Note tag parsing
    assert.equal(hasActiveSelfExclusionNote(null, nowMs), false);
    assert.equal(hasActiveSelfExclusionNote('', nowMs), false);
    assert.equal(hasActiveSelfExclusionNote('Regular 2/5 player', nowMs), false);
    assert.equal(hasActiveSelfExclusionNote('[SELF_EXCLUSION:permanent]', nowMs), true);
    assert.equal(hasActiveSelfExclusionNote('[SELF_EXCLUSION:30d]', nowMs), true);
    assert.equal(hasActiveSelfExclusionNote('[self_exclusion:until=2027-01-01T00:00:00Z]', nowMs), true);
    assert.equal(hasActiveSelfExclusionNote('Player requested [SELF_EXCLUSION:90d until=2027-03-01T00:00:00.000Z by=floor]', nowMs), true);
    assert.equal(hasActiveSelfExclusionNote('[SELF_EXCLUSION:until=2026-06-01T00:00:00Z]', nowMs), false);
    assert.equal(hasActiveSelfExclusionNote('[SELF_EXCLUSION:until=2026-12-13T12:00:00Z]', nowMs), false);
    assert.equal(hasActiveSelfExclusionNote('[SELF_EXCLUSION:until=not-a-valid-date]', nowMs), true, 'malformed until date must fail closed');
    assert.equal(
        hasActiveSelfExclusionNote('[SELF_EXCLUSION:until=2025-01-01T00:00:00Z] renewed [SELF_EXCLUSION:until=2027-06-01T00:00:00Z]', nowMs),
        true,
        'active second tag must still restrict after expired earlier tag',
    );

    // Combined member restriction checks
    assert.equal(isMemberInviteRestricted({ membership_status: 'active', notes: '' }, false, nowMs), false);
    assert.equal(isMemberInviteRestricted({ membership_status: 'banned' }, false, nowMs), true);
    assert.equal(isMemberInviteRestricted({ membership_status: 'SUSPENDED' }, false, nowMs), true);
    assert.equal(isMemberInviteRestricted({ membership_status: 'self_excluded' }, false, nowMs), true);
    assert.equal(isMemberInviteRestricted({ membership_status: 'SELF_EXCLUDED' }, false, nowMs), true);
    assert.equal(isMemberInviteRestricted({ membership_status: 'active', notes: '[SELF_EXCLUSION:permanent]' }, false, nowMs), true);
    assert.equal(isMemberInviteRestricted({ membership_status: 'active', notes: '[SELF_EXCLUSION:until=2025-01-01T00:00:00Z]' }, false, nowMs), false);
    assert.equal(isMemberInviteRestricted({ membership_status: 'active', notes: '' }, true, nowMs), true);
    assert.equal(isMemberInviteRestricted(null, false, nowMs), true);
});

test('resolveResendInviteOutcome handles duplicate-link conflicts, linked_profile merge, all SMS reasons, and partial/total failures honestly', () => {
    const { resolveResendInviteOutcome, mergeMemberPatch, describeSmsReason } = loadPanelHelpers();

    // HTTP / envelope error cases
    assert.deepEqual(resolveResendInviteOutcome(false, { error: { message: 'Rate Limit Reached' } }), {
        ok: false,
        notice: { tone: 'err', text: 'Rate Limit Reached' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(false, { error: 'Member Missing Email' }), {
        ok: false,
        notice: { tone: 'err', text: 'Member Missing Email' },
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

    // Duplicate-link conflict (linked: false) MUST be treated as error and NEVER merge or claim success
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: {
            mode: 'linked_existing',
            linked: false,
            member: { id: 'm-1', user_id: 'u-other' },
        },
    }), {
        ok: false,
        notice: {
            tone: 'err',
            text: 'That Smarter.Poker Account Is Already Linked To Another Member In This Room',
        },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: {
            mode: 'linked_existing',
            linked: false,
            error: 'Account Already Linked To Member #1042',
        },
    }), {
        ok: false,
        notice: { tone: 'err', text: 'Account Already Linked To Member #1042' },
        linkedMember: null,
    });

    // linked_existing with linked !== false: all 4 delivery states + linked_profile merge
    const linkedBoth = resolveResendInviteOutcome(true, {
        success: true,
        data: {
            mode: 'linked_existing',
            linked: true,
            email_sent: true,
            sms_sent: true,
            member: { id: 'm-1', user_id: 'u-42' },
            linked_profile: { username: 'phil_ivey', avatar_url: 'https://cdn.smarter.poker/u42.jpg' },
        },
    });
    assert.deepEqual(linkedBoth, {
        ok: true,
        notice: {
            tone: 'ok',
            text: 'Existing Smarter.Poker Account Linked & Club Added (Email & SMS Sent)',
        },
        linkedMember: {
            id: 'm-1',
            user_id: 'u-42',
            linked_profile: { username: 'phil_ivey', avatar_url: 'https://cdn.smarter.poker/u42.jpg' },
        },
    });
    const merged = mergeMemberPatch(
        { id: 'm-1', first_name: 'Phil', effective_photo_url: 'https://cdn.example/a.jpg', user_id: null },
        linkedBoth.linkedMember,
    );
    assert.deepEqual(merged, {
        id: 'm-1',
        first_name: 'Phil',
        effective_photo_url: 'https://cdn.example/a.jpg',
        user_id: 'u-42',
        linked_profile: { username: 'phil_ivey', avatar_url: 'https://cdn.smarter.poker/u42.jpg' },
    });

    // linked_existing: email only (with & without SMS failure reason)
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { mode: 'linked_existing', email_sent: true, sms_sent: false, member: { id: 'm-1', user_id: 'u-42' } },
    }), {
        ok: true,
        notice: { tone: 'ok', text: 'Existing Smarter.Poker Account Linked & Club Added (Email Sent)' },
        linkedMember: { id: 'm-1', user_id: 'u-42' },
    });
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { mode: 'linked_existing', email_sent: true, sms_sent: false, sms_reason: 'sms_opted_out', member: { id: 'm-1', user_id: 'u-42' } },
    }), {
        ok: true,
        notice: {
            tone: 'ok',
            text: 'Existing Smarter.Poker Account Linked & Club Added (Email Sent; SMS Not Sent: Player Opted Out Of SMS)',
        },
        linkedMember: { id: 'm-1', user_id: 'u-42' },
    });

    // linked_existing: SMS only (email failed)
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { mode: 'linked_existing', email_sent: false, sms_sent: true, member: { id: 'm-1', user_id: 'u-42' } },
    }), {
        ok: true,
        notice: {
            tone: 'warn',
            text: 'Existing Smarter.Poker Account Linked & Club Added (SMS Sent; Email Delivery Failed)',
        },
        linkedMember: { id: 'm-1', user_id: 'u-42' },
    });

    // linked_existing: neither email nor SMS delivered
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { mode: 'linked_existing', email_sent: false, sms_sent: false, member: { id: 'm-1', user_id: 'u-42' } },
    }), {
        ok: true,
        notice: {
            tone: 'warn',
            text: 'Existing Smarter.Poker Account Linked & Club Added (Notification Delivery Failed)',
        },
        linkedMember: { id: 'm-1', user_id: 'u-42' },
    });
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: {
            mode: 'linked_existing',
            email_sent: false,
            sms_sent: false,
            sms_reason: 'sms_suppressed',
            member: { id: 'm-1', user_id: 'u-42' },
        },
    }), {
        ok: true,
        notice: {
            tone: 'warn',
            text: 'Existing Smarter.Poker Account Linked & Club Added (Notification Delivery Failed; SMS Not Sent: Carrier Refused This Number)',
        },
        linkedMember: { id: 'm-1', user_id: 'u-42' },
    });

    // Standard invite: email + SMS
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: true, sms_sent: true },
    }), {
        ok: true,
        notice: { tone: 'ok', text: 'Smarter.Poker Invite Sent By Email & SMS' },
        linkedMember: null,
    });

    // Standard invite: email only, no SMS failure
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: true, sms_sent: false },
    }), {
        ok: true,
        notice: { tone: 'ok', text: 'Smarter.Poker Invite Emailed' },
        linkedMember: null,
    });
    assert.equal(describeSmsReason('not_requested'), '');
    assert.equal(describeSmsReason('sms_not_requested'), '');
    assert.equal(describeSmsReason('unknown_provider_fault'), 'SMS Delivery Failed');

    // Standard invite: EVERY SMS failure/skip reason must be reported accurately (never swallowed or mislabeled)
    const expectedSmsReasons = [
        ['sms_suppressed', 'Carrier Refused This Number'],
        ['sms_opted_out', 'Player Opted Out Of SMS'],
        ['sms_rate_limited', 'Hourly SMS Limit Reached'],
        ['venue_sms_disabled', 'Venue SMS Disabled In Settings'],
        ['destination_blocked', 'Destination Country Not Supported'],
        ['invalid_phone', 'Invalid Phone Number'],
        ['missing_phone', 'No Phone Number On File'],
        ['sms_unconfigured', 'SMS Provider Not Configured'],
        ['suppression_check_failed', 'SMS Safety Check Unavailable'],
        ['preferences_check_failed', 'SMS Preference Check Unavailable'],
        ['rate_limit_unavailable', 'SMS Rate Limiter Unavailable'],
        ['sms_send_failed', 'SMS Delivery Failed'],
        ['sms_network_error', 'SMS Delivery Failed'],
    ];
    for (const [reason, expectedLabel] of expectedSmsReasons) {
        assert.equal(describeSmsReason(reason), expectedLabel, `describeSmsReason(${reason})`);
        const res = resolveResendInviteOutcome(true, {
            success: true,
            data: { email_sent: true, sms_sent: false, sms_reason: reason },
        });
        assert.deepEqual(res, {
            ok: true,
            notice: { tone: 'ok', text: `Smarter.Poker Invite Emailed (SMS Not Sent: ${expectedLabel})` },
            linkedMember: null,
        });
    }

    // Standard invite: SMS succeeded, email FAILED -> must never hide email failure!
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: true },
    }), {
        ok: true,
        notice: { tone: 'warn', text: 'Smarter.Poker Invite Texted (Email Delivery Failed)' },
        linkedMember: null,
    });

    // Standard invite: neither delivered — ONLY claim unconfigured when email_reason === 'email_unconfigured' and SMS not attempted or sms_unconfigured
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: false, email_reason: 'email_unconfigured' },
    }), {
        ok: true,
        notice: { tone: 'warn', text: 'Invite Link Created, But Email & SMS Providers Are Not Configured' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: false, email_reason: 'email_unconfigured', sms_reason: 'sms_unconfigured' },
    }), {
        ok: true,
        notice: { tone: 'warn', text: 'Invite Link Created, But Email & SMS Providers Are Not Configured' },
        linkedMember: null,
    });

    // Non-unconfigured total failure must report honest failure (and SMS reason if attempted)
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: false },
    }), {
        ok: false,
        notice: { tone: 'err', text: 'Invite Link Could Not Be Delivered Right Now' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: false, email_reason: 'email_send_failed', sms_reason: 'suppression_check_failed' },
    }), {
        ok: false,
        notice: { tone: 'err', text: 'Invite Link Could Not Be Delivered Right Now (SMS Not Sent: SMS Safety Check Unavailable)' },
        linkedMember: null,
    });
    assert.deepEqual(resolveResendInviteOutcome(true, {
        success: true,
        data: { email_sent: false, sms_sent: false, email_reason: 'email_unconfigured', sms_reason: 'venue_sms_disabled' },
    }), {
        ok: false,
        notice: {
            tone: 'err',
            text: 'Invite Link Could Not Be Delivered Right Now (Email Provider Not Configured; SMS Not Sent: Venue SMS Disabled In Settings)',
        },
        linkedMember: null,
    });
});

test('CR80 photo preference safely persists, forwards format/theme/includePhoto to MemberCard, and surfaces onPrintCard errors', () => {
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
    assert.match(src, /data-testid="member-detail-cr80-photo-toggle"/);
    assert.match(src, /data-testid="member-detail-print-error"/);
    assert.match(src, /Include Member Photo On CR80 Card/);
    assert.match(
        src,
        /<MemberCard member=\{activeMember\} venueName=\{venueName\} includePhoto=\{includeCr80Photo\} printFormat=\{printFormat\} cardTheme=\{cardTheme\} onPrint=\{onPrintCard \? handlePrintCard : undefined\} \/>/,
    );

    // handlePrintCard awaits onPrintCard, handles { printed: false, error } and thrown errors
    const printStart = src.indexOf('const handlePrintCard = async () =>');
    const printEnd = src.indexOf('const startEdit = () =>', printStart);
    assert.ok(printStart > -1 && printEnd > printStart);
    const printBody = src.slice(printStart, printEnd);
    assert.match(printBody, /const result = await onPrintCard\(activeMember, \{ includePhoto: includeCr80Photo \}\);/);
    assert.match(printBody, /isPlainObject\(result\) && result\.printed === false/);
    assert.match(printBody, /setPrintCardError\(extractError\(result, PRINT_CARD_ERROR_FALLBACK\)\)/);
    assert.match(printBody, /catch \(err\)/);
    assert.match(printBody, /setPrintCardError\(err\?\.message \|\| PRINT_CARD_ERROR_FALLBACK\)/);
});

test('MemberCard resolveCardPortraitUrl validates priority, skips default avatars, and blocks unsafe URLs', () => {
    const { resolveCardPortraitUrl } = loadCardHelpers();

    // Priority: linked_profile.avatar_url > effective_photo_url > photo_url
    assert.equal(
        resolveCardPortraitUrl({
            linked_profile: { avatar_url: 'https://cdn.smarter.poker/avatars/u1.webp' },
            effective_photo_url: 'https://cdn.smarter.poker/effective/m1.jpg',
            photo_url: 'https://cdn.smarter.poker/raw/m1.jpg',
        }),
        'https://cdn.smarter.poker/avatars/u1.webp',
    );

    // Skips default avatars (/avatars/table/free_ninja, /default-avatar, data:image/svg+xml) and falls back
    assert.equal(
        resolveCardPortraitUrl({
            linked_profile: { avatar_url: 'https://smarter.poker/avatars/table/free_ninja.png' },
            effective_photo_url: 'https://cdn.smarter.poker/effective/m1.jpg',
        }),
        'https://cdn.smarter.poker/effective/m1.jpg',
    );
    assert.equal(
        resolveCardPortraitUrl({
            linked_profile: { avatar_url: '/avatars/table/free_ninja.webp' },
            effective_photo_url: 'https://smarter.poker/default-avatar.png',
            photo_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        }),
        'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    );
    assert.equal(
        resolveCardPortraitUrl({
            linked_profile: { avatar_url: 'https://smarter.poker/%64efault-avatar.png' },
            photo_url: 'data:image/png;base64,iVBORw0KGgo=',
        }),
        'data:image/png;base64,iVBORw0KGgo=',
    );
    assert.equal(
        resolveCardPortraitUrl({
            linked_profile: { avatar_url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
            photo_url: 'data:image/webp;base64,UklGRh4AAABXRUJQ',
        }),
        'data:image/webp;base64,UklGRh4AAABXRUJQ',
    );

    // Allows safe root-relative paths and public http/https URLs while skipping default avatars
    assert.equal(
        resolveCardPortraitUrl({
            linked_profile: { avatar_url: '/avatars/custom-member-42.webp' },
        }),
        '/avatars/custom-member-42.webp',
    );
    assert.equal(
        resolveCardPortraitUrl({
            linked_profile: { avatar_url: 'http://cdn.smarter.poker/avatars/member-42.jpg' },
        }),
        'http://cdn.smarter.poker/avatars/member-42.jpg',
    );

    // Blocks every unsafe / disallowed URL shape
    const blockedUrls = [
        '',
        '   ',
        '/avatars/table/free_ninja.png',
        '/default-avatar.png',
        '/%64efault-avatar.png',
        '//evil.example/photo.jpg',
        '/\\evil.example/photo.jpg',
        'javascript:alert(1)',
        'http://127.0.0.1/insecure.jpg',
        'http://localhost/insecure.jpg',
        'http://user:pass@cdn.smarter.poker/photo.jpg',
        'ftp://cdn.smarter.poker/file.jpg',
        'data:image/svg+xml;utf8,<svg></svg>',
        'data:image/svg+xml;base64,PHN2Zz4=',
        'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
        'data:text/html;base64,PHNjcmlwdD4=',
        'data:image/png;base64,',
        'data:image/png;base64,not valid base64!',
        'data:image/jpeg;base64,' + 'A'.repeat(1_500_000),
        'https://cdn.smarter.poker/' + 'a'.repeat(2040),
        'https://user:pass@cdn.smarter.poker/photo.jpg',
        'https://user@cdn.smarter.poker/photo.jpg',
        'https://@cdn.smarter.poker/photo.jpg',
        'https://127.0.0.1/photo.jpg',
        'https://127.1/photo.jpg',
        'https://0.0.0.0/photo.jpg',
        'https://localhost/photo.jpg',
        'https://sub.localhost/photo.jpg',
        'https://printer.local/photo.jpg',
        'https://metadata.google.internal/photo.jpg',
        'https://metadata/photo.jpg',
        'https://10.0.0.5/photo.jpg',
        'https://172.16.0.1/photo.jpg',
        'https://172.31.255.254/photo.jpg',
        'https://192.168.1.50/photo.jpg',
        'https://169.254.169.254/latest/meta-data',
        'https://100.64.0.1/photo.jpg',
        'https://[::1]/photo.jpg',
        'https://[::]/photo.jpg',
        'https://[fe80::1]/photo.jpg',
        'https://[fc00::1]/photo.jpg',
        'https://[fd12:3456::1]/photo.jpg',
        'https://[::ffff:127.0.0.1]/photo.jpg',
        'https://[::ffff:169.254.169.254]/photo.jpg',
        'https://[::ffff:10.0.0.1]/photo.jpg',
        'https://cdn.smarter.poker/photo.jpg\n<script>alert(1)</script>',
        'https://cdn.smarter.poker/photo\u0000.jpg',
    ];
    for (const url of blockedUrls) {
        assert.equal(
            resolveCardPortraitUrl({ linked_profile: { avatar_url: url }, effective_photo_url: url, photo_url: url }),
            '',
            `must reject unsafe portrait URL: ${url.slice(0, 80)}`,
        );
    }

    assert.equal(resolveCardPortraitUrl(null), '');
    assert.equal(resolveCardPortraitUrl({}), '');
});

test('MemberCard renders CR80-only sanitized portrait preview & print HTML and preserves PR #172 light/dark layout', () => {
    const { buildPrintableMemberCardHtml } = loadCardHelpers();

    const memberWithPhoto = {
        first_name: 'Phil',
        last_name: 'Ivey',
        member_number: 'CLB-1001',
        qr_code: 'CMD-1996-a1b2c3d4',
        membership_tier: 'yearly',
        linked_profile: {
            avatar_url: 'https://cdn.smarter.poker/portraits/phil.jpg?v=1&t="ok"',
        },
    };
    const qrUrl = 'data:image/png;base64,iVBORw0KGgo=';

    // 1. CR80 + includePhoto: true (light theme)
    const cr80Light = buildPrintableMemberCardHtml(memberWithPhoto, 'Texas Card House', qrUrl, {
        format: 'cr80',
        theme: 'light',
        includePhoto: true,
    });
    assert.match(cr80Light, /@page \{ size: 86mm 54mm; margin: 0; \}/);
    assert.match(cr80Light, /class="card card--cr80-photo"/);
    assert.match(cr80Light, /class="portrait-wrap"/);
    assert.match(cr80Light, /height: 44vh; max-height: 24mm; border: 1\.5px solid #000; background: #fff;/);
    assert.match(cr80Light, /\.flank-left \{ width: 100%; min-width: 0; overflow: hidden;/);
    assert.match(cr80Light, /\.flank-right \{ width: 100%; min-width: 0; overflow: hidden;/);
    assert.match(cr80Light, /class="flank-right flank-right--stacked"/);
    assert.match(cr80Light, /class="club-stack"/);
    assert.match(cr80Light, /src="https:\/\/cdn\.smarter\.poker\/portraits\/phil\.jpg\?v=1&amp;t=&quot;ok&quot;"/);

    // 2. CR80 + includePhoto: true (dark theme)
    const cr80Dark = buildPrintableMemberCardHtml(memberWithPhoto, 'Texas Card House', qrUrl, {
        format: 'cr80',
        theme: 'dark',
        includePhoto: true,
    });
    assert.match(cr80Dark, /height: 44vh; max-height: 24mm; border: 1\.5px solid #fff; background: #000;/);
    assert.match(cr80Dark, /class="card card--cr80-photo"/);

    // 3. 80mm NEVER renders portrait even when includePhoto: true
    const thermal80 = buildPrintableMemberCardHtml(memberWithPhoto, 'Texas Card House', qrUrl, {
        format: '80mm',
        theme: 'light',
        includePhoto: true,
    });
    assert.match(thermal80, /@page \{ size: 62mm 48mm; margin: 0; \}/);
    assert.doesNotMatch(thermal80, /card--cr80-photo/);
    assert.doesNotMatch(thermal80, /<img class="portrait"/);
    assert.doesNotMatch(thermal80, /cdn\.smarter\.poker\/portraits\/phil\.jpg/);

    // 4. CR80 with includePhoto: false (default) NEVER renders portrait
    const cr80NoPhoto = buildPrintableMemberCardHtml(memberWithPhoto, 'Texas Card House', qrUrl, {
        format: 'cr80',
        theme: 'light',
    });
    assert.doesNotMatch(cr80NoPhoto, /card--cr80-photo/);
    assert.doesNotMatch(cr80NoPhoto, /<img class="portrait"/);

    // 5. CR80 with unsafe portrait URL falls back cleanly without rendering portrait
    const cr80Unsafe = buildPrintableMemberCardHtml(
        { ...memberWithPhoto, linked_profile: { avatar_url: 'https://127.0.0.1/secret.jpg' } },
        'Texas Card House',
        qrUrl,
        { format: 'cr80', theme: 'light', includePhoto: true },
    );
    assert.doesNotMatch(cr80Unsafe, /card--cr80-photo/);
    assert.doesNotMatch(cr80Unsafe, /127\.0\.0\.1/);

    // 6. WYSIWYG React preview wiring + PR #172 displayTier DOM casing preserved
    assert.match(cardSrc, /includePhoto = false,/);
    assert.match(cardSrc, /const isCr80 = printFormat === 'cr80';/);
    assert.match(cardSrc, /const showCr80Portrait = Boolean\(isCr80 && includePhoto && portraitUrl\);/);
    assert.match(cardSrc, /data-testid="member-card-cr80-portrait"/);
    assert.match(cardSrc, /const displayTier = String\(member\.membership_tier \|\| member\.role \|\| 'Member'\)\.replace\(\/_\/g, ' '\);/);
    assert.doesNotMatch(cardSrc, /member\.id/, 'MemberCard must never reference member.id');
});
