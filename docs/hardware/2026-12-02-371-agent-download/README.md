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

## E-23 recheck on b94b33d: passed

DEVICE, 2026-12-03, 00:33 to 00:43 CET, kaptan. **The form's `estimating` flag tells the placeholder from the estimate.** The first two reads answered `needsUpTo` 11500000000 with `estimating` true; the third, 2.8 s after the first, answered 4800000000 with `estimating` false. Every call is **RPC**, through the plugin's `rpc` over the tunnel [e24-tunnel2.sh](evidence/e24-tunnel2.sh) opens; SSH supplied the folder, the prefix and the logs.

### Build, fixture and method

- Source `feat/370-battlenet-setup` at `b94b33dd97627c1f308fdac31dbfac1d05f8a297`, `/home/sigurdb/project/wowdeck-370`, no tracked change. `deck up --engine` built and deployed `index.js` and the engine; `main.py` hashed the same as before. Engine PID 50954 → 67427. [Deployment](evidence/e23b-up.log)
- Installed SHA-256: engine `ffb6b8ff6297bca4dbf6495cbe66061cdeeb80b1a1e27a5dcc4b175267497c3c`, frontend `a56717c674527e831458f49ace0ca10840858429e0f19da2cbe50aa11d3e6688`, main.py `883f94cc4b5919fa5bc3b97688e76012913bbc0b71845c49f0a53afdb962001b`, each equal to the local build. [Hashes](evidence/e23b-hashes.log)
- Before the deploy: no process in the fixture prefix, no WoW, Battle.net, Agent, cscript or wineserver process, mailbox absent, E-24's client in place. [Pre-flight](evidence/e23b-preflight-before.log)
- Fixture appid 3988958903 as above. The kaptan runner is the checkout's `deck.mjs` with the same substitutions as before ([refresh script](evidence/e23b-kaptan-runner-refresh.py), [wrapper](evidence/e23b-kaptan-runner.sh)); the scratch copy matched a fresh regeneration byte for byte.
- The harness for this and the rows below: [e23b.sh](evidence/e23b.sh), the shared [library](evidence/e23b-harness-lib.sh), [remote probes](evidence/e23b-remote-probes.sh), the CEF caller [cef.mjs](evidence/e23b-cef.mjs) (one `Runtime.evaluate` with a long timeout, since the runner's `eval` and its focus reads stop at 10 s), the events listener [start](evidence/e23b-events-start.js) / [page](evidence/e23b-events-page.js) / [stop](evidence/e23b-events-stop.js), the SSH control master [ctl.sh](evidence/e23b-ctl.sh), and the after-row reads [post.sh](evidence/e23b-post.sh), [calls-summary.mjs](evidence/e23b-calls-summary.mjs).
- One slip: the script's first attempt sent its CEF calls to the runner's default port 18080 and could not run `ctl.sh`, which was mode 644. No engine call went through ([first attempt](evidence/e23b-run-first-attempt.log)); the prefix was idle before the second.

### Results

The form was read for `wow_classic_era` and `/home/sigurdb/Games/wowdeck-e23b-form-test`, which never existed: the form needs no folder and makes none. [Run](evidence/e23b-run.log), [the reads](evidence/e23b-forms.json), [the page loop](evidence/e23b-forms.js).

| Step | Result | Evidence (DEVICE, RPC unless named) |
| --- | --- | --- |
| `install.agentStart {"appId":3988958903}` | passed | `{"appId":3988958903}` at 00:41:50, 7 s after the call; before it `agent: null`. Status: 2.42.1.9886, `us`, state 1007, `polls` 0. |
| First read: `needsUpTo` 11500000000, `estimating` true | passed | 00:41:51.9, 0.3 s after the loop began, 255 ms. |
| Second read right away: may still | passed | 00:41:52.1, 0.5 s after the first: 11500000000, `estimating` true, 253 ms. |
| Third read: the estimate, `estimating` false | passed | 00:41:54.4, 2.8 s after the first: 4800000000, `estimating` false, 256 ms. The estimate came sooner than the row's 12 s. |
| Ten languages, `enUS` first; `minSpec` | passed | `["enUS","esMX","ptBR","deDE","esES","frFR","ruRU","koKR","zhTW","zhCN"]` and `{"os":"Windows 7","ramMb":2048,"cpuMhz":2600,"requires64bit":true}` in all three. |
| Each answer in a few seconds | passed | 253 to 256 ms each. |
| The engine log names the flag | passed | `{"component":"install","form":"wow_classic_era","needsUpTo":11500000000,"estimating":true}` at 00:41:52.120 and 00:41:52.374, then `"needsUpTo":4800000000,"estimating":false` at 00:41:54.630. [Engine log](evidence/e23b-engine-log.log) |
| `install.agentStop`; nothing left | passed | `{"appId":3988958903}` at 00:41:59, status `{agent:null}` at 00:42:00; prefix processes `[]`, mailbox gone at 00:42:01. During the run the prefix held the usual chain: headless gamescope (parent the engine, 67427), `proton run … cscript.exe //nologo … agent-helper.js`, `Agent.exe --internalclienttools`; the helper's `state` file read `ready` with `authorization` `<redacted>` and no other authorization value in the file. |
| The engine log has no token | passed | 0 matches for `token` or `authorization` in any case in the five engine logs and Decky's journal; this start's token (19 characters) occurs 0 times. [Token check](evidence/e23b-token-check.log) |

Blizzard's Agent log for this start ([calls](evidence/e23b-agent-calls-20261202T234150.jsonl), [redacted lines](evidence/e23b-agent-logs-redacted-20261202T234150.log)) holds two `Request POST /install`, both 201 in 2.1 ms with the three-field body and no `monitor_pid`, where the engine made three reads: the first two came 255 ms apart. Which read is missing from the Agent's log can't be told from the stamps. Nothing else differs from the earlier passes.

### State left on kaptan

Engine `ffb6b8ff…`, PID 67427; no process in the prefix, mailbox gone, the test folder never existed. The runner's own tunnel is closed; tunnel2 (tolerant keepalives) and one SSH control master of this run stay open for the rows that follow and are closed at the end of the run.

## E-25 Agent killed every second (b94b33d): failed on one claim

DEVICE, 2026-12-03, 05:53 to 06:00 CET, kaptan. **The handoff came as the row says, 5 min 10 s after the first kill: `resuming` through three recoveries, then `stopping` → `handoff` with `agent_lost`; the engine log shows `recover` `lost` with attempts 1 to 3 and then `gave_up`; nothing is left in the prefix; Battle.net's shortcut opens its sign-in.** One claim failed: the WoW folder is not empty after the handoff. The download's own `.battle.net` and `World of Warcraft Launcher.exe` stay in it, 10,965,828 bytes in 85 files.

Verdicts: the state sequence PASS, `agent_lost` with the shortcut's `appId` PASS, the engine log PASS, `install.agentStatus` null PASS, nothing left in the prefix PASS, **the WoW folder empty FAIL**, Battle.net's launcher and sign-in PASS, the log names the removed entries with no folder or token PASS.

Four attempts before this one are invalid and left no result here: the first and second broke in the harness, the third got `agent_unexpected` from the Agent at the finalize, and the fourth's kill loop ended at once, so its download ran to 100 % ([first](evidence/e25-first-attempt-run.log), [second](evidence/e25-second-attempt-run.log), [third](evidence/e25-third-attempt-run.log), [fourth](evidence/e25-fourth-attempt-run.log)).

### Why the fourth attempt's loop ended at once, and the fix

- The device still held the fourth attempt's script, `/tmp/wowdeck-e2x/e25kill.sh`: `while (( $(date +%s) < end )) && [ ! -e "$WORK/killloop.stop" ]; do pkill …; sleep 1; done`. It ran no iteration in 7 ms, so a condition was false at its first check. Its limit was 480 s ahead, so the stop file was there. `/tmp/wowdeck-e2x/killloop.stop` is on the device, only the probes' `kill_loop_stop` writes it, and no attempt's script removed it first. Which attempt left it is not in the logs. [Pre-flight](evidence/e25-preflight.log)
- The loop of this run runs from a file, so `pgrep -f` can't match its own shell (the row's inline loop, sent as `ssh host "while …; do pkill -f …; done"`, kills its own parent shell with its first kill). Its stop file is unique to its name and removed first. It kills only an `Agent.exe --internalclienttools` whose environment names the fixture prefix, and it writes one line per kill with the pid. [Probes](evidence/e25-final-remote-probes.sh)
- Dry run, 05:52, with an idle helper and no download: the loop killed the Agent (pid 206198) 40 ms after it started. Eight seconds later no Agent was in the prefix, the helper's state read `failed`, and `install.agentStatus` answered `agent_gone`. The loop's log says 1 kill. `install.agentStop` then answered `{appId: null}`, since the helper had ended by itself. [Dry run](evidence/e25-final-killloop-dryrun.log)

