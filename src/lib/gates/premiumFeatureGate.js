/**
 * GENERIC PREMIUM FEATURE GATE
 * Reusable day-pass access gate logic for any feature
 * Adapted from bankroll/premiumFeatureGate.js to support any feature_key and cost
 */

import { supabase } from '../supabase';
import { busEmit } from '../../engine/EventBus';
import { writeVipProof } from './vipCache';

// A person's Diamond balance is readable only by them and platform staff
// (decided 2026-09-30): `authenticated` has no SELECT grant on
// profiles.diamonds for any row, so the owner reads it through the owner path,
// which only ever returns the caller's own row. Same contract as World Hub's
// src/lib/ownProfile.js: somebody else's id reads nothing.
async function readOwnVipAndDiamonds(userId) {
    if (!userId) return { data: null, error: null };
    const { data, error } = await supabase.rpc('get_my_full_profile');
    if (error) return { data: null, error };
    const row = Array.isArray(data) ? data[0] || null : data || null;
    if (!row || String(row.id) !== String(userId)) return { data: null, error: null };
    return { data: { is_vip: row.is_vip, diamonds: row.diamonds }, error: null };
}

/** Where the server answers the gate question. Served by World Hub. */
export const FEATURE_ACCESS_ROUTE = '/api/gates/feature-access';

const ACCESS_ATTEMPTS = 3;
const ACCESS_TIMEOUT_MS = 6000;
const ACCESS_RETRY_WAIT_MS = 700;

function readSessionToken() {
    try {
        if (typeof localStorage === 'undefined') return null;
        return JSON.parse(localStorage.getItem('smarter-poker-auth') || '{}').access_token || null;
    } catch (_) {
        return null;
    }
}

/**
 * Check if user has access to a premium feature.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE SERVER DECIDES. NOTHING SAVED ON THE DEVICE CAN (2026-12-22).
 *
 * History of this function:
 *   - Before 2026-08-05 it read localStorage['sp-vip-status'] first and
 *     returned hasAccess:true on a string match.
 *   - 2026-08-05 moved the cache to the failure path, bound it to the user id
 *     and gave it 24 hours ("degraded"). That left the same door open one step
 *     further in: block the two requests in devtools, write `sp-vip-proof`, and
 *     the gate opened. It also read `is_vip` with no expiry check and read the
 *     pass table through the browser client.
 *
 * It now asks one authenticated route, FEATURE_ACCESS_ROUTE, which runs the
 * same checks in the same order as the API routes (VIP with expiry, then an
 * unexpired `daily_unlock_all` pass, then a pass for this feature).
 *
 * Three outcomes:
 *   hasAccess: true                  the server said yes
 *   hasAccess: false                 the server said no
 *   hasAccess: false, unknown: true  the server did not answer
 *
 * `unknown` is never a yes and never a no. A caller must offer Try Again: not
 * a paywall (a paying VIP on a slow connection is not "not VIP") and not the
 * feature (a failed read is not a pass). The cache in vipCache.js is written
 * here for badges only and is never read here.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * @param {string} userId - User UUID. Only says "somebody is signed in": the
 *   server identifies the caller from their session and never from this value.
 * @param {string} featureKey - Feature identifier (e.g., 'bankroll_pro', 'poker_near_me', 'personal_assistant')
 * @returns {Promise<{hasAccess: boolean, isVip: boolean, expiresAt: Date|null, diamonds: number, isDailyUnlock?: boolean, unknown?: boolean, error?: string}>}
 */
