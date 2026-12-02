# Install WoW clients and Agent helper on kaptan, 2026-12-02

E-21's live client list passed. Its blocked-service half was skipped. E-22 failed before the helper ran: Proton Experimental's Wine cscript rejects `//E:JScript`. No production code was changed, and the requested build remains installed.

The rerun at the end of this report, "E-22 rerun with the prototype fix", passes the whole sequence twice through the same chain with one change, `//E:JScript` dropped ([helper-wine.diff](helper-wine.diff)).

The section "E-22 and E-23 on the built engine (00e7a69)" is the pass after that fix was committed: both rows run through the engine's own RPC on the installed build and pass, with one finding about `needsUpTo`.

The last section, "E-24 Classic Era download (f0cab2c)", is the client download through the engine on the build kaptan runs now. It finished in 6 min 53 s with no sign-in and no token in the logs. Two rows were observed late or seldom, because the download saturates kaptan's line and SSH to kaptan stops answering while it runs.

## Build, fixture and method

DEVICE, 2026-12-02, kaptan, Jovian NixOS, Game Mode. All API observations below are **RPC**, through the deployed engine; SSH supplies process, mailbox and log evidence. There is no UI for these methods yet. The Steam Deck and DroidDeck were outside this run.

- Source: `/home/sigurdb/project/wowdeck-370`, branch `feat/370-battlenet-setup`, commit `02e5f4caf26aa068e6dd8bb895d69a3fd084f565`, PR #383. Engine changes included.
- Used the deck-test skill's existing kaptan runner at `/tmp/wowdeck-370-test/deck`, rooted in this feature checkout. It sets `DECK_TEST_TARGET=kaptan`, connects to `sigurdb@kaptan.local` and uses CEF ports 18081/9223. `up --engine` built and deployed successfully; engine PID 21389 → 25891. [Deployment](evidence/up.log).
- Before deployment, SSH process checks found no WoW, Battle.net or Agent process. A second `/proc` check found no Windows WoW process. The registered E-17 fixture, appid **3988958903**, still had its Battle.net launcher and no processes in its prefix, so no new setup was needed. Its origin is documented in [the prior E-17 run](../2026-12-02-370-battlenet-setup/README.md).
- Fixture compatdata: `/home/sigurdb/.local/share/Steam/steamapps/compatdata/3988958903`. No sign-in was attempted. No existing installation, shortcut or prefix was deleted.
- Installed engine SHA-256: `e3716312fdaf3f09d7d894932a41e41028794982e1f22cc555825c1d91c45f63` (Nix-loader-patched binary). Frontend: `28f72a9caa905b26a7002a990f5c12670461744106fcbf774b1e4f6d320628a1`; main.py: `883f94cc4b5919fa5bc3b97688e76012913bbc0b71845c49f0a53afdb962001b`. The latter two match local files. [Hashes and initial engine log](evidence/build-and-log.log).

## E-21 / #395 — partial: live list passed; blocked service skipped

Command:

```sh
/tmp/wowdeck-370-test/deck run 'rpc install.clients --full; rpc install.agentStatus --full'
```

DEVICE, RPC: `install.clients` returned `error:null` and these entries, in this order:

| Name | versionUid | patchProduct | Folder |
| --- | --- | --- | --- |
| Retail | wow | wow | _retail_ |
| Classic | wow_classic | wow_classic | _classic_ |
| Classic Era | wow_classic_era | wow_classic_era | _classic_era_ |
| Anniversary | wow_anniversary | wow_anniversary | _anniversary_ |
| Forever | wow_forever | wowf | _forever_ |

[Full RPC output](evidence/clients.log). This passes the live-list claim, including Forever's `wowf` patch product. No screenshot applies to this RPC-only list.

The `versions_unreachable` half is **pending/skipped**, not passed. `/etc/hosts` and firewall changes need prohibited privileged/system changes. Disconnecting the device's network would sever this SSH/CEF test connection. No service block or engine network substitution was applied. A later run needs a reversible block scoped to the engine, then the same RPC call and restoration. Automated coverage is not counted as device evidence.

## E-22 / #384 — failed: Wine cscript rejects the engine selector

Production commands, supplied as a steps file to preserve JSON quoting:

```text
rpc install.agentStart '{"appId":3988958903}' --full --t=115000
rpc install.agentStatus --full
```

DEVICE, RPC: startup returned:

```json
{"result":null,"error":{"code":"helper_exited","message":"The Agent helper ended by itself"}}
```

Status returned `{"result":{"agent":null},"error":null}`. [RPC output](evidence/agent-start.log). The engine records `{"component":"install","agent":"failed","code":"helper_exited"}` at 16:10:17.992 CET.

| Step / claim | Result | Evidence |
| --- | --- | --- |
| 1. E-17 prefix, registered and idle | passed | Existing appid 3988958903; no initial prefix processes; initial agent status null. |
| 2. Start answers appid in about 15 s | failed | Returns `helper_exited` after roughly 7 s instead. Process samples cover startup at 16:10:12–17 CET. |
| 3. First status has version, region us, state 1004 | failed | Agent is null; no ready helper exists. |
| 4. Idle 30 s and polls rise about 30 | pending, blocked | Startup failed, so there is no Agent to leave idle or compare. No keepalive claim is established. |
| 5. Headless gamescope, cscript and Agent processes | partial | Samples show `gamescope --backend headless -w 640 -h 480`, runtime and Wine. No sampled Windows cscript or Agent process. Diagnostic trace proves cscript launches briefly and rejects its argument. |
| 6. Game Mode unchanged, no new visible window / running Steam app | partial | Post-failure screenshot shows Steam's screensaver with no helper window. It cannot establish invisibility during a successful 30 s helper run, or the Steam app running state. |
| 7. Stop answers appid; processes and mailbox gone; status null | partial | Failure cleanup removes processes and mailbox. Explicit stop returns appId null because startup never succeeded; status is null. Stopping a running helper remains untested. |
| 8. Engine log has no token or authorization | passed for this failed run | Case-insensitive `token|authorization` search over the new engine log gives 0 matches. No token was acquired, so successful-session token handling remains untested. |

### Process, mailbox and screenshot evidence

A one-second SSH observer matched only `WINEPREFIX` and `STEAM_COMPAT_DATA_PATH` for the fixture; it recorded command lines and the helper's already-redacted `state` file, without reading account credentials. [Observer script](evidence/wow371-observe.py), [124 samples](evidence/observer.jsonl). Its SSH session eventually ended with exit 255; the saved samples cover the entire production startup and cleanup. Every sampled state is null. The mailbox exists during startup and disappears after failure. The diagnostic below separately checks the state after cscript exits, before deleting diagnostic files: it is absent.

The compositor screenshot was requested with `kill -USR2 1887` at 16:11:04 CET, after production startup had failed. Original device path: `/tmp/gamescope_2026-12-02_16-11-04.avif`. Saved [AVIF](after-start-failure.avif) and [PNG](after-start-failure.png); PNG produced with `ffmpeg -i …avif -frames:v 1 …png`. This is a full gamescope screenshot, not a CEF crop. It shows Steam's black screensaver with the red Steam logo.

