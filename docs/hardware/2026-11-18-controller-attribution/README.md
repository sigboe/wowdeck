# Steam Input attribution on the Deck, 18 November 2026

Completed with 2 hours and 9 seconds of confirmed runtime across one suspend and resume. The experiment tests whether Steam credits an original Xbox 360
Workshop layout to an idle World of Warcraft session launched through a
differently named shortcut. The two-hour window measures elapsed time with
WoW in the foreground and the virtual controller connected. Steam's
accounted active seconds and its server aggregate are separate observations.

## Build and fixture

- DEVICE, SSH deployment. WoWDeck PR #270 head `4d206c5a9b5607b67a139f1ef524c17bb1363d7a`,
  frontend, bridge and engine. Deployed SHA-256 values are
  `471e1cd096a23c9ed4d7c5644c99ca617f650e3052c42e5df33a4285fc4f1397`
  (frontend), `fbe53d749f47d477493d2040fe7e0aba3290bacadbd8a0d3bf0e470be48256f7`
  (bridge), and `f8ddedcf64da14ffd857ee3451e00812607e2c69cd29ef29527b86fde30222cd`
  (x86_64 engine).
- DEVICE, Steam shortcut and native Controller Configurator. The fixture
  shortcut is `WoWDeck Attribution Test 9e81861fb29c4551bcfccefd696a6555`,
  pointing to `/usr/bin/true`. It was used to publish the Xbox 360 Gamepad
  template as Workshop item `3841861598`. Steam's source-app selection log
  records the full fixture name. The fixture shortcut was never launched.