### Build, fixture and method

- Installed build unchanged and equal to the local build of b94b33d: engine `ffb6b8ff…`, frontend `a56717c6…`, main.py `883f94cc…`, engine PID 67427. [Hashes](evidence/e25-preflight.log)
- Pre-flight, 05:46: the earlier run's last cleanup (01:16) had already stopped its helper, so there was nothing to bring back. Prefix processes `[]`, mailbox gone, `install.agentStatus` `{agent: null}`, `install.agentStop` `{appId: null}`, no `installWowDownload` in `state.json`. `install.downloadState` still answered the fourth attempt's `finished` download, from memory. `wowdeck-e25` was gone. E-24's client was at `/home/sigurdb/wowdeck-held/World of Warcraft Classic Era`. The earlier run's tunnel (pid 2741161) and control master (pid 2742236) answered and were reused.
- Fixture appid 3988958903. The WoW folder `/home/sigurdb/Games/wowdeck-e25`, made empty at 05:53:43; 133 GB free. Every engine call is **RPC** over tunnel2; the probes and the kill loop go over the control master.
- The run: [orchestration](evidence/e25-final-orchestration.sh), [library](evidence/e25-final-harness-lib.sh), [run log](evidence/e25-final-run.log), the poll's reads [to 5 %](evidence/e25-final-poll-5pct.jsonl) and [to the end](evidence/e25-final-poll.jsonl) ([transitions](evidence/e25-final-timeline.txt)), the [sampler](evidence/e25-final-samples.log) (folder bytes and network every 10 s), the [engine log](evidence/e25-final-engine-log.log), the Agent's [calls](evidence/e25-final-agent-calls-20261203T045350.jsonl), the [token check](evidence/e25-final-token-check.log), [post](evidence/e25-final-post.log).
- The events listener kept no record this time: it counted 22 frames with `install.` in them and parsed none, so the scratch listener's shape no longer matched. The timeline stands on the 2 s poll, the engine log, the kill loop's log and the sampler. The listener is rewritten for the rows below ([start](evidence/e25-final-events-start.js)).

### E-25 / #392: results

| Step | Verdict | Evidence (DEVICE, RPC unless named) |
| --- | --- | --- |
| Form and `install.download` for `wow_classic_era` into the empty folder | PASS | Form 11500000000 with `estimating` true, then 4800000000 with `estimating` false 2.5 s later. `install.download` answered `preparing`. The Agent took the finalize at 05:53:54.12, 200 in 22 ms. |
| `downloading` past 5 %, then the kill loop | PASS | The poll read `downloading` 5.89 %, 259,096,702 of 4,401,709,011 bytes, 12.4 MB/s, at 05:54:31.8. The loop started at 05:54:33.88 and killed the Agent at 05:54:33.93. |
| `downloading` → `resuming`, there through three recoveries, then `stopping` → `handoff` | PASS | Engine log: `resuming` 05:54:36.2, `stopping` 05:59:43.5, `handoff` 05:59:43.8. The poll read `resuming` 6.78 % from 05:54:39.5 to 05:59:45.2 without one other phase, then `handoff`. |
| Within about 6 minutes | PASS | 5 min 10 s from the first kill to the handoff. Each recovery took about 101 s: the helper's start waits for an Agent the loop kills as it appears, and ends in `agent_no_answer`. |
| `error.code` `agent_lost`, `appId` the shortcut's | PASS | 05:59:56: `phase: handoff`, `error: {code: agent_lost}`, `appId: 3988958903`, 6.78 %, 298,377,871 / 4,401,709,011 bytes. |
| Engine log: `recover` `lost` attempts 1 to 3, then `gave_up` | PASS | `recover lost … agent_unreachable, attempt 1` 05:54:36.2; `agent_no_answer, attempt 2` 05:56:17.8; `attempt 3` 05:58:02.2; `recover gave_up` 05:59:43.5. The loop's log: 4 kills, pids 209913, 215567, 225930, 236238, at 05:54:33, 05:54:47, 05:56:29 and 05:58:13. |
| `install.agentStatus` answers null | PASS | 05:59:56: `{"result":{"agent":null},"error":null}`. |
| Nothing is left running in the prefix | PASS | 05:59:57: prefix processes `[]`, mailbox gone, no WoW, Battle.net, Agent, cscript, wineserver or headless gamescope process anywhere. The sampler's last line, 05:59:44: `prefix_procs=0`. |
| The WoW folder is still there and empty; `_classic_era_`, `Data`, `.build.info`, `.product.db` and `Launcher.db` are gone | **FAIL** | The folder is there and the five names are gone, but it holds `.battle.net/` (84 files: `bts`, `config`, `data`, `ecache`, `indices`) and `World of Warcraft Launcher.exe` (4,865,656 bytes): 10,965,828 bytes, 85 files, 05:59:56. Both were made at 05:54 by this download, into a folder that held 0 entries at 05:53:43. The engine log names four removed entries: `["_classic_era_","Data",".product.db","Launcher.db"]`. `.build.info` had not been written at 6.78 %. |
| `Battle.net Launcher.exe` still in the prefix; the shortcut opens Battle.net's sign-in | PASS | The launcher is in `pfx/drive_c/Program Files (x86)/Battle.net/`, `Agent.dat` 43093. `RunGame` at 05:59:58: `Battle.net Launcher.exe`, then `Battle.net.exe --from-launcher` from 06:00:25. The screenshot at 06:00:28 shows Battle.net's "Log in or sign up". [PNG](evidence/e25-final-battle-net-signin.png) |
| The engine log names the removed entries and no folder or token | PASS | The `cleanup removed` line above, with no path. 0 matches for `token` or `authorization`, any case, in the five engine logs and Decky's journal; this run's two token values (19 and 20 characters) occur 0 times. |
| No installation for the test folder | PASS | `installations.list` at 05:59:58 holds the two earlier entries only. |

### Timeline

| CET | What | Source |
| --- | --- | --- |
| 05:53:51.1 | Helper ready: 2.42.1.9886, region `eu`, state 1004 | RPC |
| 05:53:52.3, 05:53:54.5 | Form: 11500000000 `estimating`, then 4800000000 | RPC, engine log |
| 05:53:55.1 | `preparing` | engine log |
| 05:54:18.2 | `downloading` | engine log |
| 05:54:31.8 | 5.89 %, 12.4 MB/s | poll |
| 05:54:33.9 | Kill 1: the downloading Agent, pid 209913 | loop log |
| 05:54:36.2 | `resuming`; `recover lost`, `agent_unreachable`, attempt 1; `agent stopped` 05:54:36.5 | engine log |
| 05:54:47.5 | Kill 2: pid 215567, recovery 1's Agent | loop log |
| 05:56:17.7 | `agent failed`, `agent_no_answer`; `recover lost`, attempt 2 | engine log |
| 05:56:29.8 | Kill 3: pid 225930 | loop log |
| 05:57:59.1, 05:58:02.2 | `agent failed`; `recover lost`, attempt 3 | engine log |
| 05:58:13.2 | Kill 4: pid 236238 | loop log |
| 05:59:43.5 | `agent failed`; `recover gave_up`; `download stopping`, `agent_lost` | engine log |
| 05:59:43.8 | `cleanup removed` four entries; `download handoff`, `agent_lost` | engine log |
| 05:59:45.2 | The poll reads `handoff` 6.78 % | poll |

