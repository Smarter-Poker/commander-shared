# 2026-12-22: a refused home game review is not thanked

**What was wrong.** `PlayerRating` awaited `onSubmit` and then always showed
"Thanks For Your Review", so a refused or failed save looked saved and the
player's text was gone. It also asked for Game Quality, Host and Location stars
that `commander_home_game_reviews` has no columns for.

**Fix.** A rejected or `false` `onSubmit` keeps the form and the text with an
error. One press sends one review. The three stars that were never stored are
no longer asked for.

**Guard.** `tests/player-rating-refusal.test.mjs`; Commander renders the form in
`tests/unit/homeGameReviews.test.js`.