### Cause: unsupported `//E:JScript`, before the script executes

The runner discards normal child stdout and retains a bounded stderr diagnostic internally. The engine log alone reports only `helper_exited`, so three diagnostic launches captured the missing evidence without changing production code:

1. Recreated `wowdeck-agent/`, copied the unchanged helper script into it, and ran the exact PrefixRunner command with the engine's six retained environment fields, its compatdata/tool fields and a fresh headless runtime directory. It exited **0**, with no mailbox state. [Command, output and script](evidence/diagnostic.log), [driver](evidence/wow371-diagnostic.py).
2. Ran the same headless/runtime/Proton chain through `cmd.exe /c`, redirecting cscript's console to a mailbox file. It was empty; state was absent. [Output](evidence/console-diagnostic.log), [driver](evidence/wow371-console.py).
3. Repeated that diagnostic with `WINEDEBUG=+wscript,+jscript`. Wine reported:

```text
013c:trace:wscript:wWinMain (... L"//nologo //E:JScript Z:\\home\\sigurdb\\...\\agent-helper.js ..." 1)
013c:fixme:wscript:set_host_properties ignored L"nologo" switch
013c:fixme:wscript:set_host_properties unsupported switch L"E:JScript"
```

[Full Wine trace](evidence/wine-trace.log), [driver](evidence/wow371-trace.py). This identifies cscript's command-line handling as the failure point, before Agent discovery, Agent.dat reading or mailbox initialization. `AgentHelper.ts` supplies `//E:JScript` explicitly; that assumption is incompatible with the Wine cscript in kaptan's installed Proton Experimental. The outer launch's zero exit does not mean the helper reached ready. No alternative invocation was tested as a fix.

Each diagnostic ended only the fixture's remaining prefix processes and removed its diagnostic mailbox and runtime folder. The original helper script and production code were not edited. An initial test-driver attempt had invalid JSON quoting and made no engine call; using a steps file corrected it. An initial console diagnostic accidentally omitted Proton's `run` verb; it was corrected and its output replaced before collecting the reported evidence.

## Cleanup and implications for the next tickets

Final commands:

```text
rpc install.agentStop --full
rpc install.agentStatus --full
```

They return appId null and agent null, respectively. SSH confirms `prefix processes []`, `WoW running []`, `mailbox exists False`, `launcher exists True`. [Final RPC](evidence/final-rpc.log), [device checks and full new engine log](evidence/final-device.log). `deck down` closed the owned tunnel; no autoUpdate restoration was needed. [Down](evidence/down.log).

The tested build stays installed. E-17's Battle.net fixture and the existing Classic installation are preserved; kaptan stays awake in Game Mode. No sudo, network change, Steam restart, sign-in, commit, push or ticket closure occurred. Only this uncommitted report directory was added to the feature checkout.

For the install form, install call and progress tickets: the client list is usable and Forever must retain patch product `wowf`. Agent operations are blocked by the cscript invocation on this device. The helper produces no state or ready event in this failure, and the API surfaces `helper_exited` with automatic cleanup. Do not infer a running Agent from a successful outer process exit, or treat the failed start as a download-progress state. Successful Agent status, 30 s keepalive, authorization/redaction, download calls and stop-after-success still need device verification after the invocation issue is resolved.

## E-22 rerun with the prototype fix — passed

DEVICE, 2026-12-02 16:45–16:56 CET, kaptan. **The whole sequence passed, twice. The helper needed one change: the launch without `//E:JScript`.** Nothing else it uses is missing under this Wine. The diff is [helper-wine.diff](helper-wine.diff). No code in this checkout was edited.

### Build, fixture and method

- Installed build unchanged: e85c2b7 of `feat/370-battlenet-setup`, engine PID 25891 before and after. Nothing was built, deployed or reloaded. The installed engine still launches with `//E:JScript`, so its RPC path was not retested here.
- Wine under test: Proton Experimental `experimental-11.0-20261123b-x86_64` (Wine 11.0 based). Its cscript reports WSH 5.8 and JScript 5.8 build 16535. Fixture as above, appid 3988958903. WoW was not running before the run: no WoW, Battle.net, Agent or prefix process.
- Method: **SSH**, through the chain the earlier diagnostics and `PrefixRunner.run` build. `gamescope --backend headless -w 640 -h 480` → `steam-run` → Steam Linux Runtime 4 `_v2-entry-point --verb=run` → `proton run` → `C:\windows\system32\cscript.exe //nologo <script>`. The environment is the engine's kept fields read from PID 25891, the `STEAM_COMPAT_*` fields, `PROTON_USE_XALIA=0`, a fresh runtime directory and `WINEDEBUG=+wscript`. Driver: [e22-run.py](evidence/e22-run.py).
- The copies ran from their own mailbox folder, `compatdata/3988958903/wowdeck-agent-e22`, never the engine's `wowdeck-agent`. The driver plays `AgentHelper.ts`: it writes `req-<n>` as UTF-16LE with a byte-order mark, reads `state` and `res-<n>`, and ends the prefix's processes with SIGTERM then SIGKILL as `shutDown` does.
- Pass 1 (launched 16:49:54) ran the repo's `agent-helper.jscript` byte for byte (sha-256 `d7f87c86f9090601fb262c8e4c323d5c41c3ea01a1246eeb22888166d15bb5d7`); only `//E:JScript` was gone from the command. Pass 2 (16:55:17) ran the patched script, [e22-agent-helper-patched.js](evidence/e22-agent-helper-patched.js) (sha-256 `7d4c662c37e8f99211a6342b19563de1f97ec2ad3038d1d0d11841eb58062bd7`; the diff's script hunk changes its header comment only), and added the host-side `GET /agent`.
- Two probes ran first, through the same chain against a dummy HTTP server on the host: [probe 1](evidence/e22-probe1.js) ([log](evidence/e22-probe1.log), 65 ok, 10 fail) and [probe 2](evidence/e22-probe2.js) ([log](evidence/e22-probe2.log), 58 ok, 5 fail). They show in two runs what this Wine's WSH and JScript have and lack.

### Gaps found

