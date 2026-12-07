# One PIN unlocks a sensitive section, not one page of it

The PIN unlock was stored per exact path, so a manager who unlocked Reports was
asked again on every individual report. `sensitiveRootFor()` (roleAccess.js)
names the section a path belongs to; the layout honours and records the
section-level unlock. Non-sensitive routes are unchanged.
