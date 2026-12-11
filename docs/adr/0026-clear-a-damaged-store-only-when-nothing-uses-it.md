# Clear a damaged store only when nothing uses it

Accepted 2026-12-11, for #451. Two facts in it still need checking on
kaptan, as the last section says.

When Blizzard's Agent is killed, or its drive goes away, while it writes,
it can leave a store half-written: a `<bucket>tempfile.idx` in its Agent
store (`ProgramData/Battle.net/Agent/data/agent` in the prefix) or in the
WoW folder's game store (`Data/data`). From then on the Agent refuses every
new download into that store, for every client. `GET /install/<uid>`
answers state 1200 and error 5016, "Failed to initialize the tact
instance". Starting again doesn't help, and neither does having the Agent
forget the client. Kaptan hit both kinds during E-71 (2026-12-10): the game
store after a cancel during a resume ended in `stop_failed`, and the Agent
store after the USB stick was forced out. In E-65 the Agent was killed again
and again during a download and the next install still worked, so the damage
seems to need a kill during an index write. A card pulled mid-download can cause one.

The handoff sends the player to Battle.net, which uses the same Agent and
fails the same way. So WoWDeck repairs the store itself, before the Agent
starts:

- A store is damaged when it holds a `*tempfile.idx` while nothing runs in
  the Battle.net's prefix. Error 5016 alone doesn't prove it, because leftover
  `.product.db` rows from a cancelled client give the same answer (ADR 0022,
  #435).
- The Agent store is checked before every Agent start in that Battle.net,
  resumes and Agent recoveries included. When it is damaged, WoWDeck removes
  it and the Agent builds it again (about 6 MB).
- The game store is checked only before the Agent start of a new download.
  A resume or an Agent recovery carries on the partial client stored in it,
  so WoWDeck leaves it alone there. If the Agent then fails, the download
  ends in the handoff that keeps the files.
- When no other client is in the WoW folder, WoWDeck empties `Data`, and the
  new download starts from zero. Nothing in it is anyone's to keep, since a
  cancel or a handoff removed the partial client it belonged to.
- When another client is installed in the WoW folder, WoWDeck never empties
  `Data`, because that client plays from it. It removes only the
  `*tempfile.idx`, if kaptan shows that is enough. Otherwise the download
  ends in a handoff that tells the player to run Scan and Repair on the
  installed client in Battle.net.

The player sees no prompt or new screen. The repair happens inside the
Agent start step, and the engine logs it. When the Agent answers a progress state WoWDeck doesn't
expect, the log line also carries the Agent's `error` code.

We considered asking the player before emptying `Data`. With no other
client there is nothing to choose, and a prompt would only stand between
the player and a download that works. With another client, the choice
would be to lose a playable game, and WoWDeck shouldn't offer that.

Still to check on kaptan before anyone builds this:

1. A clean Agent stop leaves no `*tempfile.idx` in either store.
2. The Agent store holds no record of installed clients: after it is
   removed, Battle.net still lists an installed client and it still plays.
3. In a game store shared with an installed client, whether removing only
   the `*tempfile.idx` lets a new download through with the other client
   still playable.
4. Whether a resume copes with a `*tempfile.idx` a kill left behind.