| # | Gap | Hit by the helper? | Fix |
| --- | --- | --- | --- |
| 1 | cscript exits 1 on any switch but `//I`, `//B`, `//nologo`, `//D` and `//U`, so `//E:JScript` ends it before the script loads. It takes the engine from the file extension instead: `HKCR\.js` → `JSFile` → ProgID `JScript`. | Yes: the E-22 failure. | Drop the switch (`CSCRIPT = […, "//nologo"]`) and keep the script's `.js` ending. The diff states that in the comment and asserts it in the test. Trace: `wWinMain (… L"//nologo Z:\\…\\agent-helper.js …")`, `get_engine_clsid fileid is L"JSFile"`, `ProgID is L"JScript"`. [e22-helper2-chain.log](evidence/e22-helper2-chain.log) |
| 2 | `WScript.Shell.Exec`: `StdOut` and `ExitCode` answer `E_NOTIMPL` (0x80004001). `Exec`, `Status` and `Terminate` work, and a missing exe throws 0x80070002. | No: the helper uses `Exec` and `Terminate` only. | None. |
| 3 | `WScript.Shell.SpecialFolders` answers `E_NOTIMPL`. | No: the Agent root is a fixed path. | None. |
| 4 | `WinHttpRequest.GetAllResponseHeaders` answers 0x80020003 (DISP_E_MEMBERNOTFOUND). `SetTimeouts`, `Open`, `SetRequestHeader`, `Send`, `Status`, `StatusText` and `ResponseText` work, by `127.0.0.1` and by `localhost`: 200, 401 without an exception, POST with body and `Authorization`, ten GETs in 49 ms. `SetRequestHeader` before `Open` fails with 0x80072f44. `ProxyEnable` is 0. | No: the helper reads `Status` and `ResponseText`. | None. `MSXML2.ServerXMLHTTP.6.0` works in the prefix too, `getAllResponseHeaders` included: the fallback if WinHttpRequest ever falls short. |
| 5 | JScript is ES3 only: `JSON`, `String#trim`, `Array#indexOf`, `forEach`/`map`/`filter`, `Object.keys` and `Date.now` are undefined. `Enumerator`, `ActiveXObject`, `VBArray`, `GetObject`, regex groups, `replace` with a function, `sort` with a comparator, `hasOwnProperty`, `Date#getTime` and `WScript.Sleep` work (300 ms asked, 300 ms; four × 250 ms in 1001 ms). | No: the script already avoids them. | None. |
| 6 | `FileSystemObject`: everything the helper calls works on the fixture. `GetFolder` on the Agent root lists 10 files and `Agent.9886`, `Logs`, `data` through `Enumerator`; `Agent.dat` reads as port 43093 with format 0; a host-written UTF-16 file reads with format −1; `CreateTextFile(…, true, true)` with delete and move rewrites a file in place. | No. | None. |
| 7 | `WScript.Arguments.Unnamed` throws "Object expected"; `WScript.Arguments(0)`, `.Item(n)` and `.Count()` work. `WScript.Timeout` is undefined. | No. | None. |
| 8 | Read in Wine 11's `programs/wscript`, not exercised on the device: `ActiveScriptSite_OnScriptError` only logs a `fixme`, so a runtime error in the helper would end cscript with exit 0 and no state file, and the engine would report `helper_exited`. `get_script_str` decodes the script as ANSI with no byte-order-mark check. `Host_Echo` is a `MessageBox` when interactive. | Not in these runs. | Not in the diff; see "For the next tickets". The script is plain ASCII with no mark: 9300 bytes, none at or above 0x80. |

### The sequence

Pass 2, launched 16:55:17. Pass 1 at 16:49:54 agrees on every row.

| Step | Result | Evidence (DEVICE, SSH) |
| --- | --- | --- |
| The Agent starts | passed | `C:\ProgramData\Battle.net\Agent\Agent.9886\Agent.exe --internalclienttools` is in the prefix from 16:55:23.389, 6.2 s after launch, started by the helper's `Exec`. gamescope's WSI log names `Agent.exe` with `pEngineName: DXVK`. [e22-helper2-processes.jsonl](evidence/e22-helper2-processes.jsonl) |
| The token comes from `GET /agent` inside the prefix | passed | `state` is `ready` 7.3 s after launch (pass 1: 7.0 s) with the body's `authorization` present: the helper writes `ready` only after it extracts a token, and `state` shows `"authorization":"<redacted>"`. Version 2.42.1.9886, region us, type retail, state **1007** at that first answer. From the host, the same `GET` on port 43093 answered **401** at 16:55:29. [e22-helper2-timeline.jsonl](evidence/e22-helper2-timeline.jsonl) |
| Mailbox `state` says ready | passed | `{"state":"ready","polls":0,"agent":"{…}"}`, read by the driver at 16:55:24.457. |
| 30 s idle: Agent alive, polls rise | passed | `polls` 0 → 30, one a second. All 29 samples have `state` `ready` and both `cscript.exe` and `Agent.exe` among the prefix's processes, and the chain had not exited. Pass 1: 0 → 29 in 28 of 28 samples. [e22-helper2-idle-samples.json](evidence/e22-helper2-idle-samples.json) |
| No window appears | passed, with a limit | [during-idle-wait.png](during-idle-wait.png) ([AVIF](during-idle-wait.avif)), taken 16:55:39, 15 s into the idle wait, shows Steam's screensaver and nothing else, the same as [the shot before the launch](evidence/e22-helper2-before-launch.png). The screensaver was already up, so the shot cannot show Steam's home screen or a running-app indicator. The chain launches nothing through Steam. Pass 1: [before](evidence/e22-helper1-before-launch.png), [idle](evidence/e22-helper1-idle.png). |
| A `call` is answered | passed | `req-1` = `call\nGET\n/agent\n` → `res-1` = `200\n{…}` after 0.25 s, `"authorization":"<redacted>"`, state 1004 by then. |
| `stop` ends the Agent and the helper; nothing left | passed | `req-2` = `stop` → `state` `stopped` after 2.25 s. Wine's `Terminate` posts `WM_CLOSE`, waits 2 s, then kills; the probe's windowless processes died at once, so the Agent took the full wait and was killed. cscript exit 0, and the chain returned with it: Proton's `run` verb waits `wineserver -w`. 3.2 s later the last process carrying the prefix's environment (`dbus-launch`) was gone by itself, and the engine-style stop found nothing to signal. Prefix processes `[]` at 16:56:02. |
| No token in logs | passed for these runs | 0 matches for `authorization` or `token` in both chain logs. The only authorization values in every saved file are `<redacted>`, `<masked>` and the probe's fake one; the driver masks the field before printing or saving. |

Driver verdicts: `PASS` in [e22-helper1-driver.log](evidence/e22-helper1-driver.log) and [e22-helper2-driver.log](evidence/e22-helper2-driver.log). Chain logs: [pass 1](evidence/e22-helper1-chain.log), [pass 2](evidence/e22-helper2-chain.log).

### The diff

[helper-wine.diff](helper-wine.diff) touches three files. `AgentHelper.ts` drops `//E:JScript` from `CSCRIPT` and says why. `agent-helper.jscript` updates the invocation in its header comment; the script itself is what ran in pass 1. `backend/tests/install-agent-helper.test.ts` expects the two arguments and asserts that the script path ends in `agent-helper.js`, since that ending now selects the engine. On a clean export of e85c2b7 it applies with `git apply`, the helper's suite passes (9 tests, 39 expects) and the backend typecheck reports 0 errors.

### For the next tickets

