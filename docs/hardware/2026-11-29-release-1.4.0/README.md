# Steam Deck release 1.4.0 regression

Status: partial device run finished. This is not a completed full or smoke regression.
The continuation was interrupted before finishing. The parent recovered the
evidence and restored the owner state. A second resumed session, run after
the owner confirmed the Deck was free, finished the plugin self-update
drills against a local fixture and restored the Deck fully; see
"Resumed verification, session 2" below. No historical pass counts toward
this candidate.

## Build

Target was deck, the fallback because the brief named no target. DEVICE evidence
below was collected on 29 November 2026 through SSH, CEF and the runner's
virtual Xbox controller. The Deck was docked. The Get Addons pane was about
507 CSS pixels wide. Physical touchscreen, handheld display, audio and
in-game comparisons were not observed.

Candidate code is 3fdf0c166748a16835251f386b67ca02b1b42f79, with release
preparation at 0a601200b290f3305e143d6be1b2f82735fdcb04 in
/home/sigurdb/project/wowdeck-release-1.4.0. Engine changes were included.
The initial parent gate run exited 0. Package audit passed for both engines,
17 ZIP entries, CRC, paths, version and secret exclusions. The parent's later
repeat hit the host's full /tmp filesystem. A complete rerun with TMPDIR on
/home then passed, as recorded in automated.md. No product code was changed by this test.

| Artifact | SHA-256 |
| --- | --- |
| Audited WoWDeck.zip | 406298d5abf081783d4b69b61f02d95eaf8f6c6025704ed52af9a67e1fd962df |
| Installed frontend, matches ZIP | 2c8ac0e72b52c6f0b75c57e22a6661289782e542cdec8d70d6d04792e43f0917 |
| Installed audited x86_64 engine | 6696c6d466f8edb460b45423392f4a92d64287a1ddea7832ac71278e6ec55478 |
| Audited aarch64 engine, not deployed | e2a07c9df913783bffaa81f66587e2cfb2114161e13f8484004892234968f62d |
| Installed main.py | f71baedb8065df3fe4f9ddd08682bf5bbb06b92952dbc677c78665cea2720c41 |

The first deck up --engine rebuilt the same source and installed engine hash
e5a9c14b5cab7f65112393d5948bf1a4e60d5540f560dbdb66f34b77716c6357.
The large-archive tests used that build. Afterwards the exact audited ZIP's
x86_64 engine was extracted and installed atomically. Later UI, icons,
reload and recovery checks used that audited engine.

The continuation installed the audited ZIP through Decky's own Update WoWDeck
prompt. A temporary loopback HTTP server reached the Deck through one owned
SSH reverse forward. Decky installed manifest 1.4.0; frontend and engine
hashes match the audited ZIP. The panel opened normally after installation.
The server and reverse forward were stopped. No sudo, ownership changes or
Steam restart was used. See evidence/zip-install.log.

The machine-local skill details and local.env came from the main checkout.
Only the owned /tmp/wowdeck-x86_64 generated copy was removed to free space
after a shell temporary-file failure. No unrelated /tmp files were removed.

## Results

Of 435 cases: 30 passed, 102 partial, 2 failed and 301 pending.
Of 134 smoke cases: 16 passed, 58 partial, 1 failed and 59 pending.
The session-2 delta over the interrupted run is thirteen plugin-update cases:
five passed and eight partial, all from the local self-update fixture.

The unnumbered guideline audit is failed on the Ledger and incomplete for
other views. It is outside the 435-case totals. Details reported zero audit
issues, but that isolated result does not pass the all-view audit.

Three new issues were duplicate-checked, filed and linked:

- [#354](https://github.com/sigboe/wowdeck/issues/354) remains open. Large
  local archive installation exceeds the R-15 memory budget. It closes when
  memory stays within the documented bound, or the bound is revised with
  measurements. Every tested operation completed; no crash or data loss
  occurred.
- [#355](https://github.com/sigboe/wowdeck/issues/355) remains open. The
  no-icon Ledger reports 46 INSET findings: six header buttons have 3 px
  above/below their text, and 40 rows have 5 px above theirs. It closes when
  those targets meet the documented minimum or an explicit exception updates
  the rule and audit.

- [#356](https://github.com/sigboe/wowdeck/issues/356) remains open. Installing
  an addon installs its immediate dependency but skips that dependency's
  required libraries. It closes when dependency traversal installs the full
  required graph with cycle and duplicate protection.

- [#356](https://github.com/sigboe/wowdeck/issues/356) remains open. Installing
  an addon installs its immediate dependency but skips that dependency's
  required libraries. It closes when dependency traversal installs the full
  required graph with cycle and duplicate protection.

Known [#352](https://github.com/sigboe/wowdeck/issues/352), period item
staleness, was not duplicated or reverified.

## Observed claims and evidence

All entries here are DEVICE, 29 November 2026. UI means controller actions
and DOM/screenshot probes. RPC proves engine behavior only. SSH covers
hashes, process memory and journals. LOCAL gates belong to the parent.

| Claim | Result and method | Evidence |
| --- | --- | --- |
| Lifecycle | Passed, UI and SSH | Four journalled reloads unload the manager before the plugin, no still-alive warning. A fifth reload also answered. See [lifecycle.log](evidence/lifecycle.log). |
| Immediate Options after reload | Partial, UI | Three reloads returned My Addons and then rendered Options with About controls. The runner waits for engine readiness, so the original immediate-open race is still pending. |
| Real CASC icons | Partial, UI | Forever has real Battle.net storage and .build.info. Both pages rendered 40 loaded 64px icons, with zero horizontal row overflow. See [icons-final.log](evidence/icons-final.log), [first page](ledger.png) and [second page](ledger-page2.png). Visual identity against the running game and exact first-page timing remain. |
| No Battle.net storage | Passed, UI | Copied records in a disposable retail fixture show 40 rows, zero icons and no reserved icon space. See [noicons-ui.log](evidence/noicons-ui.log) and [screenshot](no-icons.png). |
| Dashboard and Ledger | Partial, UI | Dashboard renders filters, graph and figures. Ledger renders Export and items. Pills, sort and R2 work. No call-count instrumentation was installed. |
| Wowhead return | Partial, UI | Shiny Red Apple opens the external browser. The second B round trip reopens Get Addons on the same item, Sold descending, page 2. The first immediate probe still saw the library. Home-exit coverage remains. See [repeat](evidence/wowhead-repeat2.log). |
| Removed installation preferences | Partial, UI and RPC | Custom name, hidden=true and automatic updates disabled survive remove/re-add. After reload, the hidden active picker lists the fixture and its Unhide action. Find WoW, custom layouts and SD removal remain. See [preferences](evidence/preferences.log) and [picker](evidence/fixture-ui.log). |
| Exact source search | Partial, RPC | Questie restricted to WowUpHub returns only WowUpHub results. CurseForge returns no matches and no error; an unsupported source returns an empty result. The UI selector/keyboard path remains. See [search](evidence/search-rpc.log). |
| Large archives, R-15 | Failed memory bound, RPC and SSH | Two local ZIPs each extract eight 32MiB data files plus a TOC. Install 1.0, install 2.0, rollback 1.0 and install 2.0 all succeed without live-engine restart. Live peak sampled RSS is 509988 KiB. Isolated peak RSS is 337108, 340860, 148852 and 408632 KiB for those operations. See [isolated run](evidence/isolated-memory.log), [generator](evidence/fixture-generator.py.txt) and [memory probe](evidence/isolated-memory.py.txt). Sampling every 30ms in isolation can miss shorter peaks. |
| Ledger export | Partial, UI and RPC | Picker opens/cancels. Two fixture exports create a name and a name with (1), each with six CSVs and valid CRC. CSV values, SD and failure paths remain. See [export](evidence/export.log) and [ZIP audit](evidence/export-audit.log). |
| Steam addon box and artwork | Partial, UI | Page shows Play Forever, custom hero/logo, one addon box and two updates ready. Artwork survives plugin reloads. Shared Update all progress was not run against owner addons; Steam restart was not performed. See [page](steam-page.png). |
| Details and manual install | Partial, UI | Auctionator description loads; audit returns zero; B returns to Auctionator. File picker advertises zip/rar/7z and B returns to Browse. No archive was installed through the picker. See [log](evidence/details-manual.log) and [Details](details.png). |
| Guideline audit | Failed, UI measurements | 46 Ledger inset findings, including offscreen rows. See [raw audit](evidence/audit-details.json). Remaining views and focus-walk audit are pending. |
| Recovery after engine termination | Partial, UI and RPC | A deliberate SIGTERM was followed by an automatic restart when My Addons was opened. No Retry control was observed, so that explicit path remains untested. See [recovery](evidence/recovery-final.log). |

## Fixture and final state

The only installation created was c8b0203c5f9c, Release 1.4.0 fixture,
under ~/homebrew/data/wowdeck/release-1.4.0-fixture/WoW/_retail_.
It held the synthetic large archives and a copy of the owner's
TradeSkillMaster.lua for the no-icon check. The owner file was read only.
The isolated memory engine had its own HOME and data directory inside this
fixture. It was terminated after the memory test.

The fixture installation, files, exports, isolated HOME and tombstone were
removed. The original export folder was restored while the live engine was
stopped because settings.set intentionally ignores that engine-owned field.
The new engine loaded the restored value. The final state check confirms:

- Three original installations remain, with Forever selected.
- Auto-update, export folder, custom scan paths, manual Steam links,
  removed Steam links and launch choices match the pre-test snapshot.
- All 51 original addon records remain, with none added or removed.
  Some updatedAt and available-release metadata changed through normal
  refreshes. No installed addon version changed.
- My Addons still shows the original 14 Forever addons and two pending updates.
- No Steam session or settings changes were made. No owner addon install,
  update, removal or WTF restore was performed.
- QAM is closed on the WoW game page. The complete audited 1.4.0 package remains installed.
- deck down restored autoUpdate to true and freed owned ports 18080 and 9222.
  No in-memory hooks were installed by this run.

See [cleanup verification](evidence/final-state.log),
[record differences](evidence/addon-diff.log) and [down](evidence/down.log).
Deployment backups remain under
~/homebrew/data/wowdeck/test-backups/2026-11-29-102744-2067269/ and later
reload backup directories.

## Continuation and interruption recovery

DEVICE, 29 November 2026. Normal Decky installation installed the audited
ZIP with manifest 1.4.0. The temporary server and reverse forward stopped.
The follow-up used only disposable installations for changes. It exercised
local-file and provider installation, an immediate required dependency,
update, rollback and undo, release-channel changes, source adoption,
addon-list file import and export, WTF backup, changed-file restore with a
safety backup, and backup ZIP import. Shared Update all showed its progress
through two installations. The Steam-page action updated three fixtures.
A later plugin reload updated three fixtures automatically and retained the
complete notification in `evidence/acceptance-auto-update.log`. The fallback
view rendered Latest, Popular and Manual Install at 300 px with expansion
disabled in memory, recorded in `evidence/acceptance-fallback.log`.

The child stopped at a usage limit and its resumed run was interrupted.
Its private backup still held the owner catalog while the live catalog held
four disposable installations. The parent removed the in-memory expansion
override, closed the QAM, stopped the engine and atomically restored the
saved owner state with automatic updates temporarily off. After opening the
panel to verify Forever, `deck down` restored automatic updates to true and
closed owned ports 18080 and 9222. A final state comparison found all three
installations and all 51 addon records equal to the saved baseline. Every
saved setting matched except autoUpdate, which the test guard had saved as
false and `down` returned to its original true value. Only the
`release-1.4.0-acceptance` fixture directory was deleted. A private recovery
copy remains under the plugin's `test-backups/release-1.4.0-interrupted`.
No owner addon version or WTF file changed. The complete 1.4.0 package is
left installed. See `evidence/parent-owner-restore.log`.

## Resumed verification, session 2

DEVICE, 29 November 2026, 16:22 onward, after the owner confirmed the Deck
was free. The audited 1.4.0 engine kept running. A loopback HTTPS fixture on
the Deck answered the engine's update checks: a generated self-signed
certificate trusted only by the engine process through NODE_EXTRA_CA_CERTS,
the owner's GitHub token emptied in the live settings with the original kept
in a private backup, and `bin/wowdeck-x86_64` temporarily a shell launcher
that exec'd the unchanged audited engine with the fixture URLs and a fixture
TMPDIR. No TLS validation was disabled and no system trust changed. The
server, certificate, key and assets lived under the plugin's test data and
were removed at the end. Diagnostic packages for 1.4.1, 1.4.1-beta.99,
1.4.1-pr.9001 and 1.4.1-pr.9001.2 were compiled locally with their backends
reporting those exact versions, never published, and offered only through
the fixture. The owner's catalog stayed registered; a disposable 110-row
fixture installation carried the list tests.

Claims observed this session, all DEVICE, evidence under
`evidence/session2/`:

| Claim | Result and method | Evidence |
| --- | --- | --- |
| Long-list controller walk | Partial, UI | Upward and downward walks over the 110-row fixture recorded 112 distinct focus positions, all inside the visible panel. Physical handheld observation remains. |
| My Addons filtering | Passed, UI | The filter narrows 111 addons to 1, the glyph marks the active filter and X restores the full list. |
| Get Addons panel width | Passed, UI | Opening widened the pane to 806 CSS px, bumper exit and QAM close collapsed it, reopening stayed collapsed, five Source-menu cycles kept the wide pane and a category refresh repopulated without collapsing. |
| Fallback narrow view | Partial, UI | Browsing stays at 300 px, search typed into the QuickAccess document found an addon, and install completed with the pane at 300 px. Console exceptions seen during fallback came from a leftover test-only observer, not the shipped plugin; after removing it the capture was clean. |
| Library preservation | Partial, UI | File replacement kept the needed-by relationship, removing an unrelated addon left the dependency installed, Remove-one kept it, Remove-both removed both and named it in the toast, a needed library hid with Show libraries off while an orphaned one stayed visible. |
| Reload and recovery | Partial, UI | Three reloads opened My Addons and reached Options without an error screen, without waiting for engine readiness. |
| Update check, up to date | Passed, UI | Forced check against the current fixture: row "WoWDeck 1.4.0 / Up to date", one toast "WoWDeck is up to date", no panel. |
| Offered update | Passed, UI | One toast "WoWDeck 1.4.1 is available", row "1.4.0 → 1.4.1" with no URL, the release-notes modal opens with Update focused and B returns focus. |
| Stage and prompt, stable | Passed, UI | Update press shows progress, "Preparing…", then Decky's own prompt naming 1.4.1; the engine log reads `[self-update] staged WoWDeck 1.4.1 for Decky's installer (sha256 32211ee9…)`, matching the diagnostic package, and the staged zip is mode 0600 with the exact size. The prompt was cancelled, the old build kept running and Update worked again. |
| Stage and prompt, beta | Passed, UI | The channel modal picks Beta, a forced check offers 1.4.1-beta.99 with toast and row, Update stages it (sha256 d54c0d66…) and Decky's prompt names 1.4.1-beta.99. Cancelled, channel restored to Stable. |
| PR builds list | Partial, UI | The empty list reads "No PR builds right now.", the populated list shows "#9001 … 1.4.1-pr.9001", A on the row opens the install dialog and Cancel returns, Install starts an in-modal download whose Cancel download returns to Options. |
| Update failures | Partial, UI | A 503 asset and a truncated transfer each gave the toast "Couldn't update WoWDeck / Couldn't download the update. Try again", left no staged file and kept the panel's offer. An unreachable fixture and an all-404 fixture each gave "Couldn't check for updates". |
| Throttled download | Failed expectation, UI | With the asset throttled to about 160 KiB/s the panel showed "Couldn't update WoWDeck / That took too long. Try again", but the engine finished the transfer and staged the file anyway; a later Update press went straight to Preparing. The failure toast and the completed staging disagree. |

Two observations, recorded here and not filed as issues:

- The PR-build staged zip was written mode 0644, where the stable and beta
  paths wrote 0600.
- The throttled-download row above: the panel reports failure while the
  engine completes and stages the update.

Cleanup incident. Stopping the plugin's Python process, needed to keep it
from flushing the fixture-era catalog over the restored one, wedged the
Decky Loader v4.0.0-pre1 at 100 percent CPU, and `loader/reload_plugin`
stopped answering. No sudo was used. The owner restarted Steam, which
recovered the loader and started WoWDeck again. The defect is in the
loader, triggered by this cleanup path, not by the tested build.

Final state. With the engine and plugin stopped, the owner's `state.json`
was restored from the pre-run backup and verified against it: three
installations, 51 records, the original token, autoUpdate true, channel
stable. The audited x86_64 engine binary was swapped back and verified by
hash 6696c6d4…. The fixture folder, HTTPS server, certificate, diagnostic
packages and staged files were removed. Both in-memory test hooks were gone.
Owned tunnels were closed. After the owner's Steam restart, WoWDeck runs
from the plugin's own binary, reports 1.4.0 and serves the owner's data.
Arm64 remains pending. Issues #352, #354, #355 and #356 remain open.

## Remaining work

The run went beyond preflight, but it did not execute all feasible UI cases.
The inventory below makes those gaps explicit. A pending method means no
candidate evidence was collected, not that a physical limitation was proved.

Normal ZIP installation, two immediate-open Options reloads, provider and
local-file installation, updates, rollback, shared Update all and disposable
WTF backup/restore/import now have continuation evidence. The inventory
keeps multi-part cases partial where their remaining assertions were not
observed. Many cases remain unexecuted; this is not full release acceptance.
Self-update channel scenarios now have recorded response fixtures and a
second session exercised them; see "Resumed verification, session 2". The
confirm-install path for the diagnostic packages, the PR follow, merged,
closed and unlisted follow states, and the private-repo token cases remain.
Production PRs/releases were not altered to create those states. Transaction
interruption and the remaining account-state cases still need disposable
fixtures.

The phone was unreachable according to the parent, so arm64 remains pending.
Physical touch, sound, SD insertion/removal and in-game comparisons need the
owner or the named hardware. Steam restart and session-changing cases were
outside this brief. Pending rows that are merely unexecuted still need a
follow-up run; they are not waived.

## Case inventory

Every row refers to this candidate only. Details and next actions stay in
the row or the observed-claims table above.

| Case | Smoke | Result | Method | Evidence or next action |
| --- | --- | --- | --- | --- |
| G-1 |  | passed | LOCAL | Initial parent gates.exit=0 and package audit; later host ENOSPC repeat is not a pass |
| G-2 |  | passed | LOCAL | Initial parent gates.exit=0 and package audit; later host ENOSPC repeat is not a pass |
| G-3 |  | passed | LOCAL | Initial parent gates.exit=0 and package audit; later host ENOSPC repeat is not a pass |
| G-4 |  | passed | LOCAL | Initial parent gates.exit=0 and package audit; later host ENOSPC repeat is not a pass |
| G-5 |  | passed | LOCAL | Initial parent gates.exit=0 and package audit; later host ENOSPC repeat is not a pass |
| G-6 |  | passed | LOCAL | Initial parent gates.exit=0 and package audit; later host ENOSPC repeat is not a pass |
| G-7 |  | passed | LOCAL | Initial parent gates.exit=0 and package audit; later host ENOSPC repeat is not a pass |
| E-1 | yes | passed | UI + SSH | Decky ZIP update prompt confirmed; complete manifest 1.4.0; exact audited engine/frontend hashes; panel opens. evidence/zip-install.log |
| E-2 | yes | passed | RPC + SSH | Audited ZIP frontend and exact x86_64 engine hashes match device; evidence/lifecycle.log |
| E-3 |  | passed | SSH | SteamOS interpreter and x86_64 engine log verified; evidence/device-hashes.log and lifecycle.log |
| E-4 |  | partial | UI + RPC | SIGTERM followed by My Addons restarted engine; Retry screen did not appear. Repeat with a failing engine fixture |
| E-5 |  | passed | UI + SSH | Four reloads in journal unload manager before plugin, with no still-alive warning; lifecycle.log. Fifth reload also answered |
| E-6 |  | partial | RPC + SSH | Initial diagnosis errors=[] and bounded log clean; not an exhaustive scan of all logs |
| E-7 |  | pending | unavailable | Phone unreachable per parent; deploy same ZIP on arm64 when reachable |
| E-8 |  | pending | unavailable | Unsupported-machine diagnostic build not deployed; run isolated fixture then restore candidate |
| E-9 |  | partial | UI + RPC | Runner deploy, engine smoke, failed-step aborts, PNGs and down observed; not every deliberate-failure scenario repeated |
| E-10 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| E-11 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| E-12 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| E-13 | yes | partial | UI | Toast observers retained ordered Alpha/Stable notices and cleaned up; active-document eval read the focused Options document. Required source-change plus removal batch and deliberate-failure repetition remain. |
| E-14 |  | partial | UI | Two clean frontend-registration-only reloads opened without an engine-readiness wait and reached Options without an error. Earlier overlapping reload loop is not counted. evidence/acceptance-race2.log; third clean repeat remains. |
| Q-1 | yes | passed | UI | Virtual Xbox pad advances one tab per bumper and clamps at both ends; selected pills render. evidence/acceptance-empty-tabs.log |
| Q-1b | yes | partial | UI | Screens show LB/RB for runner virtual Xbox pad; physical Deck and external pad comparison remains |
| Q-1c | yes | partial | UI | Normal bumper transitions and clamping observed after ZIP installation; keyboard ownership, BODY-focus fixture and title-back matrix remain. |
| Q-2 |  | pending | unavailable | Physical touch not observed; owner repeats named touch action |
| Q-3 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| Q-4 |  | passed | UI | Closed and reopened on Options; ledger-ui.log |
| Q-5 | yes | partial | UI | Empty/installed fixture pickers and long Options focus scrolling observed. Full sticky-pane/fade measurements on a long My Addons list remain. evidence/acceptance-options-walk.log |
| Q-6 | yes | partial | UI | Empty/installed fixture pickers and long Options focus scrolling observed. Full sticky-pane/fade measurements on a long My Addons list remain. evidence/acceptance-options-walk.log |
| Q-7 | yes | partial | UI | WoWDeck Manager title observed on one line. Title/back-button fade and exact spacing measurements remain. |
| M-0 | yes | partial | UI | Find WoW screen shown with an empty catalog; Find discovers real clients. A selected empty fixture shows No addons yet without Find WoW. Empty/failed scan outcomes remain. acceptance-no-wow.log and acceptance-empty-tabs.log |
| M-1 | yes | partial | UI | Directional navigation reaches fixture rows individually. Large-list complete walk remains. acceptance-managed.log and acceptance-pause.log |
| M-2 | yes | partial | UI | Managed A Details, Menu Options and X Update work. Complete footer action/absence matrix remains. acceptance-managed.log and acceptance-update.log |
| M-3 | yes | passed | UI | Managed local-file and provider Details open; B returns to the originating row. acceptance-managed.log and acceptance-provider-install.log |
| M-4 | yes | partial | UI | X updates synthetic older Baganator to 870; Updated toast and final version observed. Row-spinner timing remains. acceptance-update.log |
| M-5 | yes | partial | UI | Managed Options lists Update first when available, Details, Ignore, Folders and Remove; B restores row. Menu colours/separator geometry remain. acceptance-update.log |
| M-6 |  | pending | unavailable | Physical touch not observed; owner repeats named touch action |
| M-7 |  | pending | unavailable | Physical touch not observed; owner repeats named touch action |
| M-8 |  | partial | UI | Category Counts removal default kept its Baganator dependency, which became not needed by any addon. Exact removal-toast and Remove both matrix remain. acceptance-libraries.log |
| M-9 |  | passed | UI | Cancel Remove on local-file fixture returns to its row and preserves installation. acceptance-managed.log |
| M-10 |  | partial | UI | A on unmanaged fixture opens Find online source/Folders/Remove folder; removal not confirmed |
| M-11 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-12 | yes | partial | UI + RPC | Shared QAM run observed Checking, 1/2 at 0%, 2/2 at 50%, Done 2/2. Steam-page run observed 1/3, 2/3, 3/3 and Updated 3 addons. Single-update progress, long-name layout and mid-run reopen remain. acceptance-shared-update.log and acceptance-steam-update.log |
| M-12b | yes | partial | UI + RPC | Shared QAM run observed Checking, 1/2 at 0%, 2/2 at 50%, Done 2/2. Steam-page run observed 1/3, 2/3, 3/3 and Updated 3 addons. Single-update progress, long-name layout and mid-run reopen remain. acceptance-shared-update.log and acceptance-steam-update.log |
| M-13 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-14 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-15 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-16 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-17 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-18 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-19 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-20 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-22 | yes | partial | UI | Options directional walk records focus and per-press scroll movement. My Addons, Get Addons and Manage backups long-list matrix remains. acceptance-options-walk.log |
| M-23 | yes | partial | UI | Details, managed Options and cancelled Remove restore the originating fixture row. Scrolled long list and installation-picker round trip remain. acceptance-managed.log |
| M-24 | yes | partial | UI | DBM channel menu lists Stable/Beta/Alpha; Alpha installs 12.1.26-4-gfc433f7 and adds ALPHA. Beta pick and selecting the marked channel remain. acceptance-channel.log |
| M-25 |  | passed | UI | Switching DBM Alpha back to Stable installs 12.1.26, removes ALPHA and leaves no update. Both ordered channel toasts captured. acceptance-channel.log |
| M-26 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-27 | yes | partial | UI | Channel install and rollback keep the fixture list available. Show ignored and continuous busy-state trace remain. acceptance-channel.log and acceptance-update.log |
| M-28 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-29 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-30 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-31 | yes | partial | UI + RPC | Shared QAM run observed Checking, 1/2 at 0%, 2/2 at 50%, Done 2/2. Steam-page run observed 1/3, 2/3, 3/3 and Updated 3 addons. Single-update progress, long-name layout and mid-run reopen remain. acceptance-shared-update.log and acceptance-steam-update.log |
| M-32 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-33 | yes | partial | UI + RPC | Required dependency installed and Show libraries exposed its needed-by text; default Remove kept it as an orphan. Baganator/Syndicator also observed. Remove both remains. acceptance-libraries.log and acceptance-shared-update.log |
| M-34 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-34b |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-35 | yes | partial | UI | Menu rollback restores acceptance-old and Undo rollback restores 870. Rollback-specific queued toast capture remains. acceptance-update.log |
| M-35b |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-36 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-36b |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-36d |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-36c |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-37 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-38 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-38b | yes | passed | UI | With automatic updates enabled through Options, Pause adds PAUSED and Resume removes it. Automatic updates turned off again through Options. acceptance-pause.log |
| M-38c |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-39 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-40 | yes | partial | UI | Two hand-created folders render UNMANAGED and Installed manually at the end. Show unmanaged saved-toggle matrix remains. acceptance-unmanaged.log |
| M-41 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-42 | yes | partial | UI | Private folder returns No online source; SpeedyAutoLoot source Details round trip and X adoption succeed, with source-change toast and rollback version. Subfolder lookup and rollback action remain. acceptance-unmanaged.log |
| M-43 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-21 | yes | partial | UI | Synthetic update sorts above current and unmanaged fixtures; update resolves to new version. Focus-to-next-update with two pending rows remains. |
| M-44 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-45 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| M-46 | yes | partial | UI + RPC | Fixture and Forever engine operations isolated; full UI-selected installation action matrix remains |
| M-47 | yes | partial | UI | Steam-page Update all completes while QAM is closed; My Addons button opens the new versions immediately. Automatic-update and TradeSkillMaster reopen branches remain. acceptance-steam-update.log |
| M-48 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-1 | yes | partial | UI | Fresh Get Addons nav and destination list seen; physical touch entry not tested |
| GA-2 | yes | partial | UI | Latest, Popular, Manual Install and TSM panes open; rapid focus-only animation and clamps remain |
| GA-3 | yes | partial | UI | Latest/Popular/Manual panes and category rendered; search keyboard input remains |
| GA-4 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-5 | yes | passed | UI | Right from Latest enters first result; B collapses to Get Addons nav bar. Provider Details remain a modal. acceptance-empty-tabs.log and acceptance-provider-install.log |
| GA-6 | yes | partial | UI | Popular Load more focuses OpenMap, its first new row. Latest Load more and end/cap behaviour remain. acceptance-libraries.log |
| GA-7 | yes | failed | UI + RPC | Direct install and immediate dependency succeed, but required dependencies of that dependency are skipped: Category Counts brings Baganator without required Syndicator. Repeated in clean PTR fixture. #356; acceptance-provider-install.log and acceptance-transitive.log |
| GA-8 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-9 | yes | partial | UI | Popular Source opens inline and B returns without collapse; provider Details restores its row. Category pick, source pick and full geometry matrix remain. acceptance-libraries.log |
| GA-10 | yes | partial | UI | Search and Popular result A opens provider Details; B restores its result. Collapsed and Details-install variants remain. acceptance-provider-install.log and acceptance-punctuation.log |
| GA-11 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-12 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-13 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-14 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-15 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-16 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-17 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-27 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-18 | yes | partial | UI | Latest and Popular Right enter first result; Up reaches Source. Search and Manual Install enter text controls. A-entry variation remains. acceptance-empty-tabs.log and acceptance-libraries.log |
| GA-19 | yes | partial | UI | Popular Source and Category render together with both discover sources enabled. One-source and ellipsis geometry matrix remain. acceptance-libraries.log |
| GA-20 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-21 | yes | partial | UI | Latest, Popular and Search source-off screens name their compatible sources; destination needs-source labels appear. Button-on-entry focus and icon geometry remain. acceptance-sources2.log |
| GA-22 | yes | partial | UI | Open addon sources enters Options at sources. Exact three-pulse timing and marked-row measurements remain. acceptance-sources2.log |
| GA-22b | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-23 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| GA-24 | yes | passed | UI | Right from Latest enters first result; B collapses to Get Addons nav bar. Provider Details remain a modal. acceptance-empty-tabs.log and acceptance-provider-install.log |
| GA-25 | yes | partial | UI | Popular Source opens inline and B returns without collapse; provider Details restores its row. Category pick, source pick and full geometry matrix remain. acceptance-libraries.log |
| GA-26 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-1 | yes | passed | UI | News-card Details observed from managed My Addons and provider results. acceptance-managed.log and acceptance-provider-install.log |
| D-1b | yes | partial | UI | Details screenshot captured docked; physical handheld/news comparison and scroll-end remain |
| D-2 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-3 |  | partial | UI | Live Auctionator description loaded; complete long-card scrolling remains |
| D-3a |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-3b | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-4 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-5 | yes | partial | UI | Category Counts Details says Needs 1 other addon, installed automatically. Installed Requires/Missing matrix remains. acceptance-provider-install.log |
| D-5b | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-5d | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-5c |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-6 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-7 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| D-8 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-1 | yes | partial | UI | Keyboard directional walk reaches Options controls from top through Diagnostics and back with per-press scroll evidence. Complete controller-only and visual audit remain. acceptance-options-walk.log |
| O-2 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-2a |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-2b |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-3 |  | passed | UI | Add WoW folder opens picker directly; B returns to same row; options.log |
| O-3b | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-3c | yes | partial | RPC | Version fixture added with custom name; single-folder Add dialog flow remains |
| O-3d | yes | partial | UI | Installation details, Export, Import and Manage backups return to originating rows; nested Import installation picker changes its target. Other dropdowns remain. acceptance-options2.log and acceptance-portability.log |
| O-3e |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-3f |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-3g |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-3h |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-3i |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-3j |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-4 |  | partial | RPC | Active fixture removed without deleting files; UI confirmation and removal toast remain |
| O-4b |  | partial | UI + RPC | Name, hidden=true and autoUpdateEnabled=false restored by add; hidden active picker includes fixture and Unhide. Scan, SD and custom layout matrix remains |
| O-5 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-5b | yes | partial | UI | Y on Active installation opens fixture details with version unknown, manual source, game folder and addon count; B restores picker. Real detected-client version/build comparison remains. acceptance-options.log |
| O-5c | yes | partial | UI | Y on Active installation opens fixture details with version unknown, manual source, game folder and addon count; B restores picker. Real detected-client version/build comparison remains. acceptance-options.log |
| O-5e | yes | partial | UI | Installation details, Export, Import and Manage backups return to originating rows; nested Import installation picker changes its target. Other dropdowns remain. acceptance-options2.log and acceptance-portability.log |
| O-6 |  | partial | UI + RPC | Create export code shows 3 exported; Copy toasts Export code copied. Same payload used for file import. Save-to-file UI remains. acceptance-sources2.log and acceptance-portability.log |
| O-7 |  | partial | UI | Actual file picker loads exported text into second fixture: 1 new, 2 already installed; Install makes all 3 installed. String paste and WowUp-origin text remain. acceptance-portability.log |
| O-8 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-9 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-9a | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-9b | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-9c |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-9d |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-10 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-10a |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-10b |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-11 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-12 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| O-13 |  | partial | UI | Diagnostics opens and Copy leaves it open; B restores Diagnostics. Full scroll, Close and value/privacy audit remain. acceptance-library-settings.log |
| O-13a |  | partial | UI | Diagnostics opens and Copy leaves it open; B restores Diagnostics. Full scroll, Close and value/privacy audit remain. acceptance-library-settings.log |
| O-13b | yes | partial | UI | Copy export and Copy diagnostics actions observed; export copy toast retained. Automated Ctrl-V did not populate Import, so clipboard round trip is unproven. Folder copy and physical touch remain. acceptance-portability.log |
| O-14 |  | partial | UI | Third-party notices renders and B returns to row; full scroll and reopen matrix remains |
| L-1 | yes | partial | UI | Steam library modal shows no games, add/find rows and page controls; adding WoW changes caption to On World of Warcraft. B restores Steam library. Full row-state matrix remains. acceptance-library-settings.log |
| L-1a | yes | partial | UI | Steam library modal shows no games, add/find rows and page controls; adding WoW changes caption to On World of Warcraft. B restores Steam library. Full row-state matrix remains. acceptance-library-settings.log |
| L-2 | yes | partial | UI | Manually linked game page shows one addon box, Check when current and Update all with pending fixture updates; My Addons opens panel. Full focus/style matrix remains. acceptance-library-settings.log and acceptance-steam-update.log |
| L-3 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-4 |  | partial | UI | Addon box under Play with Update all and My Addons; shared progress and 76px measurements remain |
| L-4a |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-4b |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-5 | yes | partial | UI | One band and artwork survive plugin reloads; other games and Steam restart not tested |
| L-6 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-6a | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-6b | yes | partial | UI | Add a game lists non-Steam shortcuts; selecting WoW closes picker and marks it Added by you. Exclusion and B-repeat matrix remain. acceptance-library-settings.log |
| L-6c | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-6d | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-7 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-8 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-9 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-9a |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-10 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-10a |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-10b |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-11 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-12 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-13 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-14 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-15 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-16 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-17 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-18 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-19 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-20 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-21 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-22 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-23 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-24 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-25 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-26 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-27 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-28 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-29 | yes | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-30 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-31 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-32 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| L-33 |  | pending | unavailable | Named Steam integration branch not exercised; use plugin-only fixtures and preserve session/settings |
| PU-1 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-1b |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-2 |  | partial | UI + SSH | Loopback fixture that accepts TLS then drops, twice: toast "Couldn't check for updates", engine and every other feature kept running. Real Wi-Fi-off and log-error detail remain. session2/resume-pu-offline.log |
| PU-3 | yes | passed | UI | Fixture "current": forced check, row "WoWDeck 1.4.0 / Up to date", one toast "WoWDeck is up to date", no panel. session2/resume-pu-current-ui.log |
| PU-4 | yes | passed | UI | Fixture "stable-newer": one toast "WoWDeck 1.4.1 is available", row "WoWDeck update available 1.4.0 → 1.4.1" with no URL, so it ends inside the QAM. session2/resume-pu-offer-ui.log and stage logs |
| PU-5 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-5b |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-5c |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-6 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-7 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-8 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-9 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-10 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-16 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-17 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-11 | yes | passed | UI | Diagnostic 1.4.1 package through the fixture: progress, "Preparing…", Decky's own prompt "Update WoWDeck to version 1.4.1?", engine log `[self-update] staged WoWDeck 1.4.1 … (sha256 32211ee9…)`, staged zip mode 0600 and exact size. Prompt cancelled. session2/resume-pu-stage2.log |
| PU-12 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-13 |  | passed | UI | Decky prompt cancelled with B twice, nothing changed, the old version kept running and Update worked again. session2/resume-pu-stage2.log and resume-pu-503.log |
| PU-14 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-15 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-18 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-19 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-20 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-21 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-22 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-23 | yes | passed | UI | Diagnostic 1.4.1-beta.99 through the fixture on Beta: "Preparing…", Decky's prompt names 1.4.1-beta.99, never "could not be verified", engine log `[self-update] staged WoWDeck 1.4.1-beta.99 … (sha256 d54c0d66…)`, staged zip mode 0600. Prompt cancelled; channel restored to Stable. session2/resume-pu-beta3.log |
| PU-24 | yes | partial | UI | Y on the Updates section opened "WoWDeck 1.4.1 release notes", plain fixture text with Update focused and B returned focus. A on the modal's Update, real published notes and length scroll remain. session2/resume-pu-offer-ui.log |
| PU-25 | yes | partial | UI | Check again ran the forced check; an unreachable fixture and an all-404 fixture each gave "Couldn't check for updates" with the offer kept. Double-press dedupe, "up to date" wording path and WoW-running case remain. session2/resume-pu-fail404.log and resume-pu-offline.log |
| PU-26 | yes | partial | UI | X on the Updates section ran a check; up-to-date case toasted "WoWDeck is up to date" and A opened the channel modal with Stable focused. The ⋯ row's exact focus matrix and no-Y state remain. session2/resume-pu-current-ui.log |
| PU-27 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-28 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-28b |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-29 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-30 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-31 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-32 | yes | partial | UI | PR list opened from the channel modal: empty list reads "No PR builds right now.", populated list shows "#9001 … 1.4.1-pr.9001", rows are focusable and B closes. Label-removal and long multi-PR navigation remain. session2/resume-pu-pr-empty.log and resume-pu-pr-row.log |
| PU-33 |  | partial | UI | A on the PR row opens the install dialog with Install focused; Cancel returns. Install started an in-modal download, wrote `wowdeck-update-1.4.1-pr.9001.zip` (mode 0644, where stable and beta wrote 0600) and Cancel download returned to Options. Confirm-install and the PR-persisted channel remain. session2/resume-pu-pr-install.log |
| PU-34 | yes | pending | unavailable | Requires a running PR-stamped diagnostic engine and a rebuild publish; not exercised |
| PU-35 |  | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-36 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-37 | yes | partial | UI | Progress replaced the button with "DOWNLOADING X OF 73.9 MB"; B stopped a slow download with no staged zip left; a 503 asset and a truncated transfer gave "Couldn't update WoWDeck / Couldn't download the update. Try again" and Update worked again. Bar width, Wi-Fi-off mid-download and the throttled case (failure toast while the engine still staged) are recorded in the session-2 observations. session2/resume-pu-download-cancel.log and resume-pu-503.log |
| PU-38 | yes | partial | UI | Install in the PR list started an in-modal download whose Cancel download returned to Options; the staged PR zip was written. Bar-span measurement and mid-download Wi-Fi-off remain. session2/resume-pu-pr-install.log |
| PU-39 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-40 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-41 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-42 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-45 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-46 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| PU-47 | yes | pending | unavailable | Update/channel response fixture not set up; run named scenario with recorded responses and restore channel |
| W-1 | yes | passed | UI | Options and Manage backups distinguish No backups yet and Last backup for selected fixtures. acceptance-options2.log and acceptance-empty-backups.log |
| W-2 | yes | partial | UI + SSH | Back up now creates a real 2-file fixture ZIP and reports Backup created. Tiny backup did not establish progress-percent timing. acceptance-options2.log |
| W-3 |  | partial | UI | Manage backups lists manual/safety rows; A opens Restore and B restores Manage backups. Long-list scroll and footer/X-delete matrix remain. acceptance-restore.log |
| W-3b |  | pending | unavailable | Physical touch not observed; owner repeats named touch action |
| W-4 |  | partial | UI + SSH | Restore changes disposable saved variable from after back to before and creates safety backup. Toggle colour/default/focus measurements remain. acceptance-restore.log |
| W-5 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-6 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-7 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-8 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-9 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-10 |  | partial | UI | Real file picker imports copied fixture ZIP after its original is deleted; Backup added to the list appears. W-33 notice/switch/global-busy matrix remains. acceptance-backup-import.log |
| W-11 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-12 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-13 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-14 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-15 | yes | passed | UI | No-WTF PTR fixture focuses Import with Back up disabled. After WTF appears, reopening focuses Back up; Down reaches Import. acceptance-empty-backups.log |
| W-16 | yes | partial | UI | Copy settings from another version is present with other fixture/previous backups. Empty cross-version-source case remains. acceptance-empty-backups.log |
| W-17 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-18 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-19 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-20 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-21 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-22 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-23 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-24 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-25 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-26 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-27 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-28 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-29 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-30 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-31 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-32 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-33 |  | partial | UI | Real file picker imports copied fixture ZIP after its original is deleted; Backup added to the list appears. W-33 notice/switch/global-busy matrix remains. acceptance-backup-import.log |
| W-34 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-35 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-36 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-37 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-38 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-39 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-40 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| W-41 |  | pending | unavailable | WTF operation not run; create disposable WTF/backups and run named case without owner restores |
| N-1 |  | pending | unavailable | Notification/in-game branch not exercised; use disposable records and direct audio/game observation where required |
| N-3 |  | pending | unavailable | Notification/in-game branch not exercised; use disposable records and direct audio/game observation where required |
| N-2 |  | pending | unavailable | Notification/in-game branch not exercised; use disposable records and direct audio/game observation where required |
| N-4 |  | pending | unavailable | Notification/in-game branch not exercised; use disposable records and direct audio/game observation where required |
| N-5 |  | pending | unavailable | Notification/in-game branch not exercised; use disposable records and direct audio/game observation where required |
| N-6 |  | pending | unavailable | Notification/in-game branch not exercised; use disposable records and direct audio/game observation where required |
| N-7 |  | pending | unavailable | Notification/in-game branch not exercised; use disposable records and direct audio/game observation where required |
| R-1 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-2 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-3 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-4 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-5 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-6 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-7 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-8 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-9 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-10 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-11 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-12 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-13 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-14 |  | pending | unavailable | Fault fixture not set up; run named failure under disposable installation and verify recovery |
| R-15 |  | failed | RPC + SSH | 256MiB fixture installs/updates/rolls back, no restart. Peak RSS 498MiB live, 329-399MiB isolated; #354 |
| MI-115-1 |  | partial | UI | File picker shows folders and zip/rar/7z restriction; nested navigation not exercised |
| MI-115-2 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| MI-115-3 |  | partial | UI | One file-picker cancel restores pane and Browse focus; five-cycle repetition remains |
| MI-115-4 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| MI-115-5 |  | partial | UI | Popular Details returns to Auctionator; collapsed install-picker return remains |
| MI-115-6 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| MI-128-1 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| MI-126-1 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| MI-129-1 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| MI-130-1 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| FP-133-1 | yes | passed | UI | Manual Install Browse opens actual Steam user home /home/deck and lists its folders. Nested navigation installs the ZIP. acceptance-file.log |
| FP-133-2 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| FP-133-3 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| LIB-135-1 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| LIB-135-2 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| LIB-135-3 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| LIB-137-1 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| LIB-136-1 | yes | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| LIB-136-2 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| TSM-174-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-174-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-175-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-175-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-175-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-175-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-176-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-176-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-176-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-176-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-176-5 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-177-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-177-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-177-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-177-5 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-177-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-178-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-178-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-178-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-178-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-179-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-179-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-179-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-182-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-182-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-182-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-182-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-187-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-187-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-187-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-187-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-194-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-194-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-194-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-194-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-194-5 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-192-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-192-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-192-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-192-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-193-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-193-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-193-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-195-1 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-195-2 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-195-3 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-195-4 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-195-5 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-195-6 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| TSM-195-7 |  | pending | unavailable | Named TSM/account branch not executed; use isolated account or recorded response fixture |
| UPDATED-196 |  | pending | unavailable | Not executed in this pass; resume exact regression-plan row with disposable fixtures and record UI evidence |
| LEDGER-311-1 |  | partial | UI | Auction data shows signed-in state and 3 of 10 realms followed; full scroll and footer audit remains |
| LEDGER-311-2 |  | partial | UI | D-pad switches pills; bumper matrix from every pill remains |
| LEDGER-311-3 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-311-4 |  | partial | UI + RPC | Ready Forever records and copied fixture records rendered with WoW closed; running/missing/empty states remain |
| LEDGER-311-5 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-311-6 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-311-7 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-312-1 |  | partial | UI + RPC | Ready figures and gold graph render; full directional walk remains |
| LEDGER-312-2 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-312-3 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-312-4 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-312-5 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-312-6 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-1 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-2 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-3 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-4 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-5 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-6 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-7 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-313-8 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-314-1 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-315-1 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-316-1 |  | partial | UI | 40-row pages and R2 observed, no horizontal overflow; legacy All items dialog and every page remain |
| LEDGER-317-1 |  | partial | UI + RPC | Export picker opened and cancelled; two fixture RPC exports written and CRC-valid; CSV value comparison remains |
| LEDGER-317-2 |  | partial | RPC | Second export adds (1), each ZIP has six CSVs and valid CRC; SD, read-only, no-record and gold-only branches remain |
| LEDGER-319-1 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-319-2 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-319-3 |  | partial | UI | Coloured coins and losses visible; complete amount/zero matrix remains |
| LEDGER-319-4 |  | partial | UI | R2, sorting and Wowhead return to same row work; battle pets and sticky-header scroll remain |
| LEDGER-319-5 |  | pending | unavailable | Named Ledger branch not executed; recreate required record/account fixture and run exact plan row |
| LEDGER-323-1 |  | partial | UI | Up reaches Item, Right/A sorts Sold and R2 moves page; tri-state sort, audio and scroll-retention matrix remain |
| LEDGER-323-2 |  | partial | UI | Wowhead B round trip retains Sold page 2 and Shiny Red Apple; close/reopen reset remains |
| LEDGER-323-3 |  | partial | UI | Two real pages have zero horizontal row overflow; widest numbers and full rarity matrix remain |
| LEDGER-PILL-1 |  | partial | UI | Title plus three pills fit; Right on Ledger does nothing; full Left-to-destination traversal remains |
| LEDGER-PILL-2 |  | partial | UI | Dashboard has graph/figures and Ledger has export/list; read-count instrumentation not installed |
| LEDGER-PILL-3 |  | partial | UI | Name lines and five numeric columns fit at 507px pane; full sticky/fade and label alignment measurements remain |
| LEDGER-PILL-4 |  | partial | UI | Header, Sold sort, R2 and Wowhead return observed; once-only reentry focus matrix remains |
| LEDGER-PILL-5 |  | partial | UI | Y reaches Sold header and Left returns to destination; scrolled frame-by-frame retention remains |
| LEDGER-PILL-6 |  | partial | UI | Second B round trip automatically reopens Get Addons on same item; first immediate probe saw library. Home exit remains |
| LEDGER-ICON-1 |  | partial | UI | Real CASC renders 40 of 40 icons on pages 1 and 2, 64px decoded; in-game comparison and mixed no-icon alignment remain |
| LEDGER-ICON-2 |  | passed | UI | Copied-records non-Battle.net fixture shows 40 rows, zero icons, names at left and zero row overflow; no-icons.png |
| LEDGER-ICON-3 |  | partial | UI | Icons loaded on post-start first and second pages; exact first-load timing and disk-growth isolation were not measured |
