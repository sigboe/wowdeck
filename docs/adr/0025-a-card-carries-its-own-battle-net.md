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
block, and then the card counts as out.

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
records it in place of the old one. Adopt already re-synced the card's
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
