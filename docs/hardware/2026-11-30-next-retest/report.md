# Retest of today's next merges, 30 November 2026

Status: finished. The changed behavior from all three PRs merged into `next`
today passed the checks below on the owner's Steam Deck. This was a focused
regression pass, not the full release regression plan.

A second pass the same evening, after the slow-download bridge fix landed
locally, deployed the branch build (main.py 924f81a, engine from `next`) and
verified the throttled self-update fix at the bridge and UI levels; see
"Slow self-update downloads" below.

## Build and scope

Target was `deck`, the default target for the owner's Deck request. The Deck
was woken with Wake-on-LAN. `deck up --engine` built and deployed
`0819c55c1c5bbc841a1599b94f582feb99e3d285`. A final fetch confirmed that
`next` still had exactly these three merges dated 30 November in Europe/Oslo:

- PR #361, issue #355, Ledger focus spacing.
- PR #362, issue #360, bounded settings restore and plugin-package verification.
- PR #363, issue #354, bounded addon archive extraction.

The installed frontend SHA-256 was
`e36ddf4a1f8e31779877a7d4fb01157206b49fbd353c7516b4528d7d7b619a87`.
The installed x86_64 engine SHA-256 was
`0d0ed4d0b3dd463b5594f7ad9d66297ea8f5298b5c539806bf861b07db43013c`.
Both hashes were unchanged at cleanup. Deployment restarted the live engine
from PID 10736 to 11947. Version 1.4.0 alone does not identify this build.

## Results

Every observation below is DEVICE, 30 November 2026. UI means Steam CEF
measurements, screenshots and synthetic controller input. RPC means calls
to the installed engine. SSH harness means a diagnostic executable compiled
from this checkout's production modules and run on the Deck with Bun's native
runtime. It is separate from the live plugin engine.

| Change and regression row | Result | Method and evidence |
| --- | --- | --- |
| #355, LEDGER-INSET-1, six headers and icon rows | Passed | UI. All six headers and 40 icon rows measured above the 6 px minimum. Header vertical inset was at least 6.66 px; row inset was at least 7.33 px. The unscrolled audit reported zero findings. |
| #355, rows without icons | Passed | UI. The existing WOWDECK_352_TEST account supplied three rows without icons. The audit reported zero findings and vertical insets of at least 7.33 px. |
| #355, wrapping item name | Passed | UI. A temporary DOM-only long name made its row 84 px high, with 7.33 px above and 8 px below the content. The audit reported zero findings. Original text was restored. |
| #355, sorting, scrolling and sticky headers | Passed | UI. A on Sold sorted descending. Eight Down presses moved through the list. Screenshots show aligned numeric columns and a header below the title. The scrolled audit reported eight TOUCH overlaps behind the existing sticky overlay and no INSET findings. This matches the regression row's stated exception. |
| #354, R-15 | Passed | RPC and SSH. The installed engine, under an isolated HOME and data directory, installed version 1, installed version 2, rolled back and installed version 2 again. Each returned operation.status installed. The same process survived all four operations. All eight final data files matched their expected SHA-256. Peak sampled RSS was 92,200 KiB, below the approximate 200 MB bound. |
| #360, W-MEM, valid large restore | Passed | SSH harness. The production WtfBackupService restored a 256 MiB repeated-byte Config.wtf, verified its SHA-256 and retained a pre-restore safety backup. Peak resident high-water mark was 76,544 KiB. |
| #360, W-MEM, damaged restore | Passed | SSH harness. A backup with a changed central-directory CRC was rejected. The fixture's live settings hash stayed unchanged. Peak was 67,564 KiB. |
| #360, cancellation during settings extraction | Passed | SSH harness. Aborting from the extraction progress callback rejected the restore and preserved the live settings hash. Peak was 59,072 KiB. |
| #360, PU-MEM, compressed full-size package | Passed | SSH harness. UpdateStager verified a 73,611,167-byte ZIP containing both installed engine binaries, streamed its hashes, staged it as mode 0600 and returned the expected digest. Peak was 69,160 KiB. |
| #360, PU-MEM, stored full-size package | Passed | SSH harness. The same check passed for a 164,000,287-byte uncompressed ZIP. Peak was 72,452 KiB. |
| #360, cancellation and retry | Passed | SSH harness and UI. Cancellation 100 ms after the local download completed returned cancelled and staged nothing. Retry verified and staged the package. Its returned artifact and hash were passed to the normal Decky installer call. Steam showed the Update WoWDeck confirmation for fixture version 1.0.0. B cancelled it; the tested build remained running. |
| #360, damaged engine body, inflated size and CRC | Passed | SSH harness. Three packages, each retaining a complete central directory, were refused as archive_invalid with “The downloaded update is damaged”. Each left no staged file. Their published-hash inputs were recalculated after damage, so the internal archive checks caused rejection. |

R-15 sampled the engine's RSS every 10 ms. Its per-operation peaks were:

| Operation | Peak RSS, KiB | Time, seconds |
| --- | --- | --- |
| Install version 1 | 82,212 | 1.088 |
| Install version 2 | 92,200 | 1.043 |
| Roll back | 84,900 | 0.413 |
| Install version 2 again | 90,144 | 1.240 |

The process's final VmHWM was 91,464 KiB. Sampled RSS and the kernel's
high-water accounting are separate observations; both were below the bound.

## Slow self-update downloads