The Agent's own log for the first start holds 17 progress answers, the last at 6.78 % a second before the kill, one finalize and no `POST /update`: each recovery's Agent died before the helper could ask it. The folder held 679,086,249 bytes in 1,745 files from 05:54:41 to 05:59:32, and the network took nothing in that time (`eno1` under 50 KB per 10 s).

### Finding: the handoff leaves the download's `.battle.net` and launcher

`PartialClient.SHARED_ROOT_ENTRIES` is `Data`, `.build.info`, `.product.db`, `Launcher.db` and `.patch.result`, and the cleanup removes those and the client folder, nothing else at the root. The Agent writes two more root entries when a download begins: `.battle.net/` and `World of Warcraft Launcher.exe`. In a folder that was empty before, nothing removes them after a handoff or a cancel, so the player is left with 11 MB in the folder they chose. The engine's cleanup log names what it removed, so the row's "names the removed entries" holds; "empty" does not. E-29's "the WoW folder is empty" after a cancel should expect the same two entries.

### What the next tickets should know

- A recovery whose Agent dies at once costs about 101 s, the helper's start bound, not the 15 s of a healthy start. Three of them plus the stop took 5 min 10 s here.
- The first `recover lost` carries the code of the loss the engine saw, `agent_unreachable` here; the later ones carry `agent_no_answer`, the failed restart.
- Two of today's seven finalize calls answered 201 where the engine reads 200, and each ended the download at once in a handoff with `agent_unexpected` (`form unexpected, detail finalize status 201` at 00:44:45 and 01:03:34, the first and third invalid attempts). The Agent's status read just before was state 1003 in the third. The other five answered 200 and started the download. This is not part of E-25 and was not pursued.
- After the handoff, starting Battle.net recreated an empty `_classic_era_` in the WoW folder and its Agent answered `GET /game/wow_classic_era` with 200: Battle.net still knows the game for that folder.

### State left on kaptan

06:04: the test folder is removed, so `~/Games` holds `World of Warcraft` only; E-24's client is still at `/home/sigurdb/wowdeck-held/`. No process in the prefix, mailbox gone, `install.downloadState` answers the `handoff`. The build stays installed. Tunnel2 and the control master stay open for the rows below.

## E-26 The end of a download and a deleted `WoWClassic.exe` (b94b33d): partial, with a finding

DEVICE, 2026-12-03, 06:09 to 07:15 CET, kaptan. **Both downloads ended `downloading` → `checking` → `registering` → `finished` with `playable` true, and `finished` came 1.3 s after the Agent's done answer each time, with `playable` true from 11.3 % and 11.8 %.** The second download's `_classic_era_/WoWClassic.exe` was deleted at 90.08 %, and neither of the row's two outcomes followed: the Agent kept the client playable, no `repairing` came, the download ended `finished`, and `WoWClassic.exe` is still missing while the engine registered the client as an available installation.

Verdicts: the first download's phases PASS, its RPC reads PARTIAL (lost after 36.48 %), the order of `finished` PASS, the engine log PASS. For the second download neither branch ran: `repairing` and the `not_playable` handoff are NOT RUN, because the trigger didn't take. The row is PARTIAL.

### Build, fixture and method

- Build unchanged: engine `ffb6b8ff…`, PID 67427. Two empty folders under `~/Games`, `wowdeck-e26a` and `wowdeck-e26b`, each removed with its installation entry at the end. Every engine call is **RPC**.
- The CEF tunnel (tunnel2) died during the first download, `Timeout, server kaptan.local not responding`, 30 s × 10, while the control master lived. From here on the CEF forward rides on the control master (`ssh -O forward`, port 18082), and the harness keeps its records in two places that a stall can't reach: a loop in Steam's page that reads `install.downloadState` into `window.__trace`, and detached watchers on the device that act on the Agent's own progress (`"progress"` in its newest log). [Library](evidence/e26-harness-lib.sh), [probes](evidence/e26-remote-probes.sh), [orchestration](evidence/e26-orchestration.sh), [watcher action](evidence/e26-watcher-action.sh)
- Even over the control master CEF stalled for whole downloads: 06:58:30 to 07:02:17 in part 2's second try, and 07:08:41 to 07:14:49 in its third. The control master itself answered SSH throughout.
- Evidence: [run log](evidence/e26-run.log), the first download's poll [to 36.48 %](evidence/e26-poll-a1.jsonl), the second download's [trace](evidence/e26-trace-b.jsonl) (200 reads every 2 s), [events](evidence/e26-events.jsonl) (178), the Agent's calls for [A](evidence/e26-agent-calls-20261203T051000.jsonl), [B, refused](evidence/e26-agent-calls-20261203T051000.jsonl) and [B](evidence/e26-agent-calls-20261203T060741.jsonl), the [engine log](evidence/e26-engine-log.log), the [token check](evidence/e26-token-check.log).

### E-26 / #388: results

| Step | Verdict | Evidence (DEVICE, RPC unless named) |
| --- | --- | --- |
| First download (A), 06:10:05 to 06:16:59: `downloading` → `checking` → `registering` → `finished`, `playable` true | PASS, the reads PARTIAL | Engine log: `downloading` 06:10:28.3, `checking` 06:16:58.9, `registering` 06:16:59.2, `finished` 06:16:59.4. `install.downloadState` 06:33: `finished`, 100 %, 4,401,709,011 / 4,401,709,011 bytes, `playable` true, `installationId` `7e296fcacde4`. The poll read the state every 4 s to 36.48 % (06:12:43); the tunnel died after that, so no RPC read covers 95 % to the end. |
| `finished` never comes before the Agent's done answer; `playable` true near 13 % | PASS | A: the Agent's first answer with `download_complete` true came 06:16:58.085, `finished` 1.3 s later; `playable` first true at 06:11:04.0, 11.31 %. B: done 07:14:21.097, `finished` 1.4 s later; `playable` first true at 07:08:47.0, 11.80 %, 37 s after `downloading` began. |
| The engine log shows the phases and no token or folder | PASS | The five phase lines per download above. 0 matches for `token` or `authorization`, any case, in the five engine logs and Decky's journal; this row's three token values occur 0 times. |
| Second download (B): `WoWClassic.exe` deleted past 90 %, then followed every 2 s | done as asked | Began 07:07:46. The watcher deleted `_classic_era_/WoWClassic.exe` (64,858,320 bytes, inode 12023980) at 07:13:43.59, when the Agent's log read progress 0.9008; absent by readdir after it. The trace read 90.08 % at 07:13:45 and every 2 s to the end. |
| If the Agent reads the client unplayable: `checking` → `repairing` → `registering` → `finished`, `WoWClassic.exe` back | NOT RUN: the Agent never read it unplayable | |
| If it stays unplayable for 5 minutes: `handoff` with `not_playable`, `_classic_era_` kept | NOT RUN: same | |
| What happened instead | **finding** | The Agent kept `playable` true and reported `download_complete` at 07:14:21. The state went `downloading` 99.76 % (07:14:21.05) → `finished` (07:14:23.05); the engine log has `checking` 07:14:22.0 and `registering` 07:14:22.3, 1.5 s in all, no `repairing`. `_classic_era_` holds 35 files, 223,097,452 bytes, and `WoWClassic.exe` is not among them. The engine registered `c9ab7e12781e` for the folder as `available`, linked to Battle.net. |