- State **1007** at the first `GET /agent`, **1004** about 30 s later, in both passes. The spike saw 1004 straight away. `install.agentStatus` takes any numeric state; a caller that waits for 1004 should expect 1007 first.
- `stop` takes 2.25 s under this Wine, inside `AgentHelper`'s 5 s of `STOP_POLLS`.
- A runtime error in the helper is silent under Wine (gap 8). A `try`/`catch` around the loop that writes `{"state":"failed","error":…}` would turn `helper_exited` into a named failure. It is not in the diff, which is what ran.
- `//B` is accepted by this cscript and makes `WScript.Echo` a no-op instead of a `MessageBox`. Optional: the helper never echoes.
- Not tested: the engine's RPC path with the diff built in, `stop` during a download, cleanup after a failed start, the Steam Deck and DroidDeck.

### State left on kaptan

Checked 16:58: no process in the fixture prefix, and no WoW, Battle.net, Agent or cscript process anywhere. The driver removed `wowdeck-agent-e22` and its runtime directory after each run. The fixture's `Battle.net Launcher.exe` and Agent are unchanged; the Agent rewrote its `product.db` files at startup. Engine PID 25891. Steam and Decky untouched; no sudo, sign-in, restart, commit or push. My scratch folder on kaptan and the four screenshots my runs triggered were removed.

## E-22 and E-23 on the built engine (00e7a69)

DEVICE, 2026-12-02, 17:08 to 17:20 CET, kaptan. **E-22 and E-23 pass through the engine's RPC on the installed build.** Every engine call below is **RPC**, through the runner, with no hand-run chain. SSH supplied the process lists, the screenshot, the network counters and Blizzard's own Agent log. One finding came out of E-23: the form's `needsUpTo` is a placeholder until the Agent finishes a size estimate, then drops from 11.5 GB to 4.8 GB. The Steam Deck and DroidDeck were outside this run.

### Build, fixture and method

- Source: `feat/370-battlenet-setup` at `00e7a69a8847b78af99707ca527e0ff0565bc320`, `/home/sigurdb/project/wowdeck-370`, no tracked change. `deck up --engine` ran `make build` and deployed the engine only; the frontend and `main.py` hashed the same as before and stayed. The engine PID went from 25891 to 34846. [Deployment](evidence/built-up.log).
- Installed engine SHA-256 `43543cc0e0800f9783a52d3e31dc7d211ace8930db39a5f5241068994f0ef7d8`, equal to the local build output. Frontend `28f72a9caa905b26a7002a990f5c12670461744106fcbf774b1e4f6d320628a1`, main.py `883f94cc4b5919fa5bc3b97688e76012913bbc0b71845c49f0a53afdb962001b`, both unchanged. The helper script inside the engine is `7d4c662c…`, the one pass 2 ran, and `CSCRIPT` is `["C:\\windows\\system32\\cscript.exe", "//nologo"]`. [Hashes](evidence/built-hashes.log), [device hashes and the whole engine log](evidence/built-final-device.log).
- The runner: the checkout's current `tools/deck-ui/deck.mjs` with kaptan's substitutions, regenerated by a script that asserts each one ([refresh script](evidence/built-kaptan-runner-refresh.py), [wrapper](evidence/built-kaptan-runner.sh)). It reads the method list from the built binary (`--methods`), which now includes `install.form`. The checkout's `logs.py` still points at the Deck's log folder, so the engine log was read over SSH instead.
- Fixture as above: appid 3988958903, Battle.net present, `Agent.9886\Agent.exe`, `Agent.dat` 43093. Before the run no WoW, Battle.net, Agent, cscript or wineserver process ran and nothing was in the prefix. [Pre-flight](evidence/built-preflight.log).
- Each RPC line in the logs carries the local second it was printed, which is after the call answered. The step files are in [built-steps.txt](evidence/built-steps.txt), the phase scripts in [built-orchestration.sh](evidence/built-orchestration.sh), the SSH probes in [built-kaptan-probes.sh](evidence/built-kaptan-probes.sh).

### E-22 / #384: passed

Pass through the engine: [run A](evidence/built-e22-a-rpc.log) (status, start, status), the wait ([process lists, state file, screenshot](evidence/built-e22-during-wait.log)), [run B](evidence/built-e22-b-rpc.log) (status, stop, status), [after stop](evidence/built-e22-after-stop.log).

| Step | Result | Evidence (DEVICE, RPC unless named) |
| --- | --- | --- |
| `install.agentStart {"appId":3988958903}` answers `{appId}` in about 15 s | passed | `{"result":{"appId":3988958903},"error":null}` at 17:11:46, 8 s after the call. The engine logs `{"component":"install","agent":"ready"}` at 17:11:46.286. Three more starts in E-23 took 7 to 9 s. |
| `install.agentStatus` answers version, region and state | passed | 17:11:47: `{"appId":3988958903,"version":"2.42.1.9886","region":"us","state":1004,"polls":0}`. |
| After 30 s idle it still answers and `polls` rose by about 30 | passed | No engine call between the two reads. 17:12:16, 29 s after the first read: the same version, region and state 1004, `polls` 28. The helper's state file read `polls` 2 at 17:11:49 and 27 at 17:12:14. |
| The prefix's processes during the wait | passed | 24 processes at 17:11:48, the same 24 at 17:12:13: `gamescope --backend headless -w 640 -h 480` (its parent is the engine, 34846), `steam-run`, the runtime's `_v2-entry-point --verb=run`, `proton run C:\windows\system32\cscript.exe //nologo Z:\…\wowdeck-agent\agent-helper.js`, wineserver, `C:\windows\system32\cscript.exe //nologo …agent-helper.js` and `C:\ProgramData\Battle.net\Agent\Agent.9886\Agent.exe --internalclienttools`. |
| Screenshot: Game Mode as it was, no new window, no running app in Steam | partial | [built-e22-during-wait.png](evidence/built-e22-during-wait.png) ([AVIF](evidence/built-e22-during-wait.avif)), taken 17:11:51, 4 s into the wait, shows Steam's screensaver and nothing else, the same as the earlier shots today. The screensaver has been up since at least 16:11, so the shot cannot show Steam's home screen or a running-app indicator. That no app runs through Steam rests on the process list: the chain's parent is the engine. |
| `install.agentStop` answers `{appId}`, nothing is left, `wowdeck-agent` is gone | passed | `{"result":{"appId":3988958903},"error":null}` at 17:12:19, 3 s after the call. At 17:12:21: prefix processes `[]`, mailbox gone, and no WoW, Battle.net, Agent, cscript, wineserver or headless gamescope process anywhere. |
| `install.agentStatus` answers `{agent:null}` | passed | 17:12:20: `{"result":{"agent":null},"error":null}`. |
| The engine log has no token | passed | 0 matches for `token` or `authorization`, any case, in the five engine log files Decky keeps and in Decky's journal since 17:08. The four token values of this run's Agent starts, compared with the logs on the device, occur 0 times. The engine's install lines are `agent:"ready"`, `agent:"stopped"` and the form lines below, with no path. [Token check](evidence/built-log-token-check.log). |

