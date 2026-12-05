# Battle.net setup on kaptan, 2026-12-02

Two runs on kaptan. The first run (e3216fa) found that a fresh Battle.net setup failed before the installer step: Proton could not create `pfx.lock` because the shortcut's compatdata folder did not exist yet. Commit a7aa376 makes the engine create that folder. The second run (a7aa376) passed every check: a fresh setup took 91.7 s with no window in Game Mode, Try again recovered from a failure, and Steam reused the prefix the engine made.

The test runs on kaptan only. The Steam Deck and DroidDeck were out of scope.

## Build and method

- Target: kaptan, Jovian NixOS, Game Mode. WoW was not running before testing or at cleanup. No Battle.net sign-in was attempted.
- Branch `feat/370-battlenet-setup`, commit `e3216fabfc6b6f3263d2a9c326c21c9d4ca821a5`, PR #383, subspec #370. Engine changes included.
- Build/deploy source: `/home/sigurdb/project/wowdeck-370`. No tracked files edited, no commits or pushes. The main checkout was only read.
- Used the deck-test skill's kaptan runner, copied to `/tmp/wowdeck-370-test/deck.mjs`, with its source root/imports changed to the feature checkout. `DECK_TEST_TARGET=kaptan`, SSH `sigurdb@kaptan.local`, CEF tunnel 18081/9223.
- The first `up --engine` failed locally because backend dependencies lacked `fflate`. `nix develop -c bun install --frozen-lockfile` in `backend/` installed the locked dependencies; a second `up --engine` succeeded. No lockfile changed.
- Deployed backend reports 1.4.0. Engine PID changed 15658 → 16336. Backup: `/var/lib/decky-loader/data/wowdeck/test-backups/2026-12-02-134317-2540368`.
- Installed hashes: engine `90073fb75f97a4c3645ecb2f759f2f858b223e74d66110fad46ba0db3e9b9fd0`; frontend `c07fc47f41a3617be9d763c58271e8df09c886afdc77e03df651443bde5041c5`; main.py `883f94cc4b5919fa5bc3b97688e76012913bbc0b71845c49f0a53afdb962001b`. Frontend/main.py hashes matched local build files. Engine hash identifies the deployed Nix-loader-patched binary.

All observations below are DEVICE, 2026-12-02. UI means production React views/stores mounted by a throwaway frontend; RPC means calls to the deployed engine. The #372 wizard is absent, as expected for this branch.

## Results

| Claim | Result | Evidence and limit |
| --- | --- | --- |
| 1. E-16 / #379: shortcut, read-back, Experimental, restart persistence, launcher target | passed | UI + RPC + SSH. Production `battleNetShortcut.create` returned success for test shortcut 2988580302 (`Battle.net prefix test 370`). Library overview had the same name and `visible_in_game_list:true`. The saved exe/startDir were quoted paths into that appid's prefix, ending in `Battle.net Launcher.exe`; no placeholder remained. `config.vdf` mapped it to `proton_experimental`. Read-back still found it after Steam restart. |
| 2. #380: create prefix through steam-run; Steam reuses it | failed | RPC `install.createPrefix {"appId":2988580302}` returned `prefix_failed`, `Proton exited with code 1`. Fresh setup failed the same way for appids 3023520074 and 3707465097. The engine environment lacks steam-run on PATH, but `/run/current-system/sw/bin/steam-run` exists and is executable. The exact command succeeds when the directory exists; see bug below. Steam reuse of a prefix created by the engine is pending, because the engine created none. |
| 3. E-17 / #381: fresh invisible setup, fetch, finish detection, stop, registration | failed | UI + RPC. Five steps appeared, then Windows-file preparation failed. Attempt 3023520074 took 5.260 s from engine shortcut-running event to completion; its prefix step took 5.231 s. The later new-choice attempt took 4.728 s. No installer, launcher or registered prefix resulted. Installer host/path/readability, Battle.net process finish matching, headless window behavior during installation, runtime-container shutdown and the ~78–90 s successful duration are pending, blocked before the installer step. |
| 4. E-18: plain error, clean failure, restore and Try again completes | partial | UI + RPC + SSH. Temporarily renamed Proton Experimental. Appid 2938141385 failed with `proton_missing`; view showed "Couldn't set up Battle.net", the plain explanation, Desktop Mode alternative and Try again. Failed prefix and shortcut were gone and no prefix was registered. Restored Proton; controller A on Try again started appid 3023520074 and showed five steps, but failed with the separate #380 bug. Successful retry remains failed/blocked. |
| 5. E-19 / #382: existing Battle.net once/preselected; new row shows steps | partial | UI + RPC + SSH. E-17 produced no Battle.net, so its requested fixture could not be used. Preserved pre-existing `World of Warcraft Classic` appid 3434826859 instead: listing returned it exactly once and the view checked it. `~/.steam/steam` resolves to `~/.local/share/Steam`. Controller A on "Set up a new Battle.net" showed all five production setup rows. Repeating against an E-17-created Battle.net remains pending. |
| 6. E-20: zero Battle.nets skips choice, kaptan only | passed | UI + RPC + SSH. Listed all Battle.net directories; only the Classic prefix had one. Renamed that directory temporarily. RPC returned `battleNets:[]`, production choice `current()` returned `{kind:"new"}`, and the view showed no existing/new choice rows. The idle setup body was empty; the #372 caller is responsible for starting the new path. Restored the folder. DroidDeck was outside this run. |