### Finding: a game file removed during the download is neither missed nor restored

The row guessed that a missing `WoWClassic.exe` would turn the Agent's `playable` flag, the one flip spike #366 saw. It doesn't: the Agent had downloaded the file in the first minute and never looked at it again, so `playable` stayed true, the engine's check (`GET /game/wow_classic_era`, 200) found nothing wrong, and the download ended `finished` with the client's exe gone. WoWDeck then listed the client as an available installation. A player would find Classic Era in My Addons with nothing to launch. The engine's `checking` reads the Agent's flag; it doesn't look for the exe itself. Whether Battle.net's own Scan and Repair restores it was not tried.

**No code change for this (Claude, 2026-12-03).** A check that the client's exe is on disk before `finished` would have caught this run, but Find WoW's own detection was validated on the reference Deck, where the Retail client in use had no executable at all (`InstallationDetector.classifyFlavorDir`). Such a check could hand a good Retail download over to Battle.net. A game file deleted while the Agent downloads is not something a player does, and Battle.net's Scan and Repair restores it. The `repairing` path and the `not_playable` handoff keep their automated coverage; the device has no reliable way to make the Agent call a client unplayable.

The flag's one flip in the spike stays unexplained. The `repairing` path and the `not_playable` handoff (#388) have still not run on a device.

### Two more things this row turned up