export async function checkFeatureAccess(userId, featureKey) {
    if (!userId) return { hasAccess: false, isVip: false, expiresAt: null, diamonds: 0 };

    const url = `${FEATURE_ACCESS_ROUTE}?featureKey=${encodeURIComponent(String(featureKey || ''))}`;

    for (let attempt = 0; attempt < ACCESS_ATTEMPTS; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, ACCESS_RETRY_WAIT_MS * attempt));
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), ACCESS_TIMEOUT_MS) : null;
        try {
            const headers = {};
            const token = readSessionToken();
            if (token) headers.Authorization = `Bearer ${token}`;
            const resp = await fetch(url, { headers, cache: 'no-store', signal: controller?.signal });
            if (!resp.ok) {
                // 401 while the session is still settling, 429, 503: the
                // server has not answered the question yet. Ask again.
                console.warn('[FeatureGate] access check not answered:', resp.status);
                continue;
            }
            const body = await resp.json();
            if (!body || (body.status !== 'granted' && body.status !== 'denied')) continue;

            const isVip = body.isVip === true;
            const hasAccess = body.status === 'granted' && body.hasAccess === true;
            // Badge hint for the next page load. Written from a server answer,
            // read by nothing that decides access.
            writeVipProof(userId, isVip);
            return {
                hasAccess,
                isVip: hasAccess && isVip,
                isDailyUnlock: hasAccess && body.reason === 'daily-pass',
                // A pass shows a countdown. VIP does not.
                expiresAt: hasAccess && !isVip && body.expiresAt ? new Date(body.expiresAt) : null,
                diamonds: Number.isFinite(body.diamonds) ? body.diamonds : 0,
            };
        } catch (e) {
            console.warn('[FeatureGate] access check failed:', e?.message || e);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    return {
        hasAccess: false,
        isVip: false,
        expiresAt: null,
        diamonds: 0,
        unknown: true,
        error: 'Access Check Unavailable',
    };
}

/**
 * Purchase day-pass access to a premium feature
 * @param {string} userId - User UUID
 * @param {string} featureKey - Feature identifier
 * @param {number} cost - Diamond cost
 * @param {number} durationHours - Access duration in hours (default 24)
 * @param {string} description - Human-readable description for transaction log
 * @returns {Promise<{success: boolean, expiresAt?: Date, newBalance?: number, error?: string}>}
 */
export async function purchaseFeatureAccess(userId, featureKey, cost, durationHours = 24, description = '') {
    // Get current balance + VIP check
    const { data: profile } = await readOwnVipAndDiamonds(userId);

    // VIP users don't need to purchase
    if (profile?.is_vip) {
        return { success: true, isVip: true };
    }

    const currentBalance = profile?.diamonds || 0;
    if (currentBalance < cost) {
        return {
            success: false,
            error: 'Insufficient Diamonds',
            required: cost,
            balance: currentBalance
        };
    }

    // Calculate expiry
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + durationHours);

    // Atomic diamond deduction via RPC (race-condition safe)
    let newBalance = currentBalance - cost;
    const { data: rpcResult, error: rpcError } = await supabase.rpc('deduct_diamonds', {
        p_user_id: userId,
        p_amount: cost,
        p_source: 'feature_unlock',
        p_metadata: { feature_key: featureKey, duration_hours: durationHours }
    });

    if (rpcError) {
        // Fallback to direct update if RPC doesn't exist
        if (rpcError.message?.includes('function') || rpcError.code === '42883') {
            const { error: directError } = await supabase.rpc('add_diamonds_to_balance', {
                p_user_id: userId,
                p_amount: -cost,
                p_type: 'feature_unlock',
                p_description: description || `${featureKey} - ${durationHours} Hour Access (Fallback)`,
                p_reference_id: null
            });
            if (directError) {
                return { success: false, error: 'Failed To Deduct Diamonds' };
            }
        } else {
            return { success: false, error: rpcError.message || 'Failed To Deduct Diamonds' };
        }
    } else if (rpcResult) {
        // RPC succeeded - use authoritative balance from DB
        if (rpcResult.success === false) {
            return { success: false, error: rpcResult.error || 'Insufficient Diamonds', balance: rpcResult.balance };
        }
        newBalance = rpcResult.balance ?? newBalance;
    }

    // Log transaction (skip if RPC already logged it)
    if (rpcError) {
        await supabase.from('diamond_transactions').insert({
            user_id: userId,
            amount: -cost,
            transaction_type: 'feature_unlock',
            description: description || `${featureKey} - ${durationHours} Hour Access`,
            metadata: { feature_key: featureKey, duration_hours: durationHours },
            balance_after: newBalance
        });
    }

    // Grant access
    const { error: accessError } = await supabase
        .from('premium_feature_access')
        .insert({
            user_id: userId,
            feature_key: featureKey,
            expires_at: expiresAt.toISOString(),
            diamonds_spent: cost
        });

    if (accessError) {
        // Refund on failure - award back the diamonds (never chain .catch() on Supabase query builders)
        try {
            await supabase.rpc('award_diamonds', {
                p_user_id: userId,
                p_amount: cost,
                p_source: 'feature_unlock_refund',
                p_metadata: { feature_key: featureKey, reason: 'access_grant_failed' }
            });
        } catch (e) {
            console.warn('[App] Handled promise rejection:', e?.message || e);
        }
        return { success: false, error: 'Failed To Grant Access' };
    }

    // 🚌 BUS EVENT: Notify the EventBus of diamond spend + feature access change
    busEmit.diamondsSpent(cost, `${featureKey} Day Pass`);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('feature-access-changed', { detail: { featureKey } }));
    }

    return {
        success: true,
        expiresAt,
        newBalance
    };
}