### Evidence index

- Shortcut creation: [prefix-shortcut.log](evidence/prefix-shortcut.log). Library overview: [library.log](evidence/library.log). Read-back after first restart: [readback-after-restart.log](evidence/readback-after-restart.log). Config before/after: [mapping-before.log](evidence/mapping-before.log), [mapping-after.log](evidence/mapping-after.log).
- Steam restart used `SteamClient.User.StartRestart(false)`. Two restarts occurred: the first read-back succeeded, then a second recorded process identities explicitly. [steam-before.log](evidence/steam-before.log) and [steam-after.log](evidence/steam-after.log) show the active Steam process changing 17609 → 19082 (the older 2573 process remained). Restart commands caused expected transient CEF failures; the subsequent choice tests ran after reconnection. The immediate read after the second restart was too early and failed; the first restart's read-back establishes persistence.
- Failure UI: [missing-proton.png](missing-proton.png), [failure.log](evidence/failure.log), [failure-cleanup.log](evidence/failure-cleanup.log). The latter's generic byte search found the preserved Classic launcher in another user's VDF; it is not evidence of a leftover failed shortcut. Final cleanup checks appid records directly.
- Real controller retry: [retry-pad.log](evidence/retry-pad.log). `seek … --enter` alone initially left the view unchanged; controller A triggered the actual retry. This is a test-driver observation, not filed as a product bug.
- Structured engine logs: [engine-steps.log](evidence/engine-steps.log), including `{"component":"install","step":"prefix","appId":3023520074,"outcome":"prefix_failed"}` at 14:44:49 and the independent failure for 3707465097 at 14:47:27.
- Progress during retry: [run-000.png](run-000.png), [run-001.png](run-001.png), [run-002.png](run-002.png), [timeline.jsonl](timeline.jsonl). Samples were two seconds apart and show prefix preparation then failure. These capture the QAM document, not every compositor surface; they cannot prove the unexecuted installer stayed invisible.
- Existing choice with green check: [choice.png](choice.png), [choice.log](evidence/choice.log). New row/controller steps: [new-setup-steps.png](new-setup-steps.png), [new-choice.log](evidence/new-choice.log), [final-store.log](evidence/final-store.log).
- Zero listing: [no-battlenets.png](no-battlenets.png), [empty-choice.log](evidence/empty-choice.log).
- Environment, hashes, cleanup: [runtime-env.log](evidence/runtime-env.log), [device-final.log](evidence/device-final.log), [final-cleanup.log](evidence/final-cleanup.log), [restore.log](evidence/restore.log), [down.log](evidence/down.log).

