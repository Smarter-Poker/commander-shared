# The PIN gate ignores the URL fragment

CommanderLayout compared sensitive routes with `router.asPath` after removing only the query string. A URL such as `/commander/settings#x` therefore matched no sensitive route and the page opened without the PIN prompt. All three reads now remove the query and the fragment, so the gate, the override purpose and the stored unlock key agree on one path. `tests/pin-gate-ignores-fragment.test.mjs` fails if a query-only split returns.
