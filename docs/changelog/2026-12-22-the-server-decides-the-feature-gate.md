# 2026-12-22: the server decides the feature gate

**What was wrong.** `checkFeatureAccess` (`src/lib/gates/premiumFeatureGate.js`)
still granted access from the VIP cache in localStorage once its requests had
failed (`degraded: true`, left in place by the 2026-08-05 fix). A person who
wrote `sp-vip-proof` and blocked two requests opened every gated feature. It
also read `is_vip` with no expiry check and read `premium_feature_access`
through the browser client.

**Fix.** It asks one authenticated route, `GET /api/gates/feature-access`
(served by World Hub, which runs VIP with expiry, then an unexpired
`daily_unlock_all` pass, then a pass for the feature), three tries. Outcomes:
yes, no, and `unknown: true` when the server did not answer. Unknown is neither
a pass nor a paywall; callers offer Try Again. `vipCache.js` is documented as a
display hint only and is no longer read by the gate. The `lives` pass is
labelled "Go Live And Live Chat": watching Lives is free (owner ruling
2026-12-22).

**Guard.** `tests/featureGateServerDecides.test.mjs`; World Hub:
`__tests__/no-gate-grants-from-the-device.law.test.mjs`.

**Consumers.** World Hub carries the same two files in its vendored copy
(Smarter-Poker-World-Hub, branch `agent/cw-vip/hub-gates`) together with the
route. Commander does not call `checkFeatureAccess`.
