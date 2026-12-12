# PR #454: update check progress and `[check]` log lines (issue #398), on the Steam Deck

Continuation report. The device pass ran 2026-12-12 on the owner's Steam Deck (`target: deck`).

## Build

- Branch `feat/398-check-progress`, head `3f8f868` ("My Addons and Steam page: keep found updates in the failure notification"), worktree `wowdeck-398`.
- Engine change, deployed with `deck up --engine`. Result: `up: deployed index.js engine · backup /home/deck/homebrew/data/wowdeck/test-backups/2026-12-12-101651-170508 · reloaded 1.4.0, engine pid 33358→34554`.
- Identified by hash. The Deck's `dist/index.js` is sha256 `d99c33197de894f5…`, the same as the local build. The Deck's engine (`bin/wowdeck-x86_64`, `5e6e190d…`) differs from the local `backend/out` binary (`0a67cd46…`) because `up` runs patchelf on it. It contains the new `addons.checkProgress` event and the `[check] ${installationName}: …` log templates, checked with grep on the Deck.
- WoW was not running before deploy (`pgrep` found no `Wow*.exe`).

## Fixture installations and sources

There are three installations, all checked by My Addons' refresh. No addons were installed or removed.

| Installation | Addons checked | Sources called |
| --- | --- | --- |
| Forever (selected) | 14 | CurseForge (10), TradeSkillMaster (2), WowUp Hub (1) |
| Forever Beta | 6 | CurseForge (6) |
| Classic Era | 33 | CurseForge (31), WowUp Hub (1), TradeSkillMaster (1) |

No GitHub, TukUI or Wago addons are installed, so those sources were never called. CurseForge uses the bundled key (`activeSource: bundled, bundledStatus: valid`). A user key is also configured (`userConfigured: true, userStatus: unvalidated`).

## Claims

### 1. `methods-check` passes: passed

Ran locally: `{"bridge":["get_status","read_text_file","rpc","save_text_file"],"missingBridge":[],"unknownRpc":[]}`.

### 2. Refresh logs one line per source call and one per installation, with no URL or key: passed

DEVICE 2026-12-12, method UI. Pad navigation went MY ADDONS → Forever → the "Check for updates" button (aria-label confirmed by eval). The sequence was `log-mark`, `press a`, `log-wait`. Lines since the mark from the first run (11:18):

```
[check] Forever: CurseForge, 10 addons, 1 request, 1 attempt, 0.1 s, ok
[check] Forever: TradeSkillMaster, 2 addons, 0 requests, 0 attempts, 0.0 s, ok
[check] Forever: WowUp Hub, 1 addon, 1 request, 1 attempt, 0.1 s, ok
[check] Forever: checked 14 addons in 1.0 s, 0 failed
[check] Forever Beta: CurseForge, 6 addons, 1 request, 1 attempt, 0.1 s, ok
[check] Forever Beta: checked 6 addons in 0.9 s, 0 failed
[check] Classic Era: CurseForge, 31 addons, 1 request, 1 attempt, 0.2 s, ok
[check] Classic Era: WowUp Hub, 1 addon, 1 request, 1 attempt, 0.4 s, ok
[check] Classic Era: TradeSkillMaster, 1 addon, 0 requests, 0 attempts, 0.0 s, ok
[check] Classic Era: checked 33 addons in 2.0 s, 0 failed
```

The second run (11:19:05) produced the same set (1.2 s, 0.9 s, 2.1 s). Across the whole session log, 34 `[check]` lines matched and 0 of them contain `http`, `://`, `key` or `token`. No request was retried, so no "attempt 1 of 3 … retrying" line appeared (0 `retrying` lines). The retry line is not observed on device.

Note: TradeSkillMaster logs "0 requests, 0 attempts" for its addons. It reads from its own data, not a per-check request.

### 3. QAM progress line appears only after about 2 s: passed

DEVICE 2026-12-12, method UI, with an eval poller in the QAM document sampling every 200 ms. The whole pass covers three installations and takes about 4 s. The line follows the pass's running time, not each installation's. Second run (the box shows the check starting at 11:19:04.70):

```
11:19:05.515 start (poller)
11:19:06.740 Checking Forever Beta CurseForge 0:02
11:19:06.941 Checking Classic Era 0:02
11:19:07.748 Checking Classic Era 0:03
11:19:08.551 Checking Classic Era CurseForge 0:03
11:19:08.752 Checking Classic Era WowUp Hub 0:04
11:19:08.954 Checking Classic Era 0:04
11:19:09.154 <none>
```

The first sample came at about 2.0 s, and the line went once the pass ended (Classic Era logged `checked` at 11:19:08.922). The " · " separators are missing from these samples because the poller reads `innerText`, which leaves them out. The box text (claim 4) shows the same facts with separators. The row is one line tall (16 px).

