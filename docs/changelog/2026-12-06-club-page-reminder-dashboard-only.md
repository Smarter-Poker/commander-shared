# Club Page reminder: dashboard only, owner/manager/admin, weekly

The full-screen "Create Your Club Page" dialog in `CommanderLayout.jsx` opened
on every screen for every role, daily. It is now offered only on the dashboard,
only to owner, manager and admin, and "Remind Me Later" holds seven days.
Shipped in Commander's vendored copy on 2026-12-06 (Commander #234); this is
the same change upstream so a sync does not undo it.
`tests/club-page-reminder.test.mjs` pins it.
