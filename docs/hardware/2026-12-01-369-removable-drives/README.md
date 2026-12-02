# Removable drives on kaptan (#369, #377)

Status: passed. Runs 1, 3 and 4 found bugs, all fixed and re-run. R-4,
M-32 and M-45 pass.

Device runs for spec #369 (tickets #375, #376 and #377) on kaptan, a Jovian
NixOS machine in Game Mode, through SSH, CEF and the runner's virtual pad.
A USB stick (`/dev/sda1`, exFAT) stood in for the SD card. The test mounted
and unmounted it with `systemd-run --user --wait --pipe udisksctl mount|unmount
-b /dev/sda1`, which runs in the Game Mode session. Polkit refuses a plain
`udisksctl` call over SSH. The stick mounts at `/run/media/sigurdb/Ventoy`. WoW wasn't running before any of the runs.

The test installation was a fixture: `wowdeck-fixture/World of
Warcraft/_retail_/` on the stick, with an empty `Wow.exe`, a `WTF` folder
and one unmanaged addon. Its id was `02b95e59c479` ("Retail"). Classic Era,
found through a Steam shortcut, was the second installation. After each run
the test deleted the fixture folder, the Retail installation, its
removed-installation entry and the test addons, and left the stick unmounted.

## Limits

- The test always unmounted the stick in software and never pulled it out,
  so it didn't reach a dead mount or the 2-second folder check timeout.
- The waiting updates were fake. The test installed BugGrabber, paused the
  engine with SIGSTOP, and set its record in `state.json` back to the older
  version.
- Kaptan isn't a Steam Deck, so the Deck's own card reader wasn't part of
  the test.

## Run 1: 2026-12-01, `3650aa0`

Deployed with `deck up --engine`. The engine reported 1.4.0. Installed
hashes matched the local build: `dist/index.js` `e89ff24c…`, `main.py`
`883f94cc…`, `bin/wowdeck-x86_64` `ab9f9a80…`.

| Claim | Result | Evidence |
| --- | --- | --- |
| Find WoW finds the installation on the stick | failed | With the stick mounted, Find WoW toasted "Found 1 installation" and listed only Classic Era. `installations.detect` returned `restored: 0`. The test added the fixture by hand with `installations.add`. |
| Unmount with the panel open greys it | passed | The unmount finished at 21:35:04.690. At 21:35:05, My Addons showed "Retail NOT INSERTED · Insert the card that holds this WoW", and Update all was gone. No toast and no recovery notice in the next 3 s. Options, Get Addons and the picker showed the tag too. A second unmount did the same. |
| Addon actions are refused; Update all skips it (M-32, M-45) | passed | Install from Get Addons toasted "Couldn't install Details! Damage Meter — Insert the card that holds Retail first". `addons.update` and `addons.remove` answered `installation_unavailable`. Update all with Classic Era active updated 1 addon on Classic Era only. The fixture's records stayed the same, and the engine wrote nothing under `/run/media/sigurdb`. |
| Mount again: it comes back live, records untouched | passed | The mount finished at 21:39:28.429. At 21:39:29, My Addons showed "Retail · Update all (1)" with BugGrabber v12.1.0 updatable to v12.1.1, with no restart or refresh. Update all installations then updated it, and the TOC on the stick read v12.1.1. |
| It stays listed, and removal works while it's out | passed | Retail stayed in the picker during both unmounts. With the stick out, Options › Retail › Remove this installation… › Remove worked with no error. Added again, it got the same id. |

![My Addons with the stick out](myaddons-card-out.png)
![My Addons with the stick back](myaddons-card-back.png)

### What run 1 found

- **Find WoW skipped the stick.** The detector searched removable media only
  when no other source found an installation. Classic Era came from a Steam
  shortcut, so the detector never looked at the stick. Since `5b7fde8` it
  searches removable media every time.
- **The picker menu read "RetailNot inserted".** The menu opens in the Big
  Picture window, which doesn't load WoWDeck's stylesheet, and its flex row
  dropped the space. Since `cf1a7d5` the tag carries its style inline and a
  margin spaces it.

  ![Picker menu before the fix](picker-menu-before-fix.png)
- **Installation details said "Addons: None installed"** while the stick
  was out. Fixed in `cf1a7d5`.
- **Options said "No WTF folder yet."** while the stick was out. Fixed in
  `cf1a7d5`.

## Run 2: 2026-12-02, `cf1a7d5`

Deployed with `deck up --engine`. Installed hashes matched the local build:
`dist/index.js` `3f4f27de…`, `bin/wowdeck-x86_64` `792a9caa…`.

| Claim | Result | Evidence |
| --- | --- | --- |
| Find WoW finds the stick next to Classic Era | passed | With the stick mounted, Find WoW toasted "Found 2 installations". Retail was listed at `/run/media/sigurdb/Ventoy/…/_retail_` next to Classic Era, both available. |
| The picker menu shows a grey name and a spaced tag | passed | In the menu, the name ends at x=666 and the tag starts at x=672. Unfocused, it reads grey "Retail" and a grey NOT INSERTED chip. Focused (a white row), the tag's light text was nearly invisible; see the follow-up. |
| Details and backups say the card is out | passed | Installation details › Addons, the WoW Settings Backup row and the Backup settings modal each read "Not available until the card is back". "None installed" and "No WTF folder yet." appeared nowhere. |
| Mount again: everything returns | passed | 2.5 s after the mount, Retail read available. Details showed "1 installed, 0 managed", backups "No backups yet.", and the picker menu had no tags. |
| A waiting auto-update installs once after the card returns (R-4, last step) | passed | Auto-update on, BugGrabber faked back to v12.1.0, stick out, `lastUpdateCheckAt` removed, plugin reloaded. The startup check ran and updated nothing; the log said Retail's addon work was paused. The stick was mounted at 08:28:23.45. At 08:28:24.510 the log said its addon work resumed. `lastAutoUpdate` recorded BugGrabber updated at 08:28:24.668, and the record read v12.1.1 at 08:28:25.185. 40 s later neither `lastAutoUpdate` nor `lastUpdateCheckAt` had changed again. |

