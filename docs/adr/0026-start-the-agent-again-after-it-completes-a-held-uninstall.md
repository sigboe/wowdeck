# Start the Agent again after it completes a held uninstall

Accepted 2026-12-11, for #451. This replaces the same day's first version,
"Clear a damaged store only when nothing uses it", which kaptan disproved.

Before the install form, the Agent forgets the clients that a cancel or a
handoff removed (ADR 0022, #436). Sometimes the Agent takes that uninstall
but holds it until its next start, so WoWDeck stops it and starts it again
(#447). On the WoWCard stick, the start that completed the held uninstall
then refused a new download of that same client: `GET /install/<uid>`
answered state 1200 with error 5016, "Failed to initialize the tact
instance". The download ended in the handoff. The failed download recorded
the client again, so the next run had an uninstall to hold, and failed the
same way.

We first read this as a damaged game store and planned to empty `Data`.
On 2026-12-11, kaptan showed the store was sound:

- A snapshot of the "damaged" `Data` downloaded normally on four of six
  runs. The two that failed took the path above. Without compaction, the
  forget still worked.
- Every 5016 that day, six of them, came from an Agent start that both
  completed a held uninstall at startup and took the new install within
  seconds. When the start held the install behind the Agent's own update
  instead, or had nothing left to forget, the download went on.
- With `Data` empty, that same path downloaded normally. That's why
  emptying it looked like a repair.

So when a restarted Agent completes the uninstall the one before it held,
WoWDeck stops it and starts it once more. It asks for the install form only
from that next start. On a card this costs one more Agent start, a minute
or two, and only on this path. WoWDeck deletes nothing, and the player sees
no prompt.

When the Agent answers a progress state WoWDeck doesn't expect, the log line
carries the Agent's `error` code, so a 5016 shows up in the log.

We don't know which part of the Agent fails. Its log says nothing beyond
"Failed to initialize the tact instance", and the start that fails
validated its helper service at startup and marked its own build
"non-playable" (`Failed Install Handler - 2110`). Pause, resume and cancel
play no part, except that a cancel or a handoff leaves a client for the
Agent to forget.
