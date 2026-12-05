# Set up WoW rows (#417) and portable cards on kaptan (continuation report)

Target: kaptan. Runner: `.scratch/kaptan/deck` in `~/project/wowdeck-370`.
Two passes on 2026-12-05: the first stopped partway through E-52 when the
session's usage limit hit; the second finished E-52 and E-55 on the first
build, then fixed what the first pass found and retested on the second
build.

## Builds

- **Pass 1:** `feat/370-battlenet-setup` at `05c78c6`, engine change,
  deployed with `deck up --engine` at 18:20 (backup
  `test-backups/2026-12-05-172036-3512302`). Identified by hash: kaptan's
  `dist/index.js` sha256 `eed2a94ed33faf4d…` and `main.py`
  `73359b4fcbeaa478…` matched the worktree's files.
  Runner fix: the copied `.scratch/kaptan/deck.mjs` had `HERE` hard-coded
  to `~/project/wowdeck-372/tools/deck-ui`, so the first `up --engine`
  deployed wowdeck-372's tree (`5b49c0f`). `HERE` now points at
  `~/project/wowdeck-370/tools/deck-ui`; the second `up` replaced it.
- **Pass 2:** `b56c7d4`…`068ab19` on the same branch (the fixes below),
  deployed with `deck up --engine` at 21:06 ("deployed index.js engine",
  backup `test-backups/2026-12-05-200659-3540489`); the logo-padding
  commit `068ab19` was loaded with `reload-frontend` so the running
  download kept going.

WoW and Battle.net were not running before either `up` (`pgrep`).

## Fixture

- USB stick `WoWCard` (`/dev/sda1`, ext4, 57.7 GB). Pass 1 deleted the
  #367 spike's leftovers on it. Pass 2 emptied it again (it then held only
  `lost+found`) and installed Classic Era onto it through Install WoW.
- An unlabelled 2 GB ext4 loop image, `~/wowdeck-test-cards/nolabel.img`,
  for E-48's unlabelled drive; detached after E-48.
- Pass 1, after E-49 failed: a stand-in client on the stick, made by
  copying `~/Games/World of Warcraft/_classic_era_` and its `.build.info`
  (276 MB, no `Data/`), linked to the stick's shortcut with
  `linkedGames.add`. E-51, E-52 and E-55 ran on that stand-in.
- WoWDeck's installation records were removed over RPC for the
  zero-installation checks (no WoW files touched); the state edits for
  E-52 were made with the engine stopped (`pkill -x wowdeck-x86_64`).

## Fixes made from pass 1's findings

| Finding (pass 1) | Fix (pass 2 build) |
| --- | --- |
| E-49: a fresh install onto the stick handed off within 3 s: `GET /install` answered state 1008, then 1000 on the retry (`"download":"unexpected","detail":"progress state 1008"`) | `b56c7d4`: install progress waits through 1008 and 1000 until the operation's first progress, as update progress already did |
| E-49 retry: the handoff kept an empty `_classic_era_` the Agent had made while reading the form (`"cleanup":"kept","reason":"client_existed"`) | `b56c7d4`: an empty client folder doesn't count as the player's own |
| A second Install WoW opened over the first stayed on "Checking for Battle.net…" | `66dd306`: a forgotten keyed resource that is still viewed is read again |
| #417: the first QAM open after a reload, and an open whose remembered row was an addon row, focused nothing | `6c2a984`: Set up WoW opens on its remembered row when it is its own, else Install WoW, else Find WoW installations |
| #417: no illustration | `6c2a984`, `068ab19`: the owner's WoWDeck logo above Install WoW, inside the rows' column |

## Results

Evidence is `DEVICE` kaptan 2026-12-05. Method: UI is controller presses
through the runner, RPC is an engine call, SSH is a file or process read.