The helper's `state` file during the runs carries `"authorization":"<redacted>"` and no other authorization value ([state reads](evidence/built-e23-idle-baseline.log)).

### E-23 / #385: passed, with one finding

Test folder `/home/sigurdb/Games/wowdeck-e23-form-test`, made empty before the run and removed after it. The helper came from `install.agentStart`. Pass 1: [start](evidence/built-e23-a-rpc.log), [the form twice, with folder, network and Agent log](evidence/built-e23-b-rpc.log), [stop](evidence/built-e23-c-rpc.log). Pass 2, a fresh start after that stop: [start, form, stop](evidence/built-e23-d-rpc.log). Pass 3, the network cost with a 1 s sampler: [RPC](evidence/built-e23-net-rpc.log), [samples](evidence/built-e23-net-samples.log), [Agent log](evidence/built-e23-net-agent-log.log).

| Step | Result | Evidence (DEVICE, RPC unless named) |
| --- | --- | --- |
| `install.form` twice: `error:null` both times | passed | 17:14:00 and 17:14:01, both `{"result":{"form":{…}},"error":null}`. Blizzard's Agent log shows `Request POST /install` answered 201 in 945 ms, then 201 in 2.5 ms. |
| `needsUpTo` 11500000000 | passed as written, then it changed | Both reads 2 s apart gave 11500000000, and so did the reads at 17:14:21 and 17:17:10. The read at 17:17:21, 11 s after the first, gave 4800000000. See the finding below. |
| Ten languages, `enUS` first | passed | `["enUS","esMX","ptBR","deDE","esES","frFR","ruRU","koKR","zhTW","zhCN"]`, the same in all five reads. |
| `minSpec` Windows 7, 2048 MB, 2600 MHz, 64-bit | passed | `{"os":"Windows 7","ramMb":2048,"cpuMhz":2600,"requires64bit":true}`, the same in all five reads. |
| Both answers in a few seconds | passed | The engine logged the first form at 17:17:08.051, and the Agent logged the request at 16:17:08.0018 UTC, the same second. The Agent reports 286 to 945 ms for a first read and 2.5 ms for a later one. |
| The WoW folder is unchanged | passed | 0 entries with the same inode and mtime after the form reads, after the stop and after pass 2; removed empty at the end. |
| Reading the form downloads nothing | passed for the client, with a finding | No game data came down: no file over 1 MB changed in the prefix except Proton's own DLLs, and the Agent's `data` folders kept their size. The first read after each start did download about 18 MB of the client's build configuration. See the finding below. |
| `install.agentStop`, then nothing left in the prefix | passed | `{appId}` at 17:14:07; prefix processes `[]`, mailbox gone at 17:14:09. |
| The Agent accepts the form request without `monitor_pid` | recorded: yes | The engine sends `{"uid":"wow_classic_era","instructions_patch_url":"http://us.patch.battle.net:1119/wow_classic_era","instructions_product":"NGDP"}` and nothing else. The Agent's log shows exactly that body under `Request POST /install`, followed by `Response 201`, five times across four Agent starts. No warning names a missing field. [Agent logs](evidence/built-e23-agent-logs.log), [pass 3](evidence/built-e23-net-agent-log.log). |
| A fresh `agentStart` and `install.form` still work after a stop | passed | Pass 2 at 17:14:18 and 17:14:21 and pass 3 at 17:16:56 and 17:17:10: `{appId}` then `error:null` with the same form. Nothing left in the Agent blocked it. |
| The engine log has no token | passed | The same check as E-22, after all passes. |

### Finding: `needsUpTo` is a placeholder until the Agent has estimated the size

Blizzard's answer has a second field the engine drops, `game_dir.required_space_info`. In the Agent's own log ([pass 3](evidence/built-e23-net-agent-log.log)), 12 s apart:

- 17:17:08 CET (16:17:08 UTC in the log), the first `POST /install`: `required_space: 11500000000`, `required_space_info: {size: 0, state: 1005}`. Ten milliseconds later its download module logs `Initializing build config with key …`, and one second after that `Starting a optimized get size request. Tag query: 'Windows x86_64 US…'`.
- 17:17:20 CET (16:17:20 UTC), the second `POST /install`: `required_space: 4800000000`, `required_space_info: {size: 4800000000, state: 1009}`.
- In pass 1 the second read came 2 s after the first and got 11500000000 with `{size: -1, state: 1005}`; the download module's last line of that start came 6 s after the request.

So 1005 means the estimate is pending and `required_space` is Blizzard's high default, and 1009 means the estimate is done. In these passes the estimate was still pending 2 s after the first read and done 12 s after it. Spike #366 measured 4.4 GB downloaded and 4.6 GB on disk for this client, which fits 4.8 GB. The engine logs each value it returns: `needsUpTo: 11500000000` at 17:17:08.051 and `needsUpTo: 4800000000` at 17:17:20.747 in [the engine log](evidence/built-final-device.log). The install ticket should decide which number the player sees: the estimate is the honest one, and it needs either a wait for state 1009 or a second read.

### Finding: the first form read after a start downloads about 18 MB

The 1 s sampler on `eno1` during pass 3 ([samples](evidence/built-e23-net-samples.log)):

| Step | Bytes received | Time |
| --- | --- | --- |
| Agent start (self-update check, version and CDN configs) | 7,755,757 | 17:16:57 to 17:16:58 |
| Idle, per 10 s | under 30,000 | 17:16:59 to 17:17:07 |
| First `install.form` | 18,030,216 | 17:17:08 to 17:17:10 |
| Second `install.form`, 11 s later | 14,370 | 17:17:20 to 17:17:21 |
| Idle after it, per 10 s | under 20,000 | |

The 18 MB is the client's build configuration, the input of the size estimate above, and the Agent keeps it in memory: the Agent root grew by 6 to 30 KB per start, its logs, and `Agent.9886\data` stayed at 0 bytes. Nothing of it reached the test folder. The coarser counters around pass 1 agree, 15.96 MB over the two reads. The answer does not wait for the download: the Agent answered in 296 ms and the bytes kept coming until 17:17:10. On a slow network it is the estimate, and with it the switch to 4.8 GB, that waits.

### What the next tickets should know about the Agent