- The catalogue parser accepted the fixture on the isolated test branch.
  Steam's downloaded VDF SHA-256 is
  `ad2a2bf9ff45e702c7986915b86259380b60fd74dc7034a58ba4c9fa06eab1a9`.
  [Catalogue test commit](https://github.com/sigboe/steam-input-layouts/commit/0bbacca6c7015dac5845e575e1c63e1784a5a2fc)
- The first publication attempt, item `3841860335`, used the executable
  basename as its Steam shortcut name. It was removed from the test catalogue
  in a revert commit. Its brief device session is excluded from the experiment
  and from the corrected item's baseline.

## Observations

| Claim | Result | Method and evidence |
| --- | --- | --- |
| Preserve the owner's daily controller layout | Passed before the run | DEVICE, SSH and Steam native selection. The built-in Deck controller was using a personal autosave titled “Gamepad with Mouse Trackpad.” WoW layout files were backed up in `~/homebrew/data/wowdeck/attribution-263/wow-layout-backup.tar` on the Deck, SHA-256 `10044c2b37b765512fafc2960fba9573af59c98cae4afb5ba811cda9f349035e`. The built-in URL was verified after application and is sampled throughout the run. |
| Zero Workshop baseline | Passed | DEVICE, Steam GetDetails. Lifetime time and sessions were both zero before the launch. A one-day stats request returned zero seconds and sessions during startup. Steam's unauthenticated published-file endpoint returned metadata with no playtime fields. |
| Cross-name layout application | Passed | DEVICE, Steam native preview and selection. The World of Warcraft shortcut retained `workshop://3841861598` on the virtual Xbox 360, and decoded mappings matched the preview. This uses Steam's original Workshop item directly. PR #270's frozen Apply supports the built-in Deck controller in its established scope. |
| Steam starts local tracking for the original item | Passed | DEVICE, Steam controller log. At 11:22:45 CET, `[-73581300-3841861598]: Successfuly started tracking playtime`. The test pad sent one R3 press at setup and stays connected without periodic input. |
| Two hours of confirmed idle exposure | Passed after resume | DEVICE, SSH and Steam probe at approximately 25-second intervals. The measured window began at 11:23:02 CET. The sampler checks foreground app, persistent WoW and pad process identities, the active Workshop ID, and monotonic time compared with boot time to detect suspend. The last valid sample was at 13:20:38 CET with WoW focused and the original item selected. Five consecutive SSH probes failed, ending the sampler at 13:23:01 CET. The Deck journal confirms suspension from 13:20:57 to 13:30:36 CET. Wake-on-LAN restored SSH. The same WoW and pad processes and original selection qualified for a further 153 seconds, bringing the total to 7,209 seconds. The suspended interval was excluded. |
| Post-exit Steam playtime credit | Pending | Steam GetDetails still returned zero lifetime playtime and sessions after exit. The fresh one-day query returned zero seconds and zero sessions at 13:33:39 CET. The public metadata endpoint omitted playtime. Host hourly sampling starts at approximately 14:33 CET. |
| Exit and restore previous Xbox selection | Passed | Steam closed the test session at 13:33:28 CET. The Xbox selection returned to its prior default and the virtual pad stopped. The built-in autosave selection and layout files still match the backup. The first cleanup attempt left auto-update guarded. A separate verified deck down restored auto-update and closed its debug tunnel. |

## Continuation

Local evidence and the host scripts are in
`.scratch/controller-playtime-263-run/`. The sampler unit was
`wowdeck-263-track.service`. The post-run unit is
`wowdeck-263-follow-up.service`. Read `result.jsonl`, `finish.jsonl`, and
`server-polls.jsonl` for the interval, cleanup and server results. The first interval logs are retained with the `interrupted-` prefix. The unprefixed logs cover the resumed interval. The next result report is scheduled for 09:00 CET on 19 November.

Hourly readings, if started, run through `wowdeck-263-workshop.timer` on the
host. Stop it with `systemctl --user stop wowdeck-263-workshop.timer`. The
timer expires automatically after 30 hours. The signed-in read requires the
Deck to be online and Steam running. The unauthenticated endpoint still
records item metadata when the Deck is unreachable.

At the owner's request, the second pass sent two Guide presses to Steam's
shell and verified that they opened and closed the Steam menu. No game
controls were sent. WoW regained foreground focus and the original test pad
stayed connected. The Deck's logind idle action was set to ignore, and a
sleep inhibitor required interactive authorization. The temporary idle
inhibitor was released after this check.

## Overnight follow-up, 19 November

From the first post-exit poll through 08:58:29 CET on 19 November,
15 successful signed-in reads for Workshop item `3841861598` returned zero
lifetime playtime, zero lifetime sessions, and zero seconds and sessions in
the one-day window. Five other polls had no signed-in result and were
excluded from those counts. The anonymous endpoint continued to omit
playtime. The latest signed-in read was fresh at the 09:00 check, so the Deck
was left as found.

Steam's local log established that tracking started for the original item.
No server credit appeared in the measured window. The idle run did not
establish how many active seconds Steam recorded or whether it uploaded a
report. Issue #263 stays open. The hourly timer remains active until its
scheduled stop at 19:33 CET.

## Diagnosis attempt, 23 November

DEVICE, signed-in Steam GetDetails at 22:12:18 CET and 22:18:04 CET:
item `3841861598` still returned lifetime playtime `0`, lifetime sessions
`0`, and one-day statistics of zero seconds and zero sessions. The old
poller first failed because `webpackChunksteamui` was absent. The local
scratch reader was adapted to resolve the same read service through
Decky's module resolver; only successful responses count as readings.

No WoWDeck build was deployed during this pass. The host checkout was
`docs/controller-layout-design` at `8a3b202`. Steam's current loaded
SteamRT64 library has SHA-256
`c6b5784ae84a7d63ae1d238045eab33c92eb947d4556de5328e51272973c113c`,
which differs from the previous investigation. Read-only debugger probes
were placed at the reporting function, layout-record filter and upload
call identified in this binary. A 12-second idle probe and a 55-second
launch-attempt probe recorded no hits at those locations. This does not
establish why the original session received no credit.

The launch attempt used the original WoW shortcut, app `4221385996`, with
the test Workshop layout selected on a temporary Xbox 360 controller.
Steam logged launch of Battle.net, but no `Wow.exe` process or foreground
WoW session was observed. Steam's running-app list returned to empty.
No gameplay input was sent. This attempt does not reproduce qualifying
controller activity and cannot serve as the diagnosing-bugs feedback loop.
Diagnosis remains at phase 1; no attribution hypothesis has been confirmed.

The temporary Xbox selection was restored to `default://world of warcraft`.
The built-in controller retained its personal autosave and its VDF matched
the new pre-test backup byte for byte. Both debugger probes detached, the
virtual controller disconnected, and the temporary device scripts were
removed. The additional backup remains at
`~/homebrew/data/wowdeck/attribution-263/diagnosis-layout-backup.tar`.
Probe scripts and logs remain in the host's clearly scoped scratch folder
`.scratch/diagnose-attribution-263/`.

Continuation requires a running WoW session before repeating the native
probe with controller activity. The owner was asked to start WoW and leave
it at the login or character screen, or choose investigation of the launch
failure first. Issue #263 remains open. The attribution fault has not been
isolated or fixed.

## Retry through WoWDeck's Play button, 23 November

The owner clarified that the test must use the replacement Play button.
Calling `SteamClient.Apps.RunGame` bypassed that button and opened Battle.net.
The earlier empty result from filtering `appStore.allApps` on `is_running`
was not a reliable running-session check: native window inspection later
confirmed an active Battle.net window. The earlier conclusion that the
shortcut failed to launch should not be used as a finding about WoWDeck's
launcher.

After closing that session, direct activation of WoWDeck's actual
`Play Forever` control at 22:27:51 CET launched `Wow.exe` under app
`4221385996`. Native process and X11 window observations confirmed WoW.
No launcher code or Steam launch settings were changed.

DEVICE, debugger trace of the current SteamRT64 binary: the first retry
selected the original test item on the temporary Xbox controller at
22:28:59 CET, sent 20 R3 presses, and requested session exit at 22:29:30 CET.
The native layout-record filter observed item `3841861598` with a
floating-point active-time value of `120.0`. The reporting path reached
the call for `PublishedFile.SetPlaytimeForControllerConfigs#1` with app
`4221385996`. That value is Steam's recorded value, not a measurement of
120 seconds of elapsed input. The trace did not capture the call's return
or a server acknowledgment. Raw evidence is in
`.scratch/diagnose-attribution-263/native-retry-probe.log`.

This establishes positive native accounting and an upload-call attempt for
the source item on the differently named shortcut. It does not establish
server acceptance or credited totals. The successful signed-in read at
22:29:50 CET still returned zero lifetime playtime and sessions, and zero
seconds and sessions in the one-day window.

A second run through `Play Forever` launched WoW more slowly. Its shorter
input window produced an observed active-time value of `0.0` for the test
item and no upload call. The additional return-status probe therefore did
not capture a response. This run did not reproduce the first run's
positive accounting. Both probes detached normally.

A further launch presented Steam's Controller Conflict dialog, offering
cloud and local layouts. The dialog was canceled without selecting either
layout. The temporary Xbox selection had been restored to its previous
default and the pad was disconnected. The built-in controller's personal
VDF still matched the pre-test backup byte for byte. No attribution fix or
repeatable server-credit regression test has been established. #263 stays
open pending verified server credit; the frozen-copy delivery path also
remains unverified.

## Successful responses and same-AppID control, 23 November

DEVICE, native Steam debugger and signed-in read APIs. This continuation
used the installed build and the same SteamRT64 binary as the earlier
23 November probes. No WoWDeck application code was changed or deployed.

The controller conflict concerned only
`config/configset_45e-28e-34258ab.vdf`, the test Xbox controller's selection
file. Its local SHA-1 was `e84cdccc7b007b4437271b661c5393f76a065ecd`,
identical to the pre-test backup; Steam logged a differing cloud SHA-1 of
`bde75be672bcd4ac26ed10c6495a972175fbdc12`. The built-in Deck controller's
personal VDF was unchanged. Keeping Local preserved the original Xbox
selections. Steam logged successful upload of that file at 22:40:31 CET.

### Accounting and the WoW upload

The live accounting object exposed a 120-second duration, a 15-second
activity window and a 0.2-second interval. The inspected accounting path
passes the 120-second duration to its activity-credit function when its
accumulation boundary is reached. A short input sequence can finish before
that boundary. The controlled run therefore waited for an observed
positive credit event rather than treating elapsed runtime or connected
hardware as active seconds. This native cadence prevents a full accounting
reproduction from being a reliably sub-minute loop.

At 22:45:01.348 CET the native credit function received item `3841861598`
and duration `120.0` while WoW was running with the test controller. After
session exit, the reporting path contained that item and duration and
called `PublishedFile.SetPlaytimeForControllerConfigs#1` with app
`4221385996` at 22:45:58.792 CET. It returned `true` at 22:45:59.135 CET,
with response status `1`.

The resolved virtual call target is library offset `0x11ce390`. Its
successful-response path parses the returned body, copies response status
into output offset `0x0c`, and returns true only when that status is `1`
(`0x11ce7e5` through `0x11ce830`). The probe's earlier `opaque_state`
field reads that output slot. This is a successful service response, beyond
the previously observed attempt to call the uploader. It does not prove
that an aggregate counter was incremented.

At 22:47:19 CET, signed-in GetDetails requests for 1-, 7- and 30-day windows
all returned zero seconds and sessions, and lifetime fields remained zero.
A fresh native controller catalogue query at 22:51:16 CET also returned
`playtime: "0"` for the test item under its publication shortcut.

Raw evidence is retained in
`.scratch/diagnose-attribution-263/native-activity-ack.log`,
`upload-call-target.txt`, `readout-after-ack.json`, and
`catalogue-readout.json`.

### Same-AppID control

The existing publication shortcut `2783668698` was used for a second
control. Its executable stayed `/usr/bin/true`. Its initially empty launch
options temporarily wrapped the command in a small Python/X11 window
inside `~/homebrew/data/wowdeck/attribution-263/`. The compositor confirmed
that exact shortcut as the focused app, and its original published layout
remained selected on the temporary Xbox controller. No additional Workshop
item was published.

At 22:51:01.656 CET, the native credit function again received the original
item and `120.0` seconds. The upload carried the matching app ID
`2783668698` at 22:52:20.083 CET and returned true with status `1` at
22:52:20.476 CET. GetDetails at 22:52:37 CET still returned zero lifetime
values and zero seconds and sessions for the 1-, 7- and 30-day windows.

Both the cross-name WoW case and the same-AppID case therefore received
successful service responses. Matching publication and reporting AppIDs
did not produce immediate visible credit in this control. A delayed
increase in this shared item's total would not, by itself, identify which
session earned it. Raw evidence is in `native-same-appid-ack.log` and
`readout-after-same-appid.json` in the same scratch folder.

### Cleanup and follow-up

Both test sessions ended. The publication shortcut's executable and empty
launch options were restored and read back. The temporary Xbox selection
returned to its original default. Its selection file and the built-in
personal VDF matched the pre-test backup byte for byte. The final save used
Steam's native configurator upload path. A launch of the restored
`/usr/bin/true` fixture completed without another controller-conflict
dialog. The temporary pad disconnected, debugger probes detached, the
cloud observer was unregistered, and the temporary device scripts were
removed. The owned SSH tunnel was closed.

The requested hourly follow-up now uses a persistent host user timer,
`wowdeck-263-workshop.timer`, so a host reboot does not discard it. Its
bounded wrapper is `.scratch/diagnose-attribution-263/poll-bounded.py`;
the deadline is recorded in `poll-window.json`. It disables itself on the
first positive credit read or at 22:52:08 CET on 24 November. Signed-in
read failures remain separate from zero-valued responses. The append-only
readings remain in `.scratch/controller-playtime-263-run/server-polls.jsonl`.
To stop early, use
`systemctl --user disable --now wowdeck-263-workshop.timer`.

No attribution fix is established. The remaining boundary is between a
successful usage-report response and visible aggregate credit. The
aggregation delay and eligibility rules remain unknown. #263 stays open
until credited usage is verified and the approved-revision delivery path
can preserve the required attribution. The successful direct-Workshop
reports do not validate frozen local-copy delivery.

## Follow-up check, 27 November

DEVICE, 27 November 00:01 CET (23:01 UTC on 26 November), one run of
`.scratch/controller-playtime-263-run/poll.py`, appended to
`server-polls.jsonl`. The signed-in GetDetails read for item `3841861598`
returned lifetime playtime `0`, lifetime sessions `0`, and zero seconds and
sessions in the one-day window. The anonymous endpoint still omits
playtime. That is three days after the two successful (status `1`) usage
reports of 23 November, so the boundary between an accepted report and
visible credit is still unexplained.

The host timer `wowdeck-263-workshop.timer` is disabled and inactive. It
last ran at 09:00 CET on 24 November and stopped at 09:51 CET, before its
recorded deadline. Its last signed-in read, at 09:00 CET, also returned
zero.

Deck state, read over SSH:

- The fixture shortcut `WoWDeck Attribution Test 9e81861f…` is still in
  `shortcuts.vdf`. It owns the published item, so it stays.
- No pad process is running. `attribution-263/pad.pid` names PID 42072,
  which no longer exists; the file is stale.
- 114 of the 116 files in `diagnosis-layout-backup.tar` match the live
  files. The two that differ changed after this effort's cleanup, through
  Steam's own configurator:
  - `world of warcraft/controller_neptune.vdf`, the built-in controller's
    WoW layout, went from revision 29 to 31 on 26 November at 14:05–14:06.
    One binding changed from `key_press B` to `mouse_button MIDDLE`, and the
    `haptic_intensity_override` line was removed. Its SHA-256 now starts
    `93c90a5e`, no longer `edd78023`.
  - `configset_28de-1205-34258ab.vdf` gained a `warcraft idle adventure`
    entry on 24 November at 22:31.

  Neither change came from a test step recorded here.
- `controller_steamcontroller_gordon.vdf` in the WoW folder matches
  `wow-layout-backup.tar`.

#263 stays open. Nothing in this pass changed Deck state.
