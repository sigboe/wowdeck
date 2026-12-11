# Clear a damaged store only when nothing uses it

Accepted 2026-12-11, for #451. Amended the same day: kaptan showed that a
leftover temp file doesn't mark a damaged store, and that emptying `Data`
clears the damage (last section).

When Blizzard's Agent is killed, or its drive goes away, while it writes,
it can leave its Agent store (`ProgramData/Battle.net/Agent/data/agent` in
the prefix) or the WoW folder's game store (`Data`) damaged. From then on
the Agent refuses every new download into that WoW folder, for every
client. `GET /install/<uid>` answers state 1200 and error 5016, "Failed to
initialize the tact instance". Starting again doesn't help, and neither does
having the Agent forget the client. Kaptan hit this during E-71
(2026-12-10), after a cancel during a resume ended in `stop_failed` and
after the USB stick was forced out. Moving the Agent store aside and
emptying the WoW folder by hand made installs work again. A card pulled
mid-download can cause it.

The handoff sends the player to Battle.net, which uses the same Agent and
fails the same way. So WoWDeck repairs it itself.

WoWDeck recognises a damaged store by the Agent's answer, not by its files.
The Agent keeps a `*tempfile.idx` in a store the whole time it writes, and
a clean stop leaves one behind (kaptan, 2026-12-11), so that file marks
nothing. Error 5016 has a second cause: leftover `.product.db` rows from a
cancelled client (ADR 0022, #435). The forget step before the install form
removes those. So only a 5016 on a new download, after a forget that
completed or with no client to forget, counts as a damaged store.

Then WoWDeck stops the Agent and repairs:

- It always removes the Agent store, which the Agent builds again (about
  6 MB). The Agent records installed clients in `product.db`, outside it.
- When no other client is in the WoW folder, it also empties `Data`.
  Nothing in it is anyone's to keep, since a cancel or a handoff removed the
  partial client it belonged to.
- When another client is installed there, it never empties `Data`, because
  that client plays from it.

It then starts the Agent and the new download once more. A second 5016 ends
in the handoff. With another client in the WoW folder, the handoff's message
tells the player to run Scan and Repair on that client in Battle.net, then
try again.

A resume or an Agent recovery never gets this repair. It carries on the
partial client stored in `Data`, and if the Agent refuses it, the download
ends in the handoff that keeps the files.

The player sees no prompt or new screen. The repair happens inside the
download's start, and the engine logs it. When the Agent answers a
progress state WoWDeck doesn't expect, the log line carries the Agent's
`error` code.

We considered asking the player before emptying `Data`. With no other
client there is nothing to choose, and a prompt would only stand between
the player and a download that works. With another client, the choice
would be to lose a playable game, and WoWDeck shouldn't offer that.

Checked on kaptan on 2026-12-11, on the USB stick:

1. E-71's sequence reproduced the 5016: a pause, a resume, then a cancel
   whose stop failed. The kernel showed the Agent blocked for over 2
   minutes in `fsync`, so the stop gave up and the prefix kill landed
   while the Agent still wrote (#452).
2. Removing the Agent store didn't clear it, and neither did removing
   `Data/wow_classic` as well. With `Data` emptied, the next download
   started with no 5016. In this case the damage was in the game store.
   WoWDeck still removes the Agent store as well, because the stick's
   forced unmounts damaged one on 2026-12-10, and rebuilding it costs
   nothing.
3. After the Agent store was removed, the Agent built it again, and
   `product.db` still listed the installed clients.

Not checked: whether Scan and Repair of an installed client clears a
damaged game store it shares.
