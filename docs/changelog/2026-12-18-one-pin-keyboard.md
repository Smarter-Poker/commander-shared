# One PIN keyboard for every pad (2026-12-18)

- Seen: in the member panel, a card scanned while the staff PIN window was open
  could leave its digits in the PIN.
- Why: the panel had its own key listener and did not know what a scan is.
  Commander's other pads had just moved to one handler, which lived only there.
- Now: `usePinPadKeys`, `pinBurst` and `hardwareWedgeState` live here; Commander's
  files of the same names point to them. The panel uses the handler, and a
  finished scan clears a PIN box it typed into.
- A host with no scan detector (World Hub) reads every typed digit, as before.
- Guard: `commanderLayoutAndMemberPanelHardening`, and Commander's `pinPads.law`.