## Confirmed bug: fresh compatdata directory is missing

Blocks #380 and #381, including successful retry in E-18. Reproduced twice through production setup, and independently through `install.createPrefix`.

1. Create a real shortcut using production `battleNetShortcut.create`.
2. Leave its `steamapps/compatdata/<appid>` absent, which is normal before Steam first launches it.
3. Call `install.createPrefix` for that appid, or start the production new-Battle.net flow.
4. Observe `prefix_failed`, `Proton exited with code 1`. The UI says "Couldn't prepare Windows files for Battle.net."

The engine's `InstallWow.#makePrefix` delegates to the prefix runner without creating compatdata. A diagnostic invocation reproduced the runner's command, using the engine's retained environment and the absolute steam-run path:

```text
/run/current-system/sw/bin/steam-run \
  <Steam>/steamapps/common/SteamLinuxRuntime_4/_v2-entry-point \
  --verb=waitforexitandrun -- \
  <Steam>/steamapps/common/Proton\ -\ Experimental/proton \
  waitforexitandrun cmd.exe /c ver
```

With the directory absent it exits 1:

```text
FileNotFoundError: [Errno 2] No such file or directory:
'/home/sigurdb/.local/share/Steam/steamapps/compatdata/2988580302/pfx.lock'
```

With only that directory created first, the same command exits 0, upgrades the prefix to `11.0-100` and reports `ntsync: up and running`. This narrows the failure to the missing directory rather than inability to resolve steam-run. The diagnostic prefix was removed afterwards. This manual success is not counted as engine success or Steam-prefix reuse.

See [prefix-rpc.log](evidence/prefix-rpc.log), [prefix-diagnostic.log](evidence/prefix-diagnostic.log), [prefix-no-dir.log](evidence/prefix-no-dir.log), and the executable diagnostic scripts beside them. The directory-present diagnostic ran first; the absent-directory run removed that diagnostic prefix and then reproduced the failure. No code fix was attempted.

## Fixture, harness and final state

The spike #366 installation was already deleted. This run found and preserved an existing Classic shortcut/prefix, appid 3434826859. Its Battle.net folder was moved only for E-20 and restored. No existing prefix was deleted.

A scratch checkout from `git archive HEAD` at `/tmp/wowdeck-370-test/harness` symlinked the feature checkout's node_modules. Its only source change replaced the panel content with the production `BattleNetChoiceView` and exposed production stores plus timestamped event capture as `window.wow370`. [harness-index.tsx](evidence/harness-index.tsx) records it. Rollup emitted an expected unused-OriginalContent warning. This frontend was loaded in memory through `reload-frontend`; it was never written over the deployed frontend. Production frontend was reloaded at the end and `window.wow370` explicitly deleted. No hooks remain.

Test-only appids were 2938141385, 3023520074, 2988580302, 3707465097. The first, second and fourth were removed by the failing production setup; the standalone prefix-test shortcut was removed through the production shortcut module. Final SSH checks found no test appids in either user's shortcuts.vdf, no test prefixes and no processes whose STEAM_COMPAT_DATA_PATH or WINEPREFIX named any test appid. No prefix registration was written. Existing Classic was still the only RPC listing afterwards.

The one-second process observer initially targeted the first failed appid 2938141385. Retry used a different appid, so its empty samples do not establish retry process cleanup; the final all-test-appid scan does. No successful installer/container run occurred.

Proton Experimental and the Classic folder are restored. Steam is in Game Mode with the QAM closed; kaptan stays awake. The original tested build remains deployed. `deck down` ran after deployment and final cleanup; both owned tunnels were closed and no autoUpdate setting needed restoration. No USB drive was mounted. No sign-in, Steam system setting change, sudo, commit, push or ticket closure occurred.

## Follow-up from the first run

The second run below repeats #380, E-17, E-18's recovery and E-19 after the fix.

## Second run (a7aa376)

