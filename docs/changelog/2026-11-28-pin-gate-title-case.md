# PIN gate copy in Title Case (2026-11-28)

#SmarterDesign polish for Club Commander. The manager PIN gate in
`src/components/commander/shared/CommanderLayout.jsx` shouted
"ACCESS RESTRICTED" and used sentence case for its subtitle and error
messages. Dan's rule is Title Case on every UI label.

| Before | After |
|---|---|
| ACCESS RESTRICTED | Access Restricted |
| This page requires elevated permissions. / Enter an authorized PIN to continue. | This Page Requires Elevated Permissions. / Enter An Authorized PIN To Continue. |
| Too many attempts - wait 30 seconds | Too Many Attempts - Wait 30 Seconds |
| Enter at least 4 digits | Enter At Least 4 Digits |
| No venue session - please log in first | No Venue Session - Please Log In First |
| Too many failed attempts - locked for 30 seconds | Too Many Failed Attempts - Locked For 30 Seconds |
| Invalid PIN (N attempts remaining) | Invalid PIN (N Attempts Remaining) |
| Access denied - ROLE role does not have permission for this page | Access Denied - The ROLE Role Does Not Have Permission For This Page |
| Verification failed - try again | Verification Failed - Try Again |

Copy only; no behaviour change. Commander's vendored copy receives the same
hunk in its own PR (upstream first, per Commander law 3.5).

Regression: `tests/pin-gate-title-case.test.mjs` (fails on the old copy,
passes now) checks the title, subtitle and every fixed `setPinError` message.
