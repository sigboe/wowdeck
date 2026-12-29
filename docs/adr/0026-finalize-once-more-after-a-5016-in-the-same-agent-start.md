# Finalize once more after a 5016, in the same Agent start

Accepted 2026-12-11, for #451. This replaces the first version of this ADR,
"Clear a damaged store only when nothing uses it". Kaptan showed the store
was never damaged.

On the WoWCard stick, a new download sometimes failed a few seconds after
its finalize. `GET /install/<uid>` answered state 1200 and error 5016,
"Failed to initialize the tact instance", and the run ended in the handoff.
It started after a pause, a resume and a cancel, and kept coming back on
later tries.

## What causes it

When a cancel leaves a client the Agent still holds, the next install run
asks the Agent to forget it (`POST /uninstall`, ADR 0022). The Agent may hold
that uninstall behind its own self-update, which runs 14–133 s into a start
on the stick. It then completes the uninstall 17–61 s after the update. The
forget step waits 50 s, then restarts the Agent (#447).

When that restart comes after the update has finished but before the
uninstall has, the Agent's next start validates its helper service. Its
log shows `validate_helper_service` and "Failed Install Handler - 2110".
That start completes the held uninstall at once, and then answers the
first finalize with 1200 and 5016.

On 2026-12-11 a probe that drives the Agent directly reproduced this on
kaptan, about 6 minutes a run. The Agent refused the finalize with 5016 in
5 of 7 runs. In the other two, it validated and completed the uninstall the
same way and still took the finalize. The same files in `Data` installed
normally after four other sequences of Agent starts, so nothing in the store
was damaged. Emptying `Data` only seemed to fix it because it reset the
Agent's records.

## Decision

When the Agent answers a new download's install with 1200 and 5016 before
its first progress, the engine waits 20 s, reads the client's install form
again and finalizes once more, in the same Agent start. A second 5016 ends
in the handoff, as before. A resume (`/update/<uid>`) never gets the retry.

State 1003 with stage 0 and 0 of 0 bytes isn't progress yet. The Agent can
answer that in an install's first seconds, before the 5016. It did so three
times on the stick, on 2026-12-28 and 2026-12-29, with the 5016 following 3
to 11 seconds later. The engine took it for progress, skipped the retry and
handed off.

On the probe, after a 5016, a new form and finalize in the same start began
the download in all 3 runs that tried it, once after 5 s and twice after
20 s.

## Considered

- **Clear the store.** This ADR's first version removed the Agent store and
  emptied `Data`. It treated the files as damaged when they weren't, and it
  can't work with another client in the folder.
- **Wait longer in the forget step.** A 240 s wait was tried and reverted.
  In a start that validates its helper service, the Agent never completes a
  held uninstall, so a device run waited 14 minutes and restarted anyway.
- **Start the Agent once more after it completes a held uninstall.** Tried
  and reverted. It worked on the probe, but it costs another Agent start on
  the card (60–110 s). Two device runs tied it to slow finalizes and
  `agent_unreachable`, though that verdict rested on three runs.
- **Restart after the 5016, forget again and retry.** It also worked on the
  probe, but it costs an extra start too.

The retry in the same start costs 20 s, and only when the Agent refuses.

## Consequences

The forget step keeps its 50 s wait and its one restart, so the 5016 still
happens on the card. The player sees the download stay in "Preparing" about
20 s longer. The engine logs `"download":"finalize_again"` with the error
code.

E-73 checked the engine on kaptan on 2026-12-11, and 3 of 3 runs
downloaded. Two met the 5016 and began after the retry, and one met no 5016.

Not checked: why the Agent refuses the first finalize in that start. The
retry relies on the refusal not happening again within the same start.