![Find WoW found 2 installations](find-wow-found-2.png)
![Installation details with the stick out](details-card-out.png)
![Backup settings with the stick out](backup-modal-card-out.png)

The virtual pad's Menu button did nothing on the Active installation row,
so the test opened Installation details with a synthesized
`vgp_onbuttondown` for the Options button. Nobody tried a physical press.

## Follow-up: 2026-12-02, `8e2f5e0`

Frontend change only, deployed without `--engine`. `dist/index.js`
`838e4e36…` matched the local build. The tag now takes the row's text
colour.

| Claim | Result | Evidence |
| --- | --- | --- |
| The tag is readable on the focused row | passed | Row background white, row text and tag text both `rgb(14,20,27)`. The chip blends into the white, so the tag reads as dark bold text. |
| The tag is readable on an unfocused row | passed | Row background `rgb(35,38,46)`, row and tag text `rgb(184,188,191)` on the `rgba(255,255,255,.1)` chip. |

![Picker menu, Retail focused](picker-menu-focused.png)
![Picker menu, Retail unfocused](picker-menu-unfocused.png)

## Run 3: 2026-12-02, `555a898`, tested by GPT Sol 6.1

Same fixture, rebuilt under `wowdeck-pr378/`. The build was already
installed (`dist/index.js` `838e4e36…`, engine `792a9caa…`). M-32, M-45,
R-4's auto-update catch-up, Find WoW and the refusals passed again.

| Claim | Result | Evidence |
| --- | --- | --- |
| An installation picker that is already open follows the card | failed | Options' picker opened with the stick in. Through two unmounts and a 13 s wait, the menu still read "Retail" with no tag. Closed and opened again, it read "Retail NOT INSERTED". |
| Options' backup row after the card is back | failed for about 10 s | After the mount it read "No WTF folder yet." until the next backup-list poll, about 10 s later. |
| A folder on a stalled mount | passed | The test made a read-only SSHFS mount in the plugin's data folder and stopped its server with SIGSTOP. `stat` on it blocked for 23 s; `installations.list` answered in 2,003 ms with that installation unavailable and the others available. |

## Run 4: 2026-12-02, `8ddaa55`

Deployed with `deck up --engine`. Hashes matched the local build:
`dist/index.js` `0bc799e1…`, engine `54ddc43d…`. Timings are from a DOM
observer, counted from when the mount or unmount finished.

| Claim | Result | Evidence |
| --- | --- | --- |
| An open picker menu follows the card | passed | One menu stayed open: "Retail NOT INSERTED" 961 ms after the unmount, the tag gone 835 ms after the mount. |
| Installation details follows the card while open | passed | Four flips with one modal: counts and Rescan back 0.55–0.9 s after the mount, gone 0.88 s after the unmount. |
| Backup settings and Manage backups while out | passed | Both read "Not available until the card is back", with Back up off and Copy settings hidden. |
| Options' backup row after the card is back | passed | Correct 0.91 s after the mount (about 10 s in run 3). It first showed "No WTF folder yet." for 37 ms. |
| Focus when the list and the notice swap | failed in part | From a row or Refresh, focus went to the notice and back. From the My Addons tab, or Steam's own sidebar tab, the card coming back pulled focus into the list. |

## Run 5: 2026-12-02, `085eb87`

Deployed with `deck up --engine`. Hashes matched the local build:
`dist/index.js` `c07fc47f…`, engine `92a6cc5c…`. The test read focus 1.5 s
after each unmount and 1.8 s after each mount.

| Claim | Result | Evidence |
| --- | --- | --- |
| Focus on the tab bar or Steam's sidebar stays put | passed | The My Addons tab kept focus through four cycles, Steam's sidebar tab through two. |
| Focus on a row or Refresh moves to the notice and back | passed | Two cycles each. The unmount moved focus to "Insert the card that holds this WoW", and the mount moved it back to the same row, or to Refresh. |
| Closed on the notice, opened after the card is back | passed | Focus landed on the row left before the card went out, and on Refresh when Refresh was left. |
| Manage backups: focus on a row the card turns off | passed | From Copy settings and from Back up now, the unmount moved focus to Import from file. |
| An open picker menu follows the card | passed | "Retail NOT INSERTED" 943 ms after the unmount, "Retail" 905 ms after the mount. |

Cleanup note: a plugin reload with the stick still mounted found the
fixture again. Delete the fixture and unmount the stick before clearing
its removed-installation entry and reloading.

## Left open

- Removing an installation keeps its `addonCommits` records in the state
  file. Both runs' records for `02b95e59c479` are still there.
- On the focused white row, the greyed name has less contrast than the tag.
- Coming back, a few frames (11–37 ms) still show what was read while the
  card was out ("None installed", "No WTF folder yet.") before the new
  answer arrives.
