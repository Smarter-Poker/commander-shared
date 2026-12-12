# Preset report windows start on a business day

`reportRangeStartISO` made the 7, 30 and 90 day presets rolling windows: now minus seven days, minus a calendar month, minus three. A 7-day report opened at 3 PM began at 3 PM eight days earlier and counted part of a business day, and "30 Days" covered 28 to 31 days depending on the month. Each preset now starts at the venue's business-day boundary (rollover hour included) and covers exactly 7, 30 or 90 business days, today included. `REPORT_RANGE_DAYS` names the counts. Tests are in `tests/businessDate.test.mjs`.