The missing-compatdata fix passed on kaptan. Fresh setup and recovery through Try again both completed. The resulting Battle.net opens a visible sign-in window when launched through Steam. No production code was changed.

### Build and method

DEVICE, 2026-12-02, kaptan, Game Mode. Source: `feat/370-battlenet-setup`, `a7aa376c06d2b496a5a04ea958ac17f3edc8d62d`. Deployed with the engine using the first run's runner and reused its production-view harness. The harness bundle received a trailing comment to force a fresh module import; importing the original bundle reused its cached module after the first run had deleted `window.wow370`. No tracked source was edited. No WoW or Battle.net processes were running before testing. No sign-in was attempted.

Deployment changed engine PID 16336 → 21389. Installed engine SHA-256: `703ec67730242e816628b21f9de85af2b0cc9c3ffd2947031887ec1118bc6c88`. Frontend and main.py hashes matched the first run. See [deployment](evidence/second/up.log) and [hashes](evidence/second/build-hashes.log).

Gamescope's SIGUSR2 screenshot path produced full-compositor AVIF images. `grim` was unavailable for capture because this compositor does not expose its capture protocol. Captures and `/proc` samples were requested about once per second. The observer matched every non-Classic `STEAM_COMPAT_DATA_PATH` or `WINEPREFIX`, including the actual E-17 appid inside pressure-vessel. Only those two environment fields and command lines were retained; account credentials were not read.

### Results

| Claim | Result | Observation and evidence |
| --- | --- | --- |
| #380: fresh `install.createPrefix` | passed | RPC on real shortcut 4100449441 succeeded; prefix preparation took 6.223 s. [Shortcut](evidence/second/create.log), [RPC](evidence/second/prefix.log). No directory was manually created. |
| #380: Steam reuses the prefix | passed | Steam launched shortcut 4100449441 once. Its launcher was absent because this isolated case only creates a prefix, so the launch ended. Prefix inode 11897546 and version-file inode 11901289 survived; version contents stayed `11.0-100`. Steam updated timestamps. The later successful E-17 library launch also retained prefix, drive_c and version-file inodes 11906399 / 11906400 / 11910142, with version `11.0-100`. No replacement pfx was observed. [Standalone before](evidence/second/prefix-before.log), [after and Steam process log](evidence/second/prefix-after.log), [E-17 before](evidence/second/e17-launch-before.log), [after](evidence/second/e17-launch-after.log). |
| E-17: new setup end to end | passed | UI + RPC + SSH. Appid 3988958903 completed all five production steps in 91.662 s. Launcher present, prefix registered, setup directory removed. [Completion](evidence/second/completion.log), [filesystem and registry](evidence/second/ready.log), [engine log](evidence/second/engine.log). |
| E-17: installer location and readability | passed, source restriction inspected | `/compatdata/3988958903/wowdeck-setup/Battle.net-Setup.exe`, 4,700,880 bytes, readable in the samples. Actual setup ran it successfully. The tested `BattleNetInstaller.ts` fixes the initial URL to `https://downloader.battle.net` and validates every manually followed redirect against that host before fetching it. No live HTTP-hop trace was captured; the host-only claim combines source inspection with the successful deployed run. [Process/file samples](evidence/second/processes.jsonl.gz). |
| E-17: no visible setup window | passed within sampling resolution | 94 full-compositor frames, 15:03:17–15:04:51 CET, cover before the first setup event through after completion. They show the QAM over Steam's screensaver, with no installer or Battle.net window. [Contact sheet](evidence/second/contact.png) (the 94 original frames, 17 MB, were not committed), [manifest](evidence/second/e17-frame-manifest.json). One-second sampling cannot exclude a shorter transient between frames. |
| E-17: finish detection and stop, including runtime container | passed | Samples include `Battle.net.exe`, Agent, Wine and pressure-vessel/pv-adverb for 3988958903. The engine detected completion and finished stop in 3.695 s. All 16 samples between completion and the next attempt contain zero test-prefix processes. Final scan also found none. [Samples](evidence/second/processes.jsonl.gz), [events](evidence/second/events.json), [final scan](evidence/second/final.log). |
| E-18: failed step, restore, Try again succeeds | passed | Renamed Proton Experimental within the Steam installation. Appid 3252165759 failed with `proton_missing` and the plain explanation; production cleanup removed it. Restored Experimental. `seek Try again; press A` initially did not activate it; `seek Try again --enter; press A` did. Retry appid 3220687197 completed in 89.404 s, error null. This is a driver observation, not a new product bug. [Failure](evidence/second/failure.log), [retry](evidence/second/retry2.log), [completion captured after reconnect](evidence/second/choice.log). |
| E-19: lists E-17 once and preselects it | passed (first entry preselected, as specified) | Listing contains E-17 exactly once alongside Classic. A fresh choice view preselects Classic 3434826859, the first returned entry, rather than E-17. This matches the production view's documented "first preselected" rule; it does not establish the brief's literal E-17 auto-preselection claim. Classic was left untouched. Selecting Battle.net through the UI checks E-17 and makes `current()` return 3988958903. [Initial choice](evidence/second/stop-choice.log), [initial image](evidence/second/choice-final.png), [selection](evidence/second/select.log), [selected image](evidence/second/choice-selected.png). |
| E-17 library launch shows sign-in | passed | Steam `RunGame` launched E-17's saved shortcut. Full-compositor capture shows "Log in or sign up", an empty Email or Phone field and Continue. No sign-in. [Sign-in capture](evidence/second/signin2.png), [launch](evidence/second/e17-launch.log). Stopped with Steam `TerminateApp` using the decimal game ID; using the short appid first had no effect. The subsequent scan found no processes. [Stop](evidence/second/stop2.log), [final scan](evidence/second/final.log). |

