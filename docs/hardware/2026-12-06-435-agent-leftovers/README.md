# What Blizzard's Agent keeps after a cancel or a handoff, kaptan 2026-12-06

The device check of #435. A cancelled or handed-off client leaves three things behind, and each one can stop the next download of that client through the same Battle.net while another client stays in the WoW folder. The Agent's own record of the client is harmless. The operation WoWDeck interrupted comes back for about ten seconds at the next Agent start. The client's state in the WoW folder makes the next install fail with error 5016. Removing the client's record from `.product.db` by hand cleared the block on the stick, but the same record in a clean folder on internal storage blocked nothing, so file edits are not a fix to build on. `POST /uninstall`, which WoWDeck never sends today, was accepted by every freshly started Agent it was asked of and removed all three.

The fix I recommend for #436 is at the end. The Agent's answers are recorded in [leftovers.json](../../../backend/tests/fixtures/install/agent/leftovers.json).

## Build, fixture and method

DEVICE, 2026-12-06, kaptan, Jovian NixOS, Game Mode, 10:12 to 11:36 CET. Times below are kaptan's clock. The Agent writes its log lines in UTC.

Build `467f43f` on `feat/370-battlenet-setup`, installed on kaptan since 03:47: `main.py` `b18cca79…`, `dist/index.js` `58d11802…`, engine `ad00a448…`, all read with `sha256sum` over SSH. The run changed no product code.

Fixture, the stick. The ext4 USB stick `WoWCard` (`/dev/sda1`, 57 GB) with its own Battle.net, shortcut 2811602936 "World of Warcraft Classic (WoWCard)", Agent 2.42.1.9886 in `WoWCard/WoWDeck/prefix`, and the WoW folder `WoWCard/World of Warcraft` holding Classic Era in `_classic_era_`. Before the run the stick's Agent held records for `wow_classic` (version 5.5.4.71317, progress 0.0170) and `wow_anniversary` (0.1027), left by E-50, E-56 and the first run of this ticket. The client downloaded in the tests was Classic (`wow_classic`), 20.1 GB, because the wizard counts Classic Era as already on the stick.

Fixture, internal storage. Battle.net 2559571446 from E-17's later setups, Agent in its `compatdata` prefix, and the new empty folder `~/Games/WoW-435`. I removed it at the end.

Method. Every WoWDeck call is **RPC** through the CEF tunnel. I copied the Agent's own database, the WoW folder's `.build.info` and `.product.db`, the Operations logs and the Agent's HTTP log off the stick with `snap` and `snapg` over SSH (**SSH**, read-only) at 27 points. `POST /uninstall` and the `GET` probes went to the Agent's port directly from kaptan's Linux side with the helper's token (**RPC**, not a call WoWDeck makes). Two limits of that route are in "Does `POST /uninstall` work".

Evidence: [stick snapshots](evidence/stick-snapshots.txt), [stick Operations logs](evidence/stick-operations.txt), [stick Agent errors](evidence/stick-agent-errors.txt), [internal snapshots](evidence/internal/snapshots.txt), [internal Operations logs](evidence/internal/operations.txt), one [timeline](evidence/timelines/) per step, and the [scripts](evidence/scripts/).

## What a cancel and a handoff leave (question 1)

WoWDeck's cleanup removes the client folder and stops the Agent. With another client in the WoW folder it keeps the shared root files. The Agent is ended mid-job, so it saves nothing on purpose. What it still holds, read from the copies:

| Where | After a cancel (T2, T5, T4a) | After a handoff (V0, V1) |
| --- | --- | --- |
| Agent database, product record | stays: path `W:/World of Warcraft`, subpath `_classic_`, version, progress (T2: exists, 5.5.4.71317, 0.0170; T5: no version, progress 0) | stays, the same |
| Agent database, operation | unfinished: `/install/wow_classic` and `/update/wow_classic`, requester `cscript.exe` | finished; the next start resumes nothing |
| `.build.info` | the client's row, when one was written | the client's row |
| `.product.db` in the WoW folder | the client's record: blank while the download runs, with version and progress after an operation of that client ended with an error | the client's record with version and progress, written at the failed install |
| `Data/` | `Data/wow_classic/` (18 entries), the client's archives in `Data/data`, its indices in `Data/indices` | the same |
| Client folder | removed by WoWDeck, unless the Agent had refilled it before the download (T4a) | removed by WoWDeck |

The Agent writes a blank record for a client into the WoW folder's `.product.db` when its download starts (T5, 195 B on internal storage, no version, progress 0). It fills in version and progress when an operation on that client ends with an error. On the stick that happened at the failed install of 03:51:54 and after the folder loss of E-56. Those records are the ones that matter in question 4.

At every start the Agent recreates a client folder its record names and the WoW folder lacks. Its log says `Setting playable to false for wow_classic - Game subfolder _classic_ was removed and has been recreated.` (10:23:27). So `_classic_` and `_anniversary_` come back empty after each of WoWDeck's cleanups.

## Does the Agent take the operation up again (question 2)

