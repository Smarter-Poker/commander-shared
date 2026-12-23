# The Browser No Longer Buys A Pass

Date: 2026-12-23.

`purchaseFeatureAccess` debited Diamonds from the browser with a price the browser
chose, inserted the pass itself and refunded when that failed. Browser roles lost
those rights on 2026-08-03, so it had refused every player since. It now names the
pass and a request id to World Hub's `POST /api/gates/purchase-pass`, which sells it
in one database transaction. A purchase nobody answered keeps its request id, so a
retry cannot charge twice.

- Deleted: the browser debit, the direct inserts, the refund path,
  `purchaseVipWithDiamonds`, `VIP_DIAMOND_COST`, `DAILY_UNLOCK_ALL_COST` and the
  prices in `FEATURE_CONFIG`. Prices arrive with the gate's answer (`passes`).
- `checkFeatureAccess` reports the free first week: `isTrial`, `trialEndsAt`.

The file is byte for byte World Hub's vendored copy on `agent/cw-vip/hub-entitlement`.
Club Commander re-exports it and imports it nowhere. `/api/gates` is not in
Commander's list of forwarded routes; add it there before using the gate.
