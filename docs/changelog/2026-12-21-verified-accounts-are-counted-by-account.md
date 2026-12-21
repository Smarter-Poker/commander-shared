# A verified sign-in is counted by account (2026-12-21)

- Seen: signed-in people behind one network address (a card room's staff on the
  venue's network) shared one allowance of five caps, so the sixth busy person
  was told "Too Many Requests" inside their own cap.
- Why: a Bearer token was never checked, so it could not be trusted to name a
  caller and the address had to be counted for everyone.
- Now: `src/lib/apiRateLimit.js` checks the token's signature locally (ES256
  against the project's published keys, fetched in the background at most once
  a minute and never on the request; or HS256 with `SUPABASE_JWT_SECRET`). A
  token that verifies, is unexpired, has the role `authenticated` and names an
  account id is counted by that account alone, at the route's cap.
- Unchanged: every other caller (no token, made-up, expired, anon or service
  key, any other algorithm) is counted by token and by address as before.
- New exports: `verifiedAccountId`, `installSigningKeys`,
  `resetSigningKeysForTest`. The project address comes from
  `NEXT_PUBLIC_SUPABASE_URL`, else `SUPABASE_URL`; none is written here.
- Guard: `tests/apiRateLimit.test.mjs` (12 new cases).
