# Regression test plan

## Contents

- [1. How to use this plan](#1-how-to-use-this-plan)
  - [Test data you need](#test-data-you-need)
- [2. Automated gates (T1–T3, no device)](#2-automated-gates-t1t3-no-device)
  - [2b. Guideline audit (device, read-only, no human needed)](#2b-guideline-audit-device-read-only-no-human-needed)
- [3. Install and engine (T6)](#3-install-and-engine-t6)
- [4. UI regression (the rework, T6)](#4-ui-regression-the-rework-t6)
  - [4.1 QAM shell and tabs](#41-qam-shell-and-tabs)
  - [4.2 My Addons](#42-my-addons)
  - [4.3 Get Addons (widened QAM tab)](#43-get-addons-widened-qam-tab)
  - [4.4 Details modal](#44-details-modal)
  - [4.5 Options](#45-options)
  - [4.5b Steam library (BEYOND-05)](#45b-steam-library-beyond-05)
  - [4.5c WoWDeck update notice (the plugin's own update check)](#45c-wowdeck-update-notice-the-plugins-own-update-check)
  - [4.6 WTF backup (folds in WF-01 `deck_verification`)](#46-wtf-backup-folds-in-wf-01-deck_verification)
- [5. In-game and notifications](#5-in-game-and-notifications)
- [6. Robustness (the pre-release list)](#6-robustness-the-pre-release-list)
- [7. Known risks to look at first](#7-known-risks-to-look-at-first)
- [8. Result record](#8-result-record)

The plan for checking a build before it is called good. It covers the whole
plugin, not only the latest change. Written 2026-10-15 after the Steam-native UI
rework (`dd81038`, `7e66f0d`), which changed nearly every screen and has **not
yet been run on a Deck**.

Latest partial hardware run: [PR #116, 4 November 2026](hardware/2026-11-04-pr116/README.md).
It records 30 passed cases, two partial results and eight cases not run.
The remaining checks still apply.

Related documents:

- `docs/ui/verification.md` (§8): test tiers (T1–T6), the rule that
  an agent may not claim hardware verification (§8.3), and the report template
  (§8.5). §8.6 is the short UI checklist; this plan contains it and goes wider.
- `docs/steam-deck.md`: SSH access, packaging with patchelf, and the original
  pre-release list (folded into section 6 here).
- `docs/wtf-backup.md`: how WTF backup and restore are meant to behave.

## 1. How to use this plan

| Run | When | What | Time |
|---|---|---|---|
| **Gate** | Every commit | Section 2 (automated) | ~3 min |
| **Smoke** | Every deploy to the Deck | Section 2 + every case marked **S** | ~15 min |
| **Full** | Before a release, and the first time after a large UI change (now) | Every case | ~2 h |

- Cases are written for a controller first. "A, B, X, Y, L1, R1, Menu" are the
  Deck's buttons; "touch" means the touchscreen.
- Priority: **P0** = data loss, crash or a dead plugin; **P1** = a main task
  can't be done; **P2** = looks wrong or is awkward.
- Record results with the template in section 8. If a case fails, write down
  what you saw and keep going; don't stop the run for a P2.
- Deploys, input and changes on the Deck follow `AGENTS.md` ("The owner's
  Steam Deck"): a test request approves them within the WoW installation and
  our plugin.

### Test data you need

- At least one WoW installation with **10+ addons**, including:
  - one with an update waiting. To get one, install an addon and then
    edit its version in the `.toc`, or keep an old copy around;
  - one unmanaged folder (copied in by hand, not known to any provider);
  - one addon that is a git checkout (a folder with `.git`);
  - one addon with a required dependency (for example an Ace3 user).
- For the installation picker: a second installation (a second flavor
  such as `_classic_`, or a manual path).
- For the long-list tests: about 100 addons in one installation. A copied
  AddOns folder is fine.
- A WTF folder with real data. Back it up by hand first (`cp -a WTF
  WTF.manual`) before any restore test.
- An SD card containing a WoW installation or a backup folder.
- Optional: a desktop WowUp install for the round-trip cases.

## 2. Automated gates (T1–T3, no device)

Run inside `nix develop` (or through `make`):

| ID | Command | Pass |
|---|---|---|
| G-1 | `pnpm run lint && pnpm run typecheck && pnpm run format:check` | no output errors |
| G-2 | `pnpm test` | all pass (309 at `8ee6b5b`); the script runs every `src/**/*.test.ts` (`bun test ./src`; `make test` runs G-2, the G-4 tests and G-5 together) |
| G-3 | `pnpm run build` | `dist/index.js` built |
| G-4 | `cd backend && bun run typecheck && bun test && bun run build` | all pass |
| G-5 | `python3 tools/test_package.py && python3 tools/test_main_bridge.py` | all tests OK |
| G-6 | `python3 tools/package.py` | one zip, `build/WoWDeck.zip`, and no `build/wowdeck/` left (unless `--keep-stage`); the packager's ELF check passes for both engines (`bin/wowdeck-x86_64`: x86-64, interpreter `/lib64/ld-linux-x86-64.so.2`; `bin/wowdeck-aarch64`: AArch64, interpreter `/lib/ld-linux-aarch64.so.1`); no `bin/wowdeck`. Note the sha256 |
| G-7 | `unzip -l "build/WoWDeck.zip"` | no `curseForgeAPIKey-dontcommit`, no `.env`, no source maps with secrets |

A failing gate blocks the deploy. The gates prove the code builds and the
logic tests pass. They don't prove anything about layout, focus or the device
(§8.2 of the guide).

### 2b. Guideline audit (device, read-only, no human needed)

Run recipe R8 of the UI guide (`tools/deck-ui/audit-view.mjs` and
`audit-focus.js` with `walk.mjs`) on every view: My Addons, Get Addons tab,
Options, each page tab, Details, Manage backups, Restore, Import, Export. Pass:
no INSET, TOUCH (other than Steam's classic rows), SMALL_TEXT or CLIPPED issue.
First run (2026-10-15) found: the My Addons installation picker (content touching
its highlight), the Game version value overflowing, sub-12 px text in Details,
the status tag and the glyph fallback; all fixed in the next build.

## 3. Install and engine (T6)

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| E-1 | P0 | S | Install the zip through Decky (or copy it and reload Decky). Open the QAM → WoWDeck | The plugin opens on My Addons; no "Engine is not running" |
| E-2 | P0 | S | SSH: `sha256sum` of the installed `dist/index.js` and the engine binary, compare with the build | Same as the local build |
| E-3 | P0 | | SSH: `file` / `readelf -l` on `bin/wowdeck-x86_64`; `grep "engine binary" ~/homebrew/logs/wowdeck/*.log` | Interpreter `/lib64/ld-linux-x86-64.so.2`; the log line names machine `x86_64` and `wowdeck-x86_64` |
| E-4 | P1 | | Kill the engine process (`kill <pid>`), open the plugin | "Engine is not running" row with a Retry button; Retry brings it back |
| E-5 | P0 | | Decky → reload plugin, or restart Steam. SSH: read Decky's journal (`journalctl -u plugin_loader`) around the reload | Engine respawns; the plugin opens on the last tab. The journal shows `WoWDeck Addon Manager unloaded` before `Unloaded WoWDeck` and has no `still alive 5 seconds after stop request` line (#331). Verified DEVICE 2026-11-26 on Decky v4.0.0-pre1, PR #332: 3 of 3 reloads unloaded cleanly in about 10 ms |
| E-6 | P1 | | Read the latest plugin log under `~/homebrew/logs/` | No exceptions. (Decky lowers the log level once the UI connects, so a clean log doesn't prove much.) |
| E-7 | P0 | | An arm64 device (the owner's DroidDeck test bed, or an arm64 SteamOS machine): install the same `WoWDeck.zip`; open the panel; list addons; install and remove one addon; then E-3's log check | My Addons lists addons; install works as GA-7 and remove as M-8; the log names machine `aarch64` and engine binary `wowdeck-aarch64` (#59). Verified DEVICE 2026-11-01 on DroidDeck 0.6.9, build `1.0.2-test.2`: the universal zip installed through Decky's own installer, a session restart cleared the Decky-reload wedge (`.claude/skills/droiddeck-test/SKILL.md`), the engine started with its execute bit self-restored, the log names machine `aarch64` and `wowdeck-aarch64`, `get_status` is ok and the panel renders normally. The WoW-dependent steps ran against a hand-made flavor dir inside our data directory, registered by hand as the `addon-data` tier because the phone has no real WoW, so FEX install detection stayed unexercised: My Addons listed its one TOC as unmanaged, Latest installed MPDM 3.4.7.15 from CurseForge, Menu → Remove deleted the folder, and the log had no errors. The test installation and folder were removed afterwards |
| E-8 | P1 | | The unsupported-machine panel, simulated on any one device (Steam itself runs only on x86_64 and arm64, so no real device reports an unsupported machine): a diagnostic build with one changed line in `main.py`'s `_main` (`machine = platform.machine()` becomes `machine = "riscv64"`), deployed like any other; open the panel; then deploy the normal build again; SSH: read the log and `ps aux \| grep wowdeck` | Panel: "This device isn't supported" / "WoWDeck doesn't run on riscv64 devices.", **no Retry button**; log: "Machine riscv64 has no engine binary"; no `wowdeck-` process starts. The error envelope and the no-spawn rule for every call are already pinned by G-5's bridge tests (#57) |
| E-9 | P1 | | Test the Deck runner: `deck up --engine`, run a batch with focus seeking, controller presses, probes and RPC calls, deliberately fail an expectation, capture full-window and clipped screenshots, then `deck down` | The engine smoke test and atomic swap pass; a failed expectation stops later steps; screenshots are PNGs at most 800 px on the longest edge; auto-update returns to its original value. Verified DEVICE 2026-11-02 on the owner's x86_64 Deck, PR #79, engine 1.0.1, using the runner over SSH and CEF. Persistent controller navigation, entering Search and B returning to its nav bar, compact tree and audit output, per-key measurement diffs, RPC projections, unchanged-build detection and dry-run hashes passed. The Get Addons audit reported zero issues. `down` restored auto-update to true and a second `down` changed nothing |
| E-10 | P1 | | Options → Scan with Battle.net registry paths on C:, an SD-card D: and Z: outside the prefix. Include sibling flavors, a case mismatch, an ambiguous path and a stale prefix | All supported sibling flavors appear once. Real installs register automatically; addon-only data asks for confirmation. Ambiguous and stale paths add nothing, other discovery continues, and logs contain no registry values or personal paths. Cover Steam, Lutris, Bottles and a custom prefix. Not run on device for #75 |
| E-11 | P1 | | Options → Scan with a non-Steam shortcut launching Wow.exe directly outside the usual folders. Repeat with its flavor folder and WoW root as program or start folder, and with shortcuts under two Steam users. Include registry-only installs in live, deleted-shortcut and installed Steam app prefixes. Repeat with a missing or malformed shortcuts.vdf | Direct-launch installs appear once with the usual validity rules. Every user's shortcuts count. Registry discovery searches all prefixes, including shared, named and unreferenced ones, and continues past broken shortcut files. Unreferenced prefixes do not create Steam links. Custom paths retain priority. Not run on device for #76 |
| E-12 | P1 | | Find WoW through registries, direct client shortcuts and the WoW/Battle.net launchers. Include a shared prefix override, an old default prefix, several matching Steam entries, a different Blizzard game and a folder-only fallback. Open each linked game page and its home tile. Rescan after removing a shortcut, and disable automatic linking in Options | All matching WoW/Battle.net entries get the existing addon section and badge. Another Blizzard game, an old overridden prefix and folder-only fallback do not create links. Removed shortcuts lose their links. Manual linking still works. Automatic addon updates and existing check/badge choices stay as the user set them. DEVICE 2026-11-03, x86_64 Deck via `tools/deck-ui`: all three installed clients linked to World of Warcraft. With the manual link cleared, its game-page section and two visible home-tile badges remained. Disabling automatic linking removed the section; enabling it restored the section after reload. Automatic updates stayed off under the test guard, then the original update setting and manual link were restored. Multiple shortcuts, external overrides, old prefixes, wrappers, fallback-only discovery and grep failure are covered by deterministic fixtures. DEVICE recheck for PR #114 on 2026-11-03 via `tools/deck-ui/deck`: the exact build was already installed. A rescan retained the same three clients and Steam links. After clearing the manual link and reloading, the game page had one addon section and home had two badges. Controller A toggled automatic linking off and on, removing and restoring the section without another reload. Restored the manual link, automatic linking, automatic updates, background checks and badges to their original values. DEVICE 2026-11-03, Galaxy S25 on DroidDeck 0.6.9 via adb and droiddeckctl, PR #114 at de29c5e: build 1.0.2-test.114 started the native ARM64 engine and detected Forever with Wow-ARM64.exe. It linked the Steam entry without a manual link. The game-page addon section and Open button worked; disabling automatic linking removed the section, and re-enabling restored it. No addons were installed, so pending-update badges were not verified. Shared-prefix layouts were not tested on this device. Automatic linking was left enabled, the test build remained installed and Steam was running |
| E-13 | P1 | S | Runner toast evidence and active-document eval (spec #140), on a disposable installation: one batch with `toast-start` before a source change (X Find online source) and an unrelated addon's Menu → Remove, `toast-read` after; `eval --active` on a control inside the open file-picker or a modal; one batch ending cleanly and one failing an `expect` on purpose, each with `toast-start` active; then a bare `toast-read` | Both notices retained complete and in action order; `eval --active` sees the same document focus navigation drives (picker entries, focused dialog control); both exits clean the observer up and print the captured history, `toast-stop` reports what it retained, and every later `toast-read` says there is no observer. Verified DEVICE 2026-11-09 on the owner's x86_64 Deck, build `c374c0f` (runner-only change; the installed plugin already ran it): capture `["Speedy AutoLoot now updates from CurseForge Your files are kept: Roll back returns to 1.0.0.","Removed BNetToast"]`; a failed `expect` exited 1 with its capture retained in cleanup. Review-fix follow-up: the structural selector retained real controller notices with hashed classes, explicit stop printed their text, and a failed expectation printed its history and removed the observer; the second review follow-up also verified SIGINT during the final timed step exits 130 with captured controller text and observer removal; details and evidence in [hardware/2026-11-09-spec140-acceptance](hardware/2026-11-09-spec140-acceptance/README.md) |
| E-14 | P1 | | Clear any error screen first with Retry, because it stays up across reloads. Leave WoWDeck on Options and close the QAM. Reload the plugin (`deck up --reload`, or Decky → reload plugin) and open the QAM at once. Repeat 3 times | WoWDeck opens on My Addons without Decky's error screen (the reload resets the remembered tab). Options, once selected, shows its About rows (#341). Verified DEVICE 2026-11-27, PR #343: 4 of 4 reloads; the old code showed the error screen on 3 of 3 |
| E-15 | P1 | S | On a disposable compatible WoW installation, install Baganator Category Counts with Search's X action. Open My Addons and enable Show libraries. Do not launch WoW or change the owner's existing addon installation | Category Counts, Baganator and Syndicator are installed. Baganator and Syndicator are libraries, needed by Category Counts and Baganator respectively. No separate dependency success notices. Automated coverage for #356 exercises chains, cycles, shared targets, failures, recovery, kept libraries and root warnings. DEVICE 2026-11-30, x86_64 Deck, PR #364 at `1164fed`: Search X installed Category Counts 1.2.1, Baganator 870 and Syndicator 293 into an empty disposable Retail installation. My Addons with Show libraries enabled displayed both library labels and the expected needed-by names; RPC confirmed the flags and relationships. Toast capture recorded only one addon success notice. Deployed engine SHA-256 `4a844a040b0ddafa0642008d8a81ae9e55634d0904c0ea9816cea33c2f33906d` and frontend `e36ddf4a1f8e31779877a7d4fb01157206b49fbd353c7516b4528d7d7b619a87` matched local artifacts. Restored Forever selection and Show libraries off, removed the disposable installation entry, and restored automatic updates with `deck down`. Fixture files remain under plugin data at `fixtures/356-transitive`; the tested build remains installed. WoW was not launched and the existing addon installations were not changed |
| E-16 | P1 | | Install WoW, new Battle.net: let WoWDeck create the Battle.net shortcut. Read `shortcuts.vdf` and `config.vdf` over SSH, then restart Steam (`SteamClient.User.StartRestart(false)`) and read them again | The shortcut is in the library with the branding's name and Proton Experimental. `shortcuts.vdf` holds its name, quoted exe and start folder, and `config.vdf` maps its appid to `proton_experimental` under `CompatToolMapping`. Both survive the restart. WoWDeck reports the shortcut created only after the engine found it in `shortcuts.vdf` (`install.shortcut`). Automated coverage in `src/battleNetShortcut.test.ts` (setter order, Proton Experimental, read-back retry, failure when it never appears) and `backend/tests/install-shortcut-engine.test.ts`. DEVICE 2026-12-02, kaptan, PR #383 at `e3216fa`: passed; the read-back still found the shortcut after `StartRestart(false)`. Report: `docs/hardware/2026-12-02-370-battlenet-setup/README.md` |
| E-17 | P1 | | On kaptan, in Game Mode, with no Battle.net shortcut: mount the Battle.net setup view and confirm a new Battle.net. Watch the screen for the whole run. Afterwards list the prefix's processes over SSH (any process whose environment has `STEAM_COMPAT_DATA_PATH` set to the new shortcut's compat data) and read WoWDeck's `state.json` | No window appears in Game Mode at any point. The view moves through the five steps (shortcut, Windows files, installer, Install Battle.net, Close Battle.net) and ends on "Battle.net is ready." in about 90 s. The shortcut's exe is `Battle.net Launcher.exe` in its own prefix, `pfx/drive_c/Program Files (x86)/Battle.net/` holds Battle.net, and no process of the prefix is left running. `installWowPrefixes` lists the appid. WoWDeck wrote no `Battle.net.config`, and `compatdata/<appid>/wowdeck-setup` is gone. Starting the shortcut from the library opens Battle.net's sign-in. Automated coverage in `backend/tests/install-wow-setup.test.ts`, `backend/tests/battle-net-installer.test.ts`, `backend/tests/prefix-runner.test.ts`, `src/battleNetSetup.test.ts` and `src/battleNetSetupView.test.tsx`. DEVICE 2026-12-02, kaptan, PR #383 at `a7aa376`: passed in 91.7 s (prefix 6.4 s, installer 0.6 s, setup 80.9 s, stop 3.7 s). 94 full-compositor frames showed no window; no prefix process was left; Steam's library launch reused the prefix and showed Battle.net's sign-in. Report: `docs/hardware/2026-12-02-370-battlenet-setup/README.md` |
| E-18 | P1 | | On kaptan, make one step fail: rename `Proton - Experimental` for the run, or cut the network before the installer step. Then undo the change and press Try again | The view says "Couldn't set up Battle.net", gives the reason in plain words and the line about Desktop Mode, and offers Try again. The new shortcut is gone from the library, `compatdata/<appid>` is gone, and `installWowPrefixes` doesn't list the appid. Try again creates a new shortcut and ends on "Battle.net is ready." DEVICE 2026-12-02, kaptan, PR #383 at `a7aa376`: passed; a renamed Proton Experimental failed with the explanation and left nothing, and Try again after restoring it finished in 89.4 s. Report: `docs/hardware/2026-12-02-370-battlenet-setup/README.md` |
| E-19 | P1 | | On kaptan, with the Battle.net shortcut from spike #366 still in the library: mount the Battle.net choice view. Call `install.battleNets` over RPC. Then press A on "Set up a new Battle.net" | The view lists every existing Battle.net by its Steam name, the first one checked, above "Set up a new Battle.net". `install.battleNets` lists the same appid once, even though `~/.steam/steam` links to Steam's folder. A on the new row shows the five setup steps of E-17. Automated coverage in `backend/tests/install-battle-nets-engine.test.ts` and `src/battleNetChoiceView.test.tsx`. DEVICE 2026-12-02, kaptan, PR #383 at `a7aa376`: passed with two Battle.nets (a Classic prefix and the one E-17 made); each listed once, the first checked, and choosing the other moved the check. Report: `docs/hardware/2026-12-02-370-battlenet-setup/README.md` |
| E-20 | P2 | | On kaptan, rename `Program Files (x86)/Battle.net` in every shortcut's prefix for the run, mount the Battle.net choice view, then rename the folders back. On the DroidDeck phone, call `install.available` and mount the same view | On kaptan the view shows no choice. The page is the new-setup path, and `current()` is a new Battle.net. On the phone `install.available` answers false and the view shows nothing. DEVICE 2026-12-02, kaptan, PR #383 at `e3216fa`: the kaptan part passed. The phone part has not run on a device. Report: `docs/hardware/2026-12-02-370-battlenet-setup/README.md` |
| E-21 | P2 | | On kaptan, call `install.clients` over RPC. Then block `us.version.battle.net` for the run (an `/etc/hosts` entry or the network off), call it again, and undo the block | The first answer lists Retail, Classic, Classic Era, Anniversary and Forever, in that order, with version UIDs `wow`, `wow_classic`, `wow_classic_era`, `wow_anniversary` and `wow_forever`; Forever's patch product is `wowf`. With the patch service blocked, the answer is the error `versions_unreachable` and no list. Automated coverage in `backend/tests/install-clients-engine.test.ts` and `backend/tests/client-table.test.ts`. DEVICE 2026-12-02, kaptan, PR #383 at `02e5f4c`: the live list passed, in order, with `wowf` for Forever. The blocked-service half was not run, because blocking the host needs sudo. Report: `docs/hardware/2026-12-02-371-agent-download/README.md` |
| E-22 | P1 | | On kaptan, with a Battle.net prefix Install WoW made (E-17) and nothing running in it: call `install.agentStart` with its appid over RPC. Call `install.agentStatus`, wait 30 s without calling anything, and call it again. During the wait take a Game Mode screenshot and list the prefix's processes. Then call `install.agentStop` and list the prefix's processes again | `install.agentStart` answers the appid in about 8 s. Both status reads answer version, region `us` and state 1004, and `polls` grows by about 30 between them, so the Agent outlived its 10 s idle exit. The process list shows `gamescope --backend headless`, `cscript.exe` and `Agent.exe --internalclienttools`; the screenshot shows Game Mode as it was, with no new window and no running app in Steam. `install.agentStop` answers the appid, nothing is left in the prefix, and `wowdeck-agent` is gone from the compat data folder. The engine log has no token. Automated coverage in `backend/tests/install-agent-helper.test.ts`. DEVICE 2026-12-02, kaptan: at `02e5f4c` the helper failed at once, because Proton's Wine `cscript` rejects `//E:JScript`. At `00e7a69` it passed: start in 8 s, `polls` 0 → 28 over 29 s at state 1004, stop in 3 s with nothing left in the prefix, and no token in the logs. The screenshot showed Steam's screensaver, which hides the running-app indicator. Report: `docs/hardware/2026-12-02-371-agent-download/README.md` |
| E-23 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22): call `install.form` with `versionUid` `wow_classic_era` and `folder` set to an absolute WoW folder over RPC, then call it a second time right away and a third time about 12 s after the first. Then call `install.agentStop` and list the WoW folder | Each answer comes back in a few seconds with ten languages, `enUS` first, and `minSpec` Windows 7, 2048 MB, 2600 MHz, 64-bit. The first read has `needsUpTo` 11500000000 with `estimating` true, the Agent's default while it estimates; the second may still. The third has the estimate: `needsUpTo` near 4800000000 with `estimating` false. Reading the form downloads nothing, so the WoW folder is unchanged. The engine log has no token. Automated coverage in `backend/tests/install-form-engine.test.ts`. DEVICE 2026-12-02, kaptan, PR #383 at `00e7a69`: passed, and again after a fresh start. The Agent accepted the request without `monitor_pid`. The folder stayed empty, but the first read after each start fetched about 18 MB of build configuration. 11500000000 is the Agent's placeholder while it estimates; 11 s later it read 4800000000. Report: `docs/hardware/2026-12-02-371-agent-download/README.md` |
| E-24 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: call `install.form` with `versionUid` `wow_classic_era` and that folder, then `install.download` with the same client and folder over RPC. Call `install.download` again at once. Call `install.downloadState` every minute until the download ends, then list the WoW folder | The first `install.download` answers in a few seconds with phase `preparing`, and no sign-in is asked for. The second is refused with `download_running`. The state goes from `preparing` to `downloading` with a percentage, a size of about 4.4 GB and a rate, turns `playable` near 13 %, reaches 100 % after about 8 minutes on a fast line, then shows `checking` and `registering` for a moment and ends `finished` with `playable` true. The WoW folder holds `_classic_era_`, `Data` and `.product.db`, with no extra folder level. The engine log has no token. Automated coverage in `backend/tests/install-download-engine.test.ts`. Passed on kaptan on 2026-12-02 (f0cab2c): `finished` at 100 % in 6 min 53 s, 4,401,709,011 bytes, with no sign-in and no token in the engine log. The second `install.download` was refused with `download_running`, but 5 minutes late, because the test's tunnel dropped. See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-25 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: read Classic Era's form and call `install.download` for that folder over RPC. When `install.downloadState` shows `downloading` past 5 %, start a loop over SSH that kills the Agent every second (`while sleep 1; do pkill -9 -f 'Agent.exe --internalclienttools'; done`), so every Agent recovery (#392) loses its Agent again. Call `install.downloadState` every few seconds until it reads `handoff`, stop the loop, then list the WoW folder and the prefix's processes, and start the Battle.net shortcut from the library | The state goes `downloading` → `resuming` and stays there through three recoveries, then `stopping` → `handoff`, within about 6 minutes, with `error.code` `agent_lost` and `appId` the Battle.net shortcut's. The engine log shows `recover` `lost` with attempts 1 to 3 and then `gave_up`. `install.agentStatus` answers null. Nothing is left running in the prefix. The WoW folder is still there and empty: `_classic_era_`, `Data`, `.build.info`, `.product.db` and `Launcher.db` are gone. `Battle.net Launcher.exe` is still in the prefix, and the shortcut opens Battle.net's sign-in. The engine log names the removed entries and no folder or token. Automated coverage in `backend/tests/install-download-engine.test.ts`, `backend/tests/partial-client.test.ts` and `backend/tests/client-download.test.ts`. Ran on kaptan on 2026-12-03 (b94b33d, by GLM-5.4): every claim passed except the empty WoW folder, which kept the Agent's `.battle.net` and launcher; f2dc38a removes them (rechecked through a cancel, not this row's handoff). See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-26 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: read Classic Era's form and call `install.download` for that folder over RPC. Call `install.downloadState` every few seconds from 95 % until it ends. Then run a second download into another empty folder, and when it passes 90 % delete `_classic_era_/WoWClassic.exe` in it over SSH; follow it the same way and list `_classic_era_` at the end | The first download goes `downloading` → `checking` → `registering` → `finished` with `playable` true; `finished` never comes before the Agent's done answer, although `playable` turned true near 13 %. The engine log shows the phases and no token or folder. For the second: if the Agent reads the client unplayable, the state goes `checking` → `repairing` → `registering` → `finished` within a few minutes and `WoWClassic.exe` is back; if it stays unplayable for 5 minutes, it ends in `handoff` with `error.code` `not_playable`, nothing left running in the prefix, and `_classic_era_` kept for Battle.net's Scan and Repair. Write down which one happened. The trigger is a guess, because spike #366 saw the flag flip only once and never found the cause. Automated coverage in `backend/tests/install-download-engine.test.ts` and `backend/tests/client-download.test.ts`. Ran on kaptan on 2026-12-03 (b94b33d, by GLM-5.4): partial. Deleting `WowClassic.exe` past 90 % didn't make the Agent read the client unplayable, so neither repair branch ran; no device trigger for them is known. On 2026-12-03 the owner accepted the automated tests for the repair and `not_playable` branches, with no executable check of WoWDeck's own: on the owner's Deck, Retail ran with no executable in its folder, so such a check could hand off a good download. See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-27 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder that no other Battle.net or Find WoW path names: call `installations.list` and `linkedGames.get` over RPC. Read Classic Era's form and call `install.download` for that folder, and follow `install.downloadState` until it ends. Without running Find WoW, call `installations.list` and `linkedGames.get` again and open My Addons and the shortcut's game page. Then grep the prefix's `system.reg` for the folder, restart Steam, and call `installations.list` once more. Finally call `installations.detect` | The download goes `registering` and then `finished` with an `installationId`. The second `installations.list` holds exactly one new installation with that id, its `path` the folder's `_classic_era_` and `steamGames` the shortcut's appid and name. `linkedGames.get` lists the shortcut as found. My Addons shows Classic Era without a manual scan, and the game page shows WoWDeck's section. After the Steam restart and after Find WoW the installation is still there once, still linked. Write down whether `system.reg` names the folder (the spike's link came through the prefix, but nobody read the key). The engine log shows `register` `registered` and no folder. Automated coverage in `backend/tests/install-register-engine.test.ts`, `backend/tests/install-download-engine.test.ts` and `backend/tests/client-download.test.ts`. Passed on kaptan on 2026-12-03 (b94b33d). `system.reg` names the folder, in the Agent's uninstall key for World of Warcraft Classic Era. See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-28 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: read Classic Era's form and call `install.download` for that folder over RPC. Once `install.downloadState` reads `downloading` above 20 %, call `install.pause`. Watch the network for a minute (`nload` or `/proc/net/dev` over SSH), list the processes in the prefix and the size of `_classic_era_`, and call `install.pause` again. Then call `install.resume` and follow `install.downloadState` until it ends. Also call `install.pause` and `install.resume` once before any download and once after it finished | `install.pause` answers `paused` with the percent it reached and `bytesPerSecond` 0. Within a few seconds the network is idle, nothing runs in the prefix, the folder size stays the same and the files are kept. The second pause answers `not_pausable`. `install.resume` answers `resuming` with the same percent. The download then goes `downloading` from about where it stopped, not from zero, and on through `checking` and `registering` to `finished`. Write down how long `resuming` lasted and whether the Agent's first `GET /update/wow_classic_era` answers repeated an old progress, as Retail's did in spike #366. Before and after the download both calls answer `no_download`. WoWDeck has no pause call of the Agent's: the pause stops the Agent, and the resume sends `POST /update`. Automated coverage in `backend/tests/install-download-engine.test.ts` and `backend/tests/client-download.test.ts`. Passed on kaptan on 2026-12-03 (b94b33d): `resuming` lasted 11.8 s; the Agent's log doesn't export the `/update` bodies. See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-29 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: read Classic Era's form and call `install.download` for that folder over RPC. Once `install.downloadState` reads `downloading` above 10 %, call `install.cancel`. List the processes in the prefix, the WoW folder and Battle.net's folder in the prefix, and check the Battle.net shortcut in Steam. Call `install.cancel` again. Then call `install.agentStart`, read Classic Era's form, call `install.download` again and follow `install.downloadState` until it ends. Repeat once with a pause first: `install.pause`, then `install.cancel` | `install.cancel` answers `cancelled` with no `error`, after `stopping`. Nothing runs in the prefix, the WoW folder is empty, and Battle.net's folder and its shortcut are unchanged. The second cancel answers `no_download`. The new download starts from zero and goes on to `finished`. From paused, the cancel answers `cancelled` the same way and the engine empties the folder. The engine never sends `/uninstall`. Automated coverage in `backend/tests/install-download-engine.test.ts` and `backend/tests/client-download.test.ts`. Passed on kaptan on 2026-12-03; the empty WoW folder only from f2fa8eb on (b94b33d left the Agent's `.battle.net` and launcher). See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-30 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: read Classic Era's form and call `install.download` for that folder over RPC, and call `install.downloadState` every few seconds throughout. Past 10 %, kill the Agent once over SSH (`pkill -9 -f 'Agent.exe --internalclienttools'`). Past 30 %, suspend kaptan (`SteamClient.System.SuspendPC()`) and wake it a minute later with Wake-on-LAN. Past 50 %, restart Steam (`SteamClient.User.StartRestart(false)`). Follow the download to its end. Write the run up in a `docs/hardware/` report | After the kill the state goes `downloading` → `resuming` → `downloading` within about 20 s, from about where it stopped, not from zero, with no `error`. The engine log shows `recover` `lost`, then `recover` `resumed`, and the Agent saw one `POST /install/wow_classic_era` in the whole run (the engine never repeats the install call) and one `POST /update` per recovery. For the suspend and the Steam restart, write down for each whether the Agent survived (same Agent pid, no phase change, as spike #366 saw) or whether the engine recovered it (a `resuming` as after the kill). The download goes on through `checking` and `registering` and ends `finished` with `playable` true each time, never `handoff`. The engine log has no token or folder. Automated coverage in `backend/tests/install-download-engine.test.ts` and `backend/tests/client-download.test.ts`. Passed on kaptan on 2026-12-03 from f2fa8eb on, after two fixes. The Agent survived both the suspend and the Steam restart. See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-31 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: read Classic Era's form and call `install.download` for that folder over RPC. Past 10 %, restart the engine (reload WoWDeck in Decky) and call `install.downloadState` every few seconds. Past 40 %, reboot kaptan and do the same once WoWDeck is back. Past 60 %, call `install.pause`, restart the engine and read `install.downloadState`, then call `install.resume`. Follow the download to its end. Then start a second download, restart the engine with the WoW folder renamed over SSH meanwhile, and list the WoW folder's parent and the prefix's processes. Call `install.resume`, then rename the folder back and wait 30 s with WoWDeck loaded. Write all of it up in a `docs/hardware/` report | After each restart and after the reboot, `install.downloadState` reads `resuming` as soon as the engine answers, at the percent shown when the last phase began, then `downloading` from about where it stopped, not from zero. The engine log shows `restore` `resuming` and then `recover` `resumed`. The Agent saw one `POST /install/wow_classic_era` in the whole run and one `POST /update` per restart. Nothing from the engine before the restart is left running in the prefix (`prefix_busy` never shows). The paused download reads `paused` after its restart, with no Agent running, and `install.resume` carries it on. The download ends `finished` with `playable` true. The second download reads `paused` with `pausedBy` `wow_folder` and `error.code` `wow_folder_unavailable`, with no Agent start, and the renamed folder is untouched. `install.resume` answers `wow_folder_unavailable` and it stays paused. Within 30 s of the rename back it goes `resuming`, then on to `finished`. The state file holds `installWowDownload` while a download runs or waits paused, and none once it ended. Automated coverage in `backend/tests/install-download-engine.test.ts`, `backend/tests/install-register-engine.test.ts`, `backend/tests/client-download.test.ts` and `backend/tests/state-store.test.ts`. Passed on kaptan on 2026-12-03 from d0ce234 on (before it, a restart showed 0 % of what was left). See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-32 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder: turn off Steam's Settings → Downloads → "Allow downloads during gameplay". Read Classic Era's form and call `install.download` for that folder over RPC. Past 10 %, start a Steam game (any small one) and read `install.downloadState` every few seconds; watch the network. Quit the game and keep reading. Start the game again, call `install.pause` while it runs, then quit it. Call `install.resume`. Turn the setting on, start the game again, and follow the download to its end | With a game running, the download reads `paused` with `pausedBy` `gameplay` within a few seconds (the frontend reads Steam every 2 s), the network goes idle and nothing runs in the prefix; the engine log shows `gameplay` `paused`. After the game quits it goes `resuming` and `downloading` from about where it stopped; the log shows `gameplay` `resumed`. The player's `install.pause` during the second game turns it to `pausedBy` `player`, and quitting the game leaves it paused. `install.resume` carries it on. With the setting on, the running game changes nothing and the download ends `finished`. The state file's `installWowDownload` holds `pausedBy` while paused. Automated coverage in `backend/tests/install-download-engine.test.ts`, `backend/tests/client-download.test.ts` and `src/gameplayReport.test.ts`. Passed on kaptan on 2026-12-03 (d0ce234). See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-33 | P1 | | On kaptan, with the Agent helper running in a Battle.net prefix Install WoW made (E-22), and an empty WoW folder on the SD card: read Classic Era's form and call `install.download` for that folder over RPC. Past 20 %, eject the SD card and read `install.downloadState` every few seconds; list the prefix's processes. Call `install.resume`. Insert the card again and keep reading for a minute | Within a few seconds of the eject the download reads `paused` with `pausedBy` `wow_folder` and `error.code` `wow_folder_unavailable`, never `stopping` or `handoff`, and nothing runs in the prefix. The engine log shows `wowFolder` `waiting`. `install.resume` answers `wow_folder_unavailable`. Within 30 s of the card being mounted again it goes `resuming`, then `downloading` from about where it stopped, and ends `finished` with `playable` true; the log shows `wowFolder` `resumed`. If the Agent refuses to carry on after a forced eject (`{"error": 2421}`), it ends in `handoff` with `error.code` `wow_folder_lost` instead, nothing runs in the prefix, and the WoW folder keeps the partial client; the log shows `cleanup` `kept`, `wow_folder_lost`. The Agent saw one `POST /install/wow_classic_era` in the whole run. Automated coverage in `backend/tests/install-download-engine.test.ts` and `backend/tests/client-download.test.ts`. Ran on kaptan on 2026-12-03 with a USB stick for the card (d40cebc): the pause, the refused resume and the `resuming` after the mount passed; after a forced eject the fresh Agent answers `POST /update` with `{"error": 2421}`. Since 453ea70 that handoff is `wow_folder_lost` and keeps the partial client, so Battle.net can reuse it. Rechecked on kaptan on 2026-12-03 (453ea70): passed. The handoff kept all 1.28 GB with nothing left running, and a fresh Agent install into the same folder sized only the 3.5 GB still missing. See the [report](hardware/2026-12-02-371-agent-download/README.md). |
| E-34 | P1 | | On kaptan with no installation in WoWDeck, open My Addons. Remove the installations for the run and add them back after it. With the controller only, move to Install WoW and press A. Wait for the list, move down two rows, press A, then press B twice. Call `install.clients` over RPC | Find WoW shows Install WoW below Add WoW folder. A opens Install WoW at "1 of 3" with focus and the check on the first client. The clients and their order match `install.clients`. A on a client shows "2 of 3". B goes back to "1 of 3" with focus and the check on that client. B again closes the modal, and focus is back on Install WoW. Automated coverage in `src/installWow.test.tsx`, including the button hidden on DroidDeck and after a failed availability read, the failed list and Try again. DEVICE 2026-12-03, kaptan, 70d7c11: passed. The list was Retail, Classic, Classic Era, Anniversary and Forever. At 1e225fc, B on page 2 closed the modal, because Steam's `ModalRoot` closes after its `onCancel`; 70d7c11 fixed that. The failed list wasn't run on the device, because blocking Blizzard's patch service needs sudo. |
| E-35 | P1 | | On kaptan with no installation in WoWDeck (remove them for the run and add them back after it), mount an ext4 drive and an exFAT drive under `/run/media/<user>`. Call `install.wowFolders` over RPC and compare each `freeBytes` with `df -B1`. With the controller only, open Install WoW and press A on a client. Choose the ext4 drive's row, press B twice and A on the same client again. Then press A on Custom and pick a folder in the home folder. Open the picker again and press B. Then pick `pfx/drive_c` in a prefix under `steamapps/compatdata`. Press B until the modal closes | `install.wowFolders` lists `~/Games/World of Warcraft` (kind default) and `World of Warcraft` on the ext4 drive (kind card). The exFAT drive isn't listed, and each `freeBytes` matches `df`. The location page shows "2 of 3" with the default checked and focused, each row with its free space ("140 GB free"), then Custom. The card row moves on to "3 of 3", and B comes back with it checked and focused. B to the client page keeps the client, and choosing it again keeps the card. The picked folder becomes a checked row with its free space, still on "2 of 3". Backing out of the picker changes nothing and focus returns to Custom. The prefix pick says "That folder belongs to a game in Steam. Choose another one." on Custom and keeps the earlier choice. The last B closes the modal with focus on Install WoW. Automated coverage in `backend/tests/install-wow-folders-engine.test.ts` (default absent and present, ext4 card, exFAT, NTFS and FUSE drives left out, prefix also through a link, symlink, file) and `src/installWow.test.tsx`. DEVICE 2026-12-03, kaptan, 1ce81b3: passed. An ext4 loop image mounted with `udisksctl` (no sudo) stood in for the card, and the owner's exFAT USB stick was left out. The picker picked `~/Desktop`. A symlink pick (`not_a_folder`) ran only in the automated tests. |
| E-36 | P1 | | On kaptan with no installation in WoWDeck (remove them for the run and add them back after it), call `install.clientSize` over RPC for `wow`, `wow_classic`, `wow_classic_era`, `wow_anniversary` and `wow_forever`. With the Agent helper running in a Battle.net prefix Install WoW made (E-22), read each client's form (`install.form`) until `estimating` is false. Then, with the controller only, open Install WoW and press A on Classic Era, then A on the default folder. Press B twice, then A on Retail, and A on the default folder. Do the same for Classic, Anniversary and Forever. Press B until the modal closes | Each figure is above the Agent's estimate for the same client, and above what Classic Era takes on disk. The location page shows "Needs up to X · Y free" on each folder: 5.6 GB for Classic Era, 7.2 GB for Anniversary, 25 GB for Classic, 55 GB for Forever and 145 GB for Retail. A drive with less free space than that is greyed out with "Only Y free", carries no check, and A on it stays on "2 of 3". The first read shows "Reading how much room <client> needs…". Classic Era's default folder moves on to "3 of 3". The last B closes the modal with focus on Install WoW. Automated coverage in `backend/tests/install-client-size-engine.test.ts` (every installable client from recorded patch data, an unreachable patch service or CDN, answers of the wrong shape) and `src/installWow.test.tsx` (enough room, too little, reading, a failed read with Try again). DEVICE 2026-12-03, kaptan, 9c8cff4: passed. `install.clientSize` gave 144363088115 for Retail (24.6 s cold), 24463188642 for Classic, 5502694804 for Classic Era, 7175749693 for Anniversary and 54237116684 for Forever. The Agent (region eu) estimated 140, 22.5, 4.8, 6.3 and 48.4 GB. Classic Era took 4.81 GB on disk freshly downloaded, and 5.27 GB in the copy that has been played. With 140 GB free, Retail's default folder was greyed out and A stayed on the page. After the run, bff9d27 removed the check from that greyed row, and only the automated tests cover that. A failed read wasn't run on the device, because blocking Blizzard's hosts needs sudo. |
| E-37 | P1 | | On kaptan with no Battle.net, no installation in WoWDeck and no `~/Games` folder, use the controller only. Open Install WoW from Find WoW, press A on Classic Era, then A on the default folder. On "3 of 3", wait until the Battle.net row says WoWDeck sets up a new Battle.net, then press A on Start. When the last page shows, press B. Call `install.downloadState` until the download ends | The start page lists Classic Era, the default folder with "Needs up to 5.6 GB" and its free space, the Battle.net row and Start. Start is disabled until the Battle.net check answers. After Start the step counter disappears, and the page lists Battle.net's setup steps, then "Start Blizzard's downloader" and "Start downloading Classic Era", with focus on the first step. The last page appears only once the download has started. It says "Classic Era is downloading" and "Tick Keep me logged in when Battle.net asks you to sign in, then press Play in Battle.net." B closes it with focus on Install WoW. Steam's library has a new shortcut named Battle.net. `~/Games/World of Warcraft` exists. The download ends `finished` and `playable`, and Find WoW lists the new installation, linked to that shortcut. No sign-in is asked for. Automated coverage in `src/installWow.test.tsx` (the start page, Start disabled, the run in order through `createFakeEngine` and a fake shortcut module, B during the run, A and B on the last page) and `backend/tests/install-download-engine.test.ts` (a WoW folder created at the start, a drive that's gone). DEVICE 2026-12-03, kaptan, c2d7a64: passed. Before the run, kaptan had two Battle.nets (shortcuts 3434826859 World of Warcraft Classic and 3988958903 Battle.net, with their prefixes) and two Classic Era installations. Those shortcuts and prefixes were removed, the installations were removed from WoWDeck, and `~/Games` was moved to `~/Games.pre-404`. Start at 17:00 made shortcut 2600474151 Battle.net. The last page showed at 17:02:37 with the download `preparing`. It ended `finished` and `playable` by 17:07, 4,401,709,011 bytes, registered as ea10c2ff0f95 and linked to 2600474151. The run page first put focus on the fourth step, where Start had been. 6570c32 fixed that, and only the automated tests cover the fix. The Agent helper kept running after `finished` until `install.agentStop` was called. B during the run wasn't pressed on the device; the automated tests cover it. |
| E-38 | P1 | | On kaptan with no Battle.net, no installation in WoWDeck and no `~/Games` folder, make Proton Experimental unrunnable without sudo: `chmod a-x` on `steamapps/common/Proton - Experimental/proton`. With the controller only, open Install WoW from Find WoW, press A on Classic Era, A on the default folder and A on Start. When the run fails, restore the file's mode (755) and press A on Try again. While the run installs Battle.net, press B, then open Install WoW again from Find WoW. When the last page shows, press B and open Install WoW again. Press B, reload the frontend, and open Install WoW once more. Call `install.downloadState` until the download ends, then `install.agentStatus`, and list the processes in Battle.net's prefix | Start fails at "Prepare Windows files" and shows "Couldn't set up Battle.net" with "Proton Experimental isn't installed. Install it from your Steam library, then try again.", focus on Try again. No new shortcut stays in Steam, no new prefix stays in `compatdata`, and `install.battleNets` lists none. Try again runs the setup from its first step. Opened again during the setup, Install WoW shows the run page with the setup's current step working, not "1 of 3", and the run goes on to the download. Opened again while the download runs, also after a frontend reload, it shows the last page ("Classic Era is downloading"). The download ends `finished`. By then `install.agentStatus` answers no Agent, and no headless gamescope, cscript or Agent runs in the prefix. Automated coverage in `src/installWow.test.tsx` (a failed setup and Try again, a handoff from the Agent helper, the form and the download, Open Battle.net, Steam refusing it, `download_running` before and after the setup, reopening during the setup, after a reload during the setup and during the download), `src/battleNetShortcut.test.ts` (Open Battle.net's `RunGame` call against a fake `SteamClient`), `backend/tests/install-wow-setup.test.ts` (the setup job carries the download) and `backend/tests/install-download-engine.test.ts` (the Agent helper stops before `finished`). DEVICE 2026-12-03, kaptan, afaf6bf: passed. Before the run, kaptan had shortcut 2600474151 Battle.net with its prefix and installation ea10c2ff0f95, all from E-37. Those were removed, and `~/Games` was moved to `~/Games.pre-405`. The failed setup at 17:49 left no shortcut and no prefix. Try again made shortcut 3494138103 Battle.net. The reopened run page showed "Install Battle.net: Working…" with `install.setupJob` at step setup, carrying the download. The engine log shows the Agent stopped at 17:53:56, then the client registered as ea10c2ff0f95 and the download finished. The reopened run page named the client "WoW" instead of Classic Era. cc4c0e7 fixed that, and only the automated tests cover the fix. The handoff and `download_running` weren't forced on the device; the automated tests cover them. |
| E-39 | P1 | | On kaptan with no Battle.net, no installation in WoWDeck and no `~/Games` folder, set Steam's language to German (`SteamClient.Settings.SetCurrentLanguage("german")`; note the old one) on a connection Steam places in a European country (`SteamClient.User.GetIPCountry()`). With the controller only, open Install WoW from Find WoW, press A on Classic Era, A on the default folder and A on Start. Call `install.downloadState` until the download ends. Read the setup log under `ProgramData/Battle.net/Setup`, the Agent's logs, Battle.net's `Battle.net.config` and the client's `.build.info`. Then, with the Agent helper started in the same prefix, call `install.form` and `install.download` over RPC for Anniversary with `region` eu and `language` deDE into a spare folder, read the Agent's NGDP log, and call `install.cancel`. Set Steam's language back | The start page shows a row "German" with "Language, from Steam". Blizzard's installer logs `locale=deDE region=EU` and starts Battle.net with `--setlanguage=deDE --setregion=EU`. `Battle.net.config` holds `Language` deDE and `LastLoginRegion` EU. The client downloads in German (`dede` in its tags) and ends `finished`, registered and linked to the new shortcut. The Anniversary download starts with the tags `EU? acct-FRA? geoip-FR? dede`, and the Agent reports its region as eu. No sign-in is asked for. Automated coverage in `src/blizzardLocale.test.ts` (all thirty Steam languages, countries with China among them), `src/steamLocale.test.ts` (a fake `SteamClient`), `src/installWow.test.tsx` (through `createFakeEngine`, the locale and region Start sends, English when the form lacks the locale, a re-attached setup) and `backend/tests/install-{wow-setup,form,download}-engine.test.ts` (`--region`, the region's patch URL, the region's countries). DEVICE 2026-12-03, kaptan, 40369a4 for the run and a 406 build with the patch-URL fix for the Anniversary call: passed. Steam was English with country NO before the run, and is English again. Before the run, kaptan had shortcut 3494138103 Battle.net with its prefix and installation ea10c2ff0f95, all from E-38. The shortcut was removed, which also made Steam delete its prefix, the installation was removed from WoWDeck, and `~/Games/World of Warcraft` was moved to `~/Games.pre-406`. Start at 18:30 made shortcut 3250576637 Battle.net, and the download ended `finished` at 18:34, registered as ea10c2ff0f95. At 40369a4 the engine read the form from the us patch service with `patch_region_hint` eu, and Classic Era downloaded in region us (`.build.info` Branch us, tags `US? acct-FRA? geoip-FR?`). The fix reads the form from the region's patch service, and the Anniversary call then downloaded in eu. That call, not a second UI run, is the device evidence for the client's region. A first try with Classic Era into the spare folder ended in the handoff, because a Battle.net holds one copy of each client. Steam was not restarted, so its own UI stayed English while the setting read German throughout. |
| E-40 | P1 | | On kaptan with one Battle.net that has Classic Era installed and no installation in WoWDeck (remove it for the run and detect it again after), note the `shortcuts.vdf` checksum and the `compatdata` folders. Call `install.battleNets` over RPC. With the controller only, open Install WoW from Find WoW, press A on Classic Era and A on the default folder. Press A on the greyed-out Battle.net row, then B twice, A on Classic, A on the default folder, A on Battle.net and A on Start. Once `install.downloadState` says downloading, call `install.cancel`. Compare `shortcuts.vdf` and `compatdata` again | `install.battleNets` lists the Battle.net with `clients` holding `wow_classic_era` only. The counter reads 1 of 4 on the client page. With Classic Era chosen, page 3 of 4 lists the Battle.net greyed out with "Already has Classic Era", and "Set up a new Battle.net" checked and focused. A on the greyed-out row does nothing. With Classic chosen, the Battle.net row reads "Use the Battle.net you have", checked and focused. Start, on page 4 of 4, says "Starts the download in this Battle.net". The run page shows only "Start Blizzard's downloader" and "Start downloading Classic". The engine logs `useBattleNet`, then the Agent, the form and the download, and the last page says Classic is downloading. `shortcuts.vdf` keeps its checksum, and no prefix or shortcut is added. Automated coverage in `backend/tests/install-battle-nets-engine.test.ts` (registration, refusals, installed clients), `backend/tests/install-agent-helper.test.ts` (`install.agentStart` after the registration) and `src/installWow.test.tsx` (the page, the counter, the greyed-out row, the run through `createFakeEngine` with a fake `SteamClient` that records no call). DEVICE 2026-12-03, kaptan, 65778a4 for the UI run and f184f01 for the engine fix: passed. The Battle.net was shortcut 3250576637 from E-39. At 65778a4 `install.battleNets` also listed `wow_anniversary`, a download E-39 cancelled. The Agent keeps a cancelled client in `product.db` with its `installed` flag clear, and an RPC run then started Classic again in the same Battle.net after a cancel. So f184f01 lists only installed clients, and `install.battleNets` then answered `wow_classic_era` alone. Starting the Agent with a cancelled Classic in `product.db` made it recreate `_classic_`, so the second cancel kept that folder as already there. It was moved to `~/Games.pre-407`, and the installation Find WoW made for it was removed. No sign-in was asked for. |
| E-41 | P1 | | On kaptan with no installation in WoWDeck and no `~/Games/World of Warcraft` folder, with the controller only, open Install WoW from Find WoW, press A on Classic Era, A on the default folder, A on "Set up a new Battle.net" and A on Start. When the branding page shows, read the new shortcut's name over RPC (`install.shortcut`), then press A on Battle.net. Read the name again, in `shortcuts.vdf` and in Steam's library (`appStore.GetAppOverviewByAppID`), restart Steam (`SteamClient.User.StartRestart(false)`) and read both again. Call `install.downloadState` until the download ends | The run creates the shortcut as World of Warcraft Classic. The branding page shows only once the download runs, after the run page. It lists eight rows, World of Warcraft first and Battle.net last, with World of Warcraft Classic (Alliance) checked and focused, and the footer shows A Choose and B Keep. A on Battle.net renames the shortcut and opens the last page. `shortcuts.vdf` and Steam's library say Battle.net, before and after the Steam restart. The download ends `finished`, linked to the renamed shortcut. Automated coverage in `backend/tests/brandings.test.ts` (the client-to-branding map for every client in the client table, the page's rows), `backend/tests/install-wow-setup.test.ts` (the setup job carries the branding, unknown brandings refused) and `src/installWow.test.tsx` (through `createFakeEngine` and a fake `SteamClient`: the creation name, the page only after `install.download` answered, the focused preselection, a rename that waits for the read-back, the other faction without a rename, B, a rename Steam refuses or never saves, closing and reopening the page, Try again and a re-attached setup keeping the branding and set, no page for an existing Battle.net). DEVICE 2026-12-03, kaptan, 049d01f: passed. Before the run, kaptan had shortcut 3250576637 Battle.net from E-39 and installation ea10c2ff0f95. The installation was removed from WoWDeck, and `~/Games/World of Warcraft` was moved to `~/Games.pre-408`. Start made shortcut 2214049470, named World of Warcraft Classic while the download was preparing. After A on Battle.net, `install.shortcut` and Steam's library both said Battle.net. Steam restarted at 19:35, and both still said Battle.net. The download finished and registered as ea10c2ff0f95, linked to 2214049470. Shortcut 3250576637 stays, and its Battle.net still lists Classic Era, whose folder now holds the new copy. The rename refusals, the other faction and B were not forced on the device; the automated tests cover them. No sign-in was asked for. |

One initial R1 press during E-9 skipped Get Addons. Four follow-up checks,
including one immediately after a plugin reload and one using the previous
controller script, each advanced one tab. A separate diagnosis on 2026-11-03
made the failure repeatable: when DOM focus reported BODY, the focused handler
and the native fallback both advanced the tab for one R1 press. The companion
R1 fix gives native input sole ownership while the QAM has input, with a
focused-event fallback when the native bridge or tree lookup is unavailable.
The follow-up also verified the real on-screen keyboard, which needs another
A after entering Search: R1 leaves the plugin tab alone until B closes it.
The runner's example waits for the plugin and probes the current tab, since
inactive tabs have no text for `seek` to match.

## 4. UI regression (the rework, T6)

### 4.1 QAM shell and tabs

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| Q-1 | P1 | S | Open the plugin; press L1/R1 | Tabs move My Addons → Get Addons → Options and **stop at the ends** (R1 on Options and L1 on My Addons do nothing; owner decision 2026-10-20: with three tabs in a narrow bar, wrapping is more jarring, and Steam's own bars differ). Steam-style pills: selected grey, focused white; inactive tabs show icons only |
| Q-1b | P1 | S | Look at the glyphs at both ends of the tab bar, with the Deck's own controls and (if you have one) an Xbox/PlayStation pad | **The same glyphs Steam shows in its own Library tab bar for that controller** (LB/RB on Xbox, L1/R1 on Deck/PlayStation). If they differ from the Library, note both |
| Q-1c | P1 | S | Start on My Addons. Focus the nav bar and press R1 once; repeat after closing/reopening the QAM and reloading the plugin. Repeat from Decky's title-bar back button. Open Search, enter its input and press A to open the keyboard; press R1, then B. Developer regression: keep Steam gamepad focus on the tab while DOM focus reports BODY, then deliver one virtual-pad R1 | Each press advances exactly one tab, including when DOM and gamepad focus differ. Releases do not advance tabs, rapid presses still work, and navigation clamps at each end. The keyboard owns R1 until B closes it, and the plugin tab stays unchanged. The panel's callback stops when it unmounts. DEVICE 2026-11-03 over SSH/CEF with a virtual pad: the DOM-focus fixture reproduced a two-tab skip before the fix; the fixed fixture and normal runner sequence passed. Nine deterministic regression tests cover both input paths, render-time focus loss, title-bar input, clamping, releases, keyboard and other active trees, unmount cleanup and missing bridge/tree fallbacks |
| Q-2 | P2 | | Touch each tab | Same as Q-1 |
| Q-3 | P2 | | Compare the tab bar with the plugin list's look (font, spacing, section titles) | Section titles are 12 px uppercase grey like Steam's; rows have Steam's separators and focus highlight. Nothing is squeezed or overlapping |
| Q-4 | P1 | | Close the QAM on Options, reopen | Comes back on Options |
| Q-5 | P1 | S | With more than one installation, My Addons: look at the top at rest, then scroll the list down | The tab bar and the **Installation** picker sit directly under Decky's title with no gap, at rest and while scrolling (a floating pane, opaque) while rows scroll under them; picking another installation reloads the list. Other tabs: only the tab bar floats |
| Q-6 | P1 | S | Focus the tab bar, then scroll a long list a little and look at the tab bar and the line under the floating pane | The tab bar is never cut or faded (the glyph keycaps and pills are whole); a soft fade appears **under** the floating pane only once the list is scrolled, never at rest and never over the tab bar or a focused row |
| Q-7 | P2 | S | Open the plugin and look at the title | "WoWDeck Manager" on one line; Decky's back button has no fade over it; about 16 px between the title and the tab bar, like Steam's own QAM pages ("Quick Settings") |

### 4.2 My Addons

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| M-0 | P1 | S | With no WoW installation, open My Addons. Press Find WoW, retry after an empty or failed scan. Repeat with a detectable installation, including one with no addons. | Find WoW appears only without an installation. Scanning shows progress and prevents another scan. An empty scan reports zero; failure offers a retry. Below the result, **Add WoW folder** adds a folder by hand (O-3j). The widget has no Steam library hint and no Open Options button. A successful scan shows the installation's addons, or its empty addon list, without the widget. |
| M-1 | P1 | S | D-pad Down through the list | One stop per addon; the page scrolls with focus; nothing skipped |
| M-2 | P1 | S | Focus an addon; look at the footer | A **Details**, Menu **Options**, and X **Update** only when that addon has an update |
| M-3 | P1 | S | A on a managed addon | Details opens (carousel, description, changelog); B closes and focus returns near the row |
| M-4 | P1 | S | X on an addon with an update | Spinner on the row, then a toast "Updated <name>" with the plugin icon; the row's "→ new version" disappears |
| M-5 | P1 | S | Menu on an addon | Steam context menu: Update (blue, if offered), Details, Ignore, then a separator and Remove (red). B closes it. **Check where it appears** inside the QAM |
| M-6 | P1 | | Touch the ⋯ button on a row | Same menu as M-5; tapping it doesn't also open Details |
| M-7 | P1 | | Touch the row itself | Opens Details |
| M-8 | P0 | | Menu → Remove → confirm | Folder gone from AddOns; toast "Removed". A library only it needed stays unless you chose **Remove both** (LIB-135-2) |
| M-9 | P1 | | Menu → Remove → cancel | Nothing removed |
| M-10 | P1 | | A on an unmanaged addon | Opens the menu (no Details for unmanaged); Remove deletes the folder after confirm |
| M-11 | P1 | | Menu → Ignore | Row disappears; the **Show ignored addons** toggle appears; turning it on shows the row **greyed (Steam's disabled grey) with an IGNORED tag**, still selectable; Unignore brings it back |
| M-12 | P1 | S | **Update all (N)** | A progress bar replaces the buttons, then a toast "N updated"; button reads "All up to date" |
| M-12b | P1 | S | Three or more addons with updates, one with a long name: **Update all (N)**. Then again with exactly one update waiting. Then, with two installations, ≡ **Update all installations**, closing and reopening the QAM mid-run | The toolbar becomes one row laid out like Steam's downloads: a blue status over the bar ("Updating 2 of N · 33%", plus "· 1 failed" after a failure), and under it only the name of the addon being updated. The bar starts empty and fills as addons finish, never going back, and is full with the last one. One addon: the same row with a spinner and "Updating" instead of the bar. All installations: "Checking for updates" with a spinner first, then one bar with one total across both installations. A long name ends in "…"; nothing reaches past the panel's edge (S32), and the row keeps its height in every state. Focus waits on the row during the run and is back on Update all after it. Reopening the QAM mid-run shows the run still going. The toast is unchanged |
| M-13 | P1 | | Refresh (↻) | Spinner, then the list with fresh update info |
| M-14 | P2 | | 100-addon installation: hold Down from top to bottom | No stutter worse than Steam's own lists; last row reachable; Up returns to the top |
| M-15 | P2 | | Empty installation | "No addons found…" text, no crash |
| M-16 | P1 | | A git-checkout folder in AddOns, then turn on **Show ignored addons** | Hidden until the toggle is on; then a row "Git checkout, not managed" with no footer actions, no ⋯ and no menu; never changed by Update all |
| M-17 | P1 | | Delete one folder of a managed addon (e.g. a suite's library folder) over SSH, reopen My Addons | Row says "files missing"; Menu shows **Reinstall to repair** first, in blue |
| M-18 | P0 | | Menu → Reinstall to repair | Toast "Reinstalled"; the folder is back; "files missing" gone |
| M-19 | P2 | | Menu on an up-to-date managed addon | **Reinstall** after Details; it rewrites the files; toast "Reinstalled". Afterwards Details offers no "Roll back" to the version already installed, and an older version kept from an earlier update is still offered |
| M-20 | P2 | | Ignore an addon | With **Show ignored** on, the row carries the **IGNORED** tag and no "ignored" reason text (the tag says it; other reasons, e.g. "files missing", still show) |
| M-22 | P1 | S | Scroll far down My Addons, then press Up repeatedly back to the top (and the same in Options, Get Addons, Manage backups) | **Every single press** that would bring the focused row near an edge scrolls the list a little, like Neovim's scrolloff: the row never slides under the title or the floating tab bar, and there is never a run of presses with no scrolling followed by a jump. In the QAM the row stays around the middle |
| M-23 | P1 | S | Far down the list: open the **Installation** dropdown and back out; open Details (A) and close it; open the context menu (Menu) and back out | Each time focus returns to **the same row** and the list stays where it was |
| M-24 | P1 | S | Options (Menu) on DBM, Plater or WeakAuras (installed from CurseForge; the item only shows when a pre-release is newer than stable, or the addon is already on Beta/Alpha) → **Release channel: Stable** → Beta | A second menu with Stable (marked), Beta, Alpha. Picking Alpha (DBM/Plater/WeakAuras have alphas) shows the row's spinner, then the toast "<name>: Alpha – Installed <alpha version>"; the row has an **ALPHA** tag and its version is the alpha. Picking the marked channel does nothing |
| M-25 | P1 | | On an alpha-installed addon switch back to **Stable** | The **stable** release is installed at once (downgrade on purpose); the tag is gone; no update is offered afterwards |
| M-26 | P2 | | Details (A) on such an addon | Footer has ≡ Release channel; it opens the same menu and closes Details after a pick. Not shown for GitHub/WoWInterface/TukUI addons |
| M-27 | P1 | S | Start a long action from a row's **Options** menu (Release channel → another channel, or Update / Reinstall); with ignored addons, turn **Show ignored** on first | The list **stays on screen** the whole time (never empty), the row shows its spinner, Show ignored stays on; the row updates when the install ends |
| M-28 | P2 | | While such an install runs, open Get Addons and search, or open Details | Results and the description load without waiting for the install |
| M-29 | P1 | S | My Addons toolbar: Refresh, **filter glyph**, Update all. Press the glyph, type "dbm" on the keyboard, press Filter | Only matching rows; the heading reads "INSTALLED (1 of N)"; the glyph is blue; footer on the glyph shows X **Show all**. No new rows above the list. Press X: everything is back |
| M-30 | P2 | | Filter for something that matches nothing; open the filter and press **Show all**; open it and press B | "No addons match …" with what to press; Show all clears it; B keeps the filter as it was |
| M-31 | P1 | S | With two or more installations, focus **Update all** | Footer shows ≡ **Update all installations**; it runs with "Checking for updates…", then the bar of M-12b (the progress bar stays **inside the panel**, S32; the same for the WTF backup progress in Options) and a toast with the total. With one installation the ≡ action is absent. With nothing to update here, the button stays reachable when other installations exist |
| M-32 | P2 | | An installation on an SD card that is removed: Update all installations | WoWDeck skips that installation. None of its addons fail or change, and nothing is written under the card's mount path. The other installations still update. With the card back, Update all installations updates its addons too. Verified DEVICE 2026-12-01 on kaptan with a USB stick for the card, [hardware/2026-12-01-369-removable-drives](hardware/2026-12-01-369-removable-drives/README.md) |
| M-33 | P1 | S | An addon installed as another's dependency (Syndicator via Baganator) | **LIBRARY** tag and "needed by Baganator" on its row. **Show libraries** (bottom, saved) hides and shows such rows, except a library no addon needs, which stays shown. Remove on Baganator: the confirmation names Syndicator and offers **Remove Baganator only** and **Remove both** |
| M-34 | P2 | | An addon whose TOC needs a folder that is missing | The row says "missing <name>" and sorts with the other problems |
| M-34b | P1 | | Baganator with Syndicator installed as its library. On Baganator: Ignore, Pause auto-update, Reinstall, and Update when one is offered. On Syndicator: Ignore. Do not leave My Addons between actions | After each action the row keeps its "needed by" text and any "missing <name>" text, without a list reload. Details from My Addons still lists the TOC's dependencies. Syndicator still says "needed by Baganator" |
| M-35 | P1 | S | Update an addon (or let auto-update do it), then its Options menu | "Roll back to <old version>" right after "Release channel"; it puts the old files back (toast) and offers "Undo rollback (<new version>)"; using it toasts "Returned <name> to <new version>" |
| M-35b | P2 | | Update an addon, then delete its kept copy under AddOns/.wowdeck/rollback/ over SSH; reopen My Addons and its Options menu | No "Roll back" item; the row is otherwise as it was |
| M-36 | P1 | | Options → Updates → **Previous versions >**, A | One row; its description reads "On · 17 MB for 1 addon". The modal holds **Keep previous versions**, **Space used** ("17 MB for 1 addon") and **Clear**. Clear empties it ("None kept") and the rollback item disappears. **Keep previous versions** off: updates keep nothing |
| M-36b | P1 | | In that modal, turn **Keep previous versions** off, then press B; open it again, press **Clear**, press B | Each B puts focus back on **Previous versions**. Repeat by tapping the row without focusing it first. Its description reads "Off · 17 MB for 1 addon" after the first close and "Off" after the clear |
| M-36d | P2 | | Make the engine unavailable, then open **Previous versions**. Restore the engine and press **Try again** | The modal shows a load error with Clear disabled. Try again shows the space used and enables Clear when versions are kept |
| M-36c | P2 | | Open **Previous versions** with nothing kept | **Space used** says "None kept"; **Clear** is greyed out and D-pad skips it |
| M-37 | P1 | S | Options → Updates → **Update automatically** on; WoW's Steam page → Check for updates (or restart / wake the Deck) | Waiting updates install by themselves; toast "N addons updated automatically"; the toggle's description shows the last run. Off by default |
| M-38 | P1 | | Roll an addon back, then check again with auto-update on | The addon is **paused** (PAUSED tag; toast "Automatic updates paused for it"): no automatic update, also not for a newer release; still offered as an update by hand. Rolling forward to the latest, or updating by hand, resumes it |
| M-38b | P1 | S | Auto-update on: an addon's Options menu → **Pause automatic updates**, then **Resume** | PAUSED tag on, then off; the items appear only while automatic updates are on |
| M-38c | P2 | | Auto-update on, two addons with updates: **Update all**, and while the first installs, pause the second from its Options menu (then again with Ignore) | The second stays PAUSED (or IGNORED) and is not updated; the first updates as usual |
| M-39 | P1 | | With WoW running, trigger a check with auto-update on | Nothing is updated; toast "Automatic update waited: WoW was running" |
| M-40 | P1 | S | An addon you put in AddOns yourself (not installed by WoWDeck) | Row is greyed out with an **UNMANAGED** tag and "Installed manually"; it sorts with the ignored rows at the end. **Show unmanaged addons** (bottom, saved) hides and shows such rows |
| M-41 | P1 | S | A CurseForge addon whose author left the file name as its version (Controller Forever, AtlasLoot Classic) with an update waiting | Next version reads like a version ("12488") or, when the file name has none, "16 Oct release"; never "ControllerForever.zip" |
| M-42 | P1 | S | On an unmanaged addon known to CurseForge (Speedy AutoLoot, Details) the footer shows **X Find online source**: press X (or Options → **Find online source…**); then a sub-folder (OmniCC_Config) and a private one | A dialog lists sources whose release installs that folder as Get Addons rows (summary, downloads, date), the best one focused (B closes it); a sub-folder finds its main addon; none: "No online source found." A opens the source's Details (B returns to the same row); X, in the row or in Details ("Use this source"), closes both and installs: toast "<name> now updates from <source>", the row turns into a normal managed one on the latest version, and its menu offers "Roll back to <the hand-copied version>", which puts the hand-copied files back |
| M-43 | P1 | | An addon with an update waiting; turn its source off in Options (e.g. WoWInterface), back to My Addons, **Update all** | The row says Source off with no new version; Update all (N), the Library band and the update toast leave it out; Update all finishes with no failure for it |
| M-21 | P1 | S | Order of My Addons | Updates first, then "files missing" / "not on …", then A–Z, ignored last. After X updates the top row, it moves to its A–Z place: **note where focus lands** (wanted: on the next row with an update, not the top of the page) |
| M-44 | P1 | S | On an addon with an update: X (Update); then Options → Ignore and back; then Remove. Repeat Update from a Get Addons result | After each action the row changes once, with no flicker or second spinner: Update → the new version and an UPDATED tag (Get Addons: "Installed, Updated"); Ignore → the row hides (with Show ignored: the IGNORED tag); Remove → the row is gone (Get Addons: Install again) (verified DEVICE 2026-10-27: the row goes from its spinner straight to the new state; the refresh button stays still) |
| M-45 | P1 | | Two installations with updates waiting, one on an SD card; take the card out, then ≡ **Update all installations** | The toast counts only the other installation's updated addons and names no card addon as not updated. The other installation's addons are updated and stay updated. With the card back, My Addons shows the card's addons at their real versions, their updates still waiting. Verified DEVICE 2026-12-01 on kaptan with a USB stick for the card, [hardware/2026-12-01-369-removable-drives](hardware/2026-12-01-369-removable-drives/README.md) |
| M-46 | P1 | S | Two installations, each with an addon the other lacks (one unmanaged). Select the second in the **Installation** picker, then: Check for updates; X Update all; on the unmanaged addon Folders, X Find online source and Remove; in Get Addons search, open Latest and Popular with a category, install a result and install from a file | Every list, check, folder view, source search, removal, result and install belongs to the selected installation, never the other one; switching back shows the first installation's addons unchanged |
| M-47 | P1 | S | With automatic updates on and an update waiting, close the QAM and wait for the automatic update to run (or update an addon from Steam's game page band). Then open My Addons | The list already shows the new version when the panel opens, with no stale row first. TradeSkillMaster in Get Addons shows the same change after a reopen |
| M-48 | P2 | S | On an addon with an update, open Details (A); from a second row's menu start Update (or Roll back), and reopen Details on the first | Details' footer follows the session while it is open: X reads **Update** and runs it (toast, then Details closes); while that addon's row works, X reads **Update…** and ≡ Release channel is off until it settles. On a recovery-required installation Details offers neither |

One list refresh per addon action (#33) passed M-44, M-4 (row), M-8, M-11,
M-27, M-33 and M-38b on device on 2026-10-27, driven with the pad and
watched through an in-memory hook on every engine call and every state of
the row. Each action read the list at most once. Update first failed M-44:
its spinner ended before that read landed, so the row showed the old version
again for up to 150 ms beside a spinning refresh button. The row now stays
busy until the read lands, which does not spin the refresh button; checked
again on device the same day in My Addons and Get Addons.

### 4.3 Get Addons (widened QAM tab)

Revised 2026-10-19 (UI-02 rev 2): Get Addons maps Steam's Friends & Chat
pattern — a collapsed destination list (Search, Latest, Popular, From URL)
beside a pane that holds the selected destination's browse UI. Focusing a
destination slides the QAM open without a press; the list is replaced as the
main navigation. The launcher rows, the full-screen page and rev 1's detail
pane are gone; the page-era cases G-10…G-27 and the detail-pane cases are
retired. Facts to know while testing: Steam's own browses widen by two root
classes on the QAM's `BasicUI` div; the plugin re-applies and enforces them
while a destination is focused; if the mechanism is missing everything
degrades to collapsed. Addon details use the details modal.

The destinations building their own requests and the one sources store (#34)
passed GA-6, GA-9 (Category and Details round trips), GA-19, GA-20 and GA-25
on device on 2026-10-27, with a virtual pad and the engine requests logged in
memory. Latest: Source to WowUp Hub sent one request from index 0, Load more
continued it from index 10, focus on the first new row. Popular: a category
sent its `categoryId`, a Source change dropped it (Category back to All),
All categories sent none; CurseForge's categories were asked once and not
again after a Details round trip. Turning WowUp Hub off in Options moved
Latest to CurseForge without an error. Switching the installation put Latest
and Popular on CurseForge at once, with the new installation's results.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| GA-1 | P1 | S | Enter Get Addons fresh, by touch, and bumper-cycled back from My Addons/Options | One title bar: Decky's, left-aligned against its back button. **Install into**, then a vertical destination list (Search, Latest, Popular, From URL, each with an icon); focus lands on the plugin-tab nav bar, QAM at the standard width; no pane |
| GA-2 | P1 | S | Down/Up through the destinations, both directions, quickly | Focusing a destination selects it and slides the QAM open (≈0.3 s) with that destination's browse UI in the pane — no press; the destination list stays visible beside it; focus clamps at the first and last destination |
| GA-3 | P1 | S | In the pane: Search text keys, Latest/Popular lists, Popular's Category, From URL | The pane (~550 px) holds the destination's own controls and results; Category belongs to the Popular pane; result rows keep full size; the destination list keeps ~240 px |
| GA-4 | P1 | S | Pane: long result list, changelog-length descriptions in Details | The pane scrolls like the rest of the QAM; the floating tab bar still keeps rows clear of the title |
| GA-5 | P1 | S | Right or A from a destination; then Left/B | Right/A moves focus into the pane; B (or Left out of the pane) slides the QAM closed and leaves focus on the plugin-tab nav bar, not on a destination row |
| GA-6 | P1 | S | Load more at the end of Latest/Popular | The row stays "Loading…" then ten more rows; focus on the first new row; until the end or 200 results |
| GA-7 | P1 | S | X on a result row; install from Details; addon with a required dependency | X installs into the selected installation: row spinner, toast, installed state; Details' Install does the same; dependencies install with their addon |
| GA-8 | P1 | S | L1/R1 while a destination is focused (QAM wide) | The QAM slides closed and the plugin tab switches (clamped — L1 on My Addons does nothing); bumping back to Get Addons lands collapsed on the nav bar, never slid out |
| GA-9 | P1 | S | Wide: open and back out of **Install into**, **Category** (Popular), a release-channel menu, and the Details modal | Widened mode survives the G4 round-trips without flapping; focus returns to the same row; picking a category reloads the Popular pane |
| GA-10 | P1 | S | A on a result row in any destination, collapsed and wide | The existing Details modal opens (not a pane); close returns to the row; X installs |
| GA-11 | P2 | | Touch: tap a destination (opens the pane), tap a row, tap Details' Install | Same behavior as the controller cases; rows do not double-activate |
| GA-12 | P0 | S | Fallback drill (Steam-update simulation, see below): focus every destination, search, install one addon; read the console over SSH or CDP | Everything stays collapsed at the standard width; browse, search and install all still work; no console errors (at most one `warn`); other Valve sections never widen |
| GA-13 | P1 | S | Recovery: make the widening mechanism available again (undo the simulation), close and reopen the QAM | Without a plugin reload, focusing a destination widens again on the next Get Addons mount |
| GA-14 | P1 | S | Close the QAM mid-browse (destination focused, widened) and reopen; again via Decky's title back button; also leave from My Addons afterwards | Every reopen shows Get Addons collapsed on the nav bar at standard width — no stray widened state; loaded lists/search text may persist ("the store remembers") |
| GA-15 | P0 | S | Decky → reload plugin while widened and mid-browse, then CDP into `QuickAccess_uid2` and look for `.QAMFriendExpanded` on the `BasicUI` div | The reloaded world starts collapsed: no widened classes left on Steam's DOM (uninstalled widening would widen every QAM section forever); Get Addons opens collapsed on the nav bar |
| GA-16 | P1 | S | Widened, then fast repeated modals (dropdown open/close ×5, Menu, confirm dialogs) | No flap: widened through a modal, collapsed only on its triggers; a Steam class-drop re-applies within ~100 ms of the mount |
| GA-17 | P1 | | Switch destinations while the pane is open, install everything already installed, overflow a long results list | The pane never shows another destination's content; installed rows read ✓ Installed right after X |
| GA-27 | P0 | S | On DroidDeck (arm64 Steam, the Friends flag only counts on the Friends tab) and on the Deck: focus Latest, open the Source menu and close it, Search with the on-screen keyboard, R1 out, close and reopen the QAM, then Decky → reload plugin while wide | The QAM slides wide on focus and stays wide through the menu and the keyboard; R1 and the QAM close slide it back; the reload collapses it and the next focus widens again. Friends & Chat's own expand still works afterwards (DEVICE 2026-10-31 on DroidDeck 0.6.9, all but the Friends check, and on the Deck, SteamOS 3.9.5, all of it: Friends' own expand still slides the QAM out and back, and Get Addons widens again afterwards. The phone's reload is the in-memory swap, because a Decky reload there hangs Decky until the session restarts) |

Browse bar and zero-capability screens (ADR 0002, `.scratch/get-addons-filter-bar`,
device-passed 2026-10-23 on the Deck screen, pane 506 CSS px):

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| GA-18 | P1 | S | Right/A from Latest and from Popular, with results loaded; then Up | Focus lands on the first result row, never on the bar; Up reaches the bar (Source, and Category on Popular). Search and From URL start on their text field |
| GA-19 | P1 | S | Popular with two discover sources on (WowUp Hub + CurseForge) | One bar row: **Source** and **Category** inline side by side, values truncated with an ellipsis, nothing wraps; with one source on, Source is hidden and Category closes up to the left. No "(off)"/"(not set up)" entry in either menu |
| GA-20 | P1 | S | Popular open on row 3; R1 to Options, toggle a discover source off; L1 back to Popular | Get Addons lands collapsed (GA-1); opening Popular again shows the same list and source with focus back on row 3; the bar stays one row (a segment may hide); results never reload or jump (verified DEVICE 2026-10-27: WowUp Hub off, Popular on CurseForge kept its page and row 3, Source hid, Category closed up to the left, no request) |
| GA-21 | P1 | S | Turn every discover source off (CurseForge and WowUp Hub); open Latest, then Popular | The zero-source screen, not results: each destination with its own icon (clock for Latest, flame for Popular) and words ("No addon source is on for Latest" / "…for Popular"), body naming the sources that can serve it, **Open addon sources** focused on entry; no turn-on offer row. Search with no name-search source shows the same shape naming those sources. Destination rows read "Needs an addon source" |
| GA-22 | P1 | S | A on **Open addon sources** | Options opens at Addon sources; the compatible rows (WowUp Hub, CurseForge) pulse together with Steam's own row highlight, full row size and no outline, three times (~1.8 s), and the first one's toggle has focus. Nothing was turned on. Moving focus clears the marks; focus is never trapped |
| GA-22b | P1 | S | Build without the bundled key, no CurseForge key saved, WowUp Hub off: Latest, then A on **Open addon sources**. Move Down to the CurseForge row, press A, save a working key | WowUp Hub and CurseForge blink; focus starts on WowUp Hub's toggle. CurseForge is a `>` row and keeps blinking when focus moves onto it. A opens the key modal. After saving, the modal closes, CurseForge is a toggle that is on, and focus is on it |
| GA-23 | P1 | S | From URL: a direct .zip link (test data), Look up, X; then a WoWInterface link with WoWInterface off | The zip installs into the selected installation as a Zip addon; the WoWInterface result shows its "turned off: installs, but won't get updates" notice on an **Open addon sources** row; A jumps to Options with WoWInterface marked and focused, nothing turned on (Get Addons never enables a source) |
| GA-24 | P1 | S | ADR 0001 pattern with the bar in place: focus destinations, Right into the pane, B | The destination list still slides the pane open on focus and stays beside it; B collapses the QAM and leaves focus on the plugin-tab nav bar; details stay a modal |
| GA-25 | P1 | S | PC-20 fix, in-pane segment menus (ADR 0002 rev 2026-10-24): wide in Latest/Popular, open the Source menu, pick another source; then Popular's Category menu, scroll it, pick a category; B out of an open menu | Both menus open as a list inside the pane below the segment, current choice checked, focus on it; **the QAM never moves and never hides while opening or closing** (no contract-then-widen, no black gap); a pick reloads the list and focus returns to the segment's button; B closes the menu back to the button without collapsing the session; Up/Down move within the menu and stop at its ends (Steam's own navigation fired the close instead — DEVICE); Left/Right under an open menu do nothing; the long Category list scrolls and the focused entry stays visible |
| GA-26 | P1 | | Forever Beta selected: Popular, source WowUp Hub; the same on Forever; then Options → Import a list exported from Forever Beta into Forever, and into Mists Classic | Popular leads with Questie on both (the hub's Forever list, not Mists'); the import previews on Forever and is refused on Mists Classic as a list for a different WoW version |

### 4.4 Details modal

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| D-1 | P1 | S | Open Details from My Addons and from the page | Same layout as before the rework (news-card style) |
| D-1b | P1 | S | Open Details on the Deck screen and, if possible, on an external 1080p screen; compare with a Steam news item | Same look as the news view: the screen behind is **blurred and dimmed, not black**; pages fill the width (80 %) and reach the bottom behind the footer; the end of a long description scrolls fully above the footer |
| D-2 | P2 | | Screenshots gallery: D-pad through the image buttons, A to enlarge | Works; B closes the enlarged image first, then the modal |
| D-3 | P2 | | Long description | Whole card scrolls |
| D-3a | P2 | | Open the Details! description from CurseForge and read Easy Setup, Reliable Results and Extra Tools | Failing HTML text colours are corrected across the card gradient; readable accents retain their colours. Bold text, links and images remain. FAQ/API PNG lettering is outside this check. Repeat on Changelog and third-party notices in Options; reopen the modal and check scrolling and page switching |
| D-3b | P1 | S | Long description: Up/Down mid-page, then hold Down to the end, release, press Down again; press Up at the top; Left on the first page, Right on the last | **No sound** while it scrolls or pages; **one** "can't move" sound per press at the top, the bottom, the first and the last page; holding into the end makes no repeated sounds (S29) |
| D-4 | P1 | | Install / Update button in Details | Same result as GA-7 / M-4 |
| D-5 | P1 | S | Details of a result with required dependencies (e.g. an addon that needs Ace3 on CurseForge), then Details from My Addons of an installed addon with `## Dependencies` | Result: "Needs N other addons, installed automatically" under the status line. Installed: "Requires Ace3, …"; a dependency whose folder is not in AddOns adds "· Missing: …" in amber. No line when there are none |
| D-5b | P1 | S | Details of "DBM - Dungeons" and of "BigWigs" from Get Addons; Details of an installed addon with dependencies from My Addons | A **Relationships** page after Changelog: DBM - Dungeons shows Required → DBM-Core with INSTALLED; BigWigs shows Embedded libraries. No Relationships page for an addon without dependencies (DBM-Core itself). From My Addons: the TOC's dependencies with Installed / Missing |
| D-5d | P1 | S | My Addons: Menu (☰) on a multi-folder addon (DBM) › **Folders…**; on an unmanaged folder too. Press A on a folder row; A on Show with no file manager running; then with Dolphin running as a non-Steam game, and in a nested desktop session, Show again | Folders… sits just above Remove, enabled even while busy. The dialog: Show row first (greyed "Show in file manager" with "Requires a file manager that is already running. Tip: …non-Steam game or in a nested desktop session." under it when none runs), the AddOns folder (~/…), then one row per folder, main first, a deleted one "Missing from AddOns". A on a folder copies its path (toast with the path). Greyed Show toasts "No file manager found" and **never starts one**; with Dolphin running the row reads "Show in Dolphin"; Show opens AddOns with the folders selected **as a tab in the Dolphin window that is already open** (no second Dolphin process), and, with Dolphin as a non-Steam game, closes the dialog and the QAM and switches to Dolphin |
| D-5c | P2 | | My Addons Details of a multi-client addon (DBM) | The status line shows one game version, the installation's ("WoW 1.60.1" on Forever Beta), not a list of interface numbers |
| D-6 | P2 | | Details of an addon with a long status line (long version string), on the Deck and at 1080p | The provider chip says "CurseForge" (not "Curse"); the line wraps **only between facts**, no line starts or ends with "·"; a fact longer than the line ends in "…" |
| D-7 | P1 | | Get Addons: X on a result that isn't installed, then at once A for its Details; B out, A again; switch to My Addons and back; let it finish | Details and the row both show it installing (spinner, X shows Install…, no Release channel); X or a Release channel pick sends no second install; when it finishes, both show Installed and Details' X offers Reinstall |
| D-8 | P1 | | Two or more installations. Get Addons: X on a result that isn't installed; while it installs, look at the Installation picker in Get Addons, My Addons and Options, and switch plugin tabs. Let it finish, switch installation, then search and press X on a result | While it installs, all three pickers are greyed out with "Wait for addon installs to finish." under them, and tabs still change. Once it finishes, all three work again. The new install lands in the newly selected installation (My Addons lists it there). While a switch loads, a result that isn't installed shows no X and no Release channel, in Results and in Details |

### 4.5 Options

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| O-1 | P1 | S | D-pad from top to bottom of Options | Every row reachable; dropdowns, toggles and drill-in rows look like Steam's settings |
| O-2 | P1 | | WoW installations: **Find WoW installations** | Finds the Steam/Lutris/Proton installs; toast with the count |
| O-2a | P1 | | With no installations, try X on a Get Addons row, a release channel, the Details install action, and Manual Install from a file. Cancel, then choose **Find WoW installations**. Repeat after finding WoW. | Each attempt opens the same warning without installing. Cancel keeps the browse position. Find closes the warning and focuses the blinking Find row in Options without starting a scan. The row legend changes from Find WoW install to Install once WoW is available. Detection shows a spinner until it finishes, including across tab changes. |
| O-2b | P0 | | A WoW root with a `_forever_` folder (the Forever client): **Find WoW installations**, then Get Addons → search "Questie" | The installation is listed as "Forever" (Installation details: "World of Warcraft: Forever · _forever_"), not Retail; a `_retail_` beside it stays Retail; Get Addons finds Forever addons |
| O-3 | P1 | | Options: **Add WoW folder**, then back out of the picker without choosing | The row sits right below Find WoW installations. The folder picker opens at once, with no form first. Backing out adds nothing and focus is back **on Add WoW folder** |
| O-3b | P1 | S | **Add WoW folder**, pick a World of Warcraft folder holding `_retail_`, `_classic_era_` and `_classic_` that are not added yet | WoWDeck adds all three at once with a toast like "Added 3 installations", and no modal opens. Active installation and its addons update right away |
| O-3c | P1 | S | **Add WoW folder**, pick one version folder (e.g. `_classic_era_`). Repeat with a parent folder that holds only one version | **Add installation** opens with the folder as read-only text, the display name ("Classic Era") and the game version preset. Change the name and press **Add**. The installation gets that name and the modal closes. B or **Cancel** adds nothing. Focus is back on Add WoW folder |
| O-3d | P1 | S | Anywhere in Options (e.g. Safety backups to keep, Active installation, Export): open the dropdown/modal and come back | Focus returns to the same row every time; note any jump |
| O-3e | P1 | | Scroll far down Options, then Up to the top | Rows stay clear of the title (as M-22) |
| O-3f | P2 | | Move through every text field in Options (Display name in Add installation, the GitHub token and CurseForge key in their modals) and Import/Export | Each is a row with its label above (QAM) or beside (dialogs) the input, and the **whole row lights up** when the field has focus, the same for all of them |
| O-3g | P1 | | **Add WoW folder**, pick a folder that holds no WoW version (e.g. an empty folder) | **Add installation** opens with the folder's own name and no game version. **Add** stays disabled until a version is chosen. The version list has no **Auto** |
| O-3h | P1 | | **Add WoW folder**, pick a folder that is already added. Then pick its parent where only some versions are added | The first shows "Already added: Retail" and no modal. The second adds only the new versions and the toast names them; the existing ones keep their names. Repeat with exactly one new version: rename it in Add installation and confirm that only it gets the new name |
| O-3i | P2 | | **Add WoW folder**, pick an empty folder, choose any game version and press **Add** | An error toast appears and the modal stays open, so you can pick again or cancel |
| O-3j | P1 | | With no installation, on My Addons press **Add WoW folder** in the Find WoW widget. Run O-3, O-3b and O-3c from there | It behaves as in Options. Backing out of the picker puts focus back on the widget's Add WoW folder. Once an installation is added the widget disappears and its addons show |
| O-4 | P0 | | **Installation details** → **Remove this installation…** → confirm. Repeat on the active installation | Removed from the list; **no files deleted** on disk. Removing the active installation shows "Installation removed" and no "Couldn't load addons" error (#342). Verified DEVICE 2026-11-27 at 2a06fff. Removing the active Forever installation showed only "Installation removed". Classic Era became active and listed its addons, and both folders stayed on disk. Installation details opens only for the active installation, so an engine call removed the non-active one |
| O-4b | P1 | | Give an installation a custom name through Add WoW folder, turn Auto updates off and Hide on, then remove it while its folder is still on disk. Restart Steam, then open Options. Then press **Find WoW installations**. Repeat with the folder on an SD card that is out during Find WoW, then put the card back and press Find WoW again | After the restart the installation is still gone. Find WoW brings it back with a toast like "Found 3 installations, including 1 you removed", and keeps Auto updates off, Hide on and its custom name after the next restart. Remove it again and restore through Add WoW folder. The Add installation dialog offers its saved name. Press Add without editing it and check the same saved choices. Repeat with a new name, which replaces the saved name. Check both a known WoW version folder and a custom layout. With the card out it stays removed and the toast doesn't mention it. With the card back, Find WoW brings it back (#321). Preference restoration (#345) verified DEVICE 2026-11-27 on engine `ea3db92` with marker fixtures under the plugin's data directory: the dialog offered the saved name for a version folder and a custom layout, Add kept it with Auto updates off and Hide on, a typed name replaced only the name, and Find WoW restored with the saved choices through plugin reloads. Re-verified DEVICE 2026-11-29: the same build still runs. The original removal check was verified DEVICE 2026-11-27 with a throwaway `_xptr_` folder, a plugin reload standing in for the Steam restart and a renamed folder for the card, [hardware/2026-11-26-338-picker-focus](hardware/2026-11-26-338-picker-focus/README.md) |
| O-5 | P1 | | **Installation details** → **Rescan addons** | Addons changed outside WoWDeck show up; toast "Addons rescanned" |
| O-5b | P1 | S | Options → **Installation details** | A dialog titled with the installation's name: Game version (1.60.1), Build (70338), Game type (Forever Beta, with "World of Warcraft: Forever Beta · _classic_beta_"), Added, Game folder (~/…), Addons ("16 installed, 15 managed"), then Rescan and Remove (red), Close. No AddOns folder row. D-pad reaches every row; B closes |
| O-5c | P1 | S | Options → **Active installation**, press **Y** | Footer shows Y **Installation details**; Y opens it. The description reads "Version 1.60.1 · Detected automatically" and wraps only between the two facts. There is no separate "Installation details" row |
| O-5e | P0 | S | From Options open **Export addon list**, **Import addon list**, **Manage backups**, **Installation details** (Y on Active installation) and each dropdown; back out with B each time | Focus returns to the **same row** every time (regression 2026-10-17) |
| O-6 | P1 | | Addon list: **Export** → Generate, Copy, Save to file | Export code shown; file written |
| O-7 | P1 | | **Import** from a string and from a file (WowUp's own `.txt` export too) | Preview lists names; "Install N new" installs them; each result line starts with the addon's name ("Alpha: installed" / "Beta: failed, …"); footer is action first, Close second |
| O-8 | P1 | | Release build (built-in CurseForge access works): Options › Addon sources, CurseForge row | A plain CurseForge toggle with no Options (≡) action in the footer. There is no CurseForge section, and no row says "see CurseForge above" |
| O-9 | P1 | S | Build without the bundled key (`make build` without `curseForgeAPIKey-dontcommit`), no key saved: Options › Addon sources, CurseForge row, then A | The row reads "CurseForge" with a `>` and "Needs an API key", and D-pad focus stops on it. A opens the "CurseForge API key" modal: status first ("No CurseForge key saved yet" and a line about built-in access), the key field (typed text hidden), **Save key** (off until something is typed), **Get a CurseForge API key**, Close. No Clear key. B closes it and focus is back on the CurseForge row |
| O-9a | P1 | S | Same build: open the CurseForge `>` row, type a working key, **Save key** | Toast "CurseForge key saved and verified", the modal closes, and the row is now a CurseForge toggle that is on, with focus on it. Get Addons lists CurseForge results. The key itself is never shown |
| O-9b | P1 | S | With your own key in use, on the CurseForge toggle press the Options button (≡) | The footer shows ≡ **API key**; it opens the same modal with "Your key works", **Replace key** and **Clear key**. **Clear key**: toast "CurseForge key cleared", the status becomes "No CurseForge key saved yet" and the modal stays open. B closes it, the row is a `>` row again and focus is on it |
| O-9c | P2 | | Same modal: type a wrong key, **Save key**; then **Get a CurseForge API key** | A wrong key gives "Couldn't check the key", nothing is saved and the modal stays open. Get a key opens the CurseForge console in Steam's browser; after closing the browser, the modal or the row has focus |
| O-9d | P2 | | A build whose bundled key CurseForge rejects (set `WOWDECK_BUNDLED_CURSEFORGE_API_KEY` to a wrong key): open the CurseForge `>` row | The modal also offers **Try built-in access again**; pressing it shows a spinner, then the updated status. It is not offered when built-in access was never there |
| O-10 | P2 | | Move to GitHub at the end of Addon sources, with and without a saved token | GitHub is a single `>` row with no token help text. The chevron is at the far right, centered against the whole row |
| O-10a | P1 | | Open GitHub, enter a rejected token, then a valid token and Save | The masked field keeps rejected input and shows the error. A valid token saves and closes the modal. Explanation and saved status appear beside the field, with no separate status focus stop |
| O-10b | P1 | | With a token saved, open GitHub and choose Remove token; reopen and Cancel | Removal clears the token. Closing returns to the GitHub row. The modal uses Steam spacing and native controls |
| O-11 | P1 | | Providers: turn one off | Its results vanish from Search; turning it back on restores them |
| O-12 | P2 | | Notifications: **Update available toast** off/on | Respected by the once-a-day toast (L-3) (verified DEVICE 2026-10-29, build 521db61: with the switch off and the daily check due, a plugin reload showed no toast and `notifications.checkUpdateToast` answered `{"toast":null}`; switched on again, the next reload toasted) |
| O-13 | P2 | | Options › About › **Diagnostics** (A) | Diagnostics is the last About row. A modal titled "Diagnostics" opens with versions, installations and recent errors; no paths, keys or tokens. Nested values read as words ("Signed in: Yes", "Followed realms: 2") and TradeSkillMaster's last push as a local date and time, not milliseconds. Options has no Diagnostics section |
| O-13a | P1 | | Open Diagnostics and move through its labeled rows with Up/Down; reach Copy diagnostics and Close, then close with B and with Close | Rows scroll within the dialog and stay clear of its header and footer. No raw JSON is displayed. Closing restores the Diagnostics row |
| O-13b | P1 | S | Copy to clipboard, three ways: Options › About › **Diagnostics** → **Copy diagnostics** (in its modal; the modal stays open); My Addons Menu (☰) › **Folders…** → A on a folder row; **Export addon list** → Generate → **Copy** (a full-screen dialog). Paste each into a text field (the **Import addon list** box, or a desktop text editor). Do it once with A and once with touch | Toasts "Diagnostics copied", "Path copied" with the path, "Export code copied". Each paste matches the copied text exactly, line breaks included, and a long export code is not cut off. Focus stays on the button or row you pressed; nothing flashes on screen. No "clipboard helper" error, and it works in Game Mode with no desktop session |
| O-14 | P2 | | Options › About › **Third-party notices** (A); scroll with D-pad Up/Down and the stick to the end and back; press B; move away and come back to Options. With no names in `SUPPORTERS.md` and no keys set in `.github/FUNDING.yml`, look at About. Then start the engine with `WOWDECK_ABOUT_URL` pointing at a local server whose `SUPPORTERS.md` lists enough names to scroll, one of them `**Bold** [link](https://example.com)`, and whose `.github/FUNDING.yml` has `ko_fi: <a real Ko-fi page>` and `custom: [http://example.com, <a real https page>, "bitcoin:<a real address>", "bitcoin:<the same address with its last character changed>"]`. Press **Check again** in Options › Updates, open **Supporters** (A), scroll and close it the same way. Open **Support WoWDeck** (A). Scan each web link's QR code with a phone camera, and the Bitcoin code with a wallet app. Move between the links with the D-pad in all four directions, press A on the Bitcoin row, then on a web link, close Steam's browser, then press B. Stop the server, press Check again and open both modals once more | About is the last section. The modal opens at once, with no spinner, and shows the notices as formatted text (headings, links). Scrolling stops at both ends with one bell per press. B and A on **Close** both close it, and focus is back on the Third-party notices row. Focus memory returns to that row when you come back to Options. With no names there is no Supporters row, and with no funding keys there is no Support WoWDeck row. After Check again Support WoWDeck is the first row and Supporters the second, above Third-party notices. The Support modal shows the developer's note, then the links two to a row, each with the platform name (Ko-fi, and the custom page's name or hostname), the link's QR code below it and a short URL without `https://` under the code, on one line. An odd last link sits alone in the left column. The `http://` link is not there. One Bitcoin row shows the full address with no `bitcoin:` in front, and the address with the changed character is not there. The phone opens the same page as the URL under each code, and the wallet app fills in the address printed under the Bitcoin code. Left/Right moves between the two links in a row, Up/Down moves between rows and stays in the same column, and Down from the last row reaches **Close**. A on the Bitcoin row does nothing, and A on a web row opens that page in Steam's browser, and B closes the modal with focus back on the Support WoWDeck row. The Supporters modal scrolls, closes and keeps focus the same way. It lists the names alphabetically as plain text: the test name reads `Bold link`, not bold and not a link. With the server stopped the same names and links stay, with no error and one `[about] … not refreshed` line per file in the log. Opening About never fetches anything. SSH: `THIRD_PARTY_NOTICES.md`, `about-snapshot/SUPPORTERS.md` and `about-snapshot/FUNDING.yml` are in the installed plugin folder, and `about/SUPPORTERS.md` and `about/FUNDING.yml` are in the plugin's data folder after the fetch |

### 4.5b Steam library (BEYOND-05)

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| L-1 | P1 | S | Options → **Steam library**, with World of Warcraft the only linked game. Press A, then B | The Steam library section, between Updates and Notifications, has one row: **Steam library** with a chevron and "On · World of Warcraft" under it. A opens the Steam library modal. B closes it and focus is back on the row. With two linked games the row says "On · 2 games", with none "On · No games", and with Show in Steam off "Off" |
| L-1a | P1 | S | In the Steam library modal, move through every row with Up and Down | From the top: **Show in Steam** ("Addon updates on game pages and tiles") with its toggle. Then the heading Linked games and one row per linked game, its name over "Found automatically" or "Added by you". Then the heading On these pages and three toggles: **Check for updates** ("When the page or tile appears, at most every 15 minutes"), **Tile badge** ("Green when updates are waiting") and **Play starts WoW** ("Pick the version with the arrow beside it"). On a game row the footer shows A: Remove. After the games come **Add a game** with a chevron ("Pick one of your non-Steam games") and **Find games** ("Look for WoW and Battle.net in your library"). With nothing linked, the list starts with one row: "No games linked" |
| L-2 | P1 | S | Library → the WoW entry's page | A **WOW ADDONS** band between the hero and the Play row: "N addon updates …" (green) or "All addons are up to date"; buttons Update all (only with updates), Check for updates, Open. Focus starts on **Play**; Up reaches the band |
| L-3 | P1 | | Check for updates; My Addons | Check: a spinner shows, focus stays on the button, then a toast "Checked for addon updates" with the result and "Checked today at …" on the second line. My Addons: the QAM opens WoWDeck Manager on My Addons |
| L-4 | P1 | | Look at WoW's game page with updates waiting, then use Update all. Repeat with one waiting update, then with offers the providers have withdrawn | The box sits under the Play bar, where Steam puts its own Deck feedback box, and is 76 CSS px tall in every state. With updates waiting it reads "WoW addons · N updates ready" with a blue Update all; with none, a grey Check for updates. Update all shows a spinner with "Checking for updates" and "All installations". From two updates on, a bar counts across installations and advances for each finished turn, including failures, with the addon on line 2. One update shows a spinner with the addon's name. Zero updates returns to the summary after checking. The result toast appears. Play keeps initial focus; focus stays on the action button through the run. DEVICE 2026-11-26, real pad: three rolled-back addons updated in one run, every state 76 px, the bar logged at 0, 33, 66 and 100, focus on the action button throughout. DEVICE 2026-11-26, DroidDeck with stable Steam and Decky 3: the same slot and 76 px, focus Play → Check for updates → My Addons → tabs and back, Check for updates kept focus; Update all untested there (no addons) |
| L-4a | P1 | | Start Update all on the game page, leave the page and reopen it mid-run. Open My Addons during the same run. Repeat with a disposable installation that becomes unavailable during the update | The reopened page and My Addons show the same run. A second Update all cannot start until the first ends; A on the faded button does nothing. A failed candidate advances the bar and the result toast reports what could not be updated. When the run ends, the progress clears and the box shows the refreshed summary |
| L-4b | P2 | | With Choose the WoW version from Play on, make the launch status read fail (engine stopped) | A second box under the addons box says "Couldn't check WoW launch status" with Retry. Retry fades while it reads; when the read works, the box goes. No line shows while the status is first read |
| L-5 | P1 | S | Another game's page; WoW's page again; restart the Deck and open WoW's page | No band on other games; exactly one band on WoW's; the link survives the restart |
| L-6 | P1 | S | Steam library modal → A on World of Warcraft (Found automatically). Then open WoW's page and look at its tile | Nothing asks to confirm. A toast says "Removed World of Warcraft", the row leaves the list, and focus moves to the next game, or to "No games linked". WoW's page has no band, its tile has no badge, and Play is Steam's own button. Removing a game marked Added by you works the same way |
| L-6a | P1 | S | After L-6, run Options → **Find WoW installations**. Then restart the Deck, open the Steam library modal and WoW's page | World of Warcraft stays out of Linked games after the scan and after the restart. Its page has no band and its tile no badge |
| L-6b | P1 | S | Steam library modal → **Add a game**. Look at the list, press B, open it again and press A on a game that isn't WoW | A second modal, Add a game, opens on top. It lists only non-Steam games that aren't linked, never a linked one. B closes it and focus is back on Add a game. A on a game closes it, a toast says "Added <name>", the game is in Linked games as "Added by you", and its page shows the band |
| L-6c | P1 | S | After L-6, open **Add a game** and press A on World of Warcraft | World of Warcraft is the first row, marked "Removed". A toast says "Added World of Warcraft", and it is back in Linked games as "Found automatically", with its band, badge and WoWDeck's Play button |
| L-6d | P1 | S | Remove World of Warcraft (found) again, then press **Find games**. Press Find games a second time | The first press shows Steam's spinner on the row, then a toast "Found World of Warcraft", and World of Warcraft is back in Linked games as "Found automatically". The second press says "No new games found" |
| L-7 | P1 | S | Home screen with the linked game in Recent; also the Library grid | A round badge in the tile's top-right corner: **green with a download arrow** when updates wait, **dark with a check** when all are current, **blue** while checking. It follows the tile when focus moves (big/small tile). Not on other games |
| L-8 | P1 | | Restart the Deck, wait on the home screen; then open the game page within 15 minutes | The badge's appearance checks in the background (the badge turns blue briefly); the game page shows the counts without a second check. With **Check for updates** off, neither checks |
| L-9 | P2 | | Steam library modal → **Tile badge** off, then on | The badge disappears and comes back. The band on WoW's page stays |
| L-9a | P1 | | Steam library modal → **Tile badge** off, **Check for updates** on. Restart the Deck and wait on the home screen with WoW in Recent. Then set Tile badge on, Check for updates off, restart again and wait the same way. Watch Steam's CEF console both times | With the badge off the tile has no badge, and it still starts one background check, an `addons.updateSummary` call with `refresh: true`. With Check for updates off the badge shows, and no call with `refresh: true` goes out |
| L-10 | P1 | S | Steam library modal → **Show in Steam** off. Look at the modal, then at WoW's page, its tile and Play. Turn it on again | While it is off, the linked games stay listed. The three On these pages rows stay where they were, greyed out. WoW's page has no band, its tile no badge, and Play is Steam's own. The Options row says "Off". Turned on again, the same games are linked, and the band, the badge and WoWDeck's Play button are back |
| L-10a | P1 | | Steam library modal → **Show in Steam** off, **Check for updates** on. Restart the Deck, wait on the home screen with WoW in Recent, then open WoW's page. Watch Steam's CEF console | Neither the tile nor the page sends an `addons.updateSummary` call with `refresh: true`, because WoWDeck looks for neither while Show in Steam is off. Automatic updates then run only after the daily check (plugin start and resume), a scan or My Addons' refresh. The Check for updates row stays greyed out |
| L-10b | P1 | | Upgrade from 1.2.x three times, one setup each. First, World of Warcraft picked by hand in the old Steam picker while WoWDeck also finds it (the owner's Deck: app 4221385996). Second, a non-Steam game WoWDeck doesn't find, picked by hand. Third, **Link detected Steam games** off. Install this build, open the Steam library modal, then restart the Deck and open it again | In the first, World of Warcraft is listed once, as "Found automatically", and removing it keeps it out after a scan (L-6a). In the second, the picked game is listed as "Added by you" and its page shows the band. In the third, Show in Steam starts off and the Options row says "Off". After the restart, each setup looks the same |
| L-11 | P1 | S | Have three shortcuts: one with a custom PNG icon, one with a custom ICO icon and one with no icon. Restart Steam, then open Options → Steam library → **Add a game** | The PNG and ICO shortcuts show their icons in front of the name. Any icon missing when the picker opens appears within a second. Each icon spans the name and the description line. The shortcut with no icon gets an empty space of the same size, so all names and descriptions start at the same place |
| L-12 | P2 | | In the **Add a game** picker, type "wow", then the first digits of a listed app id | "wow" lists the World of Warcraft entries. The digits match nothing and the picker says "Nothing matches" |
| L-13 | P1 | S | Open a linked Battle.net shortcut's game page with no other Steam machine on the network | Steam's Play button has its chevron. Play shows Battle.net's icon and "Battle.net" under "Play", styled like Steam's Stream button. Play keeps first focus and there is no second launch button in the Play row |
| L-14 | P1 | S | On that page, press Right to the chevron and A. Move with Up and Down, then press B | Steam's "Play from…" menu opens with Battle.net, then Retail, "World of Warcraft Classic" and Forever, in place of "Play on this Steam Deck". Each WoW row shows only when Battle.net has its client installed in the shortcut's prefix. Classic shows for Mists of Pandaria Classic, Classic Era or Anniversary. On the Deck, Classic Era alone brings it. No other version has a row, not even greyed out. The selected row has Steam's blue checkmark. Focus opens on the first row, as in Steam's own menu, not on the checked one. With SteamGridDB installed, no "Change Artwork..." row appears, even after the menu stays open past a few launch state polls. B closes the menu and focus returns to the chevron |
| L-15 | P1 | S | Note My Addons' installation. Pick Forever in the menu, then press Play. Then pick Classic and press Play | Picking only selects. Nothing starts, the menu closes and Play shows Forever's icon and "Forever". My Addons keeps its installation. Play starts Steam's entry once, then Forever starts through Battle.net. Classic shows "Classic" on Play. Pressing Play starts a Classic version. When none starts, as on the Deck with Classic Era alone, WoWDeck shows "Battle.net didn't start Classic" with "Press Play in Battle.net", and Battle.net stays open |
| L-16 | P1 | | Pick Battle.net in the menu, then press Play. Then open the page with a choice an earlier build saved, such as Classic Era or Forever Beta | My Addons keeps its installation. Play opens Battle.net through Steam's own launch and WoWDeck sends no launch request. A saved Classic Era choice shows as Classic. A saved Forever Beta choice shows as Battle.net |
| L-17 | P1 | S | Start the game, return to the page, open the menu and pick another client | Play shows Steam's own Resume and Stop. Picking a row only changes the choice for the next launch. The running game is untouched |
| L-18 | P1 | | Remove a client's executable icon or make it unreadable, then open the page with that client selected. Restore it, leave the page and open it again | Play shows WoWDeck's glyph in place of the client's icon, never a broken image. After the reopen, the client's icon is back without a plugin reload |
| L-19 | P1 | | With Forever selected and the entry stopped, make Steam report a launch error, then separately a Battle.net that never becomes ready. Press Play each time | One WoWDeck notice per attempt: Steam couldn't start the library entry, or Battle.net didn't become ready. WoWDeck sends no request to Battle.net. DEVICE 2026-11-19: a stand-in `Battle.net.exe` (Notepad) gives the Battle.net notice. A missing `Battle.net.exe` makes no Steam error: Proton starts and ends the entry, so the Battle.net notice shows again. The Steam refusal notice has automated tests only. Accepted 2026-11-19: a Steam-side refusal can't be produced on the Deck |
| L-20 | P1 | S | Open a linked shortcut whose executable is `WoW.exe` (a direct WoW entry), then an unlinked game | Both keep Steam's normal Play button, with no forced chevron and no WoW rows in the menu. The direct entry's page still has the WoW addons section |
| L-21 | P1 | S | Add a fake remote client to the WoW page's per-client data in memory. Open the menu, pick its "Stream from <PC>" row, then pick a WoW client row. Remove the fake client afterwards | The stream row sits after the WoW rows and works as Steam's own, and Play shows Steam's Stream label with the PC's name. Picking a WoW client row switches Steam back to this Deck and Play shows the client again. Accepted 2026-11-19 as a case that can't occur: Steam assigns each machine's non-Steam shortcut its own app ID, so another PC never offers to stream the Deck's WoW entry. Run it again if Steam ever offers that stream row |
| L-22 | P2 | | Open the "Play from…" menu of a Steam game shared with another PC (Vampire Survivors with Kaptan on), then the WoW page's menu | The WoW rows use the same row markup, checkmark and focus movement as Steam's own rows |
| L-23 | P2 | | Load a Steam build or fixture where the Play button component can't be found or has another shape | Steam's plain Play button and its own menu work. WoWDeck logs one warning and the WoW addons section still shows |
| L-24 | P1 | S | Open Battle.net from the page and leave WoW closed. Pick Forever and press Play, then quit WoW, pick Battle.net and look at Play | With Forever chosen, Play shows Forever's icon and "Play" over "Forever", and pressing it starts Forever through the open Battle.net without a second Steam start. With Battle.net chosen, Play shows Steam's own Resume and Stop |
| L-25 | P1 | S | Leave a WoW folder Battle.net doesn't list beside its installs (the Deck's leftover `_retail_`), then open the menu | No row for that folder. Retail, Classic and Forever keep their rows when Battle.net lists their clients |
| L-26 | P2 | | Add `WINEPREFIX=<another prefix>` before `%command%` in the Battle.net shortcut's launch options, then open the menu and start a client | The menu and the launch are the same as without it. Proton ignores that WINEPREFIX, and so does WoWDeck |
| L-27 | P1 | S | Pick Forever on the linked page. Leave the page open, open Options → Steam library, turn **Play starts WoW** off and go back to the page. Wait 10 s, then turn it back on | Off: Play is Steam's plain button with no forced chevron and no client under "Play", and Steam's "Play from…" menu, if Steam shows one, has only its own rows. The WoW addons section keeps Update all, Check for updates and Open, with no launch status line. WoWDeck makes no launch state calls while off, seen from Steam's CEF console. On again: WoWDeck's Play button is back with Forever, without reopening the page (verified DEVICE 2026-11-20, build cfc00d8: off, Play was Steam's plain button with no chevron, the band had no launch line and no `launch.state` went out for 22 s; on again, Play read "Play \| Forever" on the same page and polling resumed. No updates were waiting, so Update all was absent in both states; [report](hardware/2026-11-18-steam-launch-integration/README.md#turning-wowdecks-play-button-off-and-on-l-27-286)) |
| L-28 | P1 | | On NixOS with Steam in its own user and mount namespaces, open a linked Battle.net shortcut whose launcher is inside its prefix. Pick Forever and Play from rest, then Retail with Battle.net already open. Repeat a launch on SteamOS | The selected client starts in the shortcut prefix, a running Steam entry is reused, and busy clears. Replay enters Steam's namespaces only when both the user and mount namespaces differ. Missing runtime commands or a denied namespace entry report that WoWDeck could not send the request, rather than blaming Battle.net. DEVICE 2026-11-21: Kaptan passed namespace entry and both client launches; the docked Deck passed direct replay under GE and Experimental. [Deck report](hardware/2026-11-18-steam-launch-delivery/README.md#production-plugin-verification-on-deck) |
| L-29 | P1 | S | On DroidDeck, open the page of a WoW game DroidDeck added and press Play. Look at the WoW addons section. Then open Options → Steam library, move through On these pages, and turn **Show in Steam** off and on again | Play is Steam's own button and starts the version DroidDeck set up for that game. WoWDeck shows no notice. The WoW addons section has no launch lines. In the modal, **Play starts WoW** is greyed out with "Not available on DroidDeck. DroidDeck launches game directly", and A does nothing on it. Up and Down treat it like the other greyed-out rows. Check for updates and Tile badge grey out only while Show in Steam is off. DEVICE 2026-11-22: passed on the DroidDeck phone. Forever started through DroidDeck's Battle.net driver, and WoWDeck showed no notice and logged no launch lines. On this client focus stops on every greyed-out row, the Play row included. The tested build showed the row's earlier wording; the owner waived a retest for the copy change. [Phone report](hardware/2026-11-22-droiddeck-play/README.md) |
| L-30 | P1 | Partial. DEVICE, Deck, 2026-11-27. Classic/Forever SVGs, Battle.net ICO, dimensions and restart passed; Retail and published update unavailable. [Evidence](hardware/2026-11-27-launch-artwork/README.md). | On the Deck, open a linked Battle.net page with an empty WoWDeck `launch-icons` folder. Pick each available Retail, Classic and Forever row, then Battle.net. Restart WoWDeck and revisit each row. Repeat after a plugin update | Retail, Classic and Forever use their own saved Battle.net SVG artwork when available. Each row keeps its own icon at the existing size after restart and update, without rescanning complete artwork. Battle.net keeps its launcher icon. Classic's executable fallback uses Mists, else Era, else Anniversary. An unavailable icon uses the existing glyph. Play remains responsive. Record unavailable targets and distinguish an empty WoWDeck cache from OS filesystem-cache conditions when timing extraction and persistent reads. Automated restart, concurrency and source-isolation coverage uses `launch.icon` in `backend/tests/launch-engine.test.ts`. |
| L-31 | P1 | Passed cache-only wipe. DEVICE, Deck, 2026-11-27, Classic and Forever; settings and selections preserved. Corruption/write failures automated only. [Evidence](hardware/2026-11-27-launch-artwork/README.md). | Save a WoW launch target and note My Addons' selected installation. Remove only WoWDeck's `launch-icons` folder, reopen the page, then repeat with a corrupt icon asset or manifest. Do not remove settings or game files | The target's executable icon or generic glyph appears first. The target's local Battle.net SVG replaces it on the open page when valid artwork is available. The launch target and My Addons' selection stay saved. A cache write failure still permits the available icon and Play. Incomplete temporary files never replace a published icon. Automated recovery and write-failure coverage uses `launch.icon` in `backend/tests/launch-engine.test.ts`. |
| L-32 | P1 | Passed available targets. DEVICE, Deck, 2026-11-27. ICO to SVG on open page: Classic 277 ms, Forever 253 ms. Restart persistent reads only. Retail/source removal and stale-target cases automated. [Evidence](hardware/2026-11-27-launch-artwork/README.md). | With Retail chosen, remove only WoWDeck's launch-icons folder and reopen the game page. Switch to Battle.net while artwork is loading. Return to Retail, then restart WoWDeck with Battle.net's cache unavailable | Play stays responsive and keeps its dimensions. Retail starts with its own executable icon or generic glyph, then updates to its SVG on the open page. A late Retail result cannot change Battle.net's icon. Saved artwork survives restart without the source cache. A failed image render uses the generic glyph. Record discovery, executable extraction, persistent reads and visible update latency separately, and distinguish an empty WoWDeck cache from uncontrolled OS filesystem caches. |
| L-33 | P1 | Automated coverage passed through launch.icon; device fault injection not run. [Limits](hardware/2026-11-27-launch-artwork/README.md). | With preferred Retail artwork missing, open the page repeatedly while Battle.net's cache is absent or malformed. Restore a valid cache and start Battle.net or run Find WoW installations, then revisit Retail | Repeated page visits do not rescan a failed source. Launcher or installation activity permits another background attempt. Valid older candidates survive newer invalid candidates. Hash mismatches, unsafe SVGs, oversized files and files outside the prefix keep the fallback. A failed replacement preserves saved artwork and its ICO fallback. Automated coverage uses the real launch.icon engine seam and the Play-button integration tests. |

### 4.5c WoWDeck update notice (the plugin's own update check)

The plugin is not in the Decky store, so `system.updateCheck` asks GitHub
**at most once every 24 hours** on the owner's update channel
(`pluginUpdateChannel`, Stable unless picked): Stable asks `releases/latest`,
Beta lists the releases and offers the newest stable or beta build, drafts
left out. `system.setUpdateChannel` stores the channel and checks at once,
past the interval and any backoff; a stored answer serves only the channel
that produced it. Each ask goes unauthenticated, or
through the configured GitHub token when GitHub accepts it, and maps every
unreachable state (private repo beyond the token's reach, offline, rate
limited) to "couldn't check" — never an error. The answer and when it ran are
persisted (`lastPluginUpdate` in `~/homebrew/data/wowdeck/state.json`), so
plugin load, waking the Deck and opening Options → Updates are only
*triggers*: the stored stamp decides whether a request happens, and a trigger
inside the interval answers from the stamp without a call. A failed check
never advances the stamp; instead it **backs off**: consecutive failures
space the next network attempt 1h, 2h, then 4h (capped), persisted in
`pluginUpdateBackoff` so the window survives restarts, and any success
clears it and re-arms the daily cadence. Within a window a trigger answers
from the stored answer with no request, and so does the failed attempt
itself, so the row and panel never blink away. Failed checks stay completely
silent — no toast, no error, one `[plugin-update]` log line. The **toast**
is gated once per *release version*, not per day: only a toast trigger
(plugin load, wake — `notify`) can report it, never Options or staging, and
only once the release has `WoWDeck.zip`. The engine marks the version shown
(`pluginUpdateToastShownFor`, engine-written only) the moment it reports
`toastPending`, so re-checks, plugin reloads, QAM churn and Deck restarts
never re-toast a version already announced, while a genuinely newer release
earns its own single toast. A stored answer that offers a release without
its zip is re-asked after an hour, not a day. When **Update** gets HTTP 404
for the stored answer's zip, it checks again at once, past the interval and
any backoff, and stages what that check offers. CI prunes older betas
whenever a new one publishes, so Beta hits this. Any other download failure
shows the download error without a new check. What the row shows depends on
the **repo's** state, so the
real-data cases slot into the release sequence itself
(`docs/development.md`, "Releasing"): PU-1–PU-2 any time before the public
flip (PU-1b when a token that can read the repo is configured), PU-3 right
after it, PU-4–PU-7 in the release window (tag pushed, Deck
not yet updated), PU-8 after updating the Deck, PU-11–PU-15 and PU-22 (the **Update** button,
`system.updateStage`) and PU-18–PU-20 and PU-24–PU-27 (the panel, its release notes, Check
again, the update dot and the switch to stable) in the same window as PU-4; PU-23 (Update on Beta)
whenever a newer beta is out. The engine states and version
parsing are already covered by `backend/tests/plugin-update-check.test.ts`
`backend/tests/update-stager.test.ts` and `src/pluginUpdate.test.ts`
(gate G-2); these cases are the device tier.
The log line to watch, `[plugin-update] …`, is in
`~/homebrew/logs/wowdeck/<date>.log` on the Deck. To force a due check
without waiting out the day, stop the plugin and set `lastPluginUpdate` to
`null` (or its `checkedAt` to `0`) in `state.json` before reloading; to
force a backoff window elapsed, set `pluginUpdateBackoff`'s `failedAt` to
`0` there (or the field to `null`); to
re-arm a toast for a version already marked shown, clear
`pluginUpdateToastShownFor` there too.

The v0.2.0 release window (2026-10-25/26) was the first one run end to end on
device, and it went through the hardest path — private repo, repo-scoped PAT in
Options → GitHub: the row raised the notice, **Update** staged the release,
Decky's prompt installed it and the Deck came up on 0.2.0. That closes PU-11,
PU-12, PU-13 and PU-14 (owner-run); PU-8 is verified. The toast-gate build
passed PU-4, PU-5, PU-7, PU-16–PU-19 on 2026-10-26 with its engine built as
0.1.9, so the real v0.2.0 release opened a window. PU-5b (full Deck restart),
PU-5c (a second newer tag) and PU-6 (suspend/resume) still need a pass.
The review fixes (toast only on `notify`, the stored answer surviving a
failed check and a same-day rollback, the hourly re-ask without a zip)
passed engine-only runs on the Deck the same day, and PU-15 passed on device.

The engine-built offer (#32: one `offer` that the toast, panel, dot and row
all render) passed PU-1, PU-3, PU-4, PU-5, PU-7, PU-11 (up to Decky's prompt,
dismissed with B), PU-15, PU-18, PU-19 and PU-20 on device on 2026-10-27,
with engines built as 0.1.9, 0.2.1-beta.1 and 0.2.0 against the real
releases. The wording and gating did not change. A `lastPluginUpdate` saved
by the earlier build (flat fields, markdown notes) is still served inside the
interval, with plain-text notes.

DEVICE 2026-11-13: [PR-build live results](hardware/2026-11-13-pr-builds/README.md)
record publication, contributor revocation, maintainer rebuild, native follow
installation, merged-waiting behavior and native return to a containing beta.
PU-34 remains partial for notifications and dots; PU-35 and PU-40 passed.
PU-42 passed through the normal Beta .52-to-.53 offer and native install.


| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| PU-MEM | P1 | | Prepare a full WoWDeck update package; cancel once during verification, then retry | Cancellation stages nothing. Retry reaches Decky's prompt. Child-process memory coverage is in `backend/tests/backup-update-memory.test.ts`. |
| PU-1 | P1 | S | Repo private (the state until the public flip), no token or one GitHub won't accept for it: reload the plugin, open Options → Updates | Row "WoWDeck \<version\>" / "Couldn't check for a newer release"; **no toast, no error**; one log line `[plugin-update] check unavailable: … HTTP 404` (verified DEVICE 2026-10-25) |
| PU-1b | P1 | | Private repo, GitHub token configured with read access to it — a fine-grained PAT needs **this repo selected** and **Contents: Read** (the owner's pre-flip setup): reload the plugin | Row "WoWDeck \<version\>" / "Up to date"; no toast; the log shows the one successful call — the token is used opportunistically and never logged (verified DEVICE 2026-10-25, owner-run: repo-scoped classic token saved in Options, row "Up to date", no `plugin-update` line in the fresh session log) |
| PU-2 | P1 | | Wi-Fi off, reload the plugin (a fresh engine session), open Options → Updates | Same row as PU-1; the log shows the network error; the engine and every other feature start normally |
| PU-3 | P1 | S | Right after the public flip, no newer tag (latest == running version) | Row "WoWDeck \<version\>" / "Up to date"; no toast (verified DEVICE 2026-10-27, engine 0.2.0 against the real v0.2.0: row "Up to date", no panel, dot or toast) |
| PU-4 | P0 | S | Release window: tag `vX.Y.Z` pushed, Deck still on the older version, day's check due (clear `lastPluginUpdate` to force); reload the plugin | One toast "WoWDeck X.Y.Z available" / "Update in Options"; row "WoWDeck update available" / "\<old\> → \<new\>" — no URL, so it ends inside the QAM's right edge; the log shows the one successful call (verified DEVICE 2026-10-26, engine built as 0.1.9 against the real v0.2.0 release: one toast, `pluginUpdateToastShownFor` "0.2.0", row 0.1.9 → 0.2.0. The URL-free row of #122 is covered by `src/pluginUpdate.test.ts`; its device pass, including the QAM fit, is still open) |
| PU-5 | P1 | | Same day as PU-4: leave and re-enter Options, switch tabs, close and reopen the QAM, reload the plugin | Row stays correct; **no second toast for that version — ever**; no second `releases/latest` call in the log — the answer is stored for 24 h (`lastPluginUpdate`) and the toast mark for good (`pluginUpdateToastShownFor`), neither per engine session (verified DEVICE 2026-10-26: plugin reload plus QAM close/reopen — no second toast, `lastPluginUpdate.checkedAt` unchanged, no `[plugin-update]` line) |
| PU-5b | P1 | | After PU-4's toast: restart the Deck entirely (not just reload the plugin), wait for the plugin to load again | No second toast; `state.json` still carries `pluginUpdateToastShownFor: "X.Y.Z"`; the row still says the update is available |
| PU-5c | P2 | | A second, newer tag `vX.Y.Z+1` while the Deck is still on the old version, next day's check due | Exactly one more toast — "WoWDeck X.Y.Z+1 available" — and never two for the same version afterwards |
| PU-6 | P1 | | Suspend and resume: a short sleep, then one that crosses the 24 h mark | Short sleep: no WoWDeck toast, no request (still inside the interval). Crossing the mark: the wake triggers one check — a toast only for a release version not already announced, a `[plugin-update]` line only when it failed. The addon-updates toast (N-1) is a different check with its own daily stamp |
| PU-7 | P2 | | Decky → reload WoWDeck during PU-4's window | Inside the interval: no toast, no request — the stored answer is returned. When the day's check is due: one request, and a toast only if the newest version was not announced yet (verified DEVICE 2026-10-26 inside the interval, with PU-5) |
| PU-8 | P1 | S | Update the Deck to the new release (Install from URL again, README "Update"), open Options → Updates | Row "WoWDeck \<new\>" / "Up to date"; no toast — the notice the release window raised is now cleared (verified DEVICE 2026-10-26, owner-run: the row reads "Up to date" on 0.2.0) |
| PU-9 | P2 | | During PU-4: try to reach the release page from the row with the controller | The row shows only the version transition (`<old> → <new>`) — nothing focusable and nothing runs past the QAM's edge. The 2026-10-26 decision kept the URL as informational text; #122 dropped it because it was clipped, and **Y Release notes** is the route to the release content |
| PU-10 | P2 | | Public repo whose newest release is a draft/prerelease only (`releases/latest` answers 404) | Reads "Couldn't check for a newer release", like PU-1 — never a failure; informational, matches the engine contract |
| PU-16 | P1 | S | Wi-Fi off or repo unreachable, day's check due (PU-2's state): let one check fail, then reload the plugin and re-open Options several times within the hour | No request in the log for any trigger — the failure backed off; the row may keep yesterday's stored answer ("Up to date"/"update available") or say "Couldn't check" when none was stored; still no toast, no error, one `[plugin-update] check unavailable` line per real attempt only (verified DEVICE 2026-10-26, engine-only run with an unreachable releases URL: first trigger `checked: true` plus one log line, every later trigger and a fresh session `checked: false`, no request) |
| PU-17 | P1 | | PU-16's state kept failing for 1h, then 2h more (offline overnight, say); Wi-Fi back | The next trigger after each window runs exactly one real attempt (`pluginUpdateBackoff.failures` grows: window 1h, then 2h, then 4h — capped); once one attempt succeeds, the normal daily cadence is back and `pluginUpdateBackoff` reads `null` in `state.json` (verified DEVICE 2026-10-26, engine-only, windows elapsed by editing `failedAt`: failures 1→6, 3.5 h after the 6th failure still no request (4 h cap), 4 h 01 m after one request that succeeded — backoff `null`, one toast-pending answer, then stored answers) |
| PU-11 | P0 | S | Release window (PU-4's state), release has `WoWDeck.zip`: press **Update** on the update panel under Options' nav bar | The progress bar takes the button's place (PU-37), then Decky's own install prompt for WoWDeck \<new\>; log `[self-update] staged WoWDeck X.Y.Z …`; a 0600 `wowdeck-update-X.Y.Z.zip` in the temp dir (verified DEVICE 2026-10-26, owner-run: private repo + token) |
| PU-12 | P0 | | PU-11's prompt: confirm | Decky installs and reloads WoWDeck; the open panel closes (decky-loader #976); reopening shows the new version and PU-8's row (verified DEVICE 2026-10-26, owner-run: the Deck came up on 0.2.0) |
| PU-13 | P1 | | PU-11's prompt: cancel | Nothing changes; the old version keeps running; the button is usable again (verified DEVICE 2026-10-26, owner-run). Scope: the **loader's own** prompt is upstream — cancelling after decky-loader takes over can leave the plugin uninstalled; that is decky-loader's flow, not ours |
| PU-14 | P1 | | Private repo with PU-1b's token, release window: press **Update** | Same as PU-11 — the download uses the token, never logged (verified DEVICE 2026-10-26, owner-run: this is the path the 0.2.0 pass used) |
| PU-15 | P2 | | No newer release (or the check couldn't run); then a release without `WoWDeck.zip` | No update panel, Options looks as before; the Updates row has no Update button (only its ⋯) and reads up to date / couldn't check. Without the zip: no toast, no panel, no dot — the Updates row names the release's version transition; once the zip is attached the next check (an hour later at most) brings the panel, the dot and the version's one toast (verified DEVICE 2026-10-26, engine built as 0.1.9 with a stored no-zip answer: no toast, dot or panel, row 0.1.9 → 0.2.0; aged 61 min, the reload re-checked GitHub, found the zip and showed one toast, the dot and the panel; a further reload did not toast again) |
| PU-18 | P1 | S | Release window: open Options, press Down from the tabs; scroll; switch tabs (L1/R1) and back. Then press Down from **Update** | Panel "WoWDeck X.Y.Z available" + **Update** floats under the nav bar, no animation; Down lands on it first; the list scrolls under it without hiding rows; the panel row is remembered like My Addons' installation switcher. The Updates row shows current → latest with no URL, no button. The panel is exactly the one line and button, with no release notes under it. #8 moved them to PU-24's modal. Down from **Update** moves straight to the rows below (verified DEVICE 2026-10-26, engine built as 0.1.9 against the real v0.2.0 release: panel under the nav bar, focus lands on **Update**; row 0.1.9 → 0.2.0, no button. Release notes verified DEVICE 2026-10-27, engine built as 0.1.9, virtual pad and deck-ui measurements: Stable offered v0.2.0, Beta v0.2.1-beta.1, each with its own notes as plain text in a 104 px box, **Update** fully on screen above it; entering the box did not scroll it, each Down scrolled ~30 px to the true bottom, the next Down moved to the Active installation row, Up re-entered, a held Up/Down glided and stopped at the edge, Up at the top returned to **Update**; that inline box is gone since #8, so the panel without notes still needs a pass) |
| PU-19 | P1 | S | Release window: look at the nav bar on My Addons, then move focus onto the Options tab (white pill) and open it; focus the panel's **Update** button; then update (PU-11) | An orange dot (Decky's badge colour, 10 px, thin dark ring) sits on the top-right corner of the Options tab pill on every tab, readable on the white focused pill, and on the **Update** button; no other tab carries one and no green, red or blue dot appears. After the update installs and the plugin reloads, both dots are gone (verified DEVICE 2026-10-26, engine built as 0.1.9 against the real v0.2.0 release: dot on the Options tab on My Addons and on the focused white pill, and on **Update**; back on a real 0.2.0 build both dots and the panel are gone, row "Up to date" — the install step itself is PU-11's) |
| PU-20 | P1 | S | Run a beta build (e.g. `0.3.1-beta.N`) on Beta, then Options › Updates › WoWDeck → **Stable** while the latest stable is older than the build | The panel reads "Switch to stable X" with a **Switch to stable X** button, the Updates row reads "Switch to stable X" with `beta → X` and no URL, so it ends inside the QAM's right edge, the Options tab carries the orange dot; on the next plugin load one toast "Switch to stable X" / "Install it in Options", unless X already toasted (the gate is per version, so a stable X toasted before the move to Beta stays quiet). The button stages and installs the older stable through Decky's prompt; afterwards the panel, dot and row are gone. On Beta, running a beta, no older stable is offered (verified DEVICE 2026-10-27, engine built as 0.2.1-beta.1 on Stable: panel, button and row "Switch to stable 0.2.0", row `0.2.1-beta.1 → 0.2.0`, dot on Options; with 0.2.0 already toasted no toast, with the mark cleared one toast "Switch to stable 0.2.0" / "Install it in Options"; on Beta the same build was offered 0.2.1-beta.2. The install itself was not run. The URL-free row and its QAM fit are #122's device pass and still open) |
| PU-21 | P1 | S | Options › Updates: the WoWDeck row's **⋯** (D-pad onto it, A); in the modal move between the rows, press B; open it again, pick **Beta**; open it again, pick **Stable** | The ⋯ sits right-aligned on the WoWDeck row and is a focus stop of its own. The modal "WoWDeck Update Channel" lists **Stable** "Recommended for most users." and **Beta** "Built from every merged change. Newer features, may have bugs.", a checkmark on the active one; both rows take focus. B closes without changing anything. A on a row closes the modal at once, no confirm: the checkmark moves on the next open, and the panel, the Options tab's dot and the WoWDeck row show the switch's fresh check (Beta: the newest beta or stable build; back on Stable: the latest stable, or PU-20's switch). A on the checked row just closes (verified DEVICE 2026-10-27, deck-ui scripts and a virtual pad: ⋯ right-aligned at the Clear button's edge, also beside a three-line description; B on Beta kept Stable; Stable → Beta brought the 0.2.1-beta.1 panel, dot and row, Beta → Stable removed them) |
| PU-22 | P1 | | On Beta, with the panel offering beta.N from a check earlier the same day, a newer beta publishes and CI prunes beta.N. Press **Update** | No "Couldn't download the update" toast. The log shows one `[self-update] download failed: … HTTP 404` line, then `[self-update] staged WoWDeck <newer beta> …`, and Decky's prompt names the newer beta. Afterwards the panel and the Updates row offer the newer beta, and `lastPluginUpdate` in `state.json` names it. To set this up without waiting for CI, stop the plugin and point `lastPluginUpdate.downloadUrl` at a pruned beta's asset URL, for example `…/releases/assets/682923259` (verified DEVICE 2026-10-28, this fix's build on 0.2.0, Beta, stored answer pointed at pruned beta.1's asset: the panel offered 0.2.1-beta.1; **Update** logged one 404 for asset 682923259, then staged 0.2.1-beta.4 (sha256 05116756…); the panel then read "WoWDeck 0.2.1-beta.4 available", and `lastPluginUpdate` named asset 684438832. Toasts were not watched during the press. Decky's install prompt did not appear: the frontend's artifact check accepts only digits and dots in the version, so it refuses every beta before calling Decky's installer, a separate bug) |
| PU-23 | P0 | S | A Deck on Beta, running a build that accepts staged betas (#10), with a newer beta offered (`X.Y.Z-beta.N`): press **Update** on the panel | Button reads "Preparing…", then Decky's own install prompt for WoWDeck X.Y.Z-beta.N, never "The update could not be verified"; log `[self-update] staged WoWDeck X.Y.Z-beta.N …`; a 0600 `wowdeck-update-X.Y.Z-beta.N.zip` in the temp dir. Run it from a build that already has the fix. A Deck on 0.2.0 still has the old check and refuses every beta, so install its first fixed build by hand (README "Updating") (verified DEVICE 2026-10-29, build 521db61, which reports itself as 0.2.0, on Beta, from the panel's **Update**: "Preparing…", then Decky's "Update WoWDeck" prompt for 0.2.1-beta.7; log `[self-update] staged WoWDeck 0.2.1-beta.7 for Decky's installer (sha256 2d272165…)`; `/tmp/wowdeck-update-0.2.1-beta.7.zip` mode 600. The prompt was cancelled. Verified DEVICE 2026-10-28, this branch's build as 0.1.9 on Beta, from the release notes modal's **Update**: "Preparing…", then Decky's "Update WoWDeck" prompt for 0.2.1-beta.4; log `[self-update] staged WoWDeck 0.2.1-beta.4 for Decky's installer (sha256 05116756…)`; `/tmp/wowdeck-update-0.2.1-beta.4.zip` mode 600. The prompt was cancelled, so the install did not run) |
| PU-24 | P1 | S | On Stable and again on Beta (PU-21), with an offered release whose notes are longer than the modal's box: focus **Update** on the panel; press Y; press Down, hold Down, press Up; press B. Open it again and press A on the modal's **Update**. Also an offered release with an empty body | With **Update** focused the footer shows **Y Release notes**; Y opens the modal "WoWDeck X.Y.Z release notes" with the build's notes as plain text (no `#`, `**`, link syntax or HTML; bullets read •; a bullet or paragraph wrapped in `CHANGELOG.md` reads as one line, wrapped by the box) and its own **Update** button, focused. Down/Up scroll the notes, a held press glides and stops at the end, with one bell at the edge. B closes and focus lands back on the panel's **Update**. A on the modal's **Update** closes the modal and the panel reads "Preparing…", then Decky's prompt, as in PU-11. While staging the modal's button is disabled. Without a body there is no Y hint and Y does nothing. The no-notes logic is also covered by `src/pluginUpdate.test.ts` (verified DEVICE 2026-10-28, this branch's build as 0.1.9, virtual pad and deck-ui measurements. On Beta the offer was 0.2.1-beta.4, with its notes tripled in the stored answer so they overflow the box. The footer showed **Y Release notes**; Y opened "WoWDeck 0.2.1-beta.4 release notes", plain text, • bullets, wrapped bullets on one line, `##` headings without the marks, **Update** focused; box capped at 422 px; each Down scrolled ~126 px, a held Down glided to the end (713 px) and stopped, Down there stayed put, Up and a held Up scrolled back to the top, focus stayed on **Update** throughout; B closed with focus back on the panel's **Update**; A on the modal's **Update** closed it, the panel read "Preparing…", then Decky's prompt (PU-23). On Stable the offer was 0.2.0, and Y opened "WoWDeck 0.2.0 release notes" with its one-line body, B returned to **Update**. With the stored notes emptied: no Y hint, Y did nothing. The edge bell was not listened for, and the modal's disabled button during staging was not seen, since A closes the modal) |
| PU-25 | P1 | S | With the panel showing an offer from a check earlier today, publish a newer build on the Deck's channel. Focus **Update** on the panel, press X; press X twice quickly | The footer shows **X Check again**. The button reads "Checking…", disabled, then the panel, the update dot and the Updates row name the newer build, with the toast "WoWDeck <version> is available". Pressed twice, one check runs and one toast shows. With nothing newer the toast reads "WoWDeck is up to date"; with Wi-Fi off, "Couldn't check for updates" and the panel keeps its offer. Works with WoW running. `src/selfUpdateStore.test.ts` covers the joining and the toasts; `backend/tests/plugin-update-check.test.ts` covers skipping the daily cap and the backoff (verified DEVICE 2026-10-28, this branch's build with the engine built as 0.2.1-beta.3 on Beta, virtual pad and CDP polling. The stored answer named 0.2.1-beta.4, checked minutes earlier. With **Update** focused the footer showed **X Check again** and **Y Release notes**. X turned the button into "Checking…", disabled, for about 0.5 s. Then the panel read "WoWDeck 0.2.1-beta.6 available", the Updates row read `0.2.1-beta.3 → 0.2.1-beta.6`, `lastPluginUpdate` named beta.6 and the toast read "WoWDeck 0.2.1-beta.6 is available". The update dot was not measured. Two presses 180 ms apart sent one `system.updateCheck {force: true}` and showed one toast. "WoWDeck is up to date" is in PU-26. Turning Wi-Fi off is a system setting, so a test wrapper started the engine with `WOWDECK_RELEASES_URL` pointing at a closed local port. The button read "Checking…" for about 6 s, the toast read "Couldn't check for updates" and the panel kept the beta.6 offer. The log showed `[plugin-update] check unavailable: request to https://127.0.0.1:9/repos/sigboe/wowdeck/releases?… failed: TypeError: Unable to connect. …`. A check that succeeds logs nothing. The next forced check, inside the backoff that failure started, ran and cleared `pluginUpdateBackoff`. Not run with WoW open) |
| PU-26 | P1 | S | Options › Updates, up to date: focus the WoWDeck row's **⋯**, press X; then press A | The footer shows **X Check again**, no Y. The row's description reads "Checking…" until the toast "WoWDeck is up to date". When a newer build exists, the toast reads "WoWDeck <version> is available" and the panel appears. A still opens the update channel modal (verified DEVICE 2026-10-28, engine built as 0.2.1-beta.6 on Beta, stored answer 0.2.1-beta.6. The row read `WoWDeck 0.2.1-beta.6` / `Up to date`. On **⋯** the footer showed **X Check again**, A Select and B Back, no Y. Two X presses 180 ms apart sent one forced check; the description read "Checking…" for about 0.4 s, then one toast "WoWDeck is up to date". A opened the update channel modal with **Stable** focused, and B closed it with focus back on **⋯**. The newer-build case ran with the engine built as 0.2.1-beta.3 and a stored answer naming 0.2.1-beta.3: no panel, row "Up to date", Y on **⋯** did nothing. X then brought the panel "WoWDeck 0.2.1-beta.6 available" and the toast "WoWDeck 0.2.1-beta.6 is available". During a check started from the panel the row also read "Checking…") |
| PU-27 | P1 | S | Options › Updates with an offered build that has release notes: focus the WoWDeck row's **⋯**, press Y; press B; press Y again and A on the modal's **Update** | The footer shows **Y Release notes**. Y opens the same "WoWDeck X.Y.Z release notes" modal as PU-24, **Update** focused; B closes it with focus back on **⋯**; A starts the update as in PU-11 (verified DEVICE 2026-10-28, engine built as 0.2.1-beta.3 on Beta, offer 0.2.1-beta.6. On **⋯** the footer showed **X Check again** and **Y Release notes**. Y opened "WoWDeck 0.2.1-beta.6 release notes", plain text with • bullets, **Update** focused, footer A Update and B Back. B closed it with focus back on **⋯**. Y again, then A on the modal's **Update**: the panel's button read "Preparing…", disabled, the log showed `[self-update] staged WoWDeck 0.2.1-beta.6 for Decky's installer (sha256 dbe4f436…)`, and Decky's prompt "Update WoWDeck" asked to update to 0.2.1-beta.6. B cancelled the prompt, so the install did not run, and the QAM went back to Decky's plugin list) |
| PU-28 | P1 | | On Stable, install a beta zip by hand and restart. Pick Stable in Options and restart again. On Beta, install a stable zip by hand, then repeat with a newer stable through the in-app updater. Also try a first install without settings and a first start without a stored last-run version | The beta install selects Beta before the first check. The choice made in Options survives a restart of the same build. A stable zip installed by hand selects Stable; an in-app stable update keeps Beta. Without a stored last-run version, the installed build selects its channel. Options › Updates shows the channel, with no notice about the switch. Automated coverage is in `backend/tests/plugin-update-check.test.ts` and `backend/tests/update-stager.test.ts` (partly verified DEVICE 2026-11-03, build 1.0.1 with engine RPCs and restarts. Beta picked, then a restart of the same build: still **Beta**. From Stable, a build labelled 1.0.2-beta.99 installed by hand: **Beta**. From that Beta, stable 1.0.1 installed by hand: **Stable**. No errors in the plugin log. Not run on the device: the in-app stable update, which needs Decky's installer prompt; the first start without a stored version; and the Options › Updates screen) |
| PU-28b | P1 | | On Stable, open the channel modal (Options › Updates › WoWDeck's **⋯**). Pick **Beta** and open it again; turn on **Move to Stable after release**, press B and restart the plugin, then open it again. With it on, install a newer stable through the in-app updater from Beta. Repeat with the toggle off | On Stable the modal has no toggle. On Beta it sits below **PR builds…**, off on a first install. Flipping it keeps the modal open, and it is still on after the restart, with `pluginMoveToStableAfterRelease` true in the settings file. With it on, successful staging selects **Stable** before Decky's install prompt, and later checks offer only stable releases. Cancelling or failed staging keeps **Beta**. With it off, the stable update keeps **Beta**, as in PU-28. Engine coverage in `backend/tests/plugin-update-check.test.ts`, `backend/tests/update-stager.test.ts` and `backend/tests/state-store.test.ts`; the toggle in `src/prBuildsModal.test.tsx` |
| PU-29 | P0 | | Upgrade from the last stable release. Remove WoWDeck, install the last stable `WoWDeck.zip` from GitHub Releases, then find WoW and install, update and roll back a few addons so its saved addon information is real. Pick **Beta** in Options › Updates and press **Update** on the panel for the release candidate beta. After the reload, open My Addons, Get Addons and Options, then update, roll back and remove one addon | Decky's prompt installs the candidate and WoWDeck reloads on it. Every addon, installation and setting from the old version is still there. No tab shows the recovery notice or the can't-read-saved-information notice. The addon actions work, and the log has no errors |
| PU-30 | P2 | | Turn on Steam's screen reader. In Options › Updates, move onto the WoWDeck row's **⋯** | The reader says "Update channel" |
| PU-31 | P1 | | On a test build (X.Y.Z-test.N, built with `make version-set`): open Options › Updates; press X on the WoWDeck row's **⋯** and on the panel's Update button; open the channel modal (A), pick either channel, then Update on the panel | No **X Check again** anywhere. The channel modal shows no checkmark on either row; A on either row (even the stored one) closes it and the check runs, offering that channel's newest build however it compares: panel "Switch to beta \<version\>" or "Switch to stable \<version\>", same on the Updates row, one toast per version. **Update** stages and hands to Decky's installer as any update; after it installs, the build is on the picked channel and Check again returns. Engine coverage in `backend/tests/plugin-update-check.test.ts` (the leaveTest offer, its wording, the once-per-version toast, test tags never offered); the GUI helpers in `src/pluginUpdate.test.ts` (verified DEVICE 2026-11-09 on kaptan, build 1.1.2-test.200 installed through Decky's installer, virtual pad and CDP. The engine set Beta on first start and offered leaveTest: panel and row "Switch to beta 1.1.2-beta.40" / "1.1.2-test.200 → 1.1.2-beta.40". On the test build neither the panel's Update button nor **⋯** had an X action (React props null) and X on Update changed nothing. The channel modal showed no checkmark with Beta stored and again with Stable stored; picking Stable re-offered "Switch to stable 1.1.1", picking Beta restored the beta.40 offer. The toast gate held: `pluginUpdateToastShownFor` = 1.1.2-beta.40, later picks toasted nothing more. **Update** read "Preparing…", the engine staged beta.40 (`[self-update] staged WoWDeck 1.1.2-beta.40 …`), Decky's prompt appeared and its confirm installed it; after the reload the engine ran 1.1.2-beta.40 on Beta, the row read "Up to date" and **X Check again** was back) |
| PU-32 | P1 | S | With one or more labeled PRs published: open Options › Updates, press A on the WoWDeck row's **⋯**, then A on **PR builds…**; move through the rows and press B. Then remove every `pr-build` label and open the list again. Then turn Wi-Fi off, open the list, turn Wi-Fi on and press **Retry** | **PR builds…** sits below Stable and Beta. A closes the channel modal and opens "PR Builds", which reads "Loading PR builds…" until the engine answers. Each row shows "#N title" and "author · version · built <date, time>", newest PR first. The title shows as plain text, markup and all. The D-pad walks the rows and B closes the modal. With nothing labeled the modal reads "No PR builds right now." and shows no error. Offline it reads "Couldn't load PR builds. Check the connection and try again." with **Retry**, and Retry with Wi-Fi back shows the list. The engine asks Pages only when the modal opens and when Retry is pressed. Engine coverage in `backend/tests/pr-build-list.test.ts`; the modal and the picker row in `src/prBuildsModal.test.tsx` |
| PU-33 | P0 | | Note `pluginUpdateChannel` in the settings file. In PU-32's list, press A on a PR build's row, then **Cancel**. Press A again, then **Install**, and confirm Decky's prompt. Then start the engine with `WOWDECK_PR_BUILDS_URL` pointing at a copy of `index.json` whose sha256 for that PR is wrong, and press **Install** again | A asks first. The modal reads "Install WoWDeck <version>?", the PR's number, title and author, and "Its code comes from a labeled, unreleased pull request." Cancel returns to the list, and the engine downloads nothing. Install shows the download's progress bar (PU-38); the log shows `[pr-builds] staged WoWDeck X.Y.Z-pr.N …` and the temp dir holds a 0600 `wowdeck-update-X.Y.Z-pr.N.zip`. The modal closes and Decky's own prompt names the version. After the reload the engine runs the PR build, and `pluginUpdateChannel` still holds the value noted before. With the wrong sha256 the modal reads "The download doesn't match the published PR build, so it wasn't installed". The engine stages no file, Decky's prompt never opens, and the old version keeps running. Engine coverage in `backend/tests/pr-build-install.test.ts` and the channel case in `backend/tests/plugin-update-check.test.ts`; the confirmation in `src/prBuildsModal.test.tsx` |
| PU-34 | P1 | S | Install a PR build as in PU-33, then push a commit to that PR as its maintainer and wait for CI to publish the rebuild. Reload the plugin (or wake the Deck) and watch for a toast. Reload once more. Open Options › Updates. Press A on the panel's button and confirm Decky's prompt | The first reload toasts "PR #N has a newer build" with "Update in Options". The second reload shows no toast. Options shows the panel "PR #N has a newer build" with the button "Update to X.Y.Z-pr.N.K" and the update dot, and the WoWDeck row reads the same with "<running> → <newer>". Both have **X Check again**. A shows the download's progress bar (PU-37); the log shows `[pr-builds] staged WoWDeck X.Y.Z-pr.N.K …`, and Decky's prompt names that version. After the reload the engine runs the newer build with `pluginUpdateChannel` unchanged. Engine coverage in `backend/tests/plugin-update-check.test.ts` ("the PR channel") and `backend/tests/pr-build-install.test.ts` ("Update on the PR channel"); the wording in `src/pluginUpdate.test.ts`, the store in `src/selfUpdateStore.test.ts` |
| PU-35 | P1 | | On a PR build, merge its PR into `next`. Before CI publishes the next beta, reload the plugin and open Options › Updates. After the beta publishes, reload the plugin again, open Options › Updates and press A on the panel's button, then confirm Decky's prompt | Before the beta: the panel reads "PR #N was merged. A beta with it is still building" with no button, and the row reads "PR #N was merged" / "A beta with it is still building". No older beta is offered. After the beta: the panel reads "PR #N was merged. Switch to beta X.Y.Z-beta.M" with the button "Switch to beta X.Y.Z-beta.M", where M is the newest beta, built from a commit that contains the merge. The check selects Beta. A shows the download's progress bar (PU-37) and hands the beta to Decky's installer. After the reload the engine runs that beta on Beta. Engine coverage in `backend/tests/pr-build-follow.test.ts`; the wording in `src/pluginUpdate.test.ts`, the switch in `src/selfUpdateStore.test.ts` |
| PU-36 | P2 | S | Check a closed or unlisted PR, then check again while offline | The cached closed or unlisted notice and return offer stay visible. See PU-45 and PU-46 for the channel cases. No repeat toast for the same offered version. |
| PU-37 | P1 | S | Release window (PU-11's state): press **Update** on the update panel and watch the panel. Press it again and press B on the bar halfway. Press it again, turn Wi-Fi off halfway and wait | Valve's progress bar takes the button's place, spans the panel's full row width with "Downloading X of Y MB" on one line (Y about 73, X rising), then "Preparing…" until Decky's prompt opens. B stops the download: the button comes back with no toast, the log shows `[self-update] download of X.Y.Z cancelled`, and the temp dir holds no `wowdeck-update-X.Y.Z.zip`. With Wi-Fi off the toast reads "Couldn't update WoWDeck: Couldn't download the update. Try again" and **Update** works again once Wi-Fi is back. Engine coverage in `backend/tests/update-stager.test.ts` and `backend/tests/network-download.test.ts`; the panel's state in `src/selfUpdateStore.test.ts` |
| PU-38 | P1 | S | In PU-32's list, press A on a PR build, then **Install**. Press it again and press B on the bar halfway. Press it again, turn Wi-Fi off halfway and wait | The progress bar takes the place of Install and Cancel and spans the dialog's full width under its "Download progress" label, reading "Downloading X of Y MB" with Y the PR build's size, then "Preparing…" until the modal closes and Decky's prompt opens. B stops the download and returns to the confirmation with no error and no toast; the log shows `[pr-builds] download of PR #N cancelled` and the temp dir holds no partial zip. With Wi-Fi off the confirmation reads "Couldn't download the PR build. Try again" and Install works again. Engine coverage in `backend/tests/pr-build-install.test.ts`; the modal in `src/prBuildsModal.test.tsx` |
| PU-39 | P1 | S | On a PR build whose PR is listed with nothing newer: note `pluginUpdateChannel` in the settings file. Open Options › Updates and press X on the panel line. Press A on the WoWDeck row's **⋯**, then A on the PR's row. Open the modal again and pick the channel you noted. Reload the plugin and open the modal once more. Then switch to a Stable or Beta build and open the modal | The panel reads "Up to date with PR #N" with no dot, and the row reads "WoWDeck <version>" / "Up to date with PR #N". X reads "Checking…", then toasts "Up to date with PR #N". The modal shows "PR #N" first, checked, with the PR's title as plain text, and Stable and Beta unchecked. A on the PR's row only closes the modal. Picking the noted channel closes the modal and the panel offers "Switch to <channel> X" at once. After the reload the modal shows no PR row and checks nothing, and `pluginUpdateChannel` still holds the noted value. On a Stable or Beta build the modal never shows a PR row. Engine coverage in `backend/tests/plugin-update-check.test.ts` ("the PR channel"); the panel line, row and modal choice in `src/pluginUpdate.test.ts`, the modal in `src/prBuildsModal.test.tsx`, Check again in `src/selfUpdateStore.test.ts` |
| PU-40 | P1 | S | Run a PR build whose PR was merged and whose beta contains the merge. Check on load, open Options, restart, then press Update | Beta is selected and persisted. The lower-version beta has an Update button, orange dot and one notification. Restart keeps the offer without another notification. Update downloads through normal staging and opens Decky's prompt. Nothing installs before confirmation. |
| PU-41 | P1 | S | Run a merged PR build before its beta contains the merge, then repeat with the comparison unavailable | The PR stays selected. The panel says "PR #N was merged. A beta with it is still building". No install button, dot or notification appears. Check again repeats that message. |
| PU-42 | P1 | S | After PU-40, install the beta and check again after another beta is published | Checks use Beta. The installed beta is current until a newer build exists. The next beta is offered normally. |
| PU-45 | P1 | S | Run a closed, unmerged PR build with Stable stored, then repeat with Beta. Check for updates | The panel says "PR #N was closed", with the update dot and the stored channel's newest build, even older. Checks and restarts keep the PR channel and stored choice. Installing leaves the PR channel. Engine and frontend store coverage; device check pending. |
| PU-46 | P1 | S | Remove a running open PR from the builds list. Check with Stable stored, then Beta | The panel says "PR #N is no longer listed" and offers the stored channel's newest build with the update dot. The PR channel and stored choice stay unchanged until installation. Engine and frontend store coverage; device check pending. |
| PU-47 | P1 | S | After PU-46, list the PR again with a newer build. Press Check again | The newer PR build replaces the return offer, with the update dot. The channel still reads PR #N. Engine tests use recorded PR list and open/closed fixtures; frontend store tests cover replacement. Device check pending. |

### 4.6 WTF backup (folds in WF-01 `deck_verification`)

Back up WTF by hand before starting this section.

The 2026-10-28 device run below finished its cleanup in its last minute,
verified afterwards over SSH: the fixtures (`w25-fixtures/`,
`w16-empty-backups/`, the `_retail_` and `_forever_` backup folders) are
gone, `_classic_era_` is empty again, `_classic_beta_` holds the five
pre-existing zips, settings equal the pre-test snapshot, and no `.partial`
or restore strays remain. The pre-test snapshot is
`~/wowdeck-backups/2026-10-28-w16` on the Deck.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| W-MEM | P1 | | Restore a backup containing a 256 MiB settings file; repeat with a damaged copy | The valid file restores exactly. Failure leaves the live WTF untouched. Child-process memory coverage is in `backend/tests/backup-update-memory.test.ts`. |
| W-1 | P1 | S | Options → WTF backup | Caption plus "Last backup …" or "No backups yet" for the active installation |
| W-2 | P0 | S | **Back up** on the **Back up now** row | Progress bar with percent, then a "Backup created" notification (also when you left Options while it ran); the zip is under `<plugin data>/wtf-backups/<flavor>/` |
| W-3 | P1 | | **Manage backups** | Dialog in Steam's style; each backup is one row (no Restore/Delete buttons on it, a chevron); A Restore, X Delete in the footer; B closes. Scroll down and back up: rows keep room above them |
| W-3b | P1 | | Touch: tap a backup | The Restore dialog opens with a red **Delete this backup…** row; tapping it asks to confirm and deletes. For a damaged backup, or while WoW runs, the dialog says why and Restore is off, but Delete works |
| W-4 | P0 | | Change something in WTF (or log in and out in WoW), then Restore | Restore dialog: green "from this device" line, Config.wtf toggle **off**, focus starts on the toggle, Restore first and Cancel second. After restore the change is gone and a "Safety backup" row exists (verified DEVICE 2026-10-29, build 521db61, on Forever: "From this device" in green, rgb(89, 191, 64); the **Keep this device's graphics & display settings** toggle off with focus on it; Restore, then Cancel. After Restore a marker file added to WTF was gone and a "Safety backup · 113 files" row topped the list) |
| W-5 | P0 | | Restore the safety backup | The state before W-4 returns (verified DEVICE 2026-10-29, same run: the safety backup's dialog also opened with the toggle off, and the marker file came back) |
| W-6 | P0 | | Start WoW, open WTF backup | Amber "WoW is running" note; Restore refused; Back up still works. **This is spike S2** (does `/proc` detection see WoW under Proton) |
| W-7 | P0 | | Cancel during a long backup | No `.partial` file or zip left behind |
| W-8 | P0 | | Reload the plugin or restart the Deck during a backup | Next start: no stray `.partial`, `.WTF-restore-*` or `WTF-pre-restore-*`; WTF intact |
| W-9 | P1 | | **⋯** on **Back up now** → **Backup folder** → choose an SD-card folder | List switches to it; remove the card → "folder not available"; Use default folder returns |
| W-10 | P1 | | **Import from file…** with a copied zip | Added to the list |
| W-11 | P1 | | Restore a backup made on another computer or by WowUp | Red "from another computer" line; Config.wtf toggle **on**; disabled when the backup has no Config.wtf |
| W-12 | P1 | | Desktop WowUp round trip (optional) | A Deck backup restores in WowUp; a WowUp backup restores here |
| W-13 | P2 | | **⋯** on **Back up now** → **Safety backups to keep** = 1, restore twice | Only one safety backup remains |
| W-14 | P1 | | Delete a backup (X in the list) → confirm | File gone; Cancel keeps it |
| W-15 | P1 | S | An installation with no backups: open **Manage backups**; press Down and Up. Then an installation with no WTF folder (a version never started) and no backups: the same | Once the list loads ("No backups yet."), focus lands on **Back up now**, and Down reaches **Import from file…**. With no WTF folder, **Back up now** is off and focus lands on **Import from file…** (verified DEVICE 2026-10-28, build 95f402e, arrow keys over CDP and a virtual pad. Forever, no WTF folder and no backups: focus on **Import from file…** from the first sample after A and still there 2 s later; Up and Down stayed on it. Classic Era, WTF folder and no backups: focus on **Back up now**, Down reached **Import from file…**, Up returned. W-10 on Classic Era with no backups: the picker opened from the focused row, the zip was added ("Backup added to the list.", Backups (1)) and focus stayed on **Import from file…**. The zip was a fresh Classic Era backup copied out and deleted from the list first; a Forever Beta zip imported into Forever was refused as "made for a different WoW version", as expected) |
| W-16 | P1 | S | **Manage backups** on an installation where no other WoW version has backups; then make a backup in another version and reopen | No **Copy settings from another version…** row at first (not a greyed-out row); after the other version's backup it appears below **Import from file…** and the D-pad reaches it (verified DEVICE 2026-10-28, build c7f9ae3, pad presses and taps over CDP with focus, innerText and engine-RPC samples. With a fresh empty-backups data dir, `wtf.copySources` returned no sources and the row was absent, not greyed out; after a Forever Beta backup was made the row appeared below **Import from file…** and Down reached it) |
| W-17 | P1 | | **Copy settings from another version…** with backups in a related version (Forever Beta → Forever) and an unrelated one (Retail), plus one no longer installed | **Copy from** opens on the related version; A opens the dropdown, related versions first, client names (Forever Beta), never folder names; the uninstalled one is marked "(not installed)" in the list and shows "Not installed · backups only" once chosen; Down reaches every backup row, newest first; B closes. The same by touch (verified DEVICE 2026-10-28, same run. The dropdown opened on Forever Beta, then Retail (not installed), then Classic Era; choosing the uninstalled one showed "Not installed · backups only" with only its backups below; Down reached every backup row; B closed; taps drove the same path, and Classic Era showed its "Current settings" row) |
| W-18 | P0 | | Choose a related version's backup → **Copy** | Dialog titled "Copy settings?", **Keep this device's graphics & display settings** on, a plain line about old realms and unused addon settings. Progress and Cancel in Manage backups; "Settings copied from Forever Beta" notification; a safety backup in this version's list; the source version's WTF and backups unchanged (verified DEVICE 2026-10-29, build 521db61: Forever Beta's backup from 18 hours ago opened "Copy settings?" with the old-realms line and the toggle on. Cancel closed it; the copy itself ran in W-21. Verified DEVICE 2026-10-28, same run. The dialog named Forever Beta's backup and showed the old-realms line and the **Keep this device's graphics & display settings** toggle; "Copying… 0%" with Cancel ran in Manage backups; the toast read "Settings copied from Forever Beta."; scripted end checks found the source's zips, the SD backup folder and its WTF unchanged) |
| W-19 | P1 | | Choose an unrelated version's backup | Red warning that its settings may not work here; the button reads **Copy anyway** (verified DEVICE 2026-10-28, same run. The warning line was shown and the button read **Copy anyway**) |
| W-20 | P1 | | Start WoW (the target version), then try a copy | The copy screen says WoW is running and to close it, even when it's the version you copy from; every row's A label reads Details; the dialog says to close WoW and **Copy** is off (not run on device 2026-10-28: needs WoW actually running) |
| W-21 | P0 | | **Copy settings from another version…** with Forever Beta installed (Forever Beta → Forever); choose **Current settings** → **Copy** | **Current settings** is the first row under **Copy from**, above the backups. The dialog says Forever Beta's settings are backed up first and kept in its backups. Progress and Cancel in Manage backups across both phases; "Settings copied from Forever Beta" notification; Forever has Forever Beta's addon settings and a safety backup in its list; Forever Beta's list has one new manual backup and its WTF is unchanged (verified DEVICE 2026-10-29, build 521db61: "Forever Beta · Current settings" was the first row; its dialog read "Copy settings?" with the toggle on, "Forever Beta's settings are backed up first and kept in its backups, as a record of what was copied." and the old-realms line. The toast read "Settings copied from Forever Beta" / "Your previous settings were saved as a safety backup.". Forever's WTF then matched Forever Beta's, Forever Beta's WTF was unchanged and its list gained one manual backup. The job ended within 1.5 s, before the first progress sample. Restoring Forever's safety backup put its WTF back. Verified DEVICE 2026-10-28, same run. "Current settings · What Forever Beta has now · changed 17 Oct" was the first row; the dialog said Forever Beta's settings are backed up first and kept in its backups; toasts sampled both phases, "Backing up the settings to copy… 0%" through 66% and then "Settings copied from Forever Beta. Your previous settings were saved as a safety backup."; Forever Beta's list gained one manual backup and its WTF was unchanged) |
| W-22 | P1 | | Choose a version that is no longer installed but still has backups | No **Current settings** row; only its backups are listed (verified DEVICE 2026-10-28, same run. The uninstalled Retail had no **Current settings** row, only its backups) |
| W-23 | P1 | | Start the source version's WoW (Forever Beta), open the copy modal on Forever and choose **Current settings** | The copy is blocked on purpose, because the Deck can't tell which version is running. The copy screen says to close WoW even when it's the version you copy from, the row's A label reads Details, and the dialog says to close WoW with **Copy** off. After quitting WoW the same row copies (not run on device 2026-10-28: needs WoW actually running) |
| W-24 | P1 | | Start a **Current settings** copy and press Cancel while it reports "Backing up the settings to copy…" | "Cancelled. Nothing was changed."; neither version's list gains a backup and both WTF folders are unchanged (verified DEVICE 2026-10-28, same run. Cancel clicked at "Backing up the settings to copy… 0%": "Cancelled. Nothing was changed."; neither list nor either WTF folder changed) |
| W-25 | P1 | | On Forever, **Import from file…** with a Forever Beta zip (a Forever Beta backup copied out and deleted from its list first); then import the same zip again | "Added to Forever Beta's backups. To use it here, choose Copy settings from another version." Forever's own list doesn't change. **Copy settings from another version…** appears (or stays) and lists that backup under Forever Beta. The second import says the backup is already in Forever Beta's backups and adds nothing. A desktop WowUp zip still lands in Forever's list as "Backup added to the list." (verified DEVICE 2026-10-28, same run. The first import said "Added to Forever Beta's backups. To use it here, choose Copy settings from another version." and Forever's count stayed 4; the copy modal listed the backup under Forever Beta; the second import said "That backup is already in Forever Beta's backups." and added nothing; a desktop WowUp zip raised Forever's count to 5 with a "From WowUp" row) |
| W-26 | P1 | | Put a desktop WowUp backup zip (it records no version) into Forever Beta's backup folder, then copy it into Forever | The dialog says the backup doesn't say which WoW version it is for and to continue only if it is for Forever Beta; **Copy** then works as in W-18 (verified DEVICE 2026-10-28, same run. The dialog read "This backup was made by WowUp and doesn't say which WoW version it is for. Only continue if it is for Forever Beta."; **Copy** then completed as in W-18) |
| W-27 | P2 | | **Copy settings from another version…** with Forever Beta installed and backed up; scroll the list, then switch **Copy from** to a version that isn't installed | The header over the rows reads "Copying from Forever Beta" in white, the same colour as the dialog title "Copy settings to …" and brighter than the row labels. The first row reads "Forever Beta · Current settings" with "Changed …" under it; each backup row reads "Forever Beta · <when> · <size>". After the switch, the header and every row name the new version. Focus order and A/B are as in W-17 (verified DEVICE 2026-10-29, build d436040: the header "Copying from Forever Beta" and the title "Copy settings to Forever" both computed to rgb(255, 255, 255); row labels stay rgb(220, 222, 223). Verified DEVICE 2026-10-28, build 2632917, when the header was still Steam blue: the header read "Copying from Forever Beta" in rgb(26, 159, 255), brighter than the row labels at rgb(220, 222, 223); the first row read "Forever Beta · Current settings" / "Changed 17 Oct"; all 6 backup rows read like "Forever Beta · 33 minutes ago · 171 KB". Switching to Classic Era renamed the header and its only row, "Classic Era · Current settings". Focus, A and B were as in W-17. Not checked on device: a version that isn't installed, because none had backups left) |
| W-28 | P1 | | Open Options → WTF backup, wait for "Last backup …", then open **Manage backups**, close it, and open it again | Manage backups shows the same backups at once, without a spinner, and then updates if anything changed. Back in Options, the "Last backup …" line is there at once too. Switching to another installation never shows the previous one's backups, even for a moment |
| W-29 | P1 | | Open **Manage backups**, then kill the plugin's engine process over SSH and wait ten seconds; once WoWDeck has restarted it (within 30 s), press **Retry**. Then do the same before the list has ever loaded | The backups stay on screen with a red error and a **Retry** row; Options shows the same error and **Retry**. **Retry** reads the list again, and the error goes once a read succeeds. A list that never loaded shows the error and **Retry**, never "No backups yet." |
| W-30 | P1 | | Open **Manage backups** → **Copy settings from another version…** and wait for the versions to list; close it and open it again. Then, with it open, kill the plugin's engine process over SSH and wait ten seconds; once WoWDeck has restarted it (within 30 s), press **Retry**. Then do the same before the versions have ever loaded | Reopening shows the same versions and rows at once, without a spinner. After the kill, the versions and rows stay on screen with a red error and a **Retry** row; **Retry** reads them again, and the error goes once a read succeeds. Versions that never loaded show the error and **Retry**, never "No other WoW version has settings to copy." |
| W-31 | P1 | | With two installations, press **Back up now** in Options, then at once open **Manage backups** for each installation in turn, close it and open it again. Start another backup and press **Cancel** in Manage backups several times quickly | As soon as you press it, **Back up now** and **Import from file…** are off and the backup rows read **Details** for both installations, before any progress shows. Reopening Manage backups shows the same progress and no second backup appears. Pressing **Cancel** repeatedly cancels once: the progress stays until the backup stops, then "Cancelled. Nothing was changed." shows. A backup that finishes before the cancel lands shows "Backup created." |
| W-32 | P1 | | With a custom **Backup folder** set, press **Back up** in Options, then open **⋯** (Backup settings) while it runs, close it and open it again. Afterwards, in Backup settings choose the installation's WTF folder as the **Backup folder**, close it, open **Manage backups** and close it, then open Backup settings again | While the backup runs, **Backup folder**, **Use default folder** and **Safety backups to keep** are off, also after reopening; they come back when it ends. WoWDeck refuses the WTF folder and shows why in red under **Backup folder**, inside Backup settings and not on the Options page. The reason is still there after Manage backups closes, and the folder doesn't change |
| W-33 | P1 | | In **Manage backups**, import a backup zip with **Import from file…**. Once the notice shows, close Manage backups and open it again, then open it for another installation. Go back to the first installation and press **Back up now**. Then start a backup and, while it runs, press X on a backup row in another installation | The import notice is still there after reopening, and only on the installation you imported into. **Back up now** clears it. While the backup runs, no row offers Delete in any installation, and **Import from file…** is off. |
| W-34 | P1 | | With Retail and Classic installed: open **Manage backups** for Retail and copy Classic's **Current settings** into it. When it finishes, open **Manage backups** for Classic. Then, in Retail's **Manage backups**, import a backup zip made for Classic and open Classic's again | After the copy, Retail lists its new safety backup and Classic lists the backup WoWDeck made of its current settings, with no **Retry** needed. After the import, the zip shows up in Classic's list, not Retail's, and **Copy settings from another version…** in Retail offers it under Classic |
| W-35 | P1 | | In Options, press **Back up now** on a large WTF folder. Before it finishes, kill the plugin's engine process over SSH and wait for WoWDeck to restart it (within 30 s) | While the engine is down, the progress stays and **Back up now** stays off. Once WoWDeck reaches the engine again, the progress goes and Options reads "Couldn't tell whether the backup finished. Check the backup list before trying again." **Back up now** is on again, and WoWDeck doesn't start the backup again by itself |
| W-36 | P2 | | In **Copy settings from another version…**, choose a row of a large WTF folder and press **Copy**, then kill the plugin's engine process over SSH before the dialog closes. Then, in **WoW Settings Backup**, pick a new **Backup folder** and kill the engine again before the row changes | The copy screen stays open and reads, in grey like the other description lines and not in red, "Couldn't tell whether the Settings copy finished…"; every row's A label reads Details until WoWDeck reaches the engine again. After the folder kill, WoW Settings Backup reads "Couldn't tell whether that was saved…" in grey, and **Backup folder** shows the folder the engine has once it answers |
| W-37 | P2 | | With a custom **Backup folder** set, open **WoW Settings Backup**, move to **Use default folder** with the D-pad and press A | The button goes away, the folder row reads "Internal storage (default)" and focus is on **Backup folder** without another D-pad press |
| W-38 | P1 | | Open Options, Settings backup | WoW Settings Backup is one selectable row with status and a centered right-edge chevron. No Back up button or three-dot control appears on Options. Manage backups remains separate |
| W-39 | P1 | | Open WoW Settings Backup and close with B or Close | The modal contains Back up, Backup folder, Use default folder when applicable, and Safety backups to keep. Closing restores its Options row |
| W-40 | P1 | | In WoW Settings Backup, cancel the folder picker, choose a folder, change retention, then reopen | Folder and retention persist. Picker and dropdown return focus to their originating rows. Steam row spacing and dialog scrolling apply |
| W-41 | P1 | | Start a backup inside WoW Settings Backup, close and reopen while it runs, then Cancel | Progress survives reopening. Folder and retention controls stay disabled while busy. Cancel stops the backup. Completion and errors appear inside the modal |

## 5. In-game and notifications

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| N-1 | P1 | | With an update waiting, suspend and resume (or restart the plugin) | One "updates available" toast with the plugin icon; not again the same day (verified DEVICE 2026-10-29, build 521db61, auto-update off for the run: a plugin reload with the daily check due showed one toast with the plugin icon; another `notifications.checkUpdateToast` and another reload the same day showed none) |
| N-3 | P2 | | The N-1 toast with updates in one installation, then in two or three | Title "N addon updates available" ("1 addon update available" for one), counting every installation. Body "Open WoWDeck Manager to update" for one installation; "In A and B" or "In A, B and C" for several, naming only those with updates, in the installation list's order (verified DEVICE 2026-10-29, build 521db61: both updates in Forever Beta gave "2 addon updates available" / "Open WoWDeck Manager to update"; two in Forever Beta and one in Classic Era gave "3 addon updates available" / "In Forever Beta and Classic Era". Not checked on device: one update, and three installations with updates) |
| N-2 | P2 | | Start WoW after the plugin has run | The companion data addon (`wowup_data_addon`) is present and not shown in My Addons |
| N-4 | P1 | | With WowUp Hub on and WowUp Companion missing from the active installation, scroll Options with the D-pad to **Updates inside WoW** and press A | The row takes focus and shows `>`. A opens "Install WowUp Companion into *name*?" with **Install** and **Cancel**. Cancel or B closes it, nothing is installed, and focus is back on **Updates inside WoW**. Repeat by tapping the row without focusing it first |
| N-5 | P1 | | Turn WowUp Hub off in Addon sources, then press A on **Updates inside WoW** | The dialog reads "Turn on WowUp Hub in Addon sources to install it." and has only **Close**. Closing it puts focus back on the row, and WowUp Hub is still off |
| N-6 | P1 | | Repeat N-4 and press **Install** | A toast says "Installed WowUp Companion". It shows in My Addons as a WowUp Hub addon and updates like the others. Once the toast shows, **Updates inside WoW** reads "Installed in *name*", loses its `>` and A does nothing. The row still names other installations without it. With the network off, Install shows "Couldn't install WowUp Companion" instead |
| N-7 | P2 | | With the companion in another installation but not the active one, switch the active installation back and forth and open Options each time | Only the active installation is offered the install; the row names the others that lack it, and never offers to install there |

## 6. Robustness (the pre-release list)

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| R-1 | P0 | | Suspend the Deck during Update all; resume | No crash; every addon either old or new, never a half-written folder; a retry finishes the job |
| R-2 | P0 | | Turn Wi-Fi off in the middle of a download | Error toast; the addon is still intact at its old version |
| R-3 | P1 | | Close the QAM while a request runs; reopen | No crash; state correct after a refresh |
| R-4 | P1 | | WoW installed on the SD card and active, My Addons open. Take the card out and wait for the row to grey. Put the card back. Do it again with Options open, then with the installation picker open. Last, with auto-update on and an update waiting on the card, take the card out, remove `lastUpdateCheckAt` from `~/homebrew/data/wowdeck/state.json`, reload the plugin, and put the card back. Then, with a second WoW set up through Battle.net or a Steam shortcut, remove the card's installation and press **Find WoW installations** | A few seconds after the card comes out, the installation greys with a NOT INSERTED tag in the picker, in Options and in My Addons. My Addons asks for the card instead of showing the list, and no error toast appears. A picker menu left open follows too, without reopening it. With a row or Refresh focused in My Addons, focus moves to the card notice and back; focus on the tab bar stays where it is. A few seconds after the card goes back, the tag is gone and My Addons lists the addons again, with no Refresh and without reopening the panel. In the last run, the waiting update installs a few seconds after the card goes back, once. Find WoW lists the card's installation again next to the other WoW. Verified DEVICE 2026-12-02 on kaptan, with a USB stick unmounted and mounted in software standing in for the card, [hardware/2026-12-01-369-removable-drives](hardware/2026-12-01-369-removable-drives/README.md) |
| R-5 | P2 | | Desktop Mode: open the plugin through Decky there | Same behaviour with mouse and keyboard |
| R-6 | P1 | | No network at all, open each tab | Error rows with Retry; nothing hangs forever |
| R-7 | P1 | | Recovery fixture, built in isolation. Add a manual installation from a copied folder (for example `~/wowdeck-fixtures/recovery/World of Warcraft/_retail_`) holding one managed addon, `Suite`, beside a second, untouched installation. Reload the plugin from Decky to stop the engine. In `~/homebrew/data/wowdeck/state.json`, add to `addonTransactions` an unfinished update marker for the fixture installation, in the shape `AddonTransaction` writes. The marker moves `Suite` to `.wowdeck/tx-fixture/backup/Suite`, and that folder holds the original copy. Put a different folder at `AddOns/Suite`. Open the plugin with the fixture installation active. Visit My Addons, Get Addons and Options, reload the plugin, then switch to the second installation and back | A notice named "<installation> needs recovery" sits at the top of all three tabs and comes back after the reload. My Addons tags every row Unverified. The row menu keeps Details and Folders and disables every change. X does nothing, and Update all is off. Get Addons still searches and opens Details, but X shows no Install, and the file Install button is off. In Options, the installation details show Rescan addons and Remove this installation as unavailable, and Addon List Import can't install. On the second installation the notice is gone and every control works. Afterwards delete the fixture marker and the fixture installation |
| R-8 | P1 | | Same fixture as R-7. Press A on the notice in each of the three tabs, and scroll the view with the D-pad | Each tab opens the same Recovery details view. It names the installation and says other installations work normally. Under `Suite` it shows "Update stopped" with the start time and old version, then "AddOns/.wowdeck/tx-fixture/backup/Suite" with "Recovery copy of the original files. It belongs at AddOns/Suite.", then "AddOns/Suite" with "Holds the files this addon change put here", which says Retry recovery moves them aside. The D-pad reaches every row and B closes the view. With the SD card removed (fixture on the card), the view says the game folder isn't available |
| R-9 | P1 | | Build the Retry recovery fixture from the R-7 fixture, with a marker the engine can check. Its `moves` take `Suite` to `.wowdeck/tx-fixture/backup/Suite` (backup), then `.wowdeck/tx-fixture/stage/Suite` to `Suite` (install). Its `evidence` holds both folders' digests, taken before the moves with `folderEvidence` from `backend/src/wow/addons/FolderEvidence.ts` (a `bun -e` one-liner on the dev machine). Its `root` holds the Deck's own `stat -c '%d:%i'` of the game folder and of AddOns. Move the folders so both moves are done. Open Recovery details, press Retry recovery | The footer shows Retry recovery and Verify recovery beside Close. Retry recovery reads "Retrying recovery…" while it runs, and both buttons are off until it finishes. Then a toast reads "Recovered Retail" and names `Suite`. The view says the installation doesn't need recovery. `AddOns/Suite` holds the original files again, `.wowdeck/tx-fixture` is gone, and the notice has left all three tabs. My Addons shows `Suite` at its old version, without the Unverified tag |
| R-10 | P1 | | R-9 fixture again. Before pressing Retry recovery, change one line of a `.lua` file in `.wowdeck/tx-fixture/backup/Suite` and leave the TOC alone. Press Retry recovery. Then undo the edit and press it again | The first press shows "Retry recovery stopped". It says files changed since the addon change stopped, asks you to put them back, and says nothing was overwritten or deleted. The changed folder is listed. No folder moved, and the notice stays in all three tabs. The second press recovers as in R-9. With a marker the engine can't read (set `"version": 99`), the view shows neither Retry recovery nor Verify recovery. Instead it says "Retry recovery and Verify recovery aren't available" and to put the kept files back by hand |
| R-11 | P1 | | R-9 fixture with both moves done. Repair it by hand over SSH. Delete `AddOns/Suite` (the new files) and move `.wowdeck/tx-fixture/backup/Suite` back to `AddOns/Suite`. Open Recovery details and press Verify recovery | Verify recovery reads "Verifying recovery…" while it runs, and both footer buttons are off until it finishes. Then a toast reads "Verified the repair of Retail" and names `Suite`. The view says the installation doesn't need recovery. `AddOns/Suite` holds the original files, `.wowdeck/tx-fixture` is gone, and the notice has left all three tabs. My Addons shows `Suite` at its old version, without the Unverified tag |
| R-12 | P1 | | R-9 fixture again, untouched. Press Verify recovery. Then make the R-11 repair, but change one line of a `.lua` file in `AddOns/Suite` and leave the TOC alone, and press it again. Then undo the edit and reload the plugin from Decky to stop the engine. Add `"Extra": {"kind":"absent"}` to the marker's `evidence`, create the folder `AddOns/Extra`, and press Verify recovery once more | Each press shows "Verify recovery found differences". It says the original files aren't all back yet, asks you to put them back and verify again, and says nothing was changed. The first lists `AddOns/Suite` as differing from the original. The second lists `AddOns/Suite` again. The third lists `AddOns/Extra` as not there before the addon change. No file or folder changes, `state.json` keeps the marker as it was, and the notice stays in all three tabs. Deleting `AddOns/Extra` and pressing again verifies as in R-11 |
| R-13 | P1 | | With the engine stopped, preserve state.json and replace it with truncated JSON containing the key "addonTransactions". Reload WoWDeck and visit My Addons, Get Addons and Options. Restore the preserved file and restart | Every tab says saved addon information cannot be read, addon changes are paused and settings are not saved. The notice explains restoring state.json and restarting. No installation needs to be listed for this notice to appear. The damaged file stays untouched. Restoring it and restarting clears the notice |
| R-14 | P2 | | Start installing an addon, and reload the plugin from Decky while it downloads, so the engine stops before the change begins. Over SSH, list `AddOns/.wowdeck/` and look for a `tx-…` folder. If the download finished first, make one by hand: `mkdir -p "AddOns/.wowdeck/tx-$(uuidgen)/stage"`. Then install or remove any addon (#134) | No "needs recovery" notice appears. After the second addon change, `AddOns/.wowdeck/` has no `tx-…` folder left, and the log has one line per deleted folder saying it had no marker. Every addon in AddOns is unchanged apart from the one the second change installed or removed |
| R-15 | P0 | | Install an addon of many large files, such as a sound or media pack with more than 200 MB of files. Then roll it back and update it again. Over SSH, watch the engine's memory in `top` while it unpacks. Include a deflated archive with eight 32 MiB repeated-byte files. Repeat on DroidDeck with E-7 (#354) | The install and the update both finish. No "Engine process exited" error appears, and the log shows no engine restart. The engine stays below about 200 MB of memory while it unpacks |

## 7. Known risks to look at first

These are the places most likely to be wrong, so check them first in a full
run. The newest list comes first.

### Before 1.1.0 (2026-11-04)

1.1.0 is the first release with the arm64 engine and with transactional
addon changes. The Recovery screen still has only Retry (#118 is not in this
release). If the engine fails to start on a device, the player's only fix is
a manual reinstall, so check engine start before anything else.

1. E-1, E-7: the engine starts on the Deck and on DroidDeck from the same
   zip, and E-3's log line names the right binary for each machine.
2. PU-29: the new version reads the addon information that 1.0.1 saved,
   with no recovery notice and nothing lost.
3. R-1, R-2, R-7 to R-13: every addon install, update and removal now goes
   through a transaction. An interrupted change must leave either the old or
   the new files, and recovery must finish or undo it.
4. E-10 to E-12, R-4, M-45: detection now reads Battle.net prefixes, Steam
   shortcuts and the SD card. Look for missed installs, duplicates and
   entries pointing at the wrong flavor.
5. PU-20, PU-23, PU-28: the update channel follows the installed build, and
   switching back from Beta to Stable works.
6. Q-1 to Q-6, GA-3, GA-27: L1/R1 and the widened Get Addons on the Steam
   build installed at test time.

### Earlier risks (2026-10-15 to 2026-10-18)

Written after the owner's first device pass and the fixes for it, then
updated for the widened-QAM rework.


1. Q-1b: the glyphs come from Steam's own glyph component, found at runtime;
   if the lookup misses, text "L1/R1" shows instead.
2. M-22, O-3e, GA-3 (the browse pane), W-3: Valve's 250 px buffer above the
   focused row, measured below Decky's title / the page's header and bar.
3. M-23, O-3b–O-3d, GA-9: focus coming back to the same row after a dropdown,
   modal or picker (focus memory, S21) — plus the widening surviving the G4
   remount without flapping.
4. GA-12/GA-13: the fallback world — a Steam update renaming every hashed
   class must leave Get Addons collapsed-only and silent, and widening must
   come back on its own when the mechanism does.
5. GA-14: the close-collapse depends on Steam's QuickAccess window flipping
   `document.hidden` (the same reach as @decky/ui's own
   `useQuickAccessVisible`, G10/G13; UNVERIFIED on this device). If a Steam
   build closes the QAM without the flip, widened mode would survive into the
   reopen — check the reopen closely.
6. GA-15: a plugin reload mid-widened must revert the classes the old instance
   applied; widening everything forever would be the failure.
7. B-exit (GA-5, GA-14): B out of the pane or the destination list collapses
   and focuses the plugin-tab nav bar itself (Steam's `NavigateBack` landed on
   the destination row, which widened again); the title bar's own back button
   still returns to the plugin list. Note whether leaving mid-session leaves
   anything widened.
8. GA-16: widened-enforcement racing an intentional collapse (Steam's own
   class-drop mid-interaction) — no flap, and never widened against the
   machine's wanted mode.
9. W-3, W-3b: backup rows without buttons; Delete in the Restore dialog;
   scrolling up in Manage backups (the margin carried through DialogBody).
   Q-6: no fade over the tab bar.
10. M-5: where the context menu opens inside the QAM.

## 8. Result record

### Release 1.1.0, November 4, 2026

DEVICE. The candidate was the v1.0.2-beta.29 release zip (3a241e6), which
has the same code as v1.1.0; only Markdown and the version changed after it.
The runs used CDP probes, the virtual pad and engine RPC over SSH, and
`droiddeckctl` on the phone.

On the Deck (SteamOS 3.9.5), before release:

- Passed: E-1, E-3, R-13, Q-1, Q-4, and PU-20 up to the Switch button.
- PU-29 passed. Starting from the real v1.0.1 zip with an empty state, the
  Deck matched 41 addons over 3 installations. After addon changes in 1.0.1,
  the Beta update to the candidate kept every addon and installation, and no
  tab showed a recovery notice.
- Found #122 (P2). The release URL in the WoWDeck row in Options › Updates
  runs past the QAM's edge.
- Q-1b showed F6/F7 keycaps after CDP keyboard input. On the phone, real pad
  input shows L1/R1; recheck on the Deck with the pad.

On DroidDeck 0.6.9 (arm64), before release:

- E-7 passed. The zip installed through Decky's installer with the engine at
  mode 0600. After the session restart the log names `wowdeck-aarch64` and
  says the execute bit was restored. The phone now has a real WoW Forever
  install, which WoWDeck found on its own. MyWheel installed from Latest and
  Menu › Remove deleted it.
- GA-27 passed in full, including the Friends check: Friends' own expand
  still works, and Get Addons widens again afterwards.
- Decky hung again after the update until the session restarted. The cause
  is DroidDeck's Decky build, which runs Python 3.14 under proot. It is
  reported as Droid-Deck/DroidDeck#2103.

On the Deck after publishing, PU-4, PU-11 and PU-12 passed. 1.0.1 on Stable
was offered 1.1.0 and installed it through Decky's prompt. The staged zip's
sha256 matched the published asset. Afterwards the channel was still Stable,
all 3 installations and 45 addons were there, and no tab showed a recovery
notice.

These did not run before release: R-1, R-2, R-4 and M-45, which need a
suspend, a Wi-Fi drop or the SD card; R-7 to R-12; E-10 to E-12; PU-23 and
PU-28; GA-3 on the Deck; and the rest of the full plan. Start the next run
with them.

### Device run, November 3, 2026

DEVICE, ticket #64, M-0 and O-2a. Tested through Deck CEF probes and controller
input. Temporary RPC responses presented an empty installation list without
removing the owner's installation or addon records. The My Addons widget
showed a spinner and Finding WoW while scanning, then Found 0 installations.
Browse X opened the warning, B returned to the same row, and Find WoW installations opened
Options with its Find row focused. Installing from Details left the warning
open after Details closed; B returned to the browse row. No install RPC reached
the engine. The Find row had the blink animation, which cleared when focus
moved on. Starting a scan in Options and switching to My Addons kept the
Finding WoW state until the result arrived. Release-channel and archive gates
have deterministic frontend tests. The engine RPC test checks the empty-store
refusal. Test hooks were removed, real installations were shown again, and
auto-update was restored after the run.

Eight full detection RPCs took 5.9483, 5.9711, 6.3315, 5.8803, 6.3417, 5.8806,
6.4144 and 5.8981 seconds. Mean 6.0833 seconds; median 5.9597 seconds. These
measure the combined registry, VDF and path discovery, including RPC overhead,
not separate stages or startup. Each returned three installations. The Deck
had 84 Steam game manifests across two libraries, 76 Proton prefixes, 225
registry files in those prefixes and one shortcuts VDF. Those are inventory
counts, not a claim that every registry is read. Repeated scans used warm
filesystem caches; this is not a cold-cache or worst-case bound.

### Record template

Copy for each run, into the commit notes or `ActionItems.yaml`:

```
Regression run <date> — <Smoke|Full>
- Build: <commit>, zip sha256 <first 16>
- Device: <LCD/OLED>, SteamOS <ver>, Steam <date>, Decky <ver>
- Tester: <who>  (agent runs are T1-T3 only, guide §8.3)
- Gates G-1..G-7: pass | fail (<which>)
- Passed: <ids>
- Failed: <id>: <what happened>  (P0/P1/P2)
- Not run: <ids> and why
```

### Manual Install popup restoration, #115

The [4 November Deck run](hardware/2026-11-04-pr116/README.md) checked nested
selection, five cancellations, inspection failure, Details returns, a collapsed
installation picker and deliberate QAM close/reopen. DroidDeck, TV layouts and
all deliberate exit variants still need checking. Compare visible QAM edges
before and after each popup, rather than relying on widening classes.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| MI-115-1 | P1 | | Open Manual Install, choose From a file, and navigate through nested folders | Folders are visible and navigable. Only .zip, .rar and .7z files can be selected. A folder cannot be selected as an addon archive |
| MI-115-2 | P1 | | Select an addon archive from a nested folder | The previous full QAM width and Manual Install pane return. The archive preview appears. Nothing installs until confirmed |
| MI-115-3 | P1 | | Cancel From a file, then repeat five times | The previous full width returns every time. Focus returns to From a file. No error appears |
| MI-115-4 | P1 | | Select an archive without addon folders | The full pane width returns. The inspection error appears inline and Browse remains available |
| MI-115-5 | P1 | | Repeat a Details modal round trip from a result row, then open Install into while collapsed | The previous width, destination and focus return for both states. No clipped pane or unwanted widening |
| MI-115-6 | P1 | | After several popup returns, close the QAM and reopen Get Addons. Repeat after leaving the plugin tab and after Decky's Back button | Each fresh entry lands collapsed on the nav bar |
| MI-128-1 | P1 | | Press A on Browse… in From a file, pick an addon archive with A, then press A again | Focus is on the preview card's Install once the card shows, and the second A installs the addon. Cancelling the picker or picking an archive without addon folders leaves focus on Browse… |

The automated reproduction uses the shared browse-session and widening
adapter boundary. While a popup holds the session, Steam's content becomes
hidden and a widening enforcement collapses the native view. Showing the
same content again previously left the native width at 348 pixels despite a
wanted width of 854 pixels. The regression checks the native placeholder's translation
and ancestor width caps, then repeats through content remounts and a deliberate
close. Picker selection and cancellation mount Manual Install with its real
FocusSlot and disabled Browse control. The picker stays pending through the
remount. After it settles, the test checks that Browse becomes enabled. A
selection then moves focus to the preview card's Install, and a cancellation
leaves it on Browse. Existing file-import
state tests cover inspection errors and state survival.

The layout fixture uses the stylesheet-controlled clipping ancestor documented
in the UI guide's QAM widening measurements. Its former inline 348px cap
could never respond to Steam's widening class. The native adapter changes the
placeholder's Expanded class and CSS translation, as described in ADR 0001
revision 7. Tests check that translation and every ancestor's max-width after
popup returns and remounts. Reinstating the inline cap makes these assertions
fail; disabling pending-focus delivery makes the focus assertions fail.
Neither finding requires a production DOM change.

These are CSS constraint checks in jsdom, which has no layout engine. They do
not measure rendered bounds or establish which event order occurs on a
particular Steam build. The device checks above remain necessary.

### Manual Install file match, #126

Engine tests cover the match, the update in place, Roll back and the
match after it. The Deck
check below confirms that the card and My Addons show the same result. Use
two RestedXP zips of different versions, or any two releases of one addon
that share a folder.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| MI-126-1 | P1 | | From a file: install the older zip. Pick the newer zip, read the card's button, then Install. Pick the newer zip again, then the older zip, without installing either. In My Addons, use Roll back on the addon. Then pick the older zip, then the newer zip, and Install the newer one. Open the addon's menu | The newer zip's button says "Updates <name>" and the status says "Updated <name>". My Addons shows one listing with the newer version and the original name. Picking the newer zip again says "Reinstall". Picking the older zip says "Updates <name>", since it is no longer the installed one. Roll back returns to the older version, and Update all doesn't count the addon. After Roll back, the older zip says "Reinstall" and the newer zip says "Updates <name>", not the other way round. Installing the newer zip says "Updated <name>", and the menu offers "Roll back to <older version>" |

### Manual Install catalogue takeover, #129

Engine tests cover the takeover preview and the install that switches the
addon to a local file. File-import state tests cover the warning's words.
The Deck check below confirms the card. It needs an addon installed from
CurseForge or another addon source, and a zip of the same addon.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| MI-129-1 | P1 | | From a file: pick a zip of an addon installed from CurseForge. Read the card, then Install. In My Addons, check the addon and Check for updates. Then pick a newer zip of an addon installed from a file | The card shows an amber warning icon with "This replaces <name> from CurseForge" and "<name> will stop updating from CurseForge" under it, and Install is enabled. The words make sense without the colour. After Install, My Addons shows one listing with the same name as a Local file install, and update checks never offer it. The zip of the file-installed addon shows no warning |

### Manual Install conflict card, #130

Engine tests cover the conflict preview and the refused install, which
leaves the records and folders unchanged. File-import state tests cover the
card's words, the "+n more" cut-off, the check after Remove and where focus
goes. The Deck check below confirms the card. You need two addons installed
from files and a zip with folders from both. To make one, zip one folder
from each addon.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| MI-130-1 | P1 | | From a file: pick the zip with both addons' folders. Read the card. Press Remove on the first row, cancel, then press it again and confirm. Install | The card shows an amber warning icon with "This file matches 2 installed addons" and "Remove one, and the file will update the other" under it. Each addon's row names the addon, then lists its shared folders, cut off after three with "+n more". Install is disabled and focus is on the first Remove. Cancel removes nothing. Confirming removes the addon, the card changes to "Updates <the other>" and focus moves to Install. Install leaves one listing in My Addons |

### File picker start folder, #133

Run these on a device whose Steam user isn't `deck`, such as a desktop
Steam install, and once on the Deck.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| FP-133-1 | P1 | S | Get Addons, Manual Install, then **Browse…** | The picker lists the contents of the Steam user's home folder |
| FP-133-2 | P1 | | Options, **Add WoW folder** | The picker opens in the home folder |
| FP-133-3 | P2 | | Options, WTF backup folder picker with no backup folder set, then with one set. **Import from file…** in Manage backups | The folder picker opens in the home folder, then in the saved backup folder. Import from file opens in the home folder |

### Libraries after a source change, #135

Engine tests cover who needs a library after a takeover and after Change
source in both directions, and what each Remove choice removes. Frontend
tests cover the dialog's words and which button OK is. The Deck checks below
confirm the dialog and its focus. Use a disposable installation with
Baganator installed from CurseForge (Syndicator comes with it), a zip of the
same Baganator folder, and one unrelated addon.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| LIB-135-1 | P0 | S | Manual Install, From a file: install the Baganator zip over the CurseForge one. In My Addons, check Syndicator. Then remove the unrelated addon, from My Addons and from the Manual Install conflict card | Syndicator still says "needed by Baganator". Each Remove dialog names only the addon itself, with one Remove button. The toast names no library and Syndicator stays installed |
| LIB-135-2 | P0 | S | Remove Baganator. Read the dialog and where focus is. Press A. Then reinstall Baganator from CurseForge, remove it again and pick **Remove both** | The dialog names Syndicator and shows **Remove Baganator only**, **Remove both** and **Cancel**, with focus on **Remove Baganator only**. A keeps Syndicator, still tagged LIBRARY, saying "not needed by any addon". **Remove both** removes both, and the toast says "Also removed Syndicator". "Remove Baganator only" may wrap onto two lines, which is expected |
| LIB-135-3 | P1 | | Change source of Baganator to another source, then of Syndicator. Check Syndicator's row after each | Syndicator still says "needed by Baganator" after both |
| LIB-137-1 | P1 | | Install Syndicator from a file (Manual Install of a Syndicator zip). Change Baganator's source to a file, then back to CurseForge. Then update Baganator | Syndicator stays installed from the file after each step, with one Syndicator row. No toast mentions Syndicator |

### Libraries no addon needs, #136

Frontend tests cover the row's words, and that an unverified list marks no
library. Start where LIB-135-2 leaves off after pressing A, with Syndicator
installed and Baganator removed.

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| LIB-136-1 | P1 | S | Look at Syndicator's row in My Addons. Turn **Show libraries** off | The row shows LIBRARY and "CurseForge · <version> · not needed by any addon". It stays listed with Show libraries off, while libraries that are still needed hide |
| LIB-136-2 | P1 | | Remove Syndicator from its row | The dialog names only Syndicator, and Remove takes it out |

### Reused archive conflicts

Repeat MI-130-1 after overwriting the first addon's original zip with a bundle
containing both addons. The preview must still show both owners and disable
Install. Repeat through From a link after replacing the archive at the original
URL. Installation must refuse the conflict and leave both addons unchanged.

### TradeSkillMaster sign-in (#174)

| ID | Pri | S | Steps | Expected |
|---|---|---|---|---|
| TSM-174-1 | P1 | | In game mode, open Options → Addon sources. Enable TradeSkillMaster and finish browser sign-in. Turn the source off, then on. Press X on its row (Sign out). Repeat on arm64 when phone testing is authorized | Source starts off. Steam's browser signs in without copied codes, closes once sign-in finishes and Options reopens. The row shows the account. Off keeps the account and says X signs out; on again needs no browser. Sign out turns the source off, forgets the account and leaves installed addons intact |
| TSM-174-2 | P1 | | Start sign-in, return and cancel. Start again and leave it unfinished for ten minutes | Both attempts leave the source off; a late browser callback cannot enable it |

Device runs are pending; this ticket's automated checks use local endpoints.

| TSM-175-1 | P1 | | Sign in, restart Decky, then reopen Options | The source stays on, shows the account and remains usable |
| TSM-175-2 | P1 | | End the session elsewhere and wait for refresh; reopen Options repeatedly | One notification; blue dots on Options and the source row. Source stays on but unusable |
| TSM-175-3 | P1 | | Open Get Addons after session rejection, select TradeSkillMaster, use its Options jump and sign in again | Fifth destination follows Manual Install, has no browse bar, and focuses the source row in Options. Sign-in clears dots. Turning the source off hides the destination and stops token refresh requests |
| TSM-175-4 | P1 | | Disconnect the network across token refresh, then reconnect | No session-ended notification or blue dots; refresh retries without signing out |


### TradeSkillMaster addon management (#176)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| TSM-176-1 | P1 | | Sign in and install TradeSkillMaster from its destination in each supported flavor | TSM and AppHelper install. My Addons shows versions without v, and AppHelper as a required library |
| TSM-176-2 | P1 | | With beta access, switch the normal release channel to Beta and back. Repeat without beta access | Only permitted channels appear. Each switch installs that channel |
| TSM-176-3 | P1 | | Check for a new release, update it, then repeat with automatic updates enabled | Normal update marker and update controls work. Automatic updates follow the existing setting |
| TSM-176-4 | P1 | | Remove TSM, then disable the source or sign out | AppHelper stays as an unneeded library. Installed rows remain with Source off |
| TSM-176-5 | P1 | | Interrupt a download during an update | The prior addon files and installed version remain intact |

### TradeSkillMaster folder ownership (#177)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| TSM-177-1 | P1 | | Start with TSM and AppHelper from files or another source in two installations. Sign in and refresh each | Both folders use TradeSkillMaster without reinstalling. Existing files stay intact |
| TSM-177-2 | P1 | | While signed in, try each folder through another catalogue, a pasted link, Change source, Manual Install and Roll back to a kept archive version after adoption | Each refuses with "TradeSkillMaster installs this addon". Files stay intact |
| TSM-177-3 | P1 | | Refresh with a git checkout or development build in either folder, then try installing TSM | Developer folders remain untouched |
| TSM-177-5 | P1 | | With TSM or AppHelper installed from another source and TradeSkillMaster signed in, open Change source on each | TradeSkillMaster is listed and switching to it keeps the files |
| TSM-177-4 | P1 | | Disable the source, refresh both installations, then install from a file. Enable it and refresh. Repeat with Sign out | Disabling and signing out leave files installed with Source off. Other sources work while unavailable. Enabling restores TSM ownership |

### Retail auction data (#178)

| ID | Check | Expected |
| --- | --- | --- |
| TSM-178-1 | Sign in with Retail realms followed; open TradeSkillMaster in Get Addons. | Installed version/channel or Install, account tier and account-wide allowance, "Updated … ago" freshness for each followed realm and region appears. Realms read "Name · Faction" with a Follow or Unfollow button. Without data they say No auction data yet. Refresh auction data says Refreshing… until new data arrives, then shows when the data was last updated. Followed realms in every flavor get prices: realm times follow the price scan, not historical data. |
| TSM-178-2 | Leave WoW running and receive a newer auction push with two eligible Retail installations. | Both active and inactive installations receive prices; the destination updates without reopening. Connected realms share prices. Catalogue house type All produces one connected-realm entry. A Retail installation with only TradeSkillMaster also receives data. |
| TSM-178-3 | Disconnect networking and reopen the destination. | Cached follows and catalogue remain visible with timestamps from the installation's file. |
| TSM-178-4 | Drop a followed realm on the account, then reconnect. Preserve an unknown line in the existing data file. | Dropped realm data is pruned; the unknown line remains unchanged. Failed writes preserve the previous file. |

These device checks are pending; deterministic RPC coverage uses a fake WoW
tree, recorded protocol fixtures, a local socket/blob endpoint and manual timers.

### TradeSkillMaster followed realms (#179)

| ID | Steps | Expected |
| --- | --- | --- |
| TSM-179-1 | Open the destination with realms followed from another computer. Unfollow one, then follow it again. | Manage lists external follows with an account-wide warning. Counts update; dropped Retail prices disappear from every eligible installation. No follow is removed automatically. |
| TSM-179-2 | Unfollow a realm, sign out, restart and sign back in. | The declined choice remains. Following manually clears it. WoWDeck-added follows retain their ownership across restart. |
| TSM-179-3 | Attempt a follow at the displayed allowance. | The request reaches TradeSkillMaster. Server acceptance updates the list; refusal leaves it unchanged and shows an error. Failed unfollows keep the follow and its ownership. Repeated or concurrent follows do not send duplicate writes. Controls from a previous installation cannot replace the current list. |

### TradeSkillMaster character realm discovery (#180)

With several known installations, sign in with Retail character folders and
Classic TSM SavedVariables present. Check that recent character realms are
followed first across installations, with Retail first on equal timestamps.
Use TradeSkillMaster.lua as the game writes it (it saves TSMItemInfoDB too),
and check every realm and faction with a character is listed with Follow.
Before a Classic login has saved faction and region, check that no faction is
guessed. After login, wait for discovery and check the correct faction appears.
At the account limit, check remaining candidates have usable unfollowed toggles.
Unfollow one, sign out and back in, and check it stays unfollowed. Follow it by
hand and check the choice clears. Remove a character folder and check its
account follow remains. Repeat with Hardcore, Season of Discovery, Anniversary,
progression and Forever. Device execution remains pending.

Disconnect networking when a new character appears, then reconnect. Discovery
retries the follow without needing another new character. A server refusal
stops that discovery batch; unchanged scans do not repeat refused requests.


### TradeSkillMaster interruption recovery (#181)

Device results are pending. This implementation run did not authorize or access devices.

- On Steam Deck in game mode, enable TradeSkillMaster, complete sign-in in Steam's browser, and return to WoWDeck.
- Install TradeSkillMaster and its AppHelper library. Confirm realm and region update times appear within seconds, then check prices in WoW.
- Select Refresh auction data. Confirm the active installation gets current prices again, even with unchanged timestamps. Check that another current installation stays unchanged.
- Refresh while downloads are still arriving. Confirm old queued downloads do not resume or replace the refreshed data.
- Update or reinstall AppHelper and change its source where permitted. Confirm data returns after the folder swap without waiting for the next scheduled push.
- Suspend and wake the Deck. Confirm auction data resumes immediately. Disconnect the network, restore it, and confirm recovery. Disable the source and confirm sync stops.
- Copy Diagnostics while signed in and after sign-out. Confirm it shows enabled state, authentication, tier, socket state, last push and followed count, without account names, realm names, tokens or download links.
- Repeat Steam-browser sign-in, install, refresh, update recovery and data arrival on DroidDeck arm64. Compare the destination and in-game prices with Deck behavior. Ask before every phone Steam session stop or start.

### TradeSkillMaster cross-flavor prices (#182)

Pending on-device verification. Use existing account follows without relying
on character discovery. Repeat for Classic Era, Hardcore, Season of Discovery,
Anniversary, progression Classic and WoW Forever where available.

| ID | Action | Expected |
| --- | --- | --- |
| TSM-182-1 | Keep one installation active and refresh prices with AppHelper installed in other flavors. Also include an installation with only TradeSkillMaster. | Every matching installation receives realm, shopping and region data. Localized realm names have the correct Horde or Alliance suffix. Connected realms share data within the same faction. |
| TSM-182-2 | Switch installations in the destination, including both factions and a region without data. | Only realms, factions and regions supported by that installation's saved character evidence appear. Factions and update times match the installed data. Missing data says it is waiting. |
| TSM-182-3 | Log into each available flavor and faction after delivery. Compare a known item's realm, shopping and region prices with TradeSkillMaster's desktop data. | Prices load in game for the correct region and faction. Record any unavailable flavors as unverified. |
| TSM-182-4 | Unfollow one faction house while keeping the other followed, then refresh. | Only the unfollowed house is pruned. The other faction's prices and unknown file lines remain. |

### TradeSkillMaster folder changes (#187)

Pending on-device verification.

| ID | Action | Expected |
| --- | --- | --- |
| TSM-187-1 | Update AppHelper, let new prices arrive, then roll it back. | Prices reach the restored AppHelper within seconds, without waiting for the next push. |
| TSM-187-2 | Remove AppHelper from My Addons, then repeat with a hand-copied AppHelper folder removed as unmanaged. | TradeSkillMaster's own data file gets current prices within seconds each time. |
| TSM-187-3 | Install AppHelper from Manual Install. Then remove both addons and install TradeSkillMaster, which installs AppHelper as a library. | Each install succeeds and prices reach AppHelper within seconds. |
| TSM-187-4 | Disable the source or sign out, then install or remove AppHelper. | The change succeeds and WoWDeck makes no TradeSkillMaster connection. |


### TradeSkillMaster grouped addon controls (#194)

Run on Steam Deck or DroidDeck only after a device-test request. These cases have not been run on a device.

| Case | Action | Expected |
| --- | --- | --- |
| TSM-194-1 | Open the destination with neither addon, both addons, only TradeSkillMaster, then only AppHelper installed. | Install appears when both are absent. Uninstall appears when either is present. The action shares one row with Refresh auction data. Both labels fit the widened pane. |
| TSM-194-2 | Use the controller to open Uninstall, then cancel with Cancel and with B repeatedly, including a panel remount and delayed data load. Wait for modal exit to settle. | The dialog names TradeSkillMaster and AppHelper. Nothing changes. Focus returns to the action row and can reach Refresh. |
| TSM-194-3 | Confirm Uninstall both with another installation configured and unrelated libraries installed. | Only the selected installation loses the two named addons. Sign-in, account follows, other installations and unrelated libraries stay. Install becomes available. |
| TSM-194-4 | Try removal with a developer copy or an installation requiring recovery. | A visible error directs the player to My Addons. Protected files and recovery copies stay. Retry reflects the remaining addons. |
| TSM-194-5 | Install from the action row, then navigate between Install or Uninstall and Refresh with the controller. | Both addons install into the selected installation. Uninstall replaces Install. Focus stays usable through confirmation and return. |
### TradeSkillMaster account follows (#192)

Run on a device only after a device-test request. Use an account with follows
in several regions and WoW versions, including a realm absent locally.

| ID | Action | Expected |
| --- | --- | --- |
| TSM-192-1 | Open the destination and use the controller to reach Manage beside the count. | The headline says TradeSkillMaster. Signed in shows the account name. No tier label appears. Manage lists all account follows with region, WoW version and faction where applicable. |
| TSM-192-2 | Select the last follow, then cancel with B and Cancel repeatedly. Select a different follow and repeat. Measure the containing row identity, not only the repeated Unfollow label. | Confirmation explains the change affects every computer. Cancel has initial focus. Neither cancellation changes the account. Focus returns to that follow. |
| TSM-192-3 | Confirm Unfollow on a middle row and on the last row, then repeat with a service failure. | Success removes the row, updates the count and focuses the next follow, or the previous one when the last row went. Failure keeps the follow and shows an error with retry available. |
| TSM-192-4 | Close Manage with B or Done. Reopen it after character discovery and a plugin restart. | Focus returns to Manage. The removed follow stays absent, including when local characters use that realm. |


### TradeSkillMaster local evidence (#193)

Device execution requires an explicit device-test request. These cases have
not been run on a device.

| ID | Action | Expected |
| --- | --- | --- |
| TSM-193-1 | Switch between installations with different saved regions and Classic factions. | Each list uses only the selected installation's evidence. A saved Horde scope does not expose Alliance. A region without matched evidence stays hidden. |
| TSM-193-2 | Select an installation with no saved character evidence while the account follows realms elsewhere. Navigate to Manage with the controller and open it. | The local list is empty, with help about logging in and logging out to save settings, and enabling TradeSkillMaster and AppHelper for Classic. Account count and Manage remain available. Manage lists all account follows. Closing it returns focus to Manage. No follow changes. |
| TSM-193-3 | Follow the help for a missing destination, then reopen the destination after WoW saves settings. | Matching realm, faction and region rows appear. Help describes locally saved evidence without claiming live Blizzard character knowledge. |

### Optional TradeSkillMaster uninstall cleanup (#195)

Pending a device-test request. These cases have not been run on a device.

| Case | Action | Expected |
| --- | --- | --- |
| TSM-195-1 | Open Uninstall with exclusive, shared and pre-existing account follows. | Cleanup starts unchecked. Preview identifies eligible realms by region, WoW version and faction. Shared and pre-existing follows are excluded. |
| TSM-195-2 | Cancel, then uninstall with cleanup unchecked. | Cancellation changes nothing. Unchecked uninstall removes addons and preserves all follows and sign-in. |
| TSM-195-3 | Select cleanup and confirm while some unfollows fail. | Addons are removed. The result names follows left behind separately from local removal. Successful removals stay unfollowed after discovery. |
| TSM-195-4 | Navigate preview, cleanup toggle, Cancel and Uninstall both with controller. | Controls remain reachable; consent text explains the account change affects all computers. |
| TSM-195-5 | Confirm cleanup after a successful preview while the account service cannot reload eligibility. | Addon removal proceeds. The result names the previewed follows left behind. No follows are deleted using stale eligibility. |
| TSM-195-6 | Confirm uninstall, close the QAM while it runs, then reopen it before and after completion. Repeat with addon failure and account cleanup failure. | Working remains visible while pending. The returning panel shows removal errors or the cleanup result with realm identities. Other installations do not inherit the result. |
| TSM-195-7 | Remove a follow in Manage or cleanup while DELETE succeeds but subsequent account reads fail. | The removal succeeds. Manage updates its list and count. Cleanup counts the follow as removed, and discovery does not recreate it. |

### TradeSkillMaster Deck verification, 2026-11-10

DEVICE, Steam Deck via `tools/deck-ui/deck`, deployed frontend and engine.
Account heading and allowance showed correctly after removing the old tier row.
Manage listed four account follows across Classic Era, Hardcore and Forever.
Down selected the next follow. Its confirmation started on Cancel; B returned
to the list without mutation. Uninstall named both addons, with cleanup
unchecked and no eligible follows for Forever. Cancel left the addons present.
The corrected action row fit both buttons and Right moved from Uninstall to
Refresh. Switching Classic Era and Forever updated the destination while
Manage retained all four account follows. No plugin errors appeared.

Closing a modal with B closed the QAM; reopening returned to the destination
selector rather than Manage. Return focus remains unverified. The audit still
reported one overflow elsewhere in the pane. No live unfollows or addon removal
were performed. Empty-evidence, partial-removal and cleanup-failure cases remain
covered by automated tests, with device execution pending.

### Manage return-focus follow-up, 2026-11-10 (#192)

DEVICE, Steam Deck via `tools/deck-ui/deck`, frontend-only deployment over
0589c04's engine, with Forever selected. After cancelling a stale installation
selector without changing the installation, both B and Done closed Manage and
returned directly to the TradeSkillMaster destination with Manage focused.
No manual QAM reopening was needed. Down reached Uninstall and Up returned to
Manage. Within Manage, Down moved from Soulseeker Alliance to Soulseeker Horde.
Both buttons say Unfollow, so the action probe reported no change; inspecting
the focused button's containing row confirmed the move. Confirmation opened on
Cancel. Down reached Unfollow and Up returned to Cancel. B and Cancel each returned to the account list while keeping Manage
open. No live unfollows or addon removals were performed. Diagnostics reported
no plugin errors. The earlier failed return-focus observation above describes
the previous build.

Automated component coverage unmounts the destination while Manage is open,
then remounts it with the account response held pending. Both dismissal paths
reopen the QAM and focus Manage when that response resolves. Both tests failed
before the fix because the QAM was never reopened. The existing focus-memory
restore window remains two seconds; longer account delays are not verified.

### Expanded TSM Deck run, 2026-11-10

See [the device report](tsm-deck-test-2026-11-10.md) for live account unfollow and restoration, grouped removal and installation, helper retention, developer protection, file verification and every TSM case disposition. This run remains incomplete. Authentication scenarios were excluded by request; skipped cases still require verification.


### Four-gap Deck follow-up at fe047cc, 2026-11-10

DEVICE. The source-off real Manual Install picker installed the backed-up helper ZIP successfully as provider File. Source state was restored. The positive cleanup preview listed Normal Horde / EU / Forever from existing current-account ownership. Controller navigation checked the toggle, reached Uninstall both and Cancel, and cancelled without changing the four follows. Manage Cancel row identity was already measured in the preceding focus-fix run.

TSM-195-6 remains incomplete. A bounded 35-second pause of only our engine held a real unchecked uninstall pending. Closing and reopening QAM, then returning to TradeSkillMaster, displayed the heading/version without Working while destination data was loading. Removal completed after automatic engine resume. The working-tree follow-up below records the attempted fix verification. The picker attempt did not switch installations, so it does not verify result isolation. No code was changed in the test run.

TSM-192-3 service-failure presentation remains unverified. The shipped engine has constructor-only TSM endpoint injection and no environment or RPC override; its isolated runner cannot render through the ordinary UI bridge. A localhost service test through that UI needs an explicit bridge or endpoint seam. Production account responses and network settings were not changed. See the device report for scoped counts and restoration. Its 26 isolated device scenarios are not live account passes. Excluded authentication portions are counted separately from remaining authorized gaps.


### Working-tree action-row Deck follow-up, 2026-11-10

DEVICE, local HEAD dca0923 with the uncommitted action-row fix. Real unchecked removal showed Working immediately after confirmation, but completed before QAM reopened. Pending remount before destination data remains unverified. Real dropdown selection reached Forever Beta and returned to Forever; neither displayed leaked busy/error state after completion. No cleanup result existed, so result preservation and switching while busy remain uncovered. TSM-195-6 retains PARTIAL.

Uninstall Cancel and B returned to Uninstall, then Right reached Refresh auction data. Manage last-row confirmation started on Cancel; B and Cancel returned to the measured Normal Horde row. Restored folders, generated helper data, original addon records and exact choice metadata from backups. Verified all static files without mismatches, original four follows, signed-in status, enabled source and Forever selection. `deck down` restored autoUpdate. See the device report for comparison counts and the generated-data refresh boundary. No production edits or authentication actions. Parent owns final checks and commit.


### Deterministic action-row Deck retest, 2026-11-10

DEVICE, local HEAD dca0923 with the uncommitted action-row fix. Prepared the ordinary unchecked Uninstall preview, then paused only the RPC-identified wowdeck engine for 35 seconds through an isolated SSH command with automatic SIGCONT in finally. Confirmed Uninstall both, closed and reopened QAM, then selected TradeSkillMaster. Working remained visible while the engine and destination RPC were still held. Pending-remount visibility passes for this working tree.

Real dropdown navigation focused Forever Beta, but selection waited on the same paused engine. The pane stayed on Forever with Working. After automatic resume, Beta was selected and the startup retry screen appeared; plugin reload recovered access. Busy-state isolation and return to Forever while pending remain unverified. No cleanup result or removal error existed to verify preservation. Completion was not observed before backup restoration. TSM-195-6 retains PARTIAL. The earlier missing-Working observation describes the previous build; the two focus defects were already fixed and retested.

Restored original folders, addon records and choice metadata. Verified 42,214 static files without mismatches, exact records and choices, Forever selected and all four original follows. Engine resume was confirmed before restoration reload. `deck down` restored autoUpdate. No production edits, commits, pushes, authentication or account mutations. See the device report for the exact sequence and remaining limits. Parent owns final checks and commit.


### Updated status invalidation, #196

| Check | Steps and expected result | Status |
| --- | --- | --- |
| UPDATED-196 | Update an addon successfully. Confirm Updated in My Addons, Get Addons and details. Check after its provider publishes another release. Updated disappears everywhere while Update available remains. Withdraw the offer, change channel and restart WoWDeck. Updated stays absent. Failed and already-current attempts leave it absent. Successfully update again, manually, with Update all or automatically. Updated returns and expires after the configured duration. | PARTIAL. DEVICE at 13744fe, 2026-11-11: after a rollback of Forever Loot Sparkles to v1.3.1 and a refresh, Updated disappeared from My Addons, the Get Addons result and Get Addons details while Update available remained (What The Whisper - Forever lost it the same way on a real release). It stayed absent through a WoWDeck restart and returned after a successful manual update, twice. A refresh with no update kept Updated. Withdrawal, channel change, failed and already-current attempts, Update all and automatic updates were not run on device; service lifecycle and frontend tests cover them. Earlier run at 69976b3, 2026-11-10, matched. |

### PR #210 review follow-up, device checks pending

- From the first, middle and last Options rows, press Right past the row's own controls. Focus reaches the floating Update button. Left returns to the exact control and scroll position.
- With no update offered, or while Update is disabled, Right keeps its normal behavior. Up and Down continue through Options.
- The floating panel shows its status once beside a button labeled Update. Words wrap normally, and the button label stays on one line. Download progress replaces the action in the same panel.
- Check every modal-opening row with and without a description. Its chevron stays at the right edge and vertically centered against the whole row. The same holds for other right-column icons (Find WoW installations' search glyph, Save key, folder, copy, trash, warning) and for the spinner while a row works.

Local stylesheet checks on 2026-11-12 reproduced the bare chevron's 20 px
center error. `RowChevron` measured 0 px with the right inset unchanged.
A two-button footer using Steam's column layout measured a 28 px gap.
These checks used captured Steam DOM and styles in local Chromium. They do
not cover the live Steam React context or controller behavior.

- In GitHub token, verify the input and Remove token are padded rows. Save and Cancel occupy separate footer columns.
- In Diagnostics, verify Copy diagnostics and Close have separate footer columns.
- In WoW Settings Backup, verify error and progress rows share the folder row's insets.
- In Previous versions, verify Clear previous versions and Try again are whole-row actions, with Close in the footer.
- In PR Builds, verify confirmation text uses native body and section spacing. Install and Cancel occupy separate footer columns. Retry and Close share the footer after a failed list load. Download progress keeps native row insets.

These cases have not been run on hardware.


## Installation preferences (#154)

| Check | Expected result |
| --- | --- |
| Turn Auto updates off in Installation details, then run an automatic check | No check, update notification count, game-page summary or automatic update for that installation. Rescan and My Addons refresh still check it. |
| Hide an inactive installation | It disappears from My Addons and Get Addons pickers. Options still lists it with an eye-slash mark and can select it. Browsing and installing still work. |
| Hide the active installation, then open the picker on My Addons and on Get Addons | The usual list opens: the visible installations, the active one with an eye-slash mark, and a last entry "Unhide <name>". Unhide unhides it and the next list has no Unhide entry. Picking another installation switches to it (#338). Verified DEVICE 2026-11-26, [hardware/2026-11-26-338-picker-focus](hardware/2026-11-26-338-picker-focus/README.md) |
| With another installation hidden, remove the active installation | The first installation that isn't hidden becomes active; a hidden one only when every other one is hidden (#338). Verified DEVICE 2026-11-27, same report |
| Get Addons, collapsed and widened: open the Installation picker, then close it with B, and again by picking an installation | Focus is back on the picker every time, as on My Addons. Picking collapses a widened view (#338). Verified DEVICE 2026-11-26, same report |
| Inspect a hidden installation's details, then unhide | Auto updates displays off and is disabled with an explanation. Unhiding restores its previous setting, whether on or off. |
| Restart or detect installations again | Auto updates and Hide choices survive. Newly found installations default to Auto updates on and Hide off. |
| Run Update all installations | Hidden and auto-off installations are included. |

### TradeSkillMaster shared session

| Action | Expected |
| --- | --- |
| Start sign-in in Options, let the browser close the QAM, finish sign-in and return | The browser closes, the source is on, and Options, its nav dot and the destination agree about sign-in. |
| Revoke the session elsewhere while viewing the destination, then visit Options | Both show signed out and offer sign-in. Sources never says the account stays signed in or offers Sign out after credentials are cleared. One session-ended notification appears. |
| Keep Manage followed realms open for several minutes while auction data arrives | Manage and the destination both show the current followed realms. Manage stays still: "Loading followed realms…" never appears and the rows never move. The engine rewrites `tsm-catalogue.json` only when follows change or a view reads the account more than a minute after the last load. |
| Remove TradeSkillMaster, close and reopen the QAM while it runs | Working stays visible. Installation switching waits, and a recovery-required answer appears in My Addons. |

Manage followed realms regression from 1.3.0, DEVICE 2026-11-24 at 4ff44c8.
With Manage open for five minutes through three auction data bursts (36
change events), the dialog did not change and made no account read, and
`tsm-catalogue.json` was not rewritten. Three close and reopen cycles within
20 seconds loaded the catalogue once. Unfollowing and following again
updated the list at once without a read, with real follows restored after.
B and Done returned focus to Manage. Unfollow left focus on Done. At
d191319, unfollowing a middle row focused the next follow, unfollowing the
last row focused the previous one, and one more burst left Manage still.

These rows require the final device run. This change was checked with lint,
formatting, typechecking, typed-fake tests and a build only. Layout, controller
navigation and Steam browser return have not been checked on hardware.

Recovery updater TLS verification is pending for both Deck and DroidDeck.
Before wiring the Recovery screen, probe a valid HTTPS release endpoint and
an endpoint with an invalid certificate in actual Decky Python on each.
Confirm certificate rejection and record whether the default trust store or
Decky's certifi bundle was needed. The read-only attempts on 2026-11-16 did
not run TLS in either runtime; the phone was unreachable and the Deck used a
frozen loader without a Python command interface.


## Spec 229 review regressions

Automated session tests hold engine responses through the typed fake. They
check that external installs block switching until the final list arrives,
that a previous installation's list cannot replace the current list, and
that a newly discovered recovery refusal shows recovery without an error
notification. The TradeSkillMaster module test checks installation keys and
addon-change refreshes. The Manage Follows component test checks a failed
refresh beside retained follows and a successful retry after QAM teardown.

On the Deck and DroidDeck, check that installation switching waits for a
file or TradeSkillMaster install to finish. In Manage Follows, interrupt the
connection, reopen the modal, and check that the old follows remain beside
the failure message. Restore the connection and choose Retry. Check that
closing the modal returns focus to Manage.

This code pass reaches automated checks and the build only, tiers T1–T3.
No visual, controller or hardware verification was performed. The #232 TLS
acceptance gap still needs evidence from actual Decky Python on both devices.

### TradeSkillMaster delayed sign-in reads

Start a status read and hold its answer. Start sign-in, close Options, then
finish sign-in. The next shared poll must still run, every view must show
signed in, and the browser must close once. Delivering the old answer must
not undo the result. Repeat with Cancel sign-in while a status read is held.
The cancel request must reach the engine, show signed out, clear loading and
stop the browser watcher. A late signing-in answer must stay ignored.

Automated coverage uses the typed fake engine and manual clock in
`src/tsmSignIn.test.ts` and `src/tsmModule.test.ts`. Real browser authentication
still needs the owner's credentials.

### TradeSkillMaster Ledger: pill bar and empty states (#311)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-311-1 | P1 | Passed (Deck, 2026-11-24) | Signed in, focus the TradeSkillMaster destination and press Right. Scroll the Auction data rows down and back up | Focus lands on Manage, not on the pills. The title row shows "TradeSkillMaster" on the left and the Auction data and Ledger pills on the right, with Auction data selected. It stays at the top of the pane while the rows scroll under it, and nothing shows above it. Once the rows scroll, a fade shows under it. Going up, the focused row never rests under the title row or its fade |
| LEDGER-311-2 | P1 | Passed (Deck, 2026-11-24) | Press Up to the pill bar, then Right, Right, Left, Left. Then press L1 and R1 from the bar | Right opens the Ledger. The second Right does nothing. Left returns to Auction data, and Left on it puts focus on the TradeSkillMaster destination row with the QAM still widened. L1 and R1 switch plugin tabs |
| LEDGER-311-3 | P1 | Passed (Deck, 2026-11-24); Right before the read finishes is unreachable on device | Open the Ledger, go back to the destination list, close and reopen the QAM, then enter the destination again with Right right away | The Ledger is still selected. Focus lands on its first row as soon as the records are read, and never stays on the destination list |
| LEDGER-311-4 | P1 | Passed (Deck, 2026-11-24); WoW running was simulated by a stand-in `Wow.exe` process | Open the Ledger with WoW closed, then with WoW running. Repeat in an installation without the addon, one where the addon is installed but no character has logged out yet, and one whose file has no records | "Recorded at last logout · …ago", plus "Log out or /reload to include this session" while WoW runs. The empty installations say "Install TradeSkillMaster to start recording" with no recorded line, "Nothing recorded yet" and "No sales, purchases or gold recorded yet". The Export row is disabled and says export arrives in the next update |
| LEDGER-311-5 | P1 | Partial (Deck, 2026-11-24): source off and on passed; signed out untested | Sign out of TradeSkillMaster and open the Ledger. Then turn the source off and on in Options | The Ledger works signed out, and Auction data offers sign-in. The destination disappears with the source and comes back with it. WoW's saved files are unchanged |
| LEDGER-311-6 | P2 | Passed (Deck, 2026-11-24) with a synthetic second account | In an installation with two WoW accounts, log out last on the account without TradeSkillMaster records. Then remove the addon folder but keep the other account's file | The Ledger shows the account with records, and its recorded time is that account's last logout. With the addon removed it still shows those records rather than asking to install the addon |
| LEDGER-311-7 | P2 | Partial (Deck, 2026-11-24): nothing in the Ledger opens a menu; dropdown and Manage menu return focus | Open the Ledger, move to its recorded line, open a dropdown menu or modal elsewhere in the QAM that rebuilds the panel, and return | Focus comes back to the Ledger's recorded line, not to the pill bar |

For automated coverage, `backend/tests/tsm-ledger-rpc.test.ts` drives
`tradeskillmaster.ledger` against fixture WTF trees, and
`src/tsmDestination.test.tsx` drives the pill bar, the kept view, entry
focus and the Ledger's lines with the fake engine.

### TradeSkillMaster Ledger: filters and figures (#312)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-312-1 | P1 | Passed (Deck, 2026-11-24) | Open the Ledger of an account with records and press Right into the pane. Scroll the figures down and back up | Focus lands on the first control: Account with several accounts, else Export. From the top come Account (only with several accounts), the Export ledger row, then Realm, Character and Period, then the recorded line as plain grey text. All of them scroll away with the figures; only the title row stays. Under the recorded line come the gold graph, a grid of Avg daily sales, Avg daily purchases, Top sale and Top purchase, then a table of Sales, Expenses and Profit with Total and Per day columns, each row one focus stop with its top item in grey under it |
| LEDGER-312-2 | P1 | Partial (Deck, 2026-11-24): picking another Character or Period not tried | From the graph press Up until the pills. Open Realm, Character and Period in turn, move through each list and pick an entry; open one more and press B. Press Left from Period, from Character and from Realm | Up passes the recorded line by, then lands on the filter row, Export, Account when shown, and the pills. Each list opens inside the pane, not as a Steam popup, with the current choice checked. A pick closes it, puts focus back on its button and updates the figures; B closes it the same way. Period lists 1D, 1W, 1M, 3M, 6M, 1Y, 2Y and All. Left moves Period to Character to Realm, and Left on Realm returns to the destination list |
| LEDGER-312-3 | P1 | Passed (Deck, 2026-11-24) against an independent calculation from the saved file (Classic Era, Soulseeker, All characters and one character, All, 1M and 3M); the in-game Dashboard comparison is untested | Log in on a realm, then log out. In the Ledger pick that realm and compare it with the in-game Dashboard (`/tsm`, Dashboard) seen on that realm, for All characters and for one character, with Period All and 1M | Rounded to the copper, these match the Dashboard: total, per day, top item and trend arrow of Sales and of Expenses; total, per day and trend arrow of Profit; Avg daily sales, Top sale and Top purchase. The Dashboard has no top profit item and no Avg daily purchases, so those have nothing to compare. Mail between your own characters, postage and repair bills never change a total. All realms can differ from the Dashboard, as ADR 0018 explains |
| LEDGER-312-4 | P2 | Passed (Deck, 2026-11-24) with a synthetic second account, before Export stopped taking focus; Right from Account and Export's text beside Account are untested since | In an installation with two WoW accounts, pick a realm and a character, then switch Account, then quickly pick Account and then Period before the figures change. Press Up and Down between the bar's rows, Right and Left from Account. Close and reopen the QAM | Account sits on the second row, left of Export, and Export's whole text is in view, on two lines if it needs them. Another account resets Realm to All realms and keeps the character only if that account has one with that name and realm. The quick second pick keeps the account picked first. Up and Down move between Account, the filter row and the pill bar; Right on Account stays there, since Export takes no focus; Left on Account returns to the destination list. The filters survive the QAM closing. With one account there is no Account filter and Export has the row to itself |
| LEDGER-312-5 | P2 | Passed (Deck, 2026-11-24) with a synthetic second account | With characters on two realms, one sharing a name with a character on the other realm, look at Character under All realms and under each realm | Under All realms each character carries its realm ("Hero - Silvermoon"); under one realm only that realm's characters show, by name. A character that only traded, without a gold log, is listed too |
| LEDGER-312-6 | P2 | See LEDGER-315-1 | Leave the Ledger open on Period 1D while WoW runs, then log out of the character | The figures include the session's sales and purchases |

`backend/tests/tsm-ledger-rpc.test.ts` asserts every figure rule of ADR 0018
with an injected clock, the filter choices and resets, and the rows the addon
drops or merges.
`src/tsmDestination.test.tsx` drives the filters and the figure layout with
the fake engine.

### TradeSkillMaster Ledger: gold graph (#313)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-313-1 | P1 | Passed. DEVICE, Deck, 2026-11-24. The D-pad moved from the recorded line to Gold to the grid and back. The chart had one focus stop. Rechecked with the axes on 2026-11-25: Down from Period reached Gold, then the grid, and Up came back the same way. | Open the Ledger of an account with gold logs and press Down from the recorded line through the figures, then back up | The gold graph sits between the recorded line and the grid of averages: a line under "Gold" with its axes, then 52-week high, 52-week low and Daily change. The graph is one focus stop, and Down moves on to the grid |
| LEDGER-313-2 | P1 | Partial. DEVICE, Deck, 2026-11-24. A Forever fixture matched the expected balance steps and all three summary values for All and 1M. The live Dashboard comparison still needs a player login. The rounding note still needs a Retail installation with gold history. | Log in on a realm and log out. In the Ledger pick that realm, then All characters and one character, with Period All and 1M, and compare with the in-game Dashboard's graph and summary on that realm | The line has the Dashboard graph's shape over the same days. 52-week high, 52-week low and Daily change match the Dashboard's 52W HIGH, 52W LOW and DAILY CHANGE. On Retail the line moves in steps of 1,000 g, as the addon records it, and a note under the line says "Retail records your gold in steps of 1,000g". Other games show no note. Connected realms and the region-wide option can make one realm differ, as ADR 0018 explains |
| LEDGER-313-3 | P2 | Partial. DEVICE, Deck, 2026-11-24. A Forever fixture showed the bank on every test realm and the guild on its own realm. Each selection graphed its own balance and showed zero trading figures. The Retail setup remains to be checked. | On Retail, with a guild a character leads, open Character under All realms and under each realm. Pick Warband bank, then the guild | Character lists the characters, then Warband bank under every realm, then each guild under its own realm. Picking Warband bank or a guild graphs only its gold, and the grid and the Sales, Expenses and Profit panels show zero |
| LEDGER-313-4 | P2 | Passed on Forever and Classic Era. DEVICE, Deck, 2026-11-24. On Forever, the trading-only character and the empty Warband bank each showed one "No gold history" focus stop before the figures. Classic Era exposed no bank in the engine response. Retail remains to be checked. | Pick a character that traded but never logged gold. On Forever, pick Warband bank before the Warband bank has a logged balance | The graph's place says "No gold history" and is one focus stop; the figures still follow. Warband bank is listed on Forever and Retail even before it logs a balance, never on Classic Era |
| LEDGER-313-5 | P2 | Passed. DEVICE, Deck, 2026-11-25, Forever and Classic Era, with All, 1Y, 1M, 1W and 1D. The in-game comparison is untested. See `docs/hardware/2026-11-25-ledger-axes/`. Rechecked 1D the same day: hours every six hours (18:00, 00:00, 06:00, 12:00) on both. | Open the Ledger of an account whose gold spans a few weeks. Pick Period All, then 1W and 1D, and compare each with the in-game Dashboard's graph at the same period | Gold amounts sit left of the line on faint gridlines at round amounts, as in game. The plot reaches past the highest balance, and a gridline shows only where it has room: gold from 0g to 4g gets gridlines at 0g, 2g and 4g. Dates sit under the line, picked by how much time 92 px of the plot covers: months above 14 days, days above 2 days, weekdays above 4 hours, else hours. In the QAM's plot of about 430 px that gives days ("10 Nov") over a few weeks, weekdays over a week and months over a year. A day or less always shows hours, every six hours in the QAM ("14:00", "20:00"), though the game shows hours there only on a wider plot. No label overlaps another or runs past the graph's edges |
| LEDGER-313-6 | P2 | Passed. DEVICE, Deck, 2026-11-25. Every real period was green. Red was seen on a 1M result reversed in memory, since no selection on the Deck loses gold. | Open the Ledger with a period where gold ended higher than it started, then one where it ended lower | The line and the fill under it are green when gold ended at or above its start, and red when it ended lower, the same colour the in-game graph uses for that period |
| LEDGER-313-7 | P2 | Not run. The Deck has no Retail installation (2026-11-25). | On Retail, open the Ledger of an account with sales and purchases and compare the figures with the in-game Dashboard at the same period | Daily change, Top sale and Top purchase show whole gold. The 52-week high and low and the Sales, Expenses and Profit totals and per-day amounts show no copper from 1g on. Every figure matches the Dashboard's. Classic Era and Forever keep their copper |
| LEDGER-313-8 | P2 | Passed. DEVICE, Deck, 2026-11-25, Forever 1W and Classic Era 1Y, with Sales at 1,618g 48s 44c uncut. | In the narrow QAM, pick Period 1W on an account with sales and purchases in both this week and last, including a total of 1,000g or more | Sales, Expenses and Profit each show the same trend arrow beside Total and beside Per day, as the in-game Dashboard does. Neither column cuts off its amount |

The Deck ran `f7d2711` from `feat/308-ledger`. The local frontend
and engine files matched the Deck copies. Their SHA-256 hashes start with
`295b6146` and `d8d49690`.
The test used the selected Forever installation and a temporary synthetic
account there. In the fixture's Silvermoon realm, the All characters
balance rose from 10,000 to 13,700 copper and the single character's
balance rose from 1,000 to 3,000 copper. Both periods returned the expected
52-week high, low and daily change. The test removed the temporary account,
returned the filters to All, and restored auto-update. The tested build
stayed installed. The test left the running WoW session alone.

`backend/tests/tsm-ledger-rpc.test.ts` asserts each gold rule against the
addon with an injected clock: the sum and carry-forward, zero before a log's
first point, the sampling, the 52-week High and Low, the daily change, the
balances the addon drops on load, and guilds it stops counting.
`src/tsmDestination.test.tsx` covers the graph's place, its single focus
stop, its axes and "No gold history". `src/tsmGoldAxes.test.ts` checks the
axes against the addon's rules: the padded gold range, gridline spacing,
the gold label format, and the month, day, weekday and hour dates.
`src/tsmLedgerMoney.test.ts` checks Retail's rounding, and
`src/tsmDestination.test.tsx` the line's colour and the rounded figures.

### Sign-in and key-entry keyboard dismissal

With Steam's keyboard open, complete or cancel TradeSkillMaster sign-in.
The keyboard closes, and completed sign-in returns to Options. Closing
Options to open the browser must keep the shared sign-in poll running.
Save a valid CurseForge key, dismiss key entry with Close or B, and close
the view externally. Each exit closes the keyboard. A rejected key keeps
entry open for correction. Deterministic tests cover terminal sign-in
states, key save, explicit close and unmount. Human keyboard verification
on the Deck remains required.

### TradeSkillMaster Ledger item names (#314)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-314-1 | P1 | Partial. DEVICE, Deck, 2026-11-24, automated D-pad and DOM probes. All three panels showed names and fell back to item strings after cache corruption. A long name wrapped within a 300 px row. The signed-out hardware pass remains open. | Open the Ledger while signed out of TradeSkillMaster. Pick a realm and period with known top items. In a temporary test account, try the same records with a missing or corrupt item cache | Sales, Expenses and Profit show the cached names. Long names wrap within the panel. With no usable cache, the same figures appear with item strings such as `i:2589` |

The RPC tests use three public item names from the Deck's Classic Era
legacy cache and the original encoded item cache from TSM 4.15.9 on
Forever. The modern fixture holds 7,569 item metadata rows. It includes
only the `TSMItemInfoDB.data` literal. The destination test checks the
names on all three panels.

The Deck test used a temporary Forever account with synthetic trades and
the real modern item cache. A corrupt cache kept the same earned, spent
and profit totals. The Deck also returned names from the real Classic Era
legacy cache through RPC. The frontend and engine hashes start with
`e07247ed` and `412de91d`. The test removed the temporary account, restored
auto-update, and left the tested build installed.

### TradeSkillMaster Ledger live freshness (#315)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-315-1 | P1 | Pass. DEVICE, Deck, 2026-11-24. Three fixture saves produced one visible update 330 ms after the last save. The earned total changed from 1g to 4g, the recorded line changed to just now, and focus stayed on the line. In a real Forever session on build `afaa82d`, the owner logged out to character selection. The Ledger showed the logout save's time and the hint "Log out or /reload to include this session". After WoW exited, the hint was gone. | Make a trade with TradeSkillMaster installed. Start a logout countdown outside a rested area, then open the QAM on the Ledger before it finishes. Keep the Ledger open through character selection. Then quit WoW | The recorded time and figures update within a few seconds. The logout or reload hint stays while WoW is at character selection and goes away when WoW closes |

The Deck test used a temporary Forever account and replaced its saved file
three times while the Ledger stayed open. The frontend and engine hashes
start with `ae368baf` and `f8d6aef0`. The test removed the fixture, restored
auto-update, and left the build installed. The engine tests cover storage
recovery, debounce timing and game start and stop.

In the live session the QAM was closed at the logout save, so that check
shows the result, not the update arriving. The recorded time on screen, in
the engine and on the saved file was the same to the millisecond. Exit game
from the Steam menu closes the QAM within about 4 seconds, so nobody can see
the hint clear while the Ledger stays open. When the Ledger opened
again, it showed no hint, and the engine reported the game stopped.

### TradeSkillMaster Ledger all items (#316)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-316-1 | P1 | Passed. DEVICE, Deck, 2026-11-24, commit 19a6993, pad, DOM probes and a focus recorder. Recheck of the two findings from afaa82d. With 55 items for one realm, all characters and period All, the dialog was 806 px wide on the 854 px screen. The list was scrolled to the top, with the filters line at y 114 inside the view. Focus went to "Reading Ledger items…", then 40 ms later to the first item, and never to Close. Earned, Spent and Net stayed on one line in 139 px columns, with no cell overflowing on page 1. Next page showed the other 15 items and focused the first of them. Previous page focused the first item, and B returned focus to All items (55). On a realm with only gold history, All items (0) showed "No items bought or sold for these filters", and B returned to it. The counts for 1D and for a character without trades, the order, and the absence of transfers and fees are from the afaa82d run | Select a realm and period with more than 40 traded items. Press A on All items below Profit. Scroll to Next page and press A. Go back with Previous page, then press B. Repeat with a filter that has no trades | The row counts the items bought or sold for the selected filters. The modal spans the screen inside Steam's modal padding and names the opened filters above the list, in view when it opens. Focus lands on the first item once the items arrive, never on Close. Earned, Spent and Net fit beside the item names. Items are ordered by earned plus spent, highest first. Each item is one focus stop, and turning a page focuses its first item. Transfers and fees are absent. A filter with zero trades shows an empty message. B returns focus to All items |

The RPC tests cover a four-realm fixture with 55,000 items per realm and
check the JSONL reply against the bridge limit. They also follow pages
with long UTF-8 names to the end and check that a missing account, realm
or character leaves the opened scope empty. The destination test checks
page focus, the frozen filter header after a save and focus on return.
It also holds the first page until the dialog has taken focus and checks
that focus moves to the first item, that the dialog carries the
full-width class, and that re-picking the shown account keeps Realm.

The Deck test used a temporary Forever account with 55 traded items, the
real modern item cache, and income and expense entries for money
transfers, postage and repairs. None of those entries appeared in the
list, and the 55 rows matched the expected order. The frontend and engine
hashes start with `1758d9d8` and `ece09dac`. The test removed the account,
restored auto-update, and left the tested build installed.

### TradeSkillMaster Ledger export (#317)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-317-1 | P1 | Passed. DEVICE, Deck, 2026-11-24, commit 19a6993, pad, DOM probes, toast capture and the ZIPs copied back. The Ledger showed realm Ravencrest, character Fixturemain and period 1W. Export read "Choose folder…" and took focus, and Left went to Account. The picker opened in /home/deck/Documents, and Use this folder put focus back on Export. The toast read "Exported TradeSkillMaster records" with "Saved to /home/deck/Documents/TSM_Ravencrest_2026-11-24 (1).zip". That was the second export; the toast for the first arrived after the capture had ended. TSM_Ravencrest_2026-11-24.zip held the six CSVs from Sales to Cancelled, each with a BOM. The four files with items had itemName after itemString, matching the cached names. Every record of the realm was there: 52 sales, 14 buys, 2 income, 3 expense, 2 expired and 1 cancelled, including Zoë's rows outside the shown filters. LibreOffice Calc 26.8 opened all 12 CSVs of the All realms ZIP. Converted to xlsx and back, no cell differed, and Ë, é, ã, Ç, Å and ü were intact. All 950 files under each flavour's WTF hashed the same before and after, and so did the fixture account's file. In an engine-only RPC run on the Deck with HOME pointing to an empty folder, tradeskillmaster.ledgerExportFolder answered HOME/Documents and created it. The owner's Documents folder already existed | Open the Ledger of an account with records on a realm. Pick that realm, a character and a period. Move to Export and press A. In the folder picker, choose Documents. Copy the ZIP to a computer and open each CSV in a spreadsheet | Export reads "Choose folder…" and is a focus stop; Left from it goes to Account when there is one. The picker opens in `~/Documents`, which exists even if it didn't before. Closing the picker returns focus to Export. A toast says "Exported TradeSkillMaster records" with the file's path. The ZIP is `TSM_<realm>_<date>.zip` with six files, `TSM_<realm>_Sales_<date>.csv` through `Cancelled`. Each opens in a spreadsheet with accented letters intact. Files with items have an itemName column after itemString that holds item names. The files hold every record of the realm, whatever the Character and Period filters showed. WoW's saved files are unchanged |
| LEDGER-317-2 | P2 | Partial. DEVICE, Deck, 2026-11-24, commit 19a6993, pad, DOM probes, toast capture and the ZIPs copied back. All realms wrote TSM_2_Realms_2026-11-24.zip with six files for Aggra (Português) and six for Ravencrest. The entry names carry the UTF-8 flag. A second Ravencrest export in Documents wrote TSM_Ravencrest_2026-11-24 (1).zip. Two All realms exports to a folder on the SD card wrote TSM_2_Realms_2026-11-24.zip and then the same name with (1). After the first of them, the engine's start folder was the SD folder, and a later picker opened there. An export to a read-only folder in Documents toasted "Couldn't export TradeSkillMaster records" with "No permission to write to that folder". The folder stayed empty, hidden files included. The engine logged EACCES on the hidden temporary file. Cancelling with B put focus on Export, wrote no file and showed no toast within 8 s. On Silvermoon, a realm with only gold history, Export read "Nothing to export yet", and Right from Account did not move. The Deck test did not cover an account with no records, or a failure after the temporary file exists, such as a full drive. The RPC tests cover that failure | Pick All realms and export again. Export twice to a folder on an SD card. Then export to a folder on a full or read-only drive, such as a write-protected SD card. Cancel the picker once. Pick a realm that has only gold history | The second export starts in the folder the first one went to. All realms writes `TSM_<N>_Realms_<date>.zip` with six files per realm, and a second export on the same day adds ` (1)` to the name instead of replacing the first, on the SD card too. The failed export toasts "Couldn't export TradeSkillMaster records" with the reason and leaves no file behind, hidden temporary files included. Cancelling writes nothing and shows no toast. With no records, or on a realm with only gold history, Export is disabled, says "Nothing to export yet" and takes no focus |

The RPC tests export a fixture with the recorded item cache into a
temporary folder and read the ZIP back with the backup ZIP reader. They
check entry names, the BOM, the itemName column and row counts, for one
realm and for all realms. They also check that commas leave item names,
that unsafe realm names become safe file names, and that two realms with
the same safe name get different files. A realm with only gold history
has nothing to export, and the engine refuses it. A write failing after
the first CSV leaves no file, and so does a failed publish, with hard
links or without. An export never replaces a file, even one created
while it publishes. It removes the temporary files an interrupted export
left and no other file. The tests also check the picker's start folder.
The destination test checks the start folder, the remembered folder, the
request's realm, both toasts and focus on Export. It also checks that
Export reads "Exporting…" while it runs and ignores presses until it
ends, and that the panel logs a start folder the engine can't give.

The Deck test used a temporary Forever account, WDLEDGER317. Ravencrest
had the 55 traded items and the real modern item cache, with players
Fixturemain and Zoë, and Aggra (Português) had four records. Silvermoon
had only a gold log. The frontend and engine hashes start with
`d18edae0` and `cdc45a3e`. The engine build hashed `669e8430` before patchelf. The test removed
the account, the exported ZIPs, the read-only folder and the SD card
folder. It restored auto-update and left the tested build installed.
The remembered export folder still names the deleted SD card folder,
because `settings.set` can't write it. The Export picker falls back to
Documents. Unzip 6.0 on the computer showed the Português entry names
garbled because it ignores the UTF-8 flag. Python and LibreOffice read
them correctly.

### TradeSkillMaster Ledger review polish (#319)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-319-1 | P1 | Passed (Deck, 2026-11-24, recheck) | Open the Ledger with records and look at its top. Measure the Realm, Character and Period buttons, then open each menu | Period's button fits inside its segment and the pane, with "All" and its arrow in view. The filter row sits 8 px under the row above it, as the rows sit apart from each other. In every open menu the labels start at the item's left padding and the check mark sits at the item's right edge, clear of the label. The Period menu shows its items whole |
| LEDGER-319-2 | P1 | Passed (Deck, 2026-11-24) | In Get Addons open Popular, then open its Source and Category menus | The labels start at the item's left padding and the check mark sits at the item's right edge, as in the Ledger's menus |
| LEDGER-319-3 | P1 | Passed (Deck, 2026-11-24) | Look at every amount in the Ledger and in All items, with a period that has a loss | Each coin is in its own colour: gold yellow, silver grey, copper orange, with lowercase g, s and c. A loss keeps the coin colours behind a red minus sign. All items shows "–" where an item earned or spent nothing |
| LEDGER-319-4 | P1 | Passed (Deck, 2026-11-24, recheck); battle pets not tried, the installation has none | Open All items on an installation with items. Scroll down, press R2 and L2, then press A on an item. Leave the browser with B, open the QAM and press A on All items | The column labels stay at the top while the items scroll under them. R2 loads the next page and L2 the previous one, and the footer names both while they apply. Items the addon never named show "Item" and their ID. A closes All items and opens the item's Wowhead page for this game in Steam's browser, with the QAM closed. Back in the Ledger, A on All items reopens the list on that page with focus on that item. A battle pet has no A action |
| LEDGER-319-5 | P2 | Partial (Deck, 2026-11-24): descriptions passed; Export not pressed, no-records state not set up | Open the Ledger with only gold history, then with records for one realm, then All realms. Press A on Export | Without records the Export ledger row says "Nothing to export yet" and its button is disabled and no focus stop. With records the description names the realm shown, or All realms, followed by "every character and period", and A on Export opens the folder picker |

The engine tests check the Wowhead section for every client and version
in `backend/tests/tsm-wowhead.test.ts`. The frontend tests in
`src/tsmDestination.test.tsx` check the links, the item names, the
trigger paging, the coin colours and the table.

### TradeSkillMaster Ledger: sort All items (#323)

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-323-1 | P1 | Passed except the bell, which the owner still has to hear. DEVICE, Deck docked, 2026-11-25, recheck at 0f8dfc8 (`docs/hardware/2026-11-25-ledger-323/`). The first run at e96241e found that focusing the header from a scrolled list jumped the list to the top. The fix writes the list's place back in the same task, and no frame showed another position | Open All items with more than 40 items. Press Up from the first item, move along the header with Left and Right, and press A on Earned three times. Press Y on an item further down, then press A on Item. Turn a page with R2 from the header, then press Down and Up | Up reaches the header. Left and Right stop at Item and Net, and Steam rings its bell once there and on Up from the header. Focus stays on Earned after each A. The first A sorts highest first with a down arrow, the second lowest first with an up arrow, and the third returns the usual order with no arrow. Every A shows page 1 scrolled to the top. Y lands on the sorted column. Item sorts A to Z, with unnamed items last. The header stays at the top while the items scroll, and focus never lands under it. Down from the header goes to Previous page, and Up from Previous page comes back |
| LEDGER-323-2 | P1 | Passed. DEVICE, Deck docked, 2026-11-25, e96241e: Sold ▼ page 2 came back on the same item; after B the next open was in the usual order | Sort All items by Sold, press A on an item to open it on Wowhead, go back and press A on All items. Then close the list with B and open it again | The list comes back sorted by Sold, on the same page with focus on that item. After B, the next open is in the usual order |
| LEDGER-323-3 | P1 | Passed with limits. DEVICE, Deck docked, 2026-11-25, recheck at 0f8dfc8. Handheld width was simulated at 807 px. Epic, legendary, artifact and heirloom were set in memory, since the Deck has none. Each row paints its own `#23262e` and the focused row `#383a41`. The first run's rare and epic reached only 3.7:1 there and were lightened to 4.53:1 and 4.55:1 | Open All items with items of several rarities and with the largest amounts the account has. Record the widest row. Focus a rare, an epic and a legendary item | Item, Sold, Earned, Bought, Spent and Net fit the dialog. Every amount stays on one line in gold, silver and copper, and long names wrap instead. Names show their rarity colour and read clearly on the dialog. A poor, rare, epic or legendary name turns white while its row has focus |

The engine tests in `backend/tests/tsm-ledger-rpc.test.ts` check the
Sold and Bought counts, quality from the item cache and from battle pet
item strings, and every sort in both directions across pages. The
frontend tests in `src/tsmDestination.test.tsx` check the header's focus,
the sort cycle, the Wowhead round trip and each colour's contrast.

### TradeSkillMaster Dashboard and Ledger pills (PR #318 review)

The owner asked for the in-game tab names. The figures view became the
Dashboard, and the All items modal of #316, #319 and #323 became the Ledger
pill. These cases replace the modal's steps in LEDGER-316-1, LEDGER-319-4
and LEDGER-323-1 to LEDGER-323-3. Their results above describe the modal.

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-PILL-1 | P1 | Passed. DEVICE, Deck docked (QAM page 855 px, pane 507 px, the handheld width), 2026-11-26, 98bc53a (`docs/hardware/2026-11-26-ledger-pills/`). Title and three pills on one line, none cut; Right on Ledger `no change`; Left from Auction data reaches the destination list | Open the TradeSkillMaster destination on the handheld screen and look at the title row. Move along the pills with D-pad Left and Right | The title row reads TradeSkillMaster with three pills on one line: Auction data, Dashboard, Ledger, none cut off. Right on Ledger stops, and Left on Auction data returns to the destination list |
| LEDGER-AGE-1 | P2 | Passed. DEVICE, Deck, 2026-11-29, ab115e5 ([Evidence](hardware/2026-11-29-ledger-refresh/README.md)). Two sales written to expire 75 s after the fixture write stayed listed through the first minute poll, then the next poll updated the count, amounts, order and Dashboard total with no later file write. Switching Dashboard and Ledger added no reads. Automated manual-clock and saved-file tests cover the same rules | Keep Ledger open on 1D, sorted by Earned, while a sale crosses the one-day boundary without a file save. Switch Dashboard and Ledger immediately after the refresh | The next minute refresh updates the item count, amounts, rows and order together. Immediate switching adds no reads |
| LEDGER-PILL-2 | P1 | Passed. DEVICE, Deck docked, 2026-11-26, 83f06a3 (`docs/hardware/2026-11-26-ledger-pills/`, recheck). With realm Normal, switching Dashboard and Ledger twice each way on page 1, then again on Sold ▼ page 2, made no `tradeskillmaster.ledger` or `ledgerItems` call. "Reading Ledger items…" never showed, and the rows were there at once on the same page | Open the Dashboard with records. Pick a realm, then switch to the Ledger and back | The Dashboard shows the filters, the recorded line, the gold graph and the figures, with no Export and no All items row. The Ledger shows the same realm, then Export, the item count and the list. Switching reads nothing again |
| LEDGER-PILL-3 | P1 | Passed. DEVICE, Deck docked, 2026-11-26, 1c3101a (second recheck). Each name sits on its own line, with its figures under it; no name breaks mid-word, no value is cut and every amount stays on one line. Unsorted, each number label's text ends within 0.01 px of its values and the Item label starts with the names. Sorted by Sold (▼ before the label) and by Item (▲ after it), the labels line up the same and --wowdeck-ledger-items-tracks stays the same. The header sticks under the title row with no gap, and its fade shows only once rows scroll under it | On the Ledger with more than 40 items, at handheld width, look at a page of items. Scroll down with the D-pad | All six columns fit the pane without cutting a value. Each row shows the item's name on a line of its own, broken only between words, with its five figures under their labels. The header's labels line up with the row values. The column header sticks right under the title row with no gap and no row showing between them, and its fade shows only once rows scroll under it |
| LEDGER-PILL-4 | P1 | Passed. DEVICE, Deck docked, 2026-11-26, 83f06a3 (recheck with the taller rows; first pass 98bc53a). Up reached the header with no scroll. Sold ▼ and R2 to page 2 worked. Compact Shotgun opened `wowhead.com/forever/item=4577/compact-shotgun`. Back in the QAM, Right landed on Compact Shotgun on Sold ▼ page 2, and entering again landed on Export | On the Ledger, press Up from the first item, sort by Sold, press R2, then press A on an item. Leave the browser with B, open the QAM, go to the TradeSkillMaster destination and press Right | Up reaches the header without the list jumping. The sort and the page work as in LEDGER-323-1. Wowhead opens the item. Back in the QAM the Ledger shows, sorted by Sold on page 2, and entering the pane lands on the item opened. Entering again later lands on the first control |
| LEDGER-PILL-5 | P2 | Passed. DEVICE, Deck docked, 2026-11-26, 98bc53a. Y at scrollTop 598 landed on "SOLD ▼" with the list held at 598; Left went to Item, then to the destination list | On the Ledger, focus an item far down the page, then press Y and Left along the header to Item, then Left again | Y lands on the sorted column without the list jumping. Left on Item returns to the destination list, as Left does from any other Ledger row |
| LEDGER-PILL-6 | P1 | Passed. DEVICE, Deck docked, 2026-11-26, ade0e08 (`docs/hardware/2026-11-26-ledger-pills/`, "Wowhead back"). B in Wowhead opened the QAM on Get Addons, widened, focus on the item, page 2, Sold ▼, 0.6 to 0.8 s after Steam's back (five round trips). Right from the destination then gave Export. After the Steam button and Home the QAM stayed closed; reopening landed collapsed on the nav bar, and TradeSkillMaster, Right gave the item once. L1/R1 and B normal afterwards. One B in six never left the browser (no history POP) | On the Ledger, sorted by Sold on page 2, press A on an item. In the browser, press B. Then open an item again and leave the browser with the Steam button and Home instead | B opens the QAM again on Get Addons, widened, with focus on the item opened, on page 2 sorted by Sold. After Home the QAM stays closed; the next visit lands collapsed, and entering the TradeSkillMaster destination lands on the item once |

`src/tsmDestination.test.tsx` checks the three pills, Export only on the
Ledger, the shared empty states, the page kept across views, the Wowhead
round trip landing once, the sort kept across views and filters, and the
header's fade.

### Ledger item icons (#335)

Each Ledger row shows the item's icon, read from the game's own files when
the page shows and never saved. Not run on a device yet.

| ID | Priority | Result | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-ICON-1 | P1 | | On a Battle.net install, open the Ledger with more than 40 items and look at the first page, then press R2 | Each item with a cached icon shows the icon as in game, left of its name and figures. The figure columns still line up under their labels. Rows without an icon keep the same name position. The next page shows its icons too, without a pause for the first page |
| LEDGER-ICON-2 | P1 | | Open the Ledger on an install that Battle.net does not manage and that has no `.build.info`, or for items the addon never cached | The rows show no icon and take no room for one: names start at the left as before |
| LEDGER-ICON-3 | P2 | | Open the Ledger right after the engine starts and time the first page's icons, then switch pages and views | The first page's icons appear within about a second. Later pages show their icons at once. Nothing under the plugin's data folder or the WoW folder grows |

`backend/tests/casc-textures.test.ts` checks the game-file reader on a
storage written from scratch: BLTE chunks, the newest index of each bucket,
encoding pages, root blocks by locale and flags, each texture encoding and
mipmap choice, and the PNG output. `backend/tests/tsm-ledger-rpc.test.ts`
checks the rows' icon IDs and the icon method. `src/tsmDestination.test.tsx`
checks that the slot holds while icons read and goes when none come.

### Ledger focus insets (#355)

| ID | Pri | S | Steps | Expected |
| --- | --- | --- | --- | --- |
| LEDGER-INSET-1 | P2 | Passed, DEVICE 2026-11-30. See `docs/hardware/2026-11-30-ledger-insets/report.md` | Open the Ledger with records and run `node tools/deck-ui/audit-view.mjs QuickAccess`. Repeat with icons, without icons, and with a wrapping item name. Focus a header, sort, and scroll through the rows | All six headers and every item row keep text and icons at least 6 px inside their focus highlight. No audit findings at the top of the list; no INSET findings when scrolled. Rows passing behind the sticky header can produce TOUCH findings. Columns stay aligned and the sticky header stays below the title |
