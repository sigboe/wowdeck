# #373 review fixes on kaptan (continuation report)

## Build

- Branch `feat/373-review-fixes` at `3281cb4`, engine change: deployed with
  `deck up --engine`. The runner reported "the Deck already runs this build"
  (its hash check), so nothing was redeployed on 2026-12-04.
- The review fixes themselves were not yet on the branch during pass 1.

## Fixture installation

No WoW or addon changes. WoW was not running (checked with `pgrep` before
`up`). Probe dialogs were opened from the QAM's WoWDeck panel (Options tab)
and closed with B; their `onOK` never ran (`window.__cmLog` stayed `[]`).
The build stays installed; tunnel closed with `deck down`.

## Pass 1: Steam's ConfirmModal (DEVICE 2026-12-04, method: UI + source read)

Source (Steam's webpack modules via `eval@SharedJSContext`):

- `ConfirmModal` passes `focusButton` to its footer. The two-button footer
  sets `autoFocus` on OK when `focusButton == "primary"` and on Cancel when
  `focusButton == "secondary"`. The three-button footer (middle button)
  honours the same two values; the middle button never gets autoFocus.
- `bDestructiveWarning` goes to the modal wrapper, which adds the class
  `Destructive` to `ModalPosition` (desktop popup). Its CSS paints
  `.ModalPosition_TopBar` red.
- `@decky/ui` 4.12.1 types `bDestructiveWarning` but not `focusButton`.

Observed in Game Mode (probe ConfirmModal with OK "Cancel download",
Cancel "Keep download", opened through `DFL.showModal(…, window,
{ bHideMainWindowForPopouts: false })`):

| Variant | Initial focus | Look |
| --- | --- | --- |
| no extra props | OK ("Cancel download", `Primary`, blue) | standard |
| `bDestructiveWarning` | OK ("Cancel download") | identical: no `.Destructive` node, no top bar, same button colours |
| `bDestructiveWarning` + `focusButton: "secondary"` | Cancel ("Keep download") | Keep download white (focused), Cancel download grey |

- `bDestructiveWarning` has no visible or focus effect in the Game Mode modal.
- `focusButton: "secondary"` is what puts initial focus on Keep download.
- B closes the modal in every variant without calling `onOK`; focus returned
  to the QAM control focused before the modal opened ("Steam library On").
  `key right` from OK moves to Keep download.

## Pass 2 (DEVICE kaptan 2026-12-04, 23:23 to 23:35)

### Build

- `feat/373-review-fixes` at `884ddb2`, engine change: deployed with the
  worktree runner's `deck up --engine` ("deployed index.js engine",
  reloaded 1.4.0, engine pid 499120 to 503580; backup
  `/var/lib/decky-loader/data/wowdeck/test-backups/2026-12-04-222337-3319020`).
- Identified by hash: `dist/index.js` sha256 `d5ffe668…80387e` and
  `bin/wowdeck-x86_64` sha256 `ea80b13e…f875a7` match the worktree's
  `dist/index.js` and `backend/out/wowdeck-x86_64`.
- WoW and Battle.net were not running before `up` (`pgrep`).

### Fixture

- A Classic (`wow_classic`) download over RPC through the existing
  Battle.net 3838588476 (Burning Crusade Anniversary): `install.useBattleNet`,
  `install.agentStart`, `install.form`, `install.download` into
  `~/Games/World of Warcraft`. Cancelled from the QAM at 27.75 %
  (6.0 of 21.5 GB).
- Recorders: a MutationObserver plus a 25 ms poll in the QAM document (and in
  the main window for the game page box) logged every change of the status
  text with its computed font-size, the download buttons' labels and
  disabled state, and `document.activeElement`.

### Results

| Claim | Result | Method |
| --- | --- | --- |
| 1. Cancel's dialog opens on Keep download | passed | UI |
| 2. B / Keep download back to Cancel; confirmed cancel to the row | passed | UI |
| 3. Pausing… gives way to Resume, and Resuming… to Pause, as the status changes | passed | UI |
| 4. Find WoW status text is 12 px | passed | UI (computed style) |
| 5. WoWDeck's Remove unlinks without a frontend reload | passed | UI (pad) + RPC reads |

**1. Cancel dialog focus.** QAM (download running), `seek Cancel; press a`
opened `ModalDialogOverlay_Modal_23` with focus on "Keep download",
`activeElement.textContent` "Keep download". Again on Modal_24 and Modal_27.
Game page box (route `/library/app/3838588476`): Modal_25 and Modal_26
opened on "Keep download" as well.

