# A card carries its own Battle.net

Accepted 2026-12-04, for portable cards and adopt (#374). Amends ADR 0021.

Install WoW first kept every Battle.net prefix on internal storage and
installed to a card as `Z:/run/media/<user>/<label>/World of Warcraft`.
Spike #367 showed two problems with that. If Blizzard's Agent starts while
the WoW folder can't be reached, it forgets the game for good. Only a new
install into the existing folder brings it back. A player who opens
Battle.net to play from internal storage while the card is out would lose
the card's client every time. The Agent's record also names the mount path,
so another machine or a relabel breaks it.

So a WoW folder on a card gets its own Battle.net on that card:

```
<card>/WoWDeck/prefix/        Battle.net's prefix
  pfx/dosdevices/w: -> ../../../..
<card>/World of Warcraft/     installed by the Agent as W:/World of Warcraft
```

That holds for the folder Install WoW offers at the top of the card and for
one the player picks elsewhere on it through Custom. A Custom folder
`<card>/<path>` installs as `W:/<path>`, and Battle.net's
`DefaultInstallPath` names it so. Adopt and a card's move find the WoW folder
and its marker at `<card>/World of Warcraft`, else where `DefaultInstallPath`
points on the card. A card holds one Battle.net, so it has one such folder.

The Agent can't start without its card, and none of the paths it records
names the mount path. In #367 we moved a card to a new mount path on
kaptan, then to the owner's Deck. Battle.net stayed signed in, showed Play
and downloaded nothing (steps 4 and 6).

This changes ADR 0021 in three places, each only for shortcuts WoWDeck
created:

- A card's shortcut sets its prefix with the launch option
  `STEAM_COMPAT_DATA_PATH="<card>/WoWDeck/prefix" %command%`. Steam never
  puts a shortcut's prefix on a card by itself.
- WoWDeck remembers which shortcut it made for which card, by a card id in
  the card's marker. When the card turns up at a new mount path, it
  rewrites that shortcut's exe, start folder and the prefix in its launch
  option; anything else the player put in the launch option stays. Without
  this, a relabel would leave a broken shortcut, and adopt would add a
  duplicate. The card's installations move to the new path too and keep
  their ids, so an installation's id no longer always derives from its
  current path: it derives from the path where WoWDeck first found it.
  A client download into the card's WoW folder, paused or waiting for the
  folder, follows the card as well, so Resume finds it at the new path
  (#430).
- A card's shortcut always has the card's name after the branding's, for
  example "World of Warcraft (WoWCard)", and a shortcut on internal storage
  keeps the branding's own name. The two never share a name, whichever was
  made first. Adding the card's name only when the branding's name was
  taken missed a card shortcut made before the internal one. Renaming the
  older shortcut then would change a name the player already sees.

WoWDeck has one rule for whether a card is in (#439): the marker on the
mount where it last saw the card carries the recorded card id and names
the card's own prefix. Play's "Insert card", getting a card ready after a
restart, the existing Battle.nets Install WoW offers, the marker's branding
and the client download all use it. Before, each of them had its own check:
two checked that the card's prefix could be reached, one that its mount
folder existed, and two read the marker again. Another card at the same
path, with a prefix of its own, passed the first three, and Play would
start that card's Battle.net. A record from before card ids names no card
to find, so that card never counts as in. Only builds from before markers
wrote such records. The read gets 2 s, as an installation's availability
check does: a card pulled without unmounting can leave a mount whose reads
block, and then the card counts as out. A read that never answers keeps one of
the engine's file threads, and it has only one per CPU. So WoWDeck has at most
one such read under way on each mounted drive. The others wait their turn, and
the 2 s of each start with its own read. A call that reads an installation's or
a shortcut's files asks here first, and doesn't read them when the drive gives
no answer (#556). Only the calls already reading when a drive dies hold more
threads.

A card that is slow, not dead, can also miss the 2 s, for example while the
Agent writes to a USB stick. When it answers later, WoWDeck checks again as it
does after a mount, so a download waiting for that card resumes. That drive
then gets twice the time for each read, up to 16 s. Without this, a drive that
always takes 3 s would miss the limit at every check and start the next one.
The cost is that a list can wait up to 16 s for such a drive.

"No answer" is not the same as "no marker". A scan that has to leave out a
drive scans again once that drive answers, and a finished download stays at
"Adding the installation" until then.

The client download asks the same question before it resumes and before it
removes a partial client. Up to 1.7.0 it only checked that a folder existed
at the path. With another card there, it tried to start that card's
Battle.net, and a cancel deleted that card's own copy of the client.

One module, `Presence`, answers whether a folder is there and whether its own
card is in. It owns the media folder, the 2 s limit and the one read per
drive. The installations, the scans, the client download, Play and the card
module ask it. Play and Install WoW also read WoW folders, Battle.net folders
and free space on a card, and those reads have no time limit yet.

An installation on a card stores the card id, or that the card has no marker.
Up to 1.7.0
WoWDeck knew an installation by its path alone. Two cards with the same label
mount at the same path, so an addon update, a removal or a WTF restore could
reach the other card, and Play offered the other card's client. Now each card
has installations of its own, a card's move takes only its own along, and a
Steam shortcut counts as a link only for its own card's installations.
Entries from 1.7.0 and before learn their card at the first scan
or mount with their card in (`docs/installation-detection.md`, "Identity").

Two cards that both have no marker can't be told apart. Deleting is stricter
(#532). A client download remembers the filesystem it went to, and a cleanup
deletes only there. It also holds for the uninstall that WoWDeck asks the Agent
for, since the Agent removes the client folder at the path it knows. The
filesystem is known by its UUID, which the mount table and udev's links in
`/dev/disk/by-uuid` give without root. The filesystem of the home folder or of
`/` counts as internal storage and needs no UUID, so a container without those
links still cleans up. Every other mounted drive counts as removable, also a
second internal one, because nothing tells for sure that it can't be swapped.
When its UUID can't be read, or 1.7.1 or older saved the download, nothing is
deleted there. The cost is a partial client that the player has to delete.

The right drive can also come back with a client that another machine finished
(#531). The `product.db` of a Battle.net on internal storage doesn't hear of
that, so it is evidence only for a card's own Battle.net. For any other drive
the files have to speak. When a pause stops the Agent, WoWDeck keeps a hash of
the client's file paths and sizes, with the newest file's time. A cleanup after
the drive may have been away deletes only when both are unchanged. FAT stores
local time without a zone, so a shift by whole quarter hours counts as
unchanged. A client with something in `WTF` or `Interface` always stays, since
the Agent makes neither folder. The cost is again a partial client that stays,
for example when the drive was pulled while the Agent still wrote.

Cleaning up on the right drive only wasn't enough (#532, 2027-01-01). Blizzard's
Agent keeps a cancelled download and carries it on by itself at its next start,
at the path it knows. On kaptan it did so on another drive at that path three
times out of three, and replaced 80 files of the client there. So WoWDeck
doesn't start the Agent while surely another drive is where a given-up download
went, and a paused download waits for its own drive
([ADR 0022](0022-install-through-the-agent-api.md)).

When Install WoW sets
up a card that had no marker, the installations already on it take its new card
id. When another machine sets up such a card, this machine sees a new card, and
its old installations stay as Not inserted.

A card that the player formats and sets up again gets a new card id. Its old
installations stay on the list as Not inserted until the player removes them,
as its old shortcut keeps reading "Insert card". Installing Battle.net again
on a card that still has its marker keeps the card id.

Install WoW asks the card module which Battle.net a card's WoW folder uses
(#442). There are three answers: the card's own, which this machine has a
shortcut for; the card's own, found by the marker, with no shortcut here;
or none, so a new one gets set up on the card. The location page shows that
answer and the install run follows it. Before, the wizard worked it out from
this machine's list of Battle.nets. A card whose Battle.net this machine
didn't know made it choose a new one, and the setup then failed because the
card's prefix already existed. Now Start creates a shortcut for such a card
and the run adopts the card into it, as inserting the card would, and waits
while the Battle.net gets ready. A Battle.net holds one copy of a client, so
the location page greys out a card whose Battle.net already has the chosen
client, and the run refuses it before it calls the Agent. A card whose
prefix folder has no marker WoWDeck can read is greyed out too, since
WoWDeck can neither use that Battle.net nor set one up over it. The machine's
list of Battle.nets no longer includes a card's own.

WoWDeck still never removes or hides a shortcut. While the card is out its
shortcut stays in the library, as Steam games on a removed SD card do, and
WoWDeck's Play reads "Insert card". If the player removes the card's
shortcut, the machine keeps its record of the card, so inserting the card
doesn't bring the shortcut back. Find WoW installations does, the way it
brings back a removed installation. It creates a new shortcut, and WoWDeck
records it in place of the old one. A client download through the old
shortcut, and the clients that the card's Agent still has to forget, move to
the new one. Adopt already re-synced the card's
prefix to this machine, so no prefix setup runs.

We considered keeping the prefix on internal storage, which makes Battle.net
fast and keeps one Battle.net per machine. We rejected it because the Agent
would forget the card's client whenever it ran without the card, and each
machine would need its own sign-in and a re-register. We also considered
removing the shortcut when the card goes out and adding it back on insert.
Steam gives every new shortcut a new app id, which would lose playtime,
collections, the controller layout and the link every time.

The costs we accept:

- On a slow card, Battle.net's own window is slow. WoW plays well.
- On a slow card, starting the Agent takes minutes: each Wine process
  starts 60–70 s late. WoWDeck's Agent helper starts first and waits up to
  5 minutes for the Agent, so Install WoW's Agent start can take up to 7.
- On each new machine, Proton and Wine re-sync the prefix at its first
  start. That took 12 minutes on a USB stick. Adopt starts it in the
  background so the player sees why.
- The card carries Battle.net's "Keep me logged in". The wizard says so when
  the location is a card.
- A machine with WoW on internal storage and on a card has two Battle.net
  shortcuts.
