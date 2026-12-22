# 2026-12-22: the category stars are back, and they are saved

**What was wrong.** The review form asked for Game Quality, Host and Location
stars that no column could hold. #218 stopped asking.

**Now.** `commander_home_game_reviews` has the three columns (Club Arena
`20261222220624`), so the form asks again. They are optional; pressing a star
twice takes it back. `REVIEW_CATEGORIES` is the one list of names and labels.

**Guard.** Commander `tests/unit/homeGameReviews.test.js`: every value the form
sends is a column the route stores.
