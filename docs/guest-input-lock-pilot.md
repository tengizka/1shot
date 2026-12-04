# Guest input lock pilot
Not for fleet-wide use. The Gizmo v1 host lock toggles input for a whole host and doesn't support compare-and-swap or a session token. The desk worker checks a current session, the host state, and a locally persisted lock receipt with the exact Gizmo modifiedTime. That reduces risk, but it does not eliminate a race with operators or schedules using the same Gizmo lock independently.

Do not deploy the migration or set GIZMO_GUEST_LOCK_PILOT_PC on a production Desk without an isolated test PC and coordination with the club. The listed host must be out of the rotation, with no established reservations or admin locks and exactly one test guest. Confirm Gizmo changes modifiedTime on both lock and unlock and uses distinct verifiable states during an active session. On a lost response do not repeat or unlock via this feature; verify at the desk. A production rollout requires a session-owned lock primitive or equivalent host/client isolation, not simply expanding the allowlist. It does not unlock Windows.

## Desk 4.2.13: test PC 104 only

1. Keep PC 104 out of the rotation during the test, with no scheduled guests or staff lock on it.
2. On the reception computer running Desk 4.2.13, add `GIZMO_GUEST_LOCK_PILOT_PC=104` to the existing `.env`. For the separate booking test add `GIZMO_RELEASE_SEAT_ON_ARRIVAL=true` as well. Restart Desk once. Leave the existing credentials and other settings unchanged.
3. Sign into Gizmo on 104 as the test guest and open the mini-app with that same account. Verify lock, unlock, and that the same game session is still running. If the state is unclear, stop and check from Gizmo Manager.
4. For the booking check use a new single-seat mini-app reservation on 104. Verify the seat hold goes away only after that guest starts playing, the mini-app still marks 104 busy during play, and 104 becomes available after logout and the normal cooldown.
5. Turn both options off and restart Desk when done. Do not copy the pilot settings to other machines.

Production migration ledger: `20261204004836_desk_104_arrival_and_input_lock_pilot` applied both pilot SQL components together. Do not replay the component files on the live database.