Yes, after a cancel and after a pause, and it gives up within seconds. Three of the four starts after a kill mid-download logged `Resuming OP_UPDATE for 'wow_classic'` (V3 09:34:49, T3a 09:41:38, T4a 09:59:44 UTC); S5 did not. The night's logs show the same split, six resumes and two starts without one.

The resumed operation ends by itself. In T3a WoWDeck asked nothing until 10:41:57. `GET /update/wow_classic` answered state 1003 at 10:41:41 and 404 at 10:41:42. The Operations log has `Cancel requested for active operation - OP_UPDATE for 'wow_classic'` at 09:41:48, ten seconds after the start, then `done Canceling`.

That is not what 5016 is. The two failures look alike in WoWDeck's log and have different causes:

- State 1202. A start that asks within the ten seconds gets it. V3: the Agent resumed at 10:34:49, WoWDeck's finalize came at 10:34:56, the answer at 10:34:59 was `state 1202`, `installed true`, `progress 0.0170`, and WoWDeck handed off.
- State 1200 with error 5016, `Failed to initialize the tact instance`. It comes at the finalize of a new install on an Agent that resumed nothing, while the WoW folder holds the client's state. V0 (10:27:07) and V1 (10:29:01), and the first run of this ticket at 03:51:55.

None of this touches the resume after a pause (`POST /update` on a fresh Agent with the files intact). The logs hold eight such resumes that went on to download (E-56 at 02:23 and 02:27 UTC, the Anniversary ones of December 5).

## Does `POST /uninstall` work (question 3)

Yes, on a freshly started Agent, and it is never refused with 2410 there. The request was `POST /uninstall {"uid":"wow_classic","run_compaction":true}`:

| Asked | Agent's answer | What the Agent did |
| --- | --- | --- |
| T3b, 18 s after a start (10:47:24) | 200 `{"response_uri": "/uninstall/wow_classic"}` | `Reservation Created for wow_classic:OP_UNINSTALL`, `Reservation Canceled` one second later. `GET /uninstall/wow_classic` answered `{"progress": 0.0}` until WoWDeck stopped the Agent at 10:48:03. Nothing on disk changed. |
| T3c, the next start (10:50:19) | nothing asked | `Resuming OP_UNINSTALL for 'wow_classic'`, then `Concurrent operation OP_UNINSTALL for 'wow_classic' completed` ten seconds later |
| T3c again, 60 s after that start | 200 `{"error": 2421}` | nothing left to uninstall. `GET /uninstall/wow_classic` is 404 from then on |
| S5, 10 s after a start (11:31:07) | 200 with the same `response_uri` | deferred the same way, completed at the next start (S6, 11:33:54) |

The uninstall removes the client folder, the client's row in `.build.info` and its record in the WoW folder's `.product.db`. After S6 the Agent's database no longer has `wow_classic`; Classic Era's record is unchanged. The next download of the client then starts from zero and goes on. In T5 the first answer after the finalize has `installed false` and `local_version ""`, and `_classic_` held 233 MB three minutes later.