- `needsUpTo` changes from 11.5 GB to 4.8 GB once the estimate ends, somewhere between 2 and 12 s after the first read in these passes. `readInstallForm` drops `required_space_info`, so nothing tells the caller which of the two it has.
- The Agent's state code right after it starts runs 1007, then 1003, then 1004 within 3 s (its log, in the three starts read here). `install.agentStatus` read 1004 after E-22's start and 1003 after two E-23 starts. A caller that waits for 1004 should poll, not judge the first read.
- The form is read with three fields and needs no `monitor_pid`, no sign-in (`authentication.error: 0` in all five reads) and no folder: the Agent's answer names its own default `C:/Program Files/World of Warcraft`, so the install call has to carry WoWDeck's folder itself. `language.error` stays 704 until a language is chosen.
- Timings on kaptan: `install.agentStart` 7 to 9 s, `install.agentStop` about 3 s, a first form read under a second at the Agent, a later one 2.5 ms. The 18 MB download and the size estimate run on for about 3 s after the first answer. A fresh start and a fresh first read cost about 26 MB of network together.
- Blizzard's Agent writes every request and response, token and session included, into `pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs/Agent-<UTC stamp>.log`, one set of eight or nine files per start. They stay after the helper stops; the folder holds 58 files from today. The token is new for each start (18 to 20 characters, four distinct values in this run) and dies with the Agent, and WoWDeck's own log has none of it. The same files are the best record of an install call, since they hold each answer in full.
- Proton rewrites its own files into the prefix at every helper launch. Of the 81 files changed in the prefix during this run's four launches, the twelve biggest are Proton's, over 170 MB (`steamclient64.dll` 26.8 MB, `amdxcffx64.dll` 65.7 MB), all stamped 17:16:52, the last launch. A list of changed files in the prefix is no signal for a download; the folder and the interface counters are.
- Warnings in the Agent's log, none of them blocking the form: at every start `Failed to read Install Info from …\.build.info`; with the self-update, `Failed to get drive infromation for path c:/ProgramData/Battle.net/Agent/data. Error(50)` and `[E] File Agent.exe has invalid residency` for six of its own files; on one start `Build marked non-playable for agent: Failed Install Handler - 2110`. The self-update (`OP_UPDATE`) completes each time with `C-Files: 0`.

### Not tested

The Steam Deck and DroidDeck. The other four clients' forms on the device (only `wow_classic_era` was read; the rest stay as recorded in spike #366). The install call, progress and a stop during a download. Any UI. Whether a slower network changes the first read's answer or its time.

### State left on kaptan

Checked 17:19:46: no process in the fixture prefix, and no WoW, Battle.net, Agent, cscript, wineserver or headless gamescope process anywhere. The mailbox and the test folder are gone; `~/Games` holds only the existing `World of Warcraft`, untouched since 2026-12-01. The build stays installed: engine `43543cc0…`, PID 34846. `deck down` closed the owned tunnel with nothing to restore. [Final state](evidence/built-final-device.log).

Steam and Decky were untouched. No sudo, sign-in, Steam restart, commit or push. The one gamescope screenshot this run triggered was removed after it was saved; the others in `/tmp` are from earlier runs today. The Agent's own log folder in the prefix grew by four starts.

## E-24 Classic Era download (f0cab2c)

DEVICE, 2026-12-02, 17:30 to 17:42 CET, kaptan. **The download passed. It reached `finished` at 100 % in 6 min 53 s, 4,401,709,011 bytes, no sign-in, the USA/US fields accepted, no token in the engine log.** Two rows were not observed as E-24 asks. The second `install.download` was refused 5 minutes late, not at once, and `install.downloadState` was read twice through RPC, not every minute. The cause is the test harness, not the build. While the client came down at about 11 MB/s, SSH to kaptan stopped answering, and the runner's CEF path runs through an SSH tunnel. Blizzard's Agent log and the engine's own `install.download` events hold the whole timeline instead.

Verdicts: step 1 PASS, 2 PASS, 3 PASS, 4a PARTIAL (refused, late), 4b PASS, 5 PASS with the state reads PARTIAL, 6 PASS, 7 PASS. Nothing failed, nothing was left unrun.

### Build, fixture and method

- Source `feat/370-battlenet-setup` at `f0cab2c392cfb49e28ad3c8c82c952d5e3721187`, no tracked change. `deck up --engine` built and deployed the engine only: PID 34846 replaced by PID 50954, SHA-256 `44fa8180ba5bf57e4b7b1c7ddb17723756094d79689562756fa2e4a30bf5a5b3`, equal to the local build. Frontend `28f72a9c…` and main.py `883f94cc…` stayed. The built engine serves `install.download` and `install.downloadState`. [Deployment](evidence/e24-up.log), [hashes, pre-flight and the engine log at the start](evidence/e24-hashes-and-preflight.log).
- WoW was not running: no WoW, Battle.net, Agent, cscript, wineserver or headless gamescope process, prefix processes `[]`, mailbox absent, in the same file and again at [17:34:43](evidence/e24-before.log).
- The WoW folder `/home/sigurdb/Games/World of Warcraft Classic Era`, made empty at 17:34:41 after the free-space read: 138 GB free (147,724,652,544 bytes) on `/home`, `/dev/mapper/crypted`, 237 GB, 39 % used. [Before](evidence/e24-before.log).
- Fixture appid 3988958903 as above. Every engine call is **RPC** through the kaptan runner: [the steps](evidence/e24-steps.txt), [the orchestration](evidence/e24-orchestration.sh) in three parts (below), [the SSH probes](evidence/e24-kaptan-probes.sh). Transcripts: [part 1](evidence/e24-part1-output.log), [part 3](evidence/e24-part3-output.log).
- Events: a listener on `DeckyBackend.ws` in Steam's SharedJSContext ([start](evidence/e24-events-start.js), [read](evidence/e24-events-read.js), [stop](evidence/e24-events-stop.js)), added at 17:34:56 and removed at 17:42:07. It kept 183 `install.download` frames ([listener log](evidence/e24-events.log), [raw read](evidence/e24-events.raw)). The runner's `eval` returns 64 KiB, so the first 121 are saved ([JSONL](evidence/e24-events.jsonl), [their timeline](evidence/e24-events-timeline.md)); the Agent's log covers the rest. The Agent's logs were read on the device by [e24-agent-progress.py](evidence/e24-agent-progress.py) and searched for the token by [e24-token-check.py](evidence/e24-token-check.py), through [e24-post.sh](evidence/e24-post.sh) and [e24-evidence-check.sh](evidence/e24-evidence-check.sh).

### The three parts, and why

1. Part 1 ([e24.sh](evidence/e24-orchestration.sh)) ran the start, the form and the first `install.download`. The Agent took the call at 17:34:58.06 and the engine published `preparing` at 17:34:58.624, but the runner's tunnel died within the next ten seconds. Its post-step probe failed with `no CEF`, the run stopped before the second `install.download`, and the RPC's answer body was never printed. The download itself ran on: at 17:35:14 the folder held 322,882,526 bytes in 1,512 files. [Run C](evidence/e24-c-rpc.log), [what part 1 saw when it stopped](evidence/e24-cleanup.log), [the two samples before the sampler died](evidence/e24-samples-part1.log).
2. Part 2 reopened the tunnel (`deck up --no-build`, which deployed nothing and reloaded nothing) at 17:35:52. It was dead again by 17:36:39, and part 2's own `deck up` hung in its connection attempts. A sampler's SSH logged the cause: `Connection timed out during banner exchange`. Part 2 was stopped at 17:38. [Tunnel log](evidence/e24-tunnel.log), [sampler](evidence/e24-samples.log).
3. Part 3 used a tunnel with tolerant keepalives (30 s × 10, [e24-tunnel2.sh](evidence/e24-tunnel2.sh)), opened at 17:38:38. At that moment ping to kaptan lost 3 of 3 and `kaptan.local` no longer resolved. CEF still stalled for up to 40 s at a time, so three RPC attempts in part 3 never reached the engine and were repeated; each repeat is in the tunnel log.

