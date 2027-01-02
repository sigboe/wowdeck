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
change it. When a call fails before anything is downloaded, Install WoW stops cleanly: it keeps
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
back.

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

No Agent starts while another drive is in the place of the one a given-up
download went to (#532, 2027-01-01). The Agent resumes an interrupted download
as it starts, before it answers its first call. On kaptan, a download was
cancelled with another drive mounted at its path. The next download through
that Battle.net went to internal storage, and the Agent also wrote the cancelled
client to that other drive, three times out of three. We looked for a call that
drops the operation and leaves the files alone. None is recorded. `/uninstall`
removes the client folder, the Agent refuses it while it has a job, and every
answer to `/update` had `paused` set to false. A call would also come too late,
because the Agent has to run to take it. So WoWDeck remembers the folder and the filesystem
of every download that ended in a cancel or a handoff until the Agent has
forgotten the client or taken a new download of it. Before each Agent start, for
an install run, a resume or a recovery, it compares them with what is mounted.
If surely another drive is there, it doesn't start the Agent and tells the
player to put the first drive back or take the other one out. Reading a client's
size needs no Agent, and the form is read from the Agent that the install run
started.

With no drive at the path, the Agent starts as before. The player's user can't
create folders in the removable media folder, so the Agent has nowhere to
write. WoWDeck also starts it when it can't tell the drives apart, because a
drive has no readable UUID, doesn't answer, or 1.7.1 or older saved the
download. Refusing then would also refuse with the right drive in, and nothing
the player does would end it. A drive swapped while the Agent runs isn't
noticed. Battle.net that the player opens starts the same Agent, and WoWDeck has
no say in that, so Battle.net can still carry the download on over the other
drive. A player whose first drive is gone for good takes the other one out to
use that Battle.net, or sets up a new one in Install WoW.

An Agent that starts with no drive at the path drops the client from its
`product.db` (kaptan, 2027-01-01, 4 of 4) and doesn't go on with the download once
a drive is back (3 of 3). So before WoWDeck refuses a start, it reads that file. If
the file neither lists the client nor stores an operation of it, WoWDeck forgets
the download and starts the Agent. The partial client on the first drive then stays
for good, because nothing in that Battle.net says any more that it is unfinished.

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
the same connection. With packets dropped instead of refused, the call to the
Agent fails after about 21 s with no answer at all. Now a start that fails
either way makes the engine ask
Blizzard's patch service for the client once. While it waits,
the download reads "Checking the connection" and the player can cancel it. If
the service can't be reached, the cleanup runs as before, but the page says
that Blizzard's servers didn't answer and offers Try again, which starts a new
install run with the same client, folder and Battle.net. If the service
answers, the handoff is unchanged, and an Agent lost after it took the install
call is started again as before. The check makes three tries of 6 s, so it adds
about 20 s at most to a start that failed already.

A download keeps what it downloaded (#577, 2027-01-01). The handoff used to
remove the partial client whatever the Agent had answered. On kaptan, Resume
without a connection deleted about 700 MB four times out of four. The Agent took
`POST /update`, then answered state 1200, or never began when packets were
dropped. An engine restart with the network cut ended the same way. Now a
download with something on disk that can't go on is paused, and its files stay.
WoWDeck asks the patch service the same question, so the page can name the
connection. The download never resumes by itself, and the player presses Resume
or Cancel.

This also holds when the service answers and the Agent's answer was merely
unexpected. The connection can come back before WoWDeck asks, so an answer
doesn't prove that the connection wasn't the cause. An Agent that refuses for good
costs the player a Resume that fails again, and Cancel is beside it. The handoff
still ends a download that has nothing on disk while the service answers, one whose
Battle.net is gone, and the two that keep their files, `not_playable` and
`wow_folder_lost`.

An Agent without a connection also keeps holding a client from an earlier
download. On kaptan with packets dropped, WoWDeck waited for it in two Agent
starts and blamed the earlier download after 129 s. Now, once the Agent has held
a client for 20 s, WoWDeck asks the patch service the same question. Without an
answer it stops the Agent and names the connection. With one, it goes on waiting.
With a connection the Agent lets go within about ten seconds, so most starts
never ask.