What it leaves: `Data/wow_classic/` and the archives (the stick's `Data` stayed at 5.0 G), and two files in the client folder, `libxell.dll` and `WowClassic_loader.dll` (38 MB together), after S6.

Two things the run did not settle:

- Whether the uninstall runs in the same session once the Agent's own update is over. On the stick that update took 17 to 50 s, and the uninstall had not started 30 s later in T3b. Each time, the next start finished it in one second.
- Whether a resumed download operation makes `/uninstall` refuse. S5 was meant to ask within those ten seconds, but that start resumed nothing. The spike's 2410 came while a download ran (#366, `refusedMidJob` in `uninstall.json`).

The call was made from kaptan's Linux side, so the Agent could not name the process that asked. A download asked that way was cancelled two milliseconds after it became active (T3a), so this route is good for `/uninstall` and for reading, not for starting an install.

## Removing rows from the shared files by hand (question 4)

On the stick it was enough, and it did not hold elsewhere. Each row is a fresh Agent, then a form and a finalize through WoWDeck, in the same WoW folder:

| WoW folder | `.build.info` row | `.product.db` record | Result |
| --- | --- | --- | --- |
| stick, V0 | there | there | handoff, 1200 with 5016 |
| stick, V1 | removed | there | handoff, 1200 with 5016 |
| stick, V2 | removed | removed | 1008, then 1000 behind the Agent's own update, then 1003. Downloading, 1.5 % |
| stick, T2 | back | removed | 1008, then 1003. Downloading 1.7 % fourteen seconds after the finalize |
| stick, T4a | there | removed | 1003, 212 MB of 19.96 GB. Downloading 1.06 % |
| internal, q3 | absent | blank record from the download's start | 1003. Downloading |
| internal, q4, q5 | absent | the stick's record, path `W:/World of Warcraft` | 1003. Downloading |
| internal, q6 | absent | the same record with this folder's path | 1003. Downloading |

So the `.build.info` row makes no difference. The `.product.db` record is needed for the block on the stick, since removing it cleared the block three times with nothing else changed. It is not enough on its own, since a copy of it in an otherwise clean folder on internal storage blocked nothing. I did not find the other file that makes it a block.

Two leftovers survive any file cleanup:

- The resumed operation. A start asked inside its ten seconds gets 1202 (V3). Waiting 25 s after `install.agentStart` was enough in T4a.
- The folder the Agent refills. In T4a the resumed operation wrote 230 MB into `_classic_` before WoWDeck's `install.download` saw the folder. The download then counted the client as older than itself, and the cancel kept it: `cleanup kept, reason client_existed`. On internal storage the same happened to `Data`, `Launcher.db` and `.patch.result` in q4, and the cancel kept them.

## With no other client in the folder (question 5)

Removing the shared files clears the block, so they carry it. I could not rebuild the block by hand.

- q1 to q2. Classic downloaded to 4.2 % into the empty folder, then cancel. The cleanup removed `_classic_`, `Data`, `.build.info`, `.product.db`, `Launcher.db`, `.battle.net` and the launcher. The Agent still held its record (exists, 5.5.4.71317, progress 0.0261) and the unfinished operation. The next download started at once and reached 2.6 %: 1003 from the first answer.
- q3 to q6. The same after a cancel, with a `.product.db` put back each time: the blank one from q1, then the stick's record for this client, first with its own path, then with this folder's. All four starts downloaded.

This matches E-29, which passed with an empty folder for the same reason.

## Recommendation for #436

Have the Agent uninstall the cancelled or handed-off client, on the next Agent start in that Battle.net, before the form. `POST /uninstall {uid, run_compaction: true}`, then wait until the client is gone, then start the download.

Why this one:

- It was accepted on every fresh Agent, including one that still held an unfinished download operation.
- It removes what WoWDeck's file cleanup cannot reach: the Agent's record, the stored operation and the client's rows in the shared files.
- The download afterwards starts from zero, which loses nothing WoWDeck meant to keep. Cancel and the handoff already delete the partial client.
- Editing `.product.db` worked on the stick, but the internal run shows that WoWDeck would rely on a rule this run did not find.

What the ticket has to settle, with the fake Agent on [leftovers.json](../../../backend/tests/fixtures/install/agent/leftovers.json):

1. The wait. The Agent defers the uninstall until its own update is over. Bound the wait, and count the next Agent start as the way it completes.
2. What the Agent leaves. Remove the client folder's two leftover files after the uninstall, and only those. `Data` stays as it is today.
3. The first ten seconds. If `GET /install/<uid>` answers 1202 after a start, the Agent is clearing a resumed operation. Wait for it to end instead of handing off.
4. `existed`. A client folder the Agent recreated or refilled before `install.download` is not older than the download. The same for `Data`, `Launcher.db` and `.patch.result`.

## What changes in ADR 0022 and the glossary

ADR 0022 gets a paragraph. It now describes the handoff's cleanup as removing the partial download. The paragraph says that Cancel and the handoff also have the Agent uninstall the client on the next Agent start, and that this is the one call WoWDeck makes that Battle.net's own uninstall uses. The spike's rule stands: the Agent refuses `/uninstall` while it has a job, so WoWDeck asks an Agent that resumed nothing or has given its operation up.

The glossary's Cancel and Handoff keep their meaning for the player. Each says "WoWDeck stops Blizzard's Agent, then removes the partial client from the WoW folder". Add that the Agent forgets the client at the next start. Cancel lists "uninstall" under avoid, which stays right for the word the player sees.

Three places say WoWDeck never sends `/uninstall` and need the same edit: the `install.cancel` contract, E-29's expected results and the header of `PartialClient.ts`.

## Findings for other tickets

- #432 and E-58. After a cancel with nothing on disk, the Agent's first answer carries the progress it saved. q2 answered `progress 0.026103865483392084` with an empty folder, and `install.downloadState` read `preparing` at 2.61 % before it read `downloading` at 2.61 %.
- #434 and E-60. A cancel from `downloading` on the stick (T4a) logged `prefix kill` with `killed ["gamescopereaper S","pv-adverb S"]`, `left []`, `waitedMs 0`, then `cleanup stop, code stop_failed`. E-60 expects `stop_failed` to be gone when `left` is empty. A zombie `Agent.exe` (state `Z`) stayed in the process list until it was reaped.
- #431 and E-57. `install.battleNets` lists a client as on a Battle.net while its folder is gone. It listed `wow_classic` and `wow_anniversary` with neither folder on the stick.
- The stick's `_anniversary_` record (0.1027) is the same kind of leftover and was left alone.

## State left on kaptan

Stick `WoWCard`, unmounted, labelled `WoWCard`, no download in progress, no process in its prefix. Its WoW folder is `_anniversary_` (empty), `_classic_era_`, `Data`, `.battle.net`, `.build.info` with the Classic Era row, `.product.db`, `Launcher.db`, `.patch.result`, the launcher and `wowdeck.json`. The Agent holds Classic Era and `wow_anniversary`. My copies of the two edited files are in `WoWCard/WoWDeck/kt-backup/`. Internal storage has `~/Games/WoW-435` removed and Battle.net 2559571446's Agent back to the record it had before, Classic Era only. The tested build stays installed.