- **The finalize answered 201 three times in nine starts today**, and each ended the download at once in a handoff with `agent_unexpected`: 00:44:45, 01:03:34 (the E-25 attempts) and 06:39:52 (this row's second download, first try). The 201's body is a new, unfinalized form (`finalized: false`, `required_space` 11500000000, `required_space_info` `{size: -1, state: 1005}`), not the `response_uri` of a 200. The forms read before it were the same as before a 200: nothing in them tells the two apart. [Calls](evidence/e26-agent-calls-20261203T051000.jsonl). The engine should treat a 201 as "ask again", not as a handoff.
- **Correction (Claude, 2026-12-03): no lookup problem.** This run first reported that `WowClassic.exe` could be listed but not found by name for minutes on btrfs. The lookups that failed asked for `WoWClassic.exe` (capital W in "WoW"); the file is `WowClassic.exe`, and btrfs names are case-sensitive. Every lookup with the right name worked ([lookups](evidence/e26-btrfs-lookup.txt)). The deletion that counted, at 07:13:43, removed `WowClassic.exe` by its real name.

### Tries that didn't count

Part 2 took three tries. The first (06:39) was refused by the 201 above. The second (06:54) deleted the exe at 07:02:18, 44 s after the download had finished, because the CEF poll saw nothing between 51.72 % and the end; the state stayed `finished` after that deletion too. The third ran as the row asks.

### State left on kaptan

07:15: `~/Games` holds `World of Warcraft` only; both test folders and their installation entries are removed; no process in the prefix, mailbox gone, no helper. The build stays installed. Tunnel2 is dead (its process ended); the control master with the CEF forward stays open for the rows below.

## E-27 Registration without Find WoW (b94b33d): passed

DEVICE, 2026-12-03, 07:41 to 07:52 CET, kaptan, run by Claude. **The download ended `finished` with an `installationId`, and the installation was there at once, linked to the Battle.net shortcut, without Find WoW. It stayed there exactly once, still linked, after a Steam restart and after Find WoW.** Engine calls are **RPC**; My Addons and the game page are **UI**.

- Build unchanged: engine `ffb6b8ff…`, PID 67427. Empty folder `/home/sigurdb/Games/wowdeck-e27`. The harness is GLM's E-2x library with three short row scripts ([A](evidence/e27.sh), [B](evidence/e27b.sh), [C](evidence/e27c.sh)); [run log](evidence/e27-run.log), [trace](evidence/e27-trace.jsonl).
- Before the download: `installations.list` held two Classic Era installations, `ea10c2ff0f95` (`World of Warcraft`, linked to World of Warcraft Classic) and `6f06b99f5b5d` (E-24's client, unavailable while it is moved aside); `linkedGames.get` listed both shortcuts as found. [Before](evidence/e27-installations-before.json)

| Step | Verdict | Evidence |
| --- | --- | --- |
| The download goes `registering`, then `finished` with an `installationId` | PASS | Trace: `preparing` 07:42:31, `downloading` 07:42:55, `registering` 07:49:23.9, `finished` 07:49:25.9, `installationId` `953947f0658b`, `playable` true. 6 min 55 s; the finalize answered 200 at the first try. [End state](evidence/e27-download-end.json) |
| The second `installations.list` holds exactly one new installation with that id, its `path` the folder's `_classic_era_`, `steamGames` the shortcut | PASS | `953947f0658b`, `/home/sigurdb/Games/wowdeck-e27/_classic_era_`, `available`, `source` `detected`, `steamGames` `[{appId: 3988958903, name: "Battle.net"}]`; total 3. [After](evidence/e27-installations-after.json) |
| `linkedGames.get` lists the shortcut as found | PASS | `{appId: 3988958903, name: "Battle.net", source: "found"}`. [Linked](evidence/e27-linked-after.json) |
| My Addons shows Classic Era without a manual scan | PASS (UI) | The installation picker lists three entries: Classic Era, Classic Era (unavailable), Classic Era. The picker names clients, not folders, so the two available entries read the same. [Screenshot](evidence/e27-my-addons-picker.png) |
| The game page shows WoWDeck's section | PASS (UI) | Battle.net's page shows "WoW addons are up to date · Classic Era" with Check for updates and My Addons. [Screenshot](evidence/e27-game-page.png) |
| `system.reg` names the folder | recorded | Yes: `[Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\World of Warcraft Classic Era]` with `"InstallLocation"="Z:\\home\\sigurdb\\Games\\wowdeck-e27"`. The Agent writes the uninstall key in Wine's path form. |
| After the Steam restart the installation is there once, still linked | PASS | `SteamClient.User.StartRestart(false)` at 07:51:43; a new Steam process at 07:51:45; Decky back by 07:52:11. Same entry, total 3. [After restart](evidence/e27-installations-after-restart.json) |
| After Find WoW it is there once, still linked | PASS | `installations.detect`: `restored` 0, total 3, the same entry once. [Detect](evidence/e27-detect.json), [list](evidence/e27-installations-after-detect.json) |
| The engine log shows `register` `registered` and no folder | PASS | `{"component":"install","register":"registered","client":"_classic_era_"}` at 07:49:24.088. No path in any install line; 0 matches for `token` or `authorization` in the engine logs and Decky's journal, and this start's token occurs 0 times. [Engine log](evidence/e27-engine-log.log), [token check](evidence/e27-token-check.log) |

The WoW folder after `finished` holds `.battle.net/`, `.build.info`, `_classic_era_`, `Data`, `Launcher.db`, `.patch.result`, `.product.db` and `World of Warcraft Launcher.exe`.

Cleanup at 07:52: the installation `953947f0658b` removed over RPC, the helper stopped, the folder removed. Prefix empty, mailbox gone.

## E-28 Pause and resume (b94b33d): passed, with a note

DEVICE, 2026-12-03, 07:53 to 08:03 CET, kaptan, run by Claude. **The pause stopped the Agent and the network at 20.43 %, and the resume carried the download on from 20.43 % to `finished`: `POST /update` resumes a Classic Era download after the Agent was killed for a pause.** Every call is **RPC**; the network, the prefix and the folder over SSH.

[Script](evidence/e28.sh), [run log](evidence/e28-run.log), [console](evidence/e28-console.log), [trace](evidence/e28-trace.jsonl), [the in-page pause](evidence/e28-acts.jsonl), Agent calls [before](evidence/e28-agent-calls-20261203T065313.jsonl) and [after the resume](evidence/e28-agent-calls-20261203T065622.jsonl), [engine log](evidence/e28-engine-log.log), [token check](evidence/e28-token-check.log). Empty folder `/home/sigurdb/Games/wowdeck-e28`; the finalize answered 200 at the first try.

| Step | Verdict | Evidence |
| --- | --- | --- |
| Before any download, `install.pause` and `install.resume` answer `no_download` | PASS | Both at 07:53:05. |
| `install.pause` above 20 % answers `paused` with the percent and `bytesPerSecond` 0 | PASS | Called in the page at 07:54:54.4, when the trace went from 19.82 % to 20.43 %. It answered `{phase: paused, percent: 20.43, pausedBy: player, bytesPerSecond: 0}`, 899,426,495 bytes. |
| The network goes idle within seconds | PASS | `eno1` received 25 to 37 KB per 10 s from 07:55:02 to 07:56:03, against about 12 MB/s while downloading. |
| Nothing runs in the prefix; the files are kept | PASS | 07:56:15: prefix processes `[]`. The folder held 1,317,726,266 bytes in 1,781 files; `_classic_era_` 36 files. |
| The second pause answers `not_pausable` | PASS | 07:56:16: `not_pausable`, "The download can't be paused while it is paused". |
| `install.resume` answers `resuming` with the same percent | PASS | 07:56:23.9: `resuming`, 20.43 %, 899,426,495 bytes. |
| Then `downloading` from about where it stopped, on to `finished` | PASS | `downloading` 21.2 % at 07:56:28.4, `checking` 08:01:31.7, `registering` 08:01:32.0, `finished` 08:01:32.2, `playable` true. |
| `resuming` lasted | recorded | 11.8 s (engine log 07:56:16.6 to 07:56:28.4). The helper's start took 7 s of it; `POST /update` at 07:56:23.07 answered 200. |
| Whether the first `GET /update/wow_classic_era` repeated an old progress | not readable | The Agent's log exports no body for `/update`. The engine showed 20.43 % until its first changed read, 21.2 %, and never a lower percent. |
| After the download both calls answer `no_download` | PASS | 08:03:07. |

**A 2-second `preparing` at 100 %.** After the resumed download reached 99.26 %, the engine logged `download` `preparing` at 08:01:29.5 and the trace read `preparing` 100 % before `checking`. The uninterrupted downloads of E-26 and E-27 went straight from `downloading` to `checking`. The player would see "Preparing" flash at the end of a resumed download.

Cleanup at 08:03: the installation removed over RPC, the helper stopped, the folder removed. Prefix empty, mailbox gone.

## E-29 Cancel (b94b33d): passed except the empty folder

DEVICE, 2026-12-03, 08:04 to 08:14 CET, kaptan, run by Claude. **Both cancels, while downloading and from paused, answered `cancelled` with no `error`, stopped the Agent, removed the partial client and left Battle.net and its shortcut alone. A second cancel answered `no_download`, and a new download into the same folder started from zero and finished. The engine never sent `/uninstall`.** One claim failed as in E-25: the WoW folder isn't empty afterwards, because the Agent's `.battle.net/` and `World of Warcraft Launcher.exe` stay.

[Script](evidence/e29.sh), [run log](evidence/e29-run.log), [console](evidence/e29-console.log), traces [cancel](evidence/e29-trace-1.jsonl), [new download](evidence/e29-trace-2.jsonl), [pause and cancel](evidence/e29-trace-3.jsonl), [engine log](evidence/e29-engine-log.log), [token check](evidence/e29-token-check.log). Every call is **RPC**; the shortcut is read from Steam's `appStore` in the page. Every finalize answered 200 at the first try.

| Step | Verdict | Evidence |
| --- | --- | --- |
| `install.cancel` above 10 % answers `cancelled` with no `error`, after `stopping` | PASS | Called in the page at 10.48 %, 08:05:16.7: `cancelled`, `error` null. Trace: `downloading` → `stopping` 08:05:17.9 → `cancelled` 08:05:19.9. |
| Nothing runs in the prefix | PASS | 08:05:43: prefix processes `[]`, mailbox gone. |
| The WoW folder is empty | **FAIL** | It holds `.battle.net/` and `World of Warcraft Launcher.exe`: 85 files, 10,965,828 bytes. The engine removed `_classic_era_`, `Data`, `.product.db` and `Launcher.db` (`cleanup removed` at 08:05:19.2). Fixed on `fix/371-device` (both are shared root entries now). |
| Battle.net's folder and its shortcut are unchanged | PASS | `Battle.net Launcher.exe` present before and after; Steam's `appStore` names 3988958903 "Battle.net" before and after. |
| The second cancel answers `no_download` | PASS | 08:05:44. |
| The new download starts from zero and goes on to `finished` | PASS | `install.agentStart`, the form and `install.download` at 08:05:57; the trace's first `downloading` read 0.02 % (664,064 bytes), the same as a fresh start; `finished` 08:12:54, `playable` true. |
| From paused, the cancel answers `cancelled` and the engine empties the folder | PASS except the same two entries | A second folder `wowdeck-e29b`: paused in the page at 10.48 %, 08:14:06.6; the prefix was empty before the cancel. `install.cancel` at 08:14:22: `cancelled`, `error` null, straight from `paused` with no `stopping` (no Agent ran). The engine removed the same four entries; `.battle.net/` and the launcher stayed. |
| The engine never sends `/uninstall` | PASS | 0 `/uninstall` calls in the Agent's logs of all three starts. |

Cleanup at 08:14: the installation of the finished download removed over RPC, the helper stopped, both folders removed. Prefix empty, mailbox gone.

## E-30 Agent kill, suspend and Steam restart (c4029de, rechecked on f2fa8eb): passed after two fixes

DEVICE, 2026-12-03, 08:30 to 09:05 CET, kaptan, run by Claude. **The download survived an Agent kill, a suspend with a Wake-on-LAN wake, and a Steam restart, and ended `finished` and playable. That took two fixes. On b94b33d the kill ended in a handoff. On c4029de the kill recovered, but the percent fell from 10.27 % to 0.23 %. On f2fa8eb the recovery carries on from where it stopped.** Engine calls are **RPC**; the kill, the ping and Wake-on-LAN over the network.

### First attempt on b94b33d (08:30): the kill ended in a handoff (finding, fixed in c4029de)

The Agent was killed at 10.10 % (08:31:15.3). The engine went `resuming` (`recover lost`, `agent_unreachable`, attempt 1), started a new Agent (`ready` 08:31:29.98) and sent `POST /update` (08:31:30.0, 200). Its first `GET /update/wow_classic_era`, 2 s later, answered **state 1008**. The engine read that as unexpected (`download unexpected`, `progress state 1008`) and handed off at 08:31:35.3 with `agent_unexpected`. Spike #366 had seen 1008 once, in an Agent's first second; it is an update that is still starting. E-28's resume got lucky: its first read came 3 s after `POST /update` and saw 1003. Fixed on `fix/371-device` ("wait out an update that is still starting"): while following an update, 1008 is no answer yet, for at most 30 reads in a row. [Trace](evidence/e30-first-trace.jsonl), [Agent calls before](evidence/e30-first-agent-calls-20261203T073013.jsonl) and [after the kill](evidence/e30-first-agent-calls-20261203T073129.jsonl), [console](evidence/e30-first-console.log).

The run's script also stopped early: one ping dropped on the saturated line at 08:31:35, and the script took it for the suspend. The suspend now waits for 20 s without an answer ([script](evidence/e30.sh), [continuation](evidence/e30-cont.sh)).

### Rerun on c4029de (08:51 to 08:59)

Engine `5a415cfe…`, equal to the local build of c4029de ([hashes](evidence/e30-hashes.log)). [Run log](evidence/e30-run.log), [console](evidence/e30-console.log), traces [to the Steam restart](evidence/e30-trace-1.jsonl) and [after it](evidence/e30-trace-2.jsonl), [the suspend](evidence/e30-acts-suspend.jsonl), [samples](evidence/e30-samples.log), Agent calls of [the first Agent](evidence/e30-agent-calls-20261203T075147.jsonl) and [the recovered one](evidence/e30-agent-calls-20261203T075304.jsonl), [engine log](evidence/e30-engine-log.log), [token check](evidence/e30-token-check.log).

| Step | Verdict | Evidence |
| --- | --- | --- |
| After the kill: `downloading` → `resuming` → `downloading` within about 20 s, no `error` | PASS | Killed at 10.27 % (08:52:50.8, one Agent). `resuming` 08:52:52.2, `recover lost` attempt 1; new Agent `ready` 08:53:05.1, `recover resumed` 08:53:05.3; `downloading` 08:53:09.8: 17.6 s. |
| … from about where it stopped, not from zero | **FAIL on c4029de, PASS on f2fa8eb** | The trace read 10.27 % (452,267,862 of 4,401,709,011) before the kill and **0.23 % (9,108,382 of 3,934,516,530)** after it: the recovered Agent's update sized only what was left. The files on disk were kept (the folder held 1.4 GB at 08:54:04, as expected at that point) but the bar restarted. Fixed in f2fa8eb, rechecked below. |
| The Agent saw one `POST /install/wow_classic_era` and one `POST /update` per recovery | PASS | First Agent: 1 finalize (200). Recovered Agent: 1 `POST /update` (08:53:05.0), then 96 `GET /update`. |
| The suspend: whether the Agent survived | recorded: it survived | `SteamClient.System.SuspendPC()` in the page at 30.13 % (08:54:57.3); kaptan stopped answering ping; Wake-on-LAN at 08:56:32, ping back at 08:56:43. No new Agent start (its log set stays `20261203T075304` to the end), no `recover` line and no phase change in the engine log: the Agent was frozen and carried on. |
| The Steam restart: whether the Agent survived | recorded: it survived | `SteamClient.User.StartRestart(false)` in the page past 50 %, 08:56:49 onwards; Steam back with Decky by 08:57:30; the new trace read `downloading` 67.44 % at 08:57:40. No new Agent, no `recover` line, no phase change. The Agent runs under the engine's headless gamescope, outside Steam. |
| On through `checking` and `registering` to `finished` with `playable` true, never `handoff` | PASS | `checking` 08:58:25.4, `registering` 08:58:25.7, `finished` 08:58:25.9, `playable` true. The final bytes read 3,934,516,530 of 3,934,516,530, the update's own total (fixed in f2fa8eb as well). |
| The engine log has no token or folder | PASS | No path in any install line; 0 `token` or `authorization` matches and 0 occurrences of this run's tokens in the engine logs and Decky's journal. |

Cleanup at 08:58: the installation removed over RPC, the helper stopped, the folder removed.

### Recheck on f2fa8eb (09:01 to 09:03): the kill keeps the place, and a cancel empties the folder

Engine `039ce871…`, equal to the local build of f2fa8eb, which also holds the cleanup, finalize and late-stage fixes ([hashes](evidence/f2fa8eb-hashes.log)). One download into `wowdeck-e30b`: the Agent killed past 10 %, then a cancel past 20 % in the page, which rechecks E-29's failed claim as well. [Script](evidence/e30b.sh), [run log](evidence/e30b-run.log), [console](evidence/e30b-console.log), [trace](evidence/e30b-trace.jsonl), [engine log](evidence/e30b-engine-log.log), [token check](evidence/e30b-token-check.log).

| Step | Verdict | Evidence |
| --- | --- | --- |
| After the kill, `resuming` → `downloading` from where it stopped | PASS | Killed at 11 % (09:01:34.96). The trace read `resuming` 11 % (484,356,928 of 4,401,709,011) from 09:01:38, then `downloading` 11 % at 09:01:54 and 20.65 % (909,109,668 of 4,401,709,011) at 09:02:10. The total stayed the client's. Engine log: `recover lost` attempt 1, `recover resumed` 09:01:49.5, `downloading` 09:01:54.0. |
| A cancel empties the WoW folder (E-29) | PASS | `stopping` 09:02:10.7, `cancelled` 09:02:13.5. `cleanup removed` names `_classic_era_`, `Data`, `.build.info`, `.product.db`, `Launcher.db`, `.battle.net` and `World of Warcraft Launcher.exe`; at 09:02:45 the folder holds 0 entries. Prefix empty, Battle.net's folder unchanged. |
| The engine log has no token or folder | PASS | 0 matches, 0 occurrences of this run's two tokens. |

## E-31 Engine restart, reboot and a missing WoW folder (f2fa8eb): failed on the percent, fixed in 2b8b700

DEVICE, 2026-12-03, 09:03 to 09:38 CET, kaptan, run by Claude. **The download came back after an engine restart, a reboot, and a pause with an engine restart, and finished playable each time. A missing WoW folder paused it, and it resumed by itself once the folder was back. One claim failed: after a restart the download showed 0 % of 3.9 GB instead of where it was.** The engine had saved the record only on phase changes, so it never saved the size. Fixed in 2b8b700. Engine calls are **RPC**; the engine restarts are Decky's `loader/reload_plugin`, the reboot `SteamClient.System.RestartPC()`.

[Scripts](evidence/e31a.sh) ([continuation](evidence/e31a-cont.sh), [part B](evidence/e31b.sh)), [run log](evidence/e31-run.log), consoles [A](evidence/e31a-first-console.log), [A continued](evidence/e31a-console.log), [B](evidence/e31b-console.log), traces [to the reboot](evidence/e31-trace-1.jsonl), [after it](evidence/e31-trace-2.jsonl), [part B](evidence/e31-trace-b.jsonl), [engine log](evidence/e31-engine-log.log), [token check](evidence/e31-token-check.log).

Two slips in the run. The first script took the reboot for a dropped ping, and I stopped it at 09:06:41 while kaptan really was rebooting (up again in about 40 s). A continuation took over from the reboot. Before it was stopped, the first script had armed its own pause in the page. That pause fired at 60.84 % at 09:07:20, before the continuation's. So the download sat paused until 09:32, then went on with step 3 as written.

| Step | Verdict | Evidence |
| --- | --- | --- |
| After the engine restart past 10 %: `resuming` as soon as the engine answers, then `downloading` from about where it stopped | **FAIL (percent)** | Reloaded at 9.83 % (09:04:00). The trace read `resuming` **0 % with no bytes** from 09:04:03, then `downloading` **0 of 3,917,352,083** at 09:04:39. The record saved at `downloading` was taken before the Agent sized the download, so it held no size, and the restored update's "what is left" read as the whole. The files on disk were kept. Fixed in 2b8b700, rechecked below. |
| After the reboot past 40 %: the same | **FAIL (percent), resumed** | Reboot asked at 09:05:4x; Decky back by 09:06:57. `install.downloadState`: `resuming` 0 %, 0 of 3,917,352,083. Engine log: `restore resuming` 09:06:41.4, `recover lost` `engine_restarted`, `recover resumed` 09:06:58.8, `downloading` 09:07:05.6 at 43.82 % of the 3.9 GB. |
| The engine log shows `restore` `resuming`, then `recover` `resumed` | PASS | As above, after the reboot. |
| One `POST /install/wow_classic_era` in the whole run; one `POST /update` per restart | PASS | Agent starts `080322` (1 finalize), `080428` (the engine restart: 1 `POST /update`), `080657` (the reboot: 1), `083226` (the resume after the paused restart: 1). |
| Nothing from before the restart is left running in the prefix (`prefix_busy` never shows) | PASS | 0 `prefix_busy` in the engine log. |
| The paused download reads `paused` after its restart, with no Agent running; `install.resume` carries it on | PASS | Paused at 60.84 %. Reloaded at 09:32:12 (`restore paused`): `paused` 60.84 % with no process in the prefix, at 09:32:13 and 09:32:18. `install.resume` 09:32:27: `resuming`, then `downloading` 65.03 % at 09:32:34. |
| It ends `finished` with `playable` true | PASS | 09:32:59.8, `playable` true. |
| Second download, engine restarted while the folder was renamed away: `paused`, `pausedBy` `wow_folder`, `wow_folder_unavailable`, no Agent start, the folder untouched | PASS | Reload at 5 % (09:34:11.3), rename at 09:34:13.4. Engine log `restore paused`, `wow_folder_unavailable` (09:34:13.5) and `stopped_left_helper`. At 09:34:39: `paused` with `wow_folder_unavailable`; no process in the prefix; `wowdeck-e31b-away` holds 781,347,376 bytes. |
| `install.resume` answers `wow_folder_unavailable` and it stays paused | PASS | 09:34:41: "The WoW folder isn't available. Is the SD card inserted?"; still `paused` at 09:34:44. |
| Within 30 s of the rename back: `resuming`, then `finished` | PASS | Renamed back 09:34:44.6; `resuming` 09:35:11.6 (27 s), `wowFolder resumed` 09:35:19.4, `downloading` 09:35:23.9, `finished` 09:37:16.0, the whole 4,401,709,011 bytes. |
| The state file holds `installWowDownload` while running or paused, none once ended | PASS | Present at 09:07:00 (`resuming`), 09:32:10 and 09:34:41 (`paused`); absent at 09:33:40 and 09:37:47. |
| No token in the engine log | PASS | 0 matches, 0 occurrences of this run's tokens. |

The restored percent after the folder restart was 0.05 %, though the Agent was at 5 %: the record still held the percent from when `downloading` began. 2b8b700 also saves every 5 points of progress, so a restart shows about where it was.

### Recheck on d0ce234 (09:39 to 09:43): the place survives an engine restart and a reboot

Engine `579793a0…`, equal to the local build of d0ce234 ([hashes](evidence/d0ce234-hashes.log)). One download into `wowdeck-e31r`: an engine restart past 10 %, a reboot past 30 %, then a cancel past 40 %. [Script](evidence/e31r.sh), [run log](evidence/e31r-run.log), [console](evidence/e31r-console.log), traces [before](evidence/e31r-trace-1.jsonl) and [after the reboot](evidence/e31r-trace-2.jsonl), [token check](evidence/e31r-token-check.log).

| Step | Verdict | Evidence |
| --- | --- | --- |
| After the engine restart: `resuming` at about where it was, then `downloading` from there | PASS | Reloaded at 9.96 % (09:40:00). The engine answered at 09:40:02.3: `resuming` 11 %, 484,356,928 of 4,401,709,011, the record saved at the last 5-point step. `downloading` 11.27 % at 09:40:24. |
| After the reboot: the same | PASS | Reboot asked past 30 %; ping silent from 09:40:58, back at 09:41:42 (`up 0:00`). The engine answered at 09:41:57: `resuming` 30.86 %, 1,358,264,604 of 4,401,709,011; `downloading` 35.65 % at 09:42:19. |
| The state file holds the size and the place | PASS | `installWowDownload` at 09:40:02 and 09:41:57 holds `bytes.total` 4,401,709,011 and the percent above. |
| A cancel then empties the folder and clears the record | PASS | Cancelled at 40.43 % (09:42:26); the folder holds 0 entries and `installWowDownload` is absent at 09:42:43. |

## E-32 Allow downloads during gameplay (d0ce234): passed

DEVICE, 2026-12-03, 09:44 to 09:50 CET, kaptan, run by Claude. **With Steam's "Allow downloads during gameplay" off, a running game paused the download for gameplay within 3 s and quitting it resumed the download. The player's pause during a game held after the game quit, and with the setting on the game changed nothing.** The game was Vampire Survivors (1794680), started and quit with `SteamClient.Apps.RunGame` and `TerminateApp`. The setting is set with Steam's own `CMsgClientSettings` through `SteamClient.Settings.SetSetting` ([setter](evidence/e32-set-setting.js)), since the toggle in Settings → Downloads could not be reached with the runner's `seek`. It was off before the run and is off again after it. Engine calls are **RPC**.

[Script](evidence/e32.sh), [run log](evidence/e32-run.log), [console](evidence/e32-console.log), [trace](evidence/e32-trace.jsonl), [engine log](evidence/e32-engine-log.log), [token check](evidence/e32-token-check.log).

| Step | Verdict | Evidence |
| --- | --- | --- |
| With a game running: `paused`, `pausedBy` `gameplay` within a few seconds; the network idle; nothing in the prefix; the log shows `gameplay` `paused` | PASS | Game started in the page past 10 %; Steam's `RunningApps` `[1794680]`. Engine log `gameplay paused` 09:45:08.2; the trace read `paused` 11 %, `gameplay` at 09:45:09.8. `eno1` took 89 KB in 30 s (09:45:33 to 09:46:03); prefix processes `[]` at 09:45:32. |
| After the game quits: `resuming`, then `downloading` from about where it stopped; the log shows `gameplay` `resumed` | PASS | Quit at 09:46:03. `resuming` 09:46:04.2, `gameplay resumed` 09:46:11.9, `downloading` 11 % at 09:46:14.2. |
| The player's `install.pause` during the second game turns it to `pausedBy` `player`; quitting the game leaves it paused | PASS | Paused for gameplay at 25.91 % (09:46:38); `install.pause` 09:46:41: `pause paused, was gameplay`; the trace reads `player` from 09:46:42. After the quit, still `paused` at 09:47:30 with no process in the prefix. |
| `install.resume` carries it on | PASS | 09:47:39.9: `resuming` 25.91 %; `downloading` 28.66 % at 09:47:46. |
| With the setting on, the running game changes nothing and the download ends `finished` | PASS | Setting `true`, the game running from 09:47:4x: no pause; `registering` 09:49:14.1, `finished` 09:49:14.4, `playable` true. |
| The state file holds the pause while paused | PASS in part | `installWowDownload` read `phase` `paused` at 09:45:32 and 09:47:32. The probe line was cut at 200 characters, before `pausedBy`; the engine's restore of a paused record is shown in E-31. |
| No token in the engine log | PASS | 0 matches, 0 occurrences of this run's tokens. |

## E-33 SD card out and back (USB stick; f2fa8eb to d40cebc): the pause passes, the resume after a forced eject fails

DEVICE, 2026-12-03, 09:50 to 10:35 CET, kaptan, run by Claude. kaptan has no SD slot: the WoW folder is on the USB stick that stands in for an SD card (exFAT, `/run/media/sigurdb/Ventoy`, mounted and unmounted with `udisksctl` in the session, as `local-kaptan.md` says; its own files untouched and left unmounted). "Eject" is `udisksctl unmount -f` while the Agent writes; "insert" is `udisksctl mount`. **Taking the card out paused the download for the WoW folder within a second, with nothing left running, and a resume was refused until the card was back. Putting the card back started the resume in time, but the download did not carry on after a forced eject.** Engine calls are **RPC**.

| Step | Verdict | Evidence |
| --- | --- | --- |
| Within a few seconds of the eject: `paused`, `pausedBy` `wow_folder`, `wow_folder_unavailable`, never `stopping` or `handoff`; nothing runs in the prefix; the log shows `wowFolder` `waiting` | PASS (three runs) | First run: the eject at 20 % (09:52:16.3); engine log `wowFolder waiting` and `download paused`, `wow_folder_unavailable`, at 09:52:16.9; `agent stopped` 09:52:27.4; prefix processes `[]` at 09:52:44. The same in the second and third runs. |
| `install.resume` answers `wow_folder_unavailable` | PASS | 09:52:45: "The WoW folder isn't available. Is the SD card inserted?"; still `paused`. |
| Within 30 s of the card being mounted again: `resuming` | PASS | First run: mounted 09:58:03, `resuming` 09:58:14 (11 s). Second run: mounted 10:09:43, `resuming` 10:10:13 (30 s). The mounts themselves took 5 minutes: `udisksctl` waits for the stick to flush the forced unmount's writes. |
| Then `downloading` from about where it stopped, `finished`, `playable` true; the log shows `wowFolder` `resumed` | **FAIL** | First run (f2fa8eb): the fresh Agent answered `POST /update` with 200 `{"error": 2421}`; the engine handed off (`agent_unexpected`, "update operation") and removed the partial client from the stick. Second run (d6421b9, which asked again every 2 s): the Agent logged "Duplicate POST /update" and repeated 2421 for a minute, then the same handoff. Third run (d40cebc, 10:26 to 10:35): 2421 again at 10:34:19, the same handoff. |
| The Agent saw one `POST /install/wow_classic_era` in the whole run | PASS | One finalize per run, 200. |

### What 2421 and 1000 are

Two follow-ups on the stick, each a short download paused by the player past 10 %:

- **Unmounted cleanly while paused, then mounted and resumed** ([e33x](evidence/e33x-run.log)): `POST /update` was accepted (`response_uri` `/update/wow_classic_era`), but the first `GET /update` 2 s later answered **state 1000**, `installed` false, with no stage, and the engine handed off (`progress state 1000`).
- **No unmount at all, resumed after 10 s** ([e33y](evidence/e33y-run.log)): the same 1000 and the same handoff. The Agent's operation log explains it: our `POST /update` was queued behind the Agent's own self-update (`OP_UPDATE for 'agent'`, finished 09:20:12.9); the client's update started at 09:20:14.0, a second after the engine's read. State 1000 is a queued update, and the slow stick makes the race likely.

d40cebc fixes it. While the engine follows an update, state 1000 is no answer yet, like 1008. On the recheck ([e33z](evidence/e33z-run.log)), a pause and resume on the stick went from `resuming` to `downloading` at 11 %; the script then cancelled it and the folder was emptied.

2421 is something else. It came only after a forced eject while the Agent was writing (all three times), never after the clean unmount or the plain pause. Asking again doesn't help: the Agent treats an identical `POST /update` as a duplicate and repeats its answer, so the retry in d6421b9 was dropped. The Agent's logs don't say what 2421 means.

Runs and evidence: first run on f2fa8eb ([console](evidence/e33-first-console.log), [run log](evidence/e33-first-run.log), [trace](evidence/e33-first-trace.jsonl), [engine log](evidence/e33-first-engine-log.log), [the Agent's answer](evidence/e33-first-agent-logs-redacted-20261203T085820.log)); second on d6421b9 ([console](evidence/e33-second-console.log), [the duplicates](evidence/e33-second-agent-logs-redacted-20261203T091015.log)); third on d40cebc ([console](evidence/e33-console.log), [run log](evidence/e33-run.log), [engine log](evidence/e33-engine-log.log), [the Agent's answer](evidence/e33-agent-logs-redacted-20261203T093418.log)); the follow-ups [e33x](evidence/e33x.sh), [e33y](evidence/e33y.sh), [e33z](evidence/e33z.sh) with their consoles. The script for all three E-33 runs: [e33.sh](evidence/e33.sh). The `cleanup failed`, `ENOENT` at 10:20:29 in e33y's engine log is the script's own `rm` racing the engine's cleanup, not the engine. No token in any engine log of these runs.

**What to do on 2421 after the card comes back** was the owner's call. They chose a handoff that keeps the files, as for an unplayable client. 453ea70 builds it, and the recheck below passes.

## E-33 recheck on 453ea70: the handoff keeps the files, and Blizzard's Agent reuses them

DEVICE, 2026-12-03, 12:14 to 12:33 CET, kaptan, run by Claude, with the same stick and the same forced eject as above ([e33k.sh](evidence/e33k.sh)). 453ea70 hands off with `wow_folder_lost` and keeps the partial client when the folder went away while the Agent wrote and the Agent then won't carry the download on. The installed build matched the local one ([hashes](evidence/453ea70-hashes.log)). Engine calls are **RPC**.

| Step | Verdict | Evidence |
| --- | --- | --- |
| After the eject past 20 %, `paused` with `pausedBy` `wow_folder` and nothing running, and `install.resume` refused with `wow_folder_unavailable` | PASS | Ejected at 12:17:01.1 (20.04 %); engine log `wowFolder waiting`, `download paused` at 12:17:02.3; `agent stopped` 12:17:12.9; prefix processes `[]` at 12:17:17.9. |
| `resuming` within 30 s of the mount | PASS | Mounted 12:22:34.5, `resuming` 12:22:48.0 (14 s). The mount itself took 5 minutes again. |
| The Agent refuses the update, and the download ends in the handoff with `wow_folder_lost`, the files kept, nothing running | PASS | `POST /update` answered `{"error": 2421}` at 11:22:55 UTC (fourth time out of four). Engine log at 12:22:55.5: `handoff wow_folder_lost`, `lost agent_unexpected`; `cleanup kept`, `reason wow_folder_lost` and `handoff` at 12:22:58.1. Final state: `handoff`, 20.04 %, the message "…What it downloaded stays there: open Battle.net and install World of Warcraft into the same folder." The folder still held all seven entries and 1,283,128,159 bytes, as before the handoff. Prefix processes `[]`. |
| Blizzard's Agent carries on from the kept folder, as a proxy for Battle.net | PASS (proxy) | A fresh helper, form and `install.download` into the same folder (12:32:50). The Agent's first sized answer gave a total of 3,500,868,583 bytes (`download_remaining` the same), against 4,401,709,011 for the empty folder. It counts the 0.9 GB on the stick as done. The script then cancelled the download, and the cancel kept the folder (`cleanup kept`, `client_existed`). Battle.net's own window was not tried: it needs the owner's sign-in. It uses the same Agent and the same install call, so it should reuse the files the same way. |
| No token in the engine log | PASS | 0 matches, 0 of this run's token values ([check](evidence/e33k-token-check.log)). |

Evidence: [console](evidence/e33k-console.log), [run log](evidence/e33k-run.log), [engine log](evidence/e33k-engine-log.log), the Agent's answers [to the update](evidence/e33k-agent-logs-redacted-20261203T112254.log) and [to the fresh install](evidence/e33k-agent-logs-redacted-20261203T113244.log), [end state](evidence/e33k-download-end.json).

A fresh install call into the same folder carries on where the refused update doesn't. WoWDeck could try that itself before it hands off. That is a change to ADR 0022's "never retried" rule, so it is left to the owner.

## State left on kaptan (2026-12-03, 12:34)

The build of 453ea70 stays installed: engine `95e28184…` ([hashes](evidence/453ea70-hashes.log)). The E-33 recheck's folder on the stick is removed, and the stick is unmounted again. `~/Games` holds `World of Warcraft` and E-24's client `World of Warcraft Classic Era`, which is back in place, available as installation `6f06b99f5b5d`. Every test folder and its installation entry is removed, including `ac9414365d5a`, which the startup scan after E-31's reboot had picked up for `wowdeck-e31r`. Nothing runs in the Battle.net prefix; the helper is stopped. The USB stick is unmounted, its own files untouched. Steam's "Allow downloads during gameplay" is off, as before. kaptan rebooted twice (E-31 and its recheck) and suspended once (E-30). `deck down` ran, and every tunnel and control master of this session is closed.