### E-24 / #386: results

| Step | Verdict | Evidence (DEVICE, RPC unless named) |
| --- | --- | --- |
| 1. `install.agentStart {"appId":3988958903}` | PASS | `{"appId":3988958903}` 7 s after the call, 17:34:51; before it `agent: null`. Status: 2.42.1.9886, `us`, 1004, `polls` 0. [Run A](evidence/e24-a-rpc.log) |
| 2. `install.form` for `wow_classic_era` and the folder | PASS | `error: null`, `needsUpTo` 11500000000, the ten languages, the same `minSpec`, the folder echoed, 17:34:55. The Agent answered 201 in 287 ms. [Run B](evidence/e24-b-rpc.log) |
| 3. `install.download` answers within seconds, `preparing`, no sign-in | PASS, the answer read from the event and the engine log | The Agent took the finalize at 17:34:58.06, 200 in 19 ms, about 0.2 s after the run began. The engine published `starting` at 17:34:58.372 and `preparing` at 17:34:58.624, and logged `{"component":"install","download":"preparing","client":"wow_classic_era"}` at 17:34:58.623. The form's `authentication.error` is 0 and the Agent asked for no account. The RPC's own answer body was lost with the tunnel. [Run C](evidence/e24-c-rpc.log), [events](evidence/e24-events.jsonl), [engine log](evidence/e24-engine-log.log) |
| 4a. `install.download` again at once is refused with `download_running` | PARTIAL: refused, but 298 s late | The first run stopped before the second call. At 17:39:56, while the download ran, the same call answered `{"result":null,"error":{"code":"download_running","message":"WoWDeck is already downloading a WoW client"}}`. The engine refuses from the `starting` state on, which it publishes before the finalize, so the timing should not change the answer; that was not observed on the device. [Run C2](evidence/e24-c2-rpc.log) |
| 4b. `install.agentStop` is refused with `download_running` while the download runs | PASS | 17:41:02, at about 85 %: `{"result":null,"error":{"code":"download_running","message":"WoWDeck's download runs through the Agent"}}`. Two attempts before it, 17:40:13 and 17:40:44, never reached the engine. [Run D](evidence/e24-d-rpc.log) |
| 5. Phases, sizes, `playable`, `finished`; state reads every 30–60 s | PASS; the reads PARTIAL | Timeline below, and [the folder and counters after the end](evidence/e24-after.log). Two reads got through: 17:41:04 `downloading` 88.04 %, 3,875,185,653 / 4,401,709,011 bytes, 10,538,105 B/s, 51 s left, `playable`; 17:42:09 `finished`, 100 %, 4,401,709,011 / 4,401,709,011, `playable`, `error: null`. Every other read of the run was lost to the tunnel. [Poll](evidence/e24-poll.log) |
| 6. The WoW folder holds `_classic_era_`, `Data` and `.product.db` with no extra level; the engine log has no token | PASS | [Layout](evidence/e24-folder-layout.log). Engine logs: 0 matches for `token` or `authorization` in any case, 0 for this start's token value (19 characters, one for the start). The same value occurs in 0 of 114 evidence files, checked on the device. [Token check](evidence/e24-token-check.log), [evidence check](evidence/e24-evidence-token-check.log) |
| 7. `install.agentStop` is allowed afterwards; nothing is left in the prefix | PASS, with a note | A stop meant for later in the download reached the engine at 17:42:03, after the end, and was accepted: `{"appId":3988958903}`. The planned stop at 17:42:09 answered `{"appId":null}`: nothing ran to stop. At 17:42:11: prefix processes `[]`, mailbox gone, no Agent, cscript, wineserver or headless gamescope anywhere. `install.downloadState` still answers the `finished` download. [Run D2](evidence/e24-d2-rpc.log), [run E](evidence/e24-e-rpc.log) |

### Timeline

The Agent's own log for this start (`Agent-20261202T163450.log`, 16,725 lines) holds every answer the engine read: 181 answers to `GET /install/wow_classic_era`, all 200, one every 2.3 s. They are saved, parsed and with the token keys redacted, in [e24-agent-install-calls-20261202T163450.jsonl](evidence/e24-agent-install-calls-20261202T163450.jsonl); the whole log set, redacted on the device, is [here](evidence/e24-agent-logs-redacted-20261202T163450.log); the table below is [e24-timeline.md](evidence/e24-timeline.md), made by [e24-timeline.py](evidence/e24-timeline.py). The engine's events agree with it to the second: `downloading` at 17:35:21.655 against the Agent's 17:35:21, `playable` at 17:35:57.941 against 17:35:57.

| Agent time (CET) | +s | Stage | Progress | Bytes done / total | B/s | `playable`, `installed` | Engine |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 17:34:58.06 | | finalize | | | | | `starting` 17:34:58.372, `preparing` 17:34:58.624 |
| 17:35:00 | 0 | 3 | 0 | 19,782,608 / 189,569,105 | 0 | false | `preparing`, 10 events to 17:35:19 |
| 17:35:19 | 19 | 3 | 0 | 187,668,605 / 189,569,105 | 0 | false | |
| 17:35:21 | 21 | 500 | 0.42 % | 18,461,688 / 4,401,709,011 | 790,164 | false | `downloading` 17:35:21.654 |
| 17:35:53 | 53 | 500 | 11.00 % | 484,356,928 | 11,046,926 | false | |
| 17:35:57 | 57 | 500 | 11.31 % | 497,628,731 | 7,367,751 | **true, true** | `playable` true from event 28 |
| 17:36:29 | 89 | 500 | 19.63 % | 863,840,034 | 10,442,083 | true | |
| 17:37:01 | 121 | 500 | 27.69 % | 1,218,933,892 | 11,760,852 | true | |
| 17:37:33 | 153 | 500 | 36.17 % | 1,592,094,302 | 11,852,734 | true | |
| 17:38:05 | 185 | 500 | 44.48 % | 1,957,828,266 | 11,904,873 | true | last saved event 17:39:29.685, 66.28 % |
| 17:38:37 | 217 | 500 | 52.88 % | 2,327,638,760 | 11,550,536 | true | |
| 17:39:08 | 248 | 500 | 61.08 % | 2,688,633,484 | 11,652,898 | true | |
| 17:39:41 | 281 | 500 | 68.88 % | 3,031,829,424 | 10,743,920 | true | |
| 17:40:12 | 312 | 500 | 75.57 % | 3,326,410,023 | 11,165,747 | true | |
| 17:40:45 | 345 | 500 | 84.06 % | 3,700,067,277 | 11,908,663 | true | |
| 17:41:17 | 377 | 500 | 91.49 % | 4,027,276,117 | 11,381,923 | true | RPC read 17:41:04: 88.04 % |
| 17:41:49 | 409 | 500 | 99.70 % | 4,388,609,953 | 11,474,200 | true, state 1003 | |
| 17:41:51.05 | 411 | 1000 | 100 % | 0 / 0, `download_complete` true, state 1004 | 0 | true | `finished` 17:41:51.605 |