/**
 * Feature configuration map
 */
export const FEATURE_CONFIG = {
    bankroll_pro: { cost: 25, label: 'Bankroll Manager Pro', durationHours: 24 },
    poker_near_me: { cost: 25, label: 'Poker Near Me Pro', durationHours: 24 },
    personal_assistant: { cost: 100, label: 'Personal Assistant', durationHours: 24 },
    // Watching Lives is free (2026-12-22). This pass covers going live and live chat.
    lives: { cost: 25, label: 'Go Live And Live Chat', durationHours: 24 },
    gto_training: { cost: 25, label: 'GTO Training', durationHours: 24 },
    trivia_pvp: { cost: 25, label: 'PvP Trivia Battles', durationHours: 24 },
    custom_avatar: { cost: 25, label: 'Custom Avatar Builder', durationHours: 24 },
    daily_unlock_all: { cost: 150, label: 'Daily All-Access Pass', durationHours: 24 }
};

/** Diamond cost for a 30-day VIP membership */
export const VIP_DIAMOND_COST = 1999;

/**
 * Purchase VIP membership with diamonds (30 days)
 * @param {string} userId - User UUID
 * @returns {Promise<{success: boolean, expiresAt?: Date, newBalance?: number, error?: string}>}
 */
export async function purchaseVipWithDiamonds(userId) {
    if (!userId) return { success: false, error: 'Not Logged In' };

    // Check current status + balance
    const { data: profile } = await readOwnVipAndDiamonds(userId);

    if (!profile) return { success: false, error: 'Profile Not Found' };
    if (profile.is_vip) return { success: false, error: 'Already A VIP Member' };

    const currentBalance = profile.diamonds || 0;
    if (currentBalance < VIP_DIAMOND_COST) {
        return {
            success: false,
            error: 'Insufficient Diamonds',
            required: VIP_DIAMOND_COST,
            balance: currentBalance
        };
    }

    // Calculate expiry (30 days)
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    // Atomic diamond deduction via RPC
    let newBalance = currentBalance - VIP_DIAMOND_COST;
    const { data: rpcResult, error: rpcError } = await supabase.rpc('deduct_diamonds', {
        p_user_id: userId,
        p_amount: VIP_DIAMOND_COST,
        p_source: 'vip_membership',
        p_metadata: { type: 'diamond_vip', duration_days: 30 }
    });

    if (rpcError) {
        // Fallback to direct update if RPC doesn't exist
        if (rpcError.message?.includes('function') || rpcError.code === '42883') {
            const { error: directError } = await supabase.rpc('add_diamonds_to_balance', {
                p_user_id: userId,
                p_amount: -VIP_DIAMOND_COST,
                p_type: 'vip_membership',
                p_description: 'VIP Membership - 30 Day Diamond Purchase (fallback)',
                p_reference_id: null
            });
            if (directError) return { success: false, error: 'Failed To Deduct Diamonds' };
        } else {
            return { success: false, error: rpcError.message || 'Failed To Deduct Diamonds' };
        }
    } else if (rpcResult) {
        if (rpcResult.success === false) {
            return { success: false, error: rpcResult.error || 'Insufficient Diamonds', balance: rpcResult.balance };
        }
        newBalance = rpcResult.balance ?? newBalance;
    }

    // Log transaction (skip if RPC already logged)
    if (rpcError) {
        await supabase.from('diamond_transactions').insert({
            user_id: userId,
            amount: -VIP_DIAMOND_COST,
            transaction_type: 'vip_membership',
            description: 'VIP Membership - 30 Day Diamond Purchase',
            metadata: { type: 'diamond_vip', duration_days: 30 },
            balance_after: newBalance
        });
    }

    // Activate VIP on profile
    const { error: vipError } = await supabase
        .from('profiles')
        .update({
            is_vip: true,
            vip_tier: 'monthly',
            vip_expires_at: expiresAt.toISOString(),
            updated_at: new Date().toISOString()
        })
        .eq('id', userId);

    if (vipError) {
        // Refund on failure (never chain .catch() on Supabase query builders)
        try {
            const { error: refundErr } = await supabase.rpc('award_diamonds', {
                p_user_id: userId,
                p_amount: VIP_DIAMOND_COST,
                p_source: 'vip_membership_refund',
                p_metadata: { reason: 'vip_activation_failed' }
            });
            if (refundErr) throw refundErr;
        } catch {
            try {
                await supabase.rpc('add_diamonds_to_balance', {
                    p_user_id: userId,
                    p_amount: VIP_DIAMOND_COST,
                    p_type: 'vip_membership_refund',
                    p_description: 'VIP membership refund (activation failed)',
                    p_reference_id: null
                });
            } catch (e) {
                console.warn('[App] Handled promise rejection:', e?.message || e);
            }
        }
        return { success: false, error: 'Failed To Activate VIP' };
    }

    // Record in vip_subscriptions (non-critical, ignore errors; never chain .catch() on Supabase query builders)
    try {
        await supabase.from('vip_subscriptions').upsert({
            user_id: userId,
            tier: 'monthly',
            status: 'active',
            price_usd: 0,
            current_period_start: new Date().toISOString(),
            current_period_end: expiresAt.toISOString(),
            stripe_subscription_id: `diamond_${userId}_${Date.now()}`,
            updated_at: new Date().toISOString()
        }, { onConflict: 'user_id' });
    } catch (e) {
        console.warn('[App] Handled promise rejection:', e?.message || e);
    }

    // 🚌 BUS EVENT: Notify the EventBus of VIP diamond purchase
    busEmit.diamondsSpent(VIP_DIAMOND_COST, 'VIP Diamond Membership');
    // Update localStorage for instant UI feedback
    if (typeof window !== 'undefined') {
        localStorage.setItem('sp-vip-tier', 'monthly');
        window.dispatchEvent(new CustomEvent('vip-status-changed', { detail: { vipGranted: true } }));
    }

    return {
        success: true,
        expiresAt,
        newBalance
    };
}

