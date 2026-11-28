# Title Case on every shared UI string (2026-11-28)

Dan's house rule for Club Commander: every word of a UI label is capitalised
("Connection Error. Please Try Again.", "Add To Waitlist"), acronyms stay as
written (RSVP, PIN, VIP, URL) and each part of a hyphenated word is
capitalised ("Buy-In", "Check-In").

48 files under `src/` (201 strings, including labels that open with a value such as "{n} Players" and "Page {n} Of {total}"): toasts and inline errors
(`setError`, `setPinError`), placeholders, aria-labels, field labels,
empty states, modal headings, promotion template copy shown on the TV
boards, tier taglines, and the `error` / `message` values that the shared
server helpers (`auth.js`, `serverAuth.js`, `apiRateLimit.js`,
`apiErrorHandler.js`, `premiumFeatureGate.js`, `home-games/rpcBridge.js`)
return to the UI.

Deliberately unchanged, because they are stored or compared values:
hand names in `promotions/HighHandDisplay.jsx` ("Four of a Kind" is a saved
`hand_type`), the comp ledger default descriptions in
`comps/CompIssueModal.jsx`, `reason` codes from the Twilio and push helpers, the SMS and push message
bodies in `lib/commander/{twilio,notifications,pushNotifications}.js` (messages
to a player's phone, written as sentences, not app labels),
console/log text, and the long upstream-only club-page paragraph in
`CommanderLayout.jsx` (prose, not a label).

The strings were found and rewritten by Commander's scanner
(`scripts/title-case-scan.mjs` in smarter-poker-commander), which parses each
file and only touches text in UI positions. Commander's vendored copy gets the
identical files in its consumer PR (upstream first, per Commander law 3.5),
and its law test `tests/unit/titleCase.law.test.js` scans the vendored copy
on every build.

Tests updated: `tests/club-buttons.test.mjs` (header aria-labels "Go Back",
"Go To The Hub"), `tests/apiErrorHandler.test.mjs` ("Internal Server Error").
