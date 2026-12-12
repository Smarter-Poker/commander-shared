# Commander Upgrade Dialog

The locked hamburger-menu action still opened a classless legacy popup. That
surface bypassed the staff workspace material and had no named dialog, keyboard
dismissal, or focus restoration.

`UpgradePlanDialog` now owns a native modal with the Members satin panel and
button tokens, cobalt primary action, a single raised rim, and scrollable content
on short phone screens. Native modal containment, explicit Tab wrapping, Escape,
backdrop dismissal, and restoration of the connected menu opener keep the
underlying working screen usable. The plan label, price, Maybe Later behavior,
and subscription settings destination are preserved.

This is an upstream UI dependency for the Commander design completion. Sync the
two new dialog files and the reviewed CommanderLayout import/render delta after
upstream merge. Preserve existing consumer overrides; no divergence allowance
is added. Consumer browser and production verification remain part of that
delivery.

Verification: Package Integrity, the complete dependency-free test suite, and
the normal policy hooks. The retained source contracts cover the named modal,
menu wiring, focus/dismissal contract, inherited material and short-screen limits.

Consumer browser verification found that React's `autoFocus` runs while the
native dialog is still closed, so `showModal()` selected the first action instead
of Maybe Later. The follow-up explicitly focuses the dismissal ref immediately
after opening and captures the menu opener beforehand. The source contract now
guards that ordering; the consumer retains the rendered regression at desktop
and phone widths.

The consumer's final build then exceeded the existing Tables first-load budget
by about 0.1 kB. The rarely opened popup and its stylesheet now load only after
a locked action through React lazy/Suspense, without changing any budget.
A small cancellable status keeps loading visible; the click records the menu
opener before the asynchronous load. The existing error boundary continues to
report load errors, and its Retry remounts a fresh lazy type instead of reusing
a rejected import. Consumer proof covers delayed loading, failed-chunk retry,
rendered focus/dismissal, and the rebuilt first-load budget.