Wall time: finalize 17:34:58.06 to the Agent's done answer 17:41:51.05 is 6 min 53 s (413 s); the engine's `preparing` to `finished` is 413.0 s, of which preparing took 23 s; from the first call (17:34:57.8) 6 min 54 s. The rate held between 10.4 and 12.3 MB/s (top 12,262,115 B/s), so the line, not the Agent, set the time. `needsUpTo` had said 11.5 GB; the download was 4.40 GB and 4.81 GB landed on disk.

### The Agent accepted `USA` / `US`

The engine's finalize body, as the Agent logged it: `{"account_country":"USA","finalized":true,"game_dir":"Z:/home/sigurdb/Games/World of Warcraft Classic Era","geo_ip_country":"US","language":["enus"],"selected_asset_locale":"enus","selected_locale":"enus","shortcut":"none","tome_torrent":""}`. The Agent answered 200 in 19 ms with `{"response_uri":"/install/wow_classic_era","result_uri":"/game/wow_classic_era"}`, the spike's shape.

Nothing shows the Agent disagreeing. It built its tags from the two fields, as it would for a US account: its NGDP log says `Start Update of wow_classic_era w/ tags (Windows x86_64 US?… acct-USA?… geoip-US?… enus speech?…)` at 16:34:58.06 UTC, the `Tags` column of the installed `.build.info` carries the same, the branch is `us` with `us.cdn.blizzard.com` as CDN, and every one of the 181 answers says `"region": "us"` with `us` selected among cn, eu, kr, tw and us. No line names Norway, NOR or NO. Nothing was redirected or warned about the country.

Warnings in the log set, none blocking the download:

- At the finalize, `Failed to get volume information for Z:…` nine times, for the folder, `_classic_era_` and `Data`. The Agent's own free-space check is blind under Wine, so WoWDeck's check is the only one before a download.
- `Failed to read db info from ….product.db`, `.product.db.new` and `.product.db.old`: a folder with no client yet.
- `[tact] Failed to get filesystem flags for path z:…/_classic_era_. Error: 144` when the download began.
- `[E] Win32 SetSecurityInfo(5) - 'MACHINE\SOFTWARE\…\Uninstall\World of Warcraft Classic Era'` at 17:35:56, the second the client turned `installed`: the uninstall key under Wine.
- The known ones from every start: `.build.info` unreadable in the prefix, `Build marked non-playable for agent: Failed Install Handler - 2110`.

### Fixtures for the next tickets

[e24-agent-install-calls-20261202T163450.jsonl](evidence/e24-agent-install-calls-20261202T163450.jsonl) has one line per HTTP call: the form read (`POST /install`), the finalize, and the 181 progress answers with the Agent's UTC time, status and milliseconds. It is the same shapes as spike #366's `progress.json`, with a complete Classic Era run from a fresh folder: stage 3 for 21 s (189,569,105 bytes of file lists; `download_current` is an integer there and `estimated_time_in_sec` means nothing, 16,979 falling to 866), stage 500 with the same total 4,401,709,011 and the same three parts [362,338,509, 2,694,671,571, 1,222,680,512], and the last answer in stage 1000 with 0 / 0, state 1004 and `download_complete` true. `active_config_key` is all zeros until stage 500, then `5604ce35a8644bdcf0e26c1daf979c15`, the `Build Key` of the installed `.build.info`. The two `GET /agent` lines carry state, version and region only.

### What the next tickets should know

- Playable check and handoff: `playable` and `installed` turn true together at 11.31 %, 57 s in, with 3.9 GB still to come. Only `finished` means the client is complete. `needsUpTo` was 11.5 GB on this form read too, against 4.8 GB on disk.
- Registration: the folder holds `_classic_era_` (36 files, `WowClassic.exe` 64.9 MB), `Data` (1,774 files, 4.51 GB: `config`, `data`, `ecache`, `indices`, `wow_classic_era`), `.product.db` (475 bytes), `.build.info` (`Version` 1.15.9.70576, `Product` `wow_classic_era`), `.patch.result` (`0`), `Launcher.db`, `World of Warcraft Launcher.exe` and `.battle.net` (84 files, the agent's own folder merge target). 1,899 files, 4,809,400,247 bytes. No level in between.
- Stop: `install.agentStop` is accepted the moment the state is `finished`; a second call answers `{appId: null}` and `install.downloadState` keeps answering the finished download after the helper is gone. Nothing of the Agent stayed in the prefix.
- Pause, resume, cancel and kill recovery were not run. The Agent's `Operations` log shows one operation, `OP_UPDATE for 'wow_classic_era'`, reserved at 16:34:58.06 UTC and completed at 16:41:50.06 UTC.
- The harness: while a download runs, SSH to kaptan stops answering (banner timeouts on new connections, pings lost, `kaptan.local` not resolving) although established connections carry on. The runner's tunnels (`ServerAliveInterval` 5 s, `CountMax` 2) die in 10 to 50 s, and `deck up` then hangs in its connection attempts. Open a tunnel with tolerant keepalives first ([e24-tunnel2.sh](evidence/e24-tunnel2.sh), [e24-kssh2.sh](evidence/e24-kssh2.sh)), expect CEF timeouts and repeat the calls, and read the timeline from the Agent's log and the engine's events afterwards. `deck run`'s `eval` returns at most 64 KiB, so an events read has to be paged.
- One slip of this run: an early version of the extractor wrote the raw text of an answer it could not parse, with this start's token, into one evidence file and into the agent's tool output. The file was deleted at once, the extractor now reports an unparsed answer by line count only, and the Agent was already stopped, so the token is dead. The value is in no file of the checkout or the scratch folder, and in none on the device.

### State left on kaptan

The client stays at `/home/sigurdb/Games/World of Warcraft Classic Era`, unregistered, next to the earlier `World of Warcraft`. The build stays installed: engine `44fa8180…`, PID 50954. No process in the prefix, mailbox gone; the Agent's log folder grew by one set of 8 files (66 files now). Both tunnels of this run are closed and `deck down` had nothing to restore ([down](evidence/e24-down.log)). Steam and Decky were untouched; no sudo, sign-in, Steam restart, commit or push. The session paused on a usage limit between 17:45 and 23:50; the final check ran at 23:54 and found the same state.
