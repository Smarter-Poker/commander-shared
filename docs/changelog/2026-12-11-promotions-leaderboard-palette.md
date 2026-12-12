# Promotions and leaderboard colours back on the approved palette

2026-12-11. Consumer: Club Commander Promotions page and promotion editor.

- `PromotionCard.jsx` and `PromotionBuilder.jsx`: the Drawing type was orange
  (`#F97316`); it is now silver (`#A9C4DE`).
- `LeaderboardDisplay.jsx`: first-place text was amber-brown (`#92400E`) and
  third place was orange (`#9A3412` text, `#F97316` icon); they are now navy
  (`#0C4A6E`, `#1E3A5F`) with a silver-blue icon (`#7FA6C9`).
- `tests/promotions-leaderboard-palette.test.mjs` fails if an off-palette hex
  returns to these three files.

Not changed: `AuditLogViewer.jsx` also uses `#F97316` for the staff role; it
belongs to the admin pages and is left for that owner.