| Claim | Result | Method | Evidence |
| --- | --- | --- | --- |
| #417 look (M-0, E-34) | passed | UI | Pass 2 with no installation: the logo inside the 268 px row column, then Install WoW as Steam's blue primary button at full width with "Sets up Battle.net and downloads the game", then Find WoW installations and Add WoW folder as Options' rows (chevron on Add). 32 px between Install WoW and Find; Find and Add abut at 0 px, as in Options |
| #417 focus on open | passed (pass 2) | UI | In pass 1 the first open after a reload, and an open after the widget had been gone, focused nothing. In pass 2 the first open after `up --reload` focused "Install WoW" |
| #417 download states (E-44) | passed | UI, RPC | While Classic Era downloaded: the progress row ("Classic Era PREPARING", later "DOWNLOADING · %") in Install WoW's place, with Pause and Cancel rows and Find/Add below. Closing the wizard put focus on the progress row. Pause turned the row into "Resume" and kept focus on it (`pausedBy` "player"); Resume showed "Resuming…", then the download went on. Cancel's confirmation opened on "Keep download"; "Cancel download" stopped it and focus went to Install WoW |
| #417 focus after Add WoW folder (O-3j, S36) | passed (pass 1) | UI | The picker opened and B put focus back on Add WoW folder |
| E-48 card naming | passed (pass 1) | UI, RPC | The labelled stick's row reads "WoWCard"; the unlabelled loop drive's row and start page read "USB drive"; no UUID shown |
| E-49 install onto the card | passed (pass 2) | UI, RPC, SSH | Pass 1 failed on state 1008, then 1000 (see the fixes above). Pass 2: picking Classic Era, then WoWCard, showed "3 of 3" with no Battle.net page; Start set up Battle.net on the stick (prefix 21:12, setup 21:23), B on the branding page kept "World of Warcraft Classic" Alliance. Shortcut 3382494617 "World of Warcraft Classic (WoWCard)", exe under `WoWCard/WoWDeck/prefix`, launch option `STEAM_COMPAT_DATA_PATH="/run/media/sigurdb/WoWCard/WoWDeck/prefix" %command%`. Downloaded 4.4 GB in 35 min, then checking, registering, finished (installation `dabb7b81da00` linked to the shortcut). The widget gave way to My Addons. Play started Battle.net from the stick's prefix; stopped at its sign-in |
| E-50 second client on the card | partial | UI, SSH | Marker: `branding` "world-of-warcraft-classic", `artworkSet` "alliance", `prefix` "../WoWDeck/prefix", `cardId`, nothing else; `installWowCards` holds that card id against 3382494617. Classic Era again: the stick's row reads "Already has Classic Era" and A stays on the page. Classic: start page names "World of Warcraft Classic (WoWCard)" with "Use the Battle.net on WoWCard"; Start added nothing to `shortcuts.vdf` (same md5) or `WoWDeck/`; Cancel removed only `_classic_` (`"cleanup":"removed","entries":["_classic_"]`). Untested: WoWCard2 (branding pick, cancel) and WoWCard3 (unmount on the branding page): no second and third stick |
| E-51 Insert card | passed (pass 1, stand-in client) | UI, RPC | Unmounted: `launch.state` `state` null with `cardOut` "WoWCard"; Play reads "Insert card" / "WoWCard"; A shows "Insert WoWCard to play" and starts nothing. Remounted: "Play Battle.net" again; A starts Battle.net from the stick's prefix. No chevron beside "Insert card", the same inert button as "Installing…"; the row's expected text is corrected |
| E-52 adopt | passed (stand-in client) | UI, RPC, SSH | After removing the shortcut and the card record: within seconds of the mount, one shortcut 3118452874 "Burning Crusade Anniversary (WoWCard)" (the branding pass 1 picked by mistake) with grid, wide grid, hero, logo and icon, the stick's launch option; `installWowCards` holds it. The getting-ready job ran 72 s, then Play started Battle.net from the stick's prefix. The toast was missed (tunnel down at the mount). Untested: the remount and reload with the stick in, and the `chmod a-w` case |
| E-53 getting ready | passed (pass 2) | UI, RPC, SSH | Stale prefix (`config_info` naming "Proton - Gone", `.update-timestamp` 0): the mount showed "Added World of Warcraft Classic (WoWCard) to your library" / "From WoWCard"; `install.cardsGettingReady` listed 2811602936 "WoWCard"; My Addons showed "Getting WoWCard ready…"; the page's Play read "Getting WoWCard ready…" and A showed "Getting WoWCard ready…" / "Play works once it's done. This can take several minutes." and started nothing. A plugin reload mid-setup started it again; it ended "ready" after 8.5 min with `config_info` back on Proton - Experimental and the timestamp rewritten; Play started Battle.net from the stick's prefix |
| E-54 relabel | pending | unavailable | Needs `e2label` as root. Owner: with the stick unmounted on kaptan, run `s, e2label /dev/sda1 WoWCardB`, then the row's steps, then `s, e2label /dev/sda1 WoWCard` |
| E-55 removed shortcut stays removed | passed (stand-in client) | UI, RPC, SSH | After removing the adopted shortcut: unmount, mount and reload added nothing (no toast, `install.adoptable` empty, no WoWCard entry in `shortcuts.vdf`, `installWowCards` kept 3118452874). Find WoW installations from Options added 3124735406 "Burning Crusade Anniversary (WoWCard)" with the stick's launch option, one toast "Found 4 installations, including 2 you removed" / "Added Burning Crusade Anniversary (WoWCard) to your library", `installWowCards` now 3124735406. A second Find added nothing ("Found 4 installations") |

Other observations:

- Pass 1: removing installations over RPC while the QAM was open left
  "Classic Installed (0)" and a "Couldn't load addons" toast until it was
  reopened, and "Found 3 installations, including 3 you removed" stayed
  under Find WoW installations afterwards. Not a player path (Options
  removes them); not fixed.
- After the download registered its installation, My Addons opened with
  focus on nothing (no addons, so no row). #426 (Set up tab) moves to My
  Addons' first row when the first installation appears.
- The internal download through Battle.net "Burning Crusade Anniversary"
  in pass 1, driven over RPC, ended with `finalize status 201` twice. Pass
  2 went through the UI only and never saw it; untested again.

## State left on kaptan

The pass 2 build is installed (`dist/index.js` sha256 `0de5c49e…`, same as
the branch build). The stick is unmounted and holds Classic Era with its
own Battle.net; its shortcut is 2811602936 "World of Warcraft Classic
(WoWCard)". WoWDeck lists the three internal installations and the stick's.
State backups: `~/wowdeck-test-cards/state-before-e52.json`,
`state-before-e53.json`.

## Known limitations

- E-54 (relabel) needs `e2label` as root; it stays for the owner (see
  its row in Results).
- The Steam Deck and a Steam-formatted SD card are simulated on kaptan with
  the ext4 USB stick, as the spec allows.
- Find WoW installations and Add WoW folder rows abut (0 px between their
  boxes), as Options' rows and Steam's own Field rows do; only one is ever
  highlighted.
