# Installation Detection & Validity (SteamOS)

## Contents

- [Upstream comparison (WowUp @ 4fdae600)](#upstream-comparison-wowup--4fdae600)
- [Evidence from a real Steam Deck](#evidence-from-a-real-steam-deck)
- [Validity tiers](#validity-tiers)
- [Candidate model](#candidate-model)
- [Prefix registry](#prefix-registry)
- [Steam shortcuts](#steam-shortcuts)
- [Automatic Steam links](#automatic-steam-links)
- [Identity](#identity)

How the engine decides that a directory is a usable World of Warcraft
installation. Implementation:
`backend/src/wow/installation/InstallationDetector.ts`.

## Upstream comparison (WowUp @ 4fdae600)

WowUp only supports installations it finds via the **Battle.net Agent
`product.db`** protobuf (Windows/macOS) or **Lutris' `system.yml`
`game_path`** (Linux). A product entry is considered valid when its
executable resolves (`warcraft.service.ts` `isWowApplication`); the
executable whitelist lives in `warcraft-platform.win.ts:15-45` (the Linux
platform reuses the same names because the Windows client runs unchanged
under Wine/Proton). WowUp never reads `.build.info`. WowUp's Linux support
knows nothing about SteamOS/Proton compatdata — that probing is ours.

Manual add in WowUp = pick the executable via a file dialog filtered to
`.exe` (options-wow-section.component.ts:56-75); there is no
directory-based manual add.

## Evidence from a real Steam Deck

`~/Applications/World of Warcraft/` (Lutris-style layout):

| flavor | executables | .build.info | Data/ | Interface/ | WTF/ | in use |
|---|---|---|---|---|---|---|
| `_retail_` | none | no | no | yes | no | yes (addons present) |
| `_classic_era_` | `WowClassic.exe`, `BlizzardError.exe` | no | no | yes | yes | yes (101 addons) |
| `_classic_beta_` | `WowB.exe`, `BlizzardError.exe` | no | no | yes | yes | yes |

Key observations:

1. **Requiring an executable is not safe**: the actively used Retail
   flavor has no `.exe` and no `Data/` — only `Interface/`. A rule copied
   from WowUp's Windows implementation would drop it.
2. **`.build.info` is absent** in real Lutris-installed flavors here, so it
   cannot be required either (WowUp agrees: it never uses the file).
3. `WowB.exe` (not `WowClassicB.exe`) is what a `_classic_beta_` flavor
   actually contains — the client type must come from the **folder name**
   (both we and WowUp resolve folder names, not executable names, for
   non-retail disambiguation).

## Validity tiers

`classifyFlavorDir` assigns exactly one tier, strongest evidence first:

| tier | rule | meaning | auto-registered |
|---|---|---|---|
| `confirmed` | any executable from the WowUp whitelist is present | definitely a game install | yes |
| `likely` | `.build.info` present **or** `Data/` directory present | Battle.net-managed (streamed/partial) | yes |
| `addon-data` | only user data (`Interface/`, `WTF/`, DLLs, `.mfil`, …) | may be a streamed install whose data lives elsewhere, **or** leftovers of an uninstalled game | no — user must confirm |
| `invalid` | nothing recognizable | not an installation | no |

Rationale for the `addon-data` tier: it is the only honest answer for a
directory like a real device's `_retail_` flavor above — we cannot
distinguish "real streamed install" from "old addon leftovers" from disk
contents alone, so we surface it as a candidate and let the user decide
(manual add flow). A leftover-files directory must never become a
*selectable* installation automatically.

Client executable names are matched without case sensitivity, including
`Wow-ARM64.exe`; unrelated executables (`Agent.exe`, …) do not confirm anything.
The client whitelist in `WowExecutables.ts` starts with WowUp's (`warcraft-platform.win.ts:15-45`), covering
`Wow.exe`, `WowT.exe`, `WowB.exe`, `WowClassic.exe`, `WowClassicT.exe`,
`WowClassicB.exe` and the `-arm64` variants. We also accept `Wow-ARM64.exe`,
as shipped on DroidDeck. Tests cover specific known names, unrelated
executables and the no-exe case.

## Candidate model

`detectCandidates()` returns `InstallationCandidate` records:

```
{ location, clientType, validity, detectionSource }
```

with `detectionSource ∈ { custom, prefix-registry, steam-shortcut, lutris, steam, removable, known-path }`
(priority order for dedup when the same path is found twice). Sources:

- `custom` — user-configured paths (settings `customWowPaths`), incl.
  `drive_c`/`Program Files (x86)` prefix layouts
- `prefix-registry` reads Blizzard WoW paths recorded in Wine prefixes.
- `steam-shortcut` reads program and start folders from Steam shortcuts,
  plus each WoW folder Install WoW downloaded a client into (state
  `installWowFolders`). Detection treats each as a folder of the Battle.net
  shortcut the download ran in.
- `lutris` — `~/Applications`, `~/Games`, Lutris `system.yml` game_path
- `steam` — every Steam library (from `libraryfolders.vdf`) →
  `steamapps/compatdata/*/pfx/drive_c`
- `removable` — drives mounted in `/run/media/<user>` (SD cards) or straight in `/run/media` (older SteamOS: `/run/media/mmcblk0p1`), one level deep
  SteamOS links the older path to where it mounts the SD card now. A shortcut,
  library or custom path that names the link is searched when the card it
  leads to answers, also through a second link. The link itself is not searched
  as a drive.
- `known-path` — reserved for future well-known locations

`detect()` = candidates filtered to `confirmed`/`likely`, converted to
installations. Detection **adds/updates, never removes** (WowUp
`importWowInstallations` semantics) — removal is an explicit user action.

Removing an installation puts it on the removed list (`removedInstallations`
in the state file, GLOSSARY "Removed installation"). The scan at engine start
and Find games leave removed installations out, so a folder that still holds
WoW doesn't come back on every Steam start. Find WoW installations
(`installations.detect`) brings back each removed installation it finds and
takes it off the list. One it doesn't find stays on the list, whether its
drive is unmounted or its folder is gone. A manual add takes the
installations it adds off the list. Nothing else prunes the list.

Install WoW's own client isn't added while its files aren't a whole client
(`ClientDownloadRunner.unfinishedClients`, #546). Its folder holds the game's
program from early in the download, so the validity tiers can't tell. Battle.net's
`installed` flag can't either, because it turns on at 1 to 2 %. Scans leave out
the folder of a running, paused or waiting download, and that of a cancelled
client whose files still wait to be removed. The registration then adds the
finished client. Folders are compared with their links followed, and only on the
card or drive the download went to. An installation already on the list stays
there. A manual add of such a folder is refused with the reason. When the folder
also holds another client that isn't on the list, only that one is added. One
case is allowed by hand. When WoWDeck can't tell a cancelled client's drive
apart, it may never remove the files, so the player can still add the folder.
A client handed off to Battle.net with its files kept is Battle.net's to finish,
and scans add it as they add any other client.

Two scans can run at once, for example when a client download finishes during
Find WoW installations. A scan looks at the disk again when one that started
later has already saved its result. An installation the player removes while a
scan runs stays removed.

An installation whose folder can't be reached stays on the list as an
Unavailable installation (GLOSSARY). The engine watches `/run/media` and
each user folder in it. When a drive mounts or unmounts there, it checks
every installation's folder again and sends `installations.changed` if one
came or went. When a folder comes back, the engine runs only the work it
skipped while the folder was out. That can be an automatic update check, a
Companion sync, or the startup recovery of an interrupted WTF backup or
restore. A WTF backup or restore of that installation waits until that
recovery is done. When a card with WoWDeck's marker and a shortcut on this
machine mounts under a new path, its installations move there and keep their
ids. Any other drive that mounts under a new path is a new installation to
Find WoW, and the old entry stays, Not inserted, until the player removes it.

`Presence` (`backend/src/wow/cards/Presence.ts`) tells which drives answer,
and gives each read 2 s. A scan leaves out a drive that doesn't answer, also
when a Steam shortcut or a custom path names a folder on it. The installations
on that drive stay as they were, with their Steam links. When the drive answers
after all, the engine scans again, and brings back the removed installations
that a Find WoW installations meanwhile would have. A client download whose
folder is on such a drive reads "finished" only after that. Once a scan reads
a drive that answered, those reads have no time limit.

## Prefix registry

The detector reads `system.reg` in each Steam compatdata `pfx`, Lutris
prefix and custom path that contains a `system.reg`. Lutris prefixes include
`battlenet`, `world-of-warcraft` and `world-of-warcraft-classic` below
`~/Games` and the configured `game_path`. It also visits bottle folders in
`~/.local/share/bottles/bottles` and
`~/.var/app/com.usebottles.bottles/data/bottles/bottles`.

The reader streams the file line by line and retains only these values:

- `InstallPath` under
  `Software\Wow6432Node\Blizzard Entertainment\World of Warcraft`
  and its subkeys, including `Beta`.
- `InstallLocation` under
  `Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Uninstall\World of Warcraft*`.

It strips trailing backslashes. When an `InstallPath` ends in a known flavor
folder, it uses the parent WoW root. An `InstallLocation` already names the
root. The usual flavor search then finds every sibling, including Retail
when only another flavor has a registry entry.

Drive letters resolve through `dosdevices/<letter>:`. This supports `C:`
inside the prefix, `D:` on an SD card and `Z:` outside the prefix. Raw device
entries such as `d::` are ignored. An unmapped letter is skipped and logged.
The translated path is tried exactly first. If it is missing, each segment
uses its exact spelling if present, or its single case-insensitive match.
Missing or ambiguous segments are skipped and logged.

Registry candidates use the same validity tiers as other sources. During
deduplication, `custom` outranks `prefix-registry`, which outranks
`steam-shortcut`, `lutris`, `steam`, `removable` and `known-path`.
Existing installations keep their ids.
Stale paths and private-server roots without supported flavor folders yield
no candidates. A missing or unreadable registry cannot stop other discovery.
Diagnostics contain fixed reason codes, without paths or registry values.
The detector never reads `user.reg`, `product.db` or Battle.net account data.

Detector tests use temporary homes and real drive-mapping symlinks. The
fixtures in `backend/tests/fixtures/installation-registry/` reconstruct the
sanitized registry values quoted in spec #74, with `<user>` in place of the
username. They are not copies of device files. Synthetic variants cover
other drive letters, case matching, launcher prefixes and failure isolation.

## Steam shortcuts

The detector reads `userdata/*/config/shortcuts.vdf` for every Steam user
under `~/.local/share/Steam` and `~/.steam/steam`. A project-owned binary
KeyValues reader extracts each shortcut's unsigned `appid`, `Exe`,
`StartDir` and `LaunchOptions`. Nested fields such as tags do not affect discovery. Missing,
truncated and malformed files are skipped independently of other users.

Quoted absolute program and start paths become candidates. A known WoW
executable contributes its containing folder. A flavor folder or WoW root
uses the existing flavor search. No shortcut program is executed. Validity
tiers and automatic registration follow the same rules as other sources.

Install WoW's WoW folders count as that shortcut's folders. A downloaded
client usually sits outside the prefix, where no other source would link it
to the shortcut. The engine records the folder with the shortcut's appid
when the client download reaches its registration, then runs the automatic
scan. Every later scan reads the record again, so the link survives restarts
and Find WoW. When the shortcut no longer exists, detection still searches
its folder but links nothing to it.

Detection runs in this order:

1. Registry discovery across every prefix in known Steam libraries, Lutris
   and Bottles locations, plus explicit custom and shortcut prefix references.
2. Non-Steam shortcuts pointing at game clients, supported launchers or WoW
   folders. Registry results retain priority when both find the same install.
3. Known game-folder locations, only when the first two passes and explicit
   custom paths find no confirmed or likely installation.
4. Removable media, every time. A WoW folder on a card is found even when a
   shortcut or registry already found another installation. When another
   source finds the same folder, that source wins.

Steam prefixes do not need to match a live shortcut appId. Shared and named
prefixes, including symlinks, are searched too. Physical prefixes are read
once. System grep first returns filenames containing `World of Warcraft`;
only those registries reach the existing section parser and drive mapping.
Arguments are batched, output is NUL-delimited, and a missing or failed grep
falls back to Bun. At most four registries are parsed concurrently. Registry
values and personal paths are never logged.

Literal leading `STEAM_COMPAT_DATA_PATH` and `WINEPREFIX` assignments locate
prefixes outside Steam's libraries. Quoted values and `env` are supported;
shell expressions are never evaluated. The former names the parent of
`pfx`, the latter the prefix itself. Executable and start paths inside `pfx`
also locate it. Disabling Steam scanning disables Steam shortcut and prefix
discovery, while Lutris, Bottles and custom paths remain available.

Supported launchers are `World of Warcraft Launcher.exe`, `Battle.net.exe`
and `Battle.net Launcher.exe`, observed on the reference Deck. They help
locate installs but never confirm one. The running-game guard uses only
client executable names, so a running Battle.net does not count as WoW.

## Automatic Steam links

Registry and shortcut evidence links every matching WoW or Battle.net Steam
entry to the discovered installations. A shared Battle.net prefix does not
link shortcuts explicitly launching another Blizzard product. Wrappers with
an explicit WoW product command and prefix can link through registry evidence.
Executable ancestry is a discovery hint; without an explicit environment
override, Steam's appId prefix determines the runtime association. A known-folder
fallback alone never links an unrelated Steam entry. Each scan refreshes
these links and removes stale ones without deleting installations. An
installation the scan doesn't find because its folder can't be reached,
such as one on a card that's out, keeps its links until a scan finds it
again. An installation the scan can reach but doesn't find loses them.

The WoW client choice on Steam's Play button needs one WoW root for the
shortcut. When discovery links several roots, a canonical shortcut path to
a root or flavor, or a Battle.net build record that matches a linked
flavor, can identify the root. If that evidence points to more than one
root or is absent, Steam's Play button stays as it is. The launch product
and remembered client choice apply after the root is known.

Discovery runs at engine startup and through Find WoW. Its links are
evidence only. `LinkedGameList` (`backend/src/wow/installation/LinkedGames.ts`)
builds the linked games (GLOSSARY: Linked game) on every read from three
sources:

- **Found automatically.** Every Steam game a scan linked to an
  installation, hidden installations included, unless the player removed
  it.
- **Removed.** The found games the player removed in the Steam library
  modal (`steamRemovedGames`). Scans at engine start and through Find WoW
  leave this list as it is, so a removed game stays unlinked through
  rescans and restarts. Picking a removed game in Add a game
  (`linkedGames.add`) takes it off the list, and the list counts it as found again.
- **Added by you.** The games the player picked in Add a game
  (`steamAddedGames`, changed only through `linkedGames.add` and
  `linkedGames.remove`). Adding a game a scan already found adds nothing.
  Removing an added game deletes it instead of remembering it.

**Find games** in the Steam library modal (`linkedGames.find`) runs the
scan from engine start, which leaves removed installations out, then
clears the removed games list, so every found game comes back. It answers with the linked games that came back or were
found for the first time, and the modal's toast names them.

Every scan, including the one at engine start, forgets added and removed
games whose app id no longer appears in any Steam user's `shortcuts.vdf`.
When a shortcuts file exists but can't be read, the scan forgets nothing,
because the game may still be in it.

The list holds one entry per app id. A game that is both found and added
counts as found. `linkedGames.get` returns the list, the removed games
(for the Add a game picker) and Show in Steam (`steamEnabled`).
`linkedGames.changed` fires after every scan, add, remove and Find games,
and whenever Show in Steam changes.

One engine check, `LinkedGameList.isLinked`, decides whether an app id is
linked right now, and Show in Steam off makes every app id unlinked. The
launch code calls it before it resolves a launch entry, so `launch.state`,
`launch.select`, `launch.start` and `launch.icon` treat a game that isn't
linked like any other Steam game. That includes every game while Show in
Steam is off. An added Battle.net shortcut gets Play's version choice like
a found one. Turning Show in Steam off keeps the list, so turning it
back on restores everything.

On the first load of a state file from before linked games, the engine
converts the old settings once. It drops a hand-made `steamGame` that a scan
had also found, as a duplicate. Any other hand-made `steamGame` becomes an
added game. `steamAutoLink: false` starts Show in Steam off.

Linking never changes `autoUpdate`, `steamAutoCheck` or `steamBadge`.
Automatic addon updates stay opt-in, and the player's other choices stay as
they were.

Detector tests construct synthetic binary `shortcuts.vdf` fixtures in
temporary homes. They cover multiple users, both Steam locations, executable
and folder paths, validity tiers, source priority, live appIds, shared and
external prefixes, literal overrides, symlinks and broken files.

## Identity

A new installation gets `installationIdFor(location)`, the md5 of its
lowercased, forward-slashed flavor path, cut to 12 hex characters. It keeps
that id from then on, wherever its card mounts.

An installation on a card also stores which card (`cardId`): the id in
WoWDeck's marker, or `null` for a card with no marker. A scan matches what it
finds to a stored installation by path and card. Another card at the same path
gets an installation and an id of its own. Two cards that both have no marker
have only the path to go by, so they share one. When Install WoW writes a
marker to a card that had none, the installations on it take the new card id.

Entries from before card ids have no `cardId`. They learn their card at the
first scan or mount with their folder there, once. That includes an entry the
player added by hand that no scan finds. Until then, the entry belongs to the
cards that this machine recorded for its Steam shortcuts. An entry with no such
shortcut takes the first card that has its folder, unless another installation
at the path is on that card. A drive that fails or doesn't answer teaches
nothing.
