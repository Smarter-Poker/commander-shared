# Optional Consumer Header For CommanderLayout

## Scope

The approved Cobalt Edge Commander dashboard needs a compact global header.
`CommanderLayout` previously always rendered its existing artwork, so the
consumer could not supply that header through a supported API.

Add the optional `renderGlobalHeader({ profileAvatar, onOpenMenu })` prop.
The default header markup and styles remain intact. The consumer receives the
existing portrait and a callback that opens the existing menu; authentication,
session handling, role and plan gates, notices and page content are unchanged.
This is a shared UI dependency of the authorized dashboard design replacement.
The Commander consumer will sync the reviewed source after protected merge.

## Acceptance And Verification

- Existing callers continue rendering the default header.
- A supplied renderer receives the current portrait and a menu-open callback.
- Rendering itself does not open the menu, and an explicitly empty custom
  header does not restore the default artwork.
- Retain the dependency-free header API regression checks in `npm test`.
- Run Package Integrity, the full test suite, and normal policy hooks; complete
  the required hosted Package Integrity check and protected squash merge.

## Ownership And Policy Reading

- Owner: `release_access`, upstream dependency only; parent owns consumer release.
- Checkout: `commander-shared-cobalt`.
- Branch: `feat/commander-global-header-renderer-20261209`.
- Base: `ca40243d094582c9e93eda9f182b749eeafa35e8`.
- Read upstream AGENTS, README, PUBLISHING, AGENT-PLAYBOOK and all four portable
  policies. Policy reader receipt: version 2.9, emitted 2026-12-09T18:16:23.430Z,
  manifest SHA-256 `a659f31c5c1c2b0864889508079a635dd5fe2fc98decfbfc9d3f9c80dd45ec3b`.
- Local validation: Package Integrity passed for 118 source files; all 180
  package tests and all 18 policy tests passed. `git diff --check` passed.
- Hosted validation and the protected merge are recorded in the PR and delivery report.