// ═══════════════════════════════════════════════════════════════════════════════
// DAILY UNLOCK ALL - 150 💎 for 24-hour access to ALL pay-as-you-go features
// ═══════════════════════════════════════════════════════════════════════════════

export const DAILY_UNLOCK_ALL_COST = 150;

/**
 * Check if user has an active universal daily unlock pass
 * @param {string} userId - User UUID
 * @returns {Promise<{hasUnlock: boolean, expiresAt: Date|null}>}
 */
export async function checkDailyUnlockAll(userId) {
    if (!userId) return { hasUnlock: false, expiresAt: null };

    const now = new Date().toISOString();
    const { data, error } = await supabase
        .from('premium_feature_access')
        .select('expires_at')
        .eq('user_id', userId)
        .eq('feature_key', 'daily_unlock_all')
        .gt('expires_at', now)
        .order('expires_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (error) {
        console.warn('[DailyUnlockAll] Check error:', error.message);
    }

    if (data) {
        return { hasUnlock: true, expiresAt: new Date(data.expires_at) };
    }

    return { hasUnlock: false, expiresAt: null };
}

/**
 * Purchase 24-hour universal unlock for ALL features (150 💎)
 * @param {string} userId - User UUID
 * @returns {Promise<{success: boolean, expiresAt?: Date, newBalance?: number, error?: string}>}
 */
export async function purchaseDailyUnlockAll(userId) {
    return purchaseFeatureAccess(
        userId,
        'daily_unlock_all',
        DAILY_UNLOCK_ALL_COST,
        24,
        'Daily All-Access Pass - 24 Hour Unlock'
    );
}
