# CSS as inner HTML, not a <style> text child (2026-11-28)

React hydration errors #425 ("Text content does not match server-rendered
HTML") then #423 (whole root re-rendered on the client) were logged on 48 of
52 Club Commander routes after Commander #170 fixed its own pages. The rest
came from six components in this package that wrote
`<style>{`css`}</style>`: React escapes a text child on the server
(`'` -> `&#x27;`, `>` -> `&gt;`), the browser keeps those entities literally
inside `<style>`, so the client's text never matched.

Now `<style dangerouslySetInnerHTML={{ __html: css }} />` (same bytes from
server and client) in:

- `components/commander/admin/ArenaLedger.jsx`
- `components/commander/shared/CommanderEffectsProvider.jsx`
- `components/commander/shared/CommanderLayout.jsx` (rendered on every staff page)
- `components/commander/shared/DealerTicker.jsx`
- `components/commander/shared/FloorCallAlert.js`
- `components/ui/SkeletonDark.jsx`

The CSS is constant in all six (no interpolated data). Also reconciled with
Commander's vendored copies, which had already replaced em dashes with plain
hyphens in DealerTicker (including the user-visible high hand ticker text),
FloorCallAlert and SkeletonDark comments, so those three are byte-identical
to the consumer again.

Regression: `tests/no-style-text-child.test.mjs` (fails on the old source,
passes now).
