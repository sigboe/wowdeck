# Install WoW through the Agent's local API, not Battle.net's window

Accepted 2026-12-01, for Install WoW (spike #366).

There are two ways to make Battle.net download a WoW client without a
player at the screen:

- **Battle.net's window.** `Battle.net.exe --game=<code> --install` opens
  the install dialog in a running, signed-in Battle.net. On kaptan
  (2026-11-06) this worked, but only after a sign-in. We also had to type
  the folder into Wine's file dialog through a virtual keyboard and check a
  screenshot before every Enter.
- **The Agent's local API.** Blizzard's Agent serves HTTP on a random
  loopback port, written to `Agent.dat`. A caller inside the prefix gets an
  authorization token from `GET /agent`. Calls from the host get 401. The
  caller then starts the install with `POST /install` and
  `POST /install/<uid>` and reads progress as JSON. DroidDeck has shipped
  this route.

We use the Agent's API. It needs no window and no typing, and it reports
progress WoWDeck can show. If #366 confirms it, it also needs no
signed-in account, so the player signs in at their first Play. We write
our own in-prefix helper and engine module from the protocol. We don't copy
DroidDeck's code, and the README credits DroidDeck for working out the
protocol.

The API is undocumented. It has been stable for years, but Blizzard can
change it. When a call fails, Install WoW stops cleanly: it keeps
Battle.net, removes the partial download, and tells the player to open
Battle.net and install World of Warcraft there, with a button that starts
it. We don't fall back to driving Battle.net's window.

One handoff keeps the files (#388, 2026-12-03). When the client is fully
downloaded but stays unplayable after Blizzard's repair (`not_playable`),
Install WoW still stops the Agent and hands off, but it leaves the client
in the WoW folder. The player opens Battle.net and runs Scan and Repair,
which reuses those files instead of downloading the whole client again.

A missing WoW folder is no handoff (#393, 2026-12-03). It usually means an
SD card that is out, or not mounted yet after a reboot. Battle.net's prefix
lives on internal storage, so it is still there. When the Agent fails while
the folder is missing, or an engine start finds it missing, Install WoW
stops the Agent and pauses the download, removing nothing. It checks the
folder whenever a drive is mounted or unmounted and resumes once the
folder is back. A missing Battle.net still ends in the handoff.

A mount ends a folder wait (#438, 2026-12-06). At first the engine checked
the folder at each gameplay report, which the frontend sends every 30 s.
On kaptan, resuming took 23 s and 27 s after the mount, although the
engine's mount watcher saw the card within about 1 s, and Play read
"Installing…" while the game page still asked for the card. Steam's
gameplay rule, the mount watcher and a card's move now reach the download
through one entry point. The gameplay report remains the only source of
Steam's gameplay rule, because only Steam's UI can read it, but it no
longer checks the folder. A card back while a game holds downloads still
turns the wait into a gameplay pause.

A second handoff keeps the files (#393, 2026-12-03). On kaptan, a USB stick
stood in for the SD card. After the stick was forced out while the Agent
wrote and then mounted again, the fresh Agent refused to carry the download
on, answering `POST /update` with error 2421, three runs out of three. A
clean unmount or a pause doesn't cause it. Install WoW then hands off with
`wow_folder_lost` and leaves the partial client in the WoW folder, so
Battle.net can reuse what was downloaded instead of starting over. This
applies only until the Agent reports progress again after the folder comes
back; a later failure removes the files as before.

The Agent forgets a removed client (#436, 2026-12-08). After a cancel or a
handoff that removed the partial client, Blizzard's Agent still knew the
client. On kaptan (#435) it recreated the client folder empty at each start,
took the interrupted operation up again for about ten seconds, and kept the
client's rows in the WoW folder's shared files. With another client in the
folder, the next download of the client through that Battle.net handed off
at once (error 5016), and one started within those ten seconds read state
1202 and handed off too. Removing the client's record from `.product.db`
cleared the block on the USB stick, but the same record on internal storage
blocked nothing. The rule behind the block is unknown, so a file edit isn't
a fix to build on. Now the next Agent start in that Battle.net, before the install form,
sends `POST /uninstall` for each such client until the Agent says it no
longer holds it, for at most 50 s. This is the one call of Battle.net's own
uninstall that WoWDeck makes. The spike's rule still holds. The Agent
refuses `/uninstall` while it has a job, so the cancel and the handoff never
send it, and the start asks again while the Agent clears the operation it
took up. A client the Agent hasn't forgotten in time is still held, and
while the Agent holds an uninstall it answers a new install of any client
with state 0 and never begins it (#447, 2026-12-10, on the USB stick). That
download would hand off. The Agent finishes a held uninstall at its next
start, so the install run stops the Agent, starts it once more and asks
again. If the Agent still holds the client after that, the run starts no
download and the wizard asks the player to press Start again. Once the
Agent forgets the client, WoWDeck
removes the two files the uninstall leaves in the client folder, and the
folder. `Data` stays. A download reading 1202 before its first progress now
waits, as it does for 1008. A handoff that kept the files sends nothing,
so Battle.net can still repair or reuse the client.

One handoff for the install run (#440, 2026-12-08). The wizard used to run
the Agent conversation one engine call at a time, and kept a handoff of its
own when the helper's start or the install form failed. That handoff lived
only in the wizard and went away when it closed. The engine now runs the
whole install into an existing Battle.net (install.run). When a step before
the download fails, it stops the helper and ends the client download in the
handoff, with nothing removed. Every view shows that handoff, as it shows
any other.

A new Battle.net's setup joined the install run (#441, 2026-12-08). A
setup that fails isn't a handoff, because no Battle.net exists to hand
off to. The run ends with the setup's error, the engine removes the
half-made prefix, and the wizard offers Try again.

A start without a connection names the connection (#577, 2027-01-01). On
kaptan, with the network cut after the client was picked, the Agent answered
the install form with status 500, and on 1.7.0 the install with state 1200.
Neither says why, and the handoff sent the player to Battle.net, which needs
the same connection. Now a start that fails with an unexpected answer makes
the engine ask Blizzard's patch service for the client once. While it waits,
the download reads "Checking the connection" and the player can cancel it. If
the service can't be reached, the cleanup runs as before, but the page says
that Blizzard's servers didn't answer and offers Try again, which starts a new
install run with the same client, folder and Battle.net. If the service
answers, the handoff is unchanged. A download whose install has begun gets no
such check, because the Agent waits out a lost connection by itself.