### 4. The game page box follows a check started elsewhere; its own button works: passed

DEVICE 2026-12-12, method UI. A 200 ms sampler ran on `.wowdeck-game-section` in the Big Picture window while the check started from the QAM:

```
11:19:00.077 WoW addons are up to date / Checked today at 11:18 · Forever
11:19:04.704 Checking for updates… / Checked today at 11:18 · Forever
11:19:06.880 Checking for updates… / Classic Era · 0:02
11:19:07.877 Checking for updates… / Classic Era · 0:03
11:19:08.478 Checking for updates… / Classic Era · CurseForge · 0:03
11:19:08.677 Checking for updates… / Classic Era · WowUp Hub · 0:03
11:19:08.877 Checking for updates… / Classic Era · WowUp Hub · 0:04
11:19:09.095 WoW addons are up to date / Checked today at 11:19 · Forever
```

Next, the QAM was closed, the box's "Check for updates" got focus with `seek` and was pressed with the pad (`press a`). Box samples: "Checking for updates…" at 11:19:33.03, then line 2 read `Classic Era · 0:02`, `Classic Era · CurseForge · 0:02`, `Classic Era · WowUp Hub · 0:02`, `Forever · 0:02`, `Forever · 0:03`, `Forever · WowUp Hub · 0:03`. At 11:19:37.03 it read "WoW addons are up to date / Checked today at 11:19 · Forever". The box's check runs installations in a different order (Forever Beta, Classic Era, Forever) and logged the same `[check]` lines. The notification capture (`toast-start`/`toast-read`) recorded "Checked for addon updates · All addons are up to date".

### 5 and 6. With Wi-Fi off, the check names each source and why: passed

DEVICE 2026-12-12, method UI by the owner, with the engine log read over SSH afterwards. The agent pass found no safe way to make CurseForge fail on its own. Its bundled key always wins over a user key, and the user key is masked, so it couldn't be restored. The owner then turned Wi-Fi off and ran a check from My Addons at 11:22. They reported no glitches: the progress line and the notification "looked like how a user expects".

The log shows every source failing on DNS, with each attempt logged:

```
[check] Forever: CurseForge request, attempt 1 of 3, 0.0 s, network error (ETIMEOUT), retrying
[check] Forever: CurseForge, 10 addons, 1 request, 3 attempts, 1.5 s, network error (ETIMEOUT)
[check] Forever: TradeSkillMaster, 2 addons, 0 requests, 0 attempts, 0.0 s, ok
[check] Forever: WowUp Hub, 1 addon, 1 request, 3 attempts, 1.5 s, network error (ETIMEOUT)
[check] Forever: checked 14 addons in 6.3 s, 11 failed
[check] Forever Beta: checked 6 addons in 6.5 s, 6 failed
[check] Classic Era: checked 33 addons in 8.5 s, 32 failed
```

The whole check took about 20 s instead of 4 s, so the progress line showed for most of it. The owner didn't quote the notification's wording. The unit tests cover it ("Couldn't reach CurseForge · Couldn't reach WowUp Hub · Check your internet connection").

The folder scan before each installation's source calls also asks the sources (fingerprint matching). With Wi-Fi off those calls failed too, and they took most of each installation's time: about 3 s of Forever's 6.3 s. They log as `[service] provider scan failed …`, not as `[check]` lines, and the progress line shows no source while they run.

## Deck state afterwards

- The tested build (branch head `3f8f868`, engine included) stays installed. The backup of the previous build is at `~/homebrew/data/wowdeck/test-backups/2026-12-12-101651-170508`.
- `deck down` ran: autoUpdate is on again and the tunnel is closed.
- No settings were changed and no addons were installed or removed. The CurseForge key state is unchanged. The in-memory box sampler was removed (`bp-read.js` clears its interval), and every notification observer was removed.
- Three update checks ran, each ending with "Checked today at 11:19".

## Observations

- The progress line shows no source between source calls. In Classic Era that gap is the longest part, about 1.6 s of its 2.0–2.1 s: the CurseForge call takes 0.1–0.2 s and the rest goes to local work before it. So the line often reads "Checking Classic Era · 0:03" with no source, which is the designed behaviour.
- The line's running time is the whole pass's, so it appears during whichever installation is running at 2 s (Forever Beta or Classic Era here), even when that installation's own check takes under 2 s. This matches the contract (`elapsedMs` is the pass's running time).
- In the QAM the line is its own row above the separator, so the addon list moves down by about one line (16 px plus margin) while it shows, then moves back. No screenshot was taken. The owner should judge whether the shift is noticeable.
- The installations are checked in a different order from My Addons than from the box (Forever first in the QAM; Forever Beta first from the box).
- Copy note: claim 4's success notification reads "Checked for addon updates" / "All addons are up to date", unchanged by this PR.