**2. Focus after the dialog.** QAM: B returned to `QuickAccess-NA` with
focus on "Cancel", and A on Keep download left focus on "Cancel". Game page
box: B and A on Keep download both left focus on "Cancel". Confirmed cancel from the QAM (`press left`
to "Cancel download", A): focus went to the progress row ("Classic
STOPPING") at once, then to "Install WoW" when the phase reached
`cancelled`. The recorder saw `activeElement` sit on the QAM's top level for
21 ms before the progress row and 13 ms before Install WoW; no read found
focus on nothing after a transition.

**3. Pause and Resume labels.** Recorder entries (ms since the recorder started):

QAM:

```
4251  btns Resuming…(dis), Cancel(dis)   status PAUSED · You paused it
4279  btns Resuming…(dis), Cancel        status RESUMING
19317 btns Pause, Cancel                 status DOWNLOADING · #%
30659 btns Pausing…(dis), Cancel(dis)    status DOWNLOADING · #%
30675 btns Resume, Cancel                status PAUSED · You paused it
```

Game page box:

```
5022  Classic · Downloading · #% …  Pausing… Cancel
5029  Classic · Paused · #% You paused it  Resume Cancel
11884 Classic · Paused · #% You paused it  Resuming… Cancel
11899 Classic · Resuming  Resuming… Cancel
26938 Classic · Downloading · #% # GB of # GB  Pause Cancel
```

"Pausing…" never appeared beside a Paused status: Resume replaced it in the
same change that showed Paused. "Resuming…" stayed until Downloading and
gave way to Pause in the same change. `install.downloadState` read
`paused`/`player` after each pause and `downloading` after each resume.

**4. Status text size.** Every uppercase status beside the spinner read
`getComputedStyle(...).fontSize` "12px": Starting, Preparing (after
`install.download`), Resuming, Stopping (after the confirmed cancel). A
Checking phase didn't show during this download.

**5. Remove without reload.** Before: Options › Steam library "On · 12
games"; home tile badges on 3213542124, 4208143185, 3396356122 ("WoW addons
up to date"); the game page of 3838588476 showed the box "WoW addons are up
to date … Classic Era". Options › Active installation, Y for Installation
details, A on "Remove this installation…", then A on the confirmation's
"Remove".
Without any frontend reload: Steam library read "On · No games"; the game
page's WoW addons box was gone (`.wowdeck-page-box` none); home showed the
same tiles with no `.wowdeck-tile-badge`. Engine: `linkedGames.get` games
`[]`, `installations.list` `[]`. Focus landed on the "OPTIONS" heading.

Restore: QAM My Addons › Find WoW (pad) found three installations:
`371fab43a4a9` (`_classic_`, the cancelled download's partial client,
selected), `ea10c2ff0f95` (`_classic_era_`) and `d3cdc1417d8c`
(`_anniversary_`, the earlier partial). Over RPC: `installations.select
ea10c2ff0f95`, `installations.remove` for the other two. `linkedGames.get`
then listed all 12 games again; `linkedGames.add` wasn't needed. The QAM
kept showing stale installation rows after these RPC calls ("Version 5.5.4",
then "Version unknown"), so the frontend was reloaded (`reload-frontend`)
after the claim-5 test; the game page then read "Classic Era" again and
home badges were back on the same three tiles.

### Findings outside the claims

- Partial clients from cancelled downloads are found by Find WoW as
  installations (`_classic_` and `_anniversary_` here), and the partial
  Classic became the selected one. Same family as the known leftover bug.
- The cancelled download left `_classic_` (277 MB) in
  `~/Games/World of Warcraft`, `Data/` at 8.6 GB, and rewrote the shared
  `.build.info` (23:31) to list only `wow_classic`. Classic Era's version
  now reads `null` ("Version unknown"); before the run it read
  `1.15.9.70576`. Free space went from 57 GB to 53 GB.
- `install.downloadState` read `downloading` at `percent: 100` a few seconds
  after a Resume (twice); reads a little later were normal (13.83 %,
  22.67 %). Not seen in the UI as 100 % (the recorder masked digits).

### State left

- Build `884ddb2` installed (hashes above). Tunnel closed with `deck down`
  ("nothing to restore").
- Installation `ea10c2ff0f95` (Classic Era, `~/Games/World of
  Warcraft/_classic_era_`), selected, linked to all 12 Battle.net/WoW
  shortcuts. Download phase `cancelled`; no Agent helper (`agentStatus`
  null), no Battle.net or Agent process.
- `_classic_` and `_anniversary_` partial folders left in place, as asked.
  `~/Games.pre-41x*` untouched.