The 29 November session-2 observation — a throttled self-update download
toasts failure while the engine keeps downloading and stages the package —
was fixed on the release branch (the bridge no longer ends
`system.updateStage` and `system.installPrBuild` at the 120 s request
deadline). Verified on the same Deck, 30 November 2026, on the branch build
`924f81a` with `next`'s engine:

| Claim | Result | Method and evidence |
| --- | --- | --- |
| A slow download outlives the old deadline at the bridge | Passed | SSH harness against the deployed main.py and engine: a ~128 s fixture download answered with the staged artifact, 66 progress events, mode 0600 and a verified sha256, instead of the previous 120 s timeout error with late staging. slow-bridge-after.log and slow-bridge-before.log |
| Cancelling a slow download stays clean | Passed | Same harness; `system.cancelDownload` mid-download resolved the stage call as `cancelled`, staged nothing and left no partial file. cancel-bridge-after.log |
| A throttled update in the UI keeps showing progress past 120 s | Passed | UI with a loopback fixture launcher (~64 KiB/s, 10.5 MB). At 130 s the Options row read "DOWNLOADING 8.7 OF 10.5 MB"; the toast capture held only the controller notice, no failure toast. The download then completed into Preparing and Decky's own 1.4.1 prompt, which was cancelled. Engine log shows the staged package; the staged zip was mode 0600 with the exact fixture size. ui-throttled-update.log |

The fixture method matched the 29 November session 2: a temporary launcher
for the engine binary with a fixture release URL and TMPDIR, the owner's
real data dir untouched, and full restoration afterwards — including
restoring `state.json` from the pre-test backup after the update check had
written the fixture's release records into it.

## Fixtures and limits

All writable game fixtures lived under
`~/homebrew/data/wowdeck/next-1130-test/`. Each addon ZIP held one TOC and
eight 32 MiB data files, deflated in 1 MiB writes. Version 1 used byte 1;
version 2 used byte 2. The File source installed them into a disposable
retail directory. That installation was registered only in the isolated
engine, never in the owner's live catalog.

The settings harness used its own disposable WTF and backup directories.
It injected a not-running game status and a fixed free-space answer. It
exercised real backup creation, extraction, verification and folder swaps;
it did not test the game-process guard or the settings UI.

The update harness used the two installed engine files as archive data,
with a fixture manifest and stub package files. Its downloader copied a
local file. No HTTP or release discovery behavior was tested. The Decky
confirmation was requested through the same loader call used by the normal
adapter, after the harness returned a verified artifact. The Options Update
button and a complete plugin installation were not part of this pass.

Ledger data came from the existing Forever installation. UI observations
used the docked display and synthetic input, not a physical-controller or
handheld-display review. DroidDeck and arm64 execution remain untested in
this effort.

## Final state

The slow-download pass left the Deck on the branch build: the real engine
binary (sha256 `acc8870fc696ffee3029975959249cc6832f0794229dcb8baf98e9c0a18a0307`,
identical to the deployed build) restored over the fixture launcher and the
plugin reloaded from it; `state.json` restored from the pre-test backup with
no fixture URLs or 1.4.1 release records remaining and the plugin-update
fields at their pre-test values; autoUpdate on; the fixture server, package,
staged zip and scripts removed; the owned tunnel closed. The earlier
retest's state below still applies otherwise.

The disposable engine exited after the archive sequence. All diagnostic
executables, fixture games, settings backups, ZIPs and staged files under
`next-1130-test` were deleted. No owner addon was installed, updated, removed
or rolled back, and no owner WTF was restored.

The live engine remained PID 11947. Its three original installations remained
registered with Forever selected. The Ledger account was returned to the
initial WOWDECK_352_TEST selection, and My Addons was selected before closing
the QAM. Temporary DOM changes and the prompt-result variable were removed.
The fixture update prompt was cancelled without installing it.

`deck down` restored autoUpdate to true and closed this run's SSH tunnel,
freeing ports 18080 and 9222. The tested build remains installed. Deployment
backups remain in the plugin's test-backups directory. No Steam session,
system setting or other plugin was changed.

## Evidence

- Slow-download fix: [bridge run before/after](evidence/slow-bridge-before.log),
  [after](evidence/slow-bridge-after.log),
  [cancellation](evidence/cancel-bridge-after.log),
  [UI throttled update](evidence/ui-throttled-update.log),
  [fixture server](evidence/update-fixture.py.txt),
  [bridge harnesses](evidence/slow-bridge.py.txt) and
  [cancel harness](evidence/cancel-bridge.py.txt).
- [Deployment](evidence/deployment.log), [initial state](evidence/initial.log),
  [memory and integrity results](evidence/device-memory.log).
- [Diagnostic harness source](evidence/device-check.ts.txt) and
  [fixture and RPC driver](evidence/device-memory.py.txt).
- [No-icon measurements](evidence/ledger-no-icons.log),
  [wrapping measurements](evidence/ledger-wrap-account.log),
  [icon, sort and scroll measurements](evidence/ledger-icons-sort-scroll.log).
- [No icons](ledger-no-icons.png), [wrapping name](ledger-wrapped.png),
  [icons](ledger-icons.png), [scrolled list](ledger-scrolled.png).
- [Update confirmation](update-prompt.png) and [prompt log](evidence/update-prompt.log).
- [UI restoration](evidence/ledger-restore.log), [fixture cleanup](evidence/cleanup.log),
  [guard and tunnel cleanup](evidence/down.log).