### Timings

Engine-event timestamps, measured from the first shortcut-running event to setupCompleted; shortcut creation before that event is excluded. Durations include the engine's completion polling.

| Step | E-17, 3988958903 | E-18 retry, 3220687197 |
| --- | ---: | ---: |
| Shortcut read-back | 0.003 s | 0.002 s |
| Prefix | 6.446 s | 6.463 s |
| Installer download | 0.576 s | 0.457 s |
| Setup / finish detection | 80.931 s | 78.780 s |
| Stop | 3.695 s | 3.692 s |
| Total | 91.662 s | 89.404 s |

Timestamped events: [events.json](evidence/second/events.json). The missing-Proton attempt completed with failure in 0.035 s.

### Limits, cleanup and final state

No new production bug was confirmed. E-19's requested auto-selection of the newly created entry remains unproven with Classic preserved; observed default selection is Classic, with manual selection of E-17 working.

The first SSH observer/tunnel connection ended around 15:06:31, during the retry. It covered the entire E-17 run and its post-completion zero-process samples. The retry's completion is established by retained frontend events and structured engine logs, not uninterrupted process sampling. A new observer recorded the later library launch and its zero-process state after stopping. CEF polling also encountered transient timeouts. Reconnection used `up --no-build`, which reported the same build already installed. These interruptions did not change the installed build.

Kept Battle.net 3988958903, shortcut plus prefix, for the next subspec. Removed test shortcuts/prefixes 4100449441, 3252165759, 3220687197. Both users' shortcut files were checked by appid records; only E-17 and the pre-existing Classic remained from this test set. Classic 3434826859 was not renamed, launched or otherwise changed. The registry still records the two successful but deleted test prefixes 4100449441 and 3220687197, alongside E-17; there is no unregister API and those directories are absent. No manual state-file edit was made. [Final state](evidence/second/final.log).

No test-prefix processes or WoW processes remain. Experimental is restored. Production frontend was restored, `window.wow370` deleted, QAM closed, observer stopped and `deck down` closed the owned tunnel. The tested build remains installed and kaptan awake, on E-17's Steam library page. [Restore](evidence/second/restore.log), [down](evidence/second/down.log). No commits, pushes, tracked-file edits, ticket closures or main-checkout edits were made.
