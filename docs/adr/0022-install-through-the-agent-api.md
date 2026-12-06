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
