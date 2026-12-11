#!/usr/bin/env bash
# E-32 (2026-12-03, Claude): "Allow downloads during gameplay" off, a Steam
# game (Vampire Survivors, 1794680) started and quit past 10 %; a player pause
# during a second game; the setting on with the game running to the end.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e32; LOG="$EV/e32-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e32'
GAME=1794680
T_START=$(date '+%F %T'); echo "$T_START" > "$K/.e32-start"
js() { printf '%s\n' "$1" > "$K/.js"; cef 60000 "$K/.js"; }
SETTING="JSON.stringify({allowed:settingsStore.clientSettings.download_while_app_running,running:SteamUIStore.RunningApps.map(a=>a.appid)})"
# Steam's setter takes a serialized CMsgClientSettings: the class is found in Steam's webpack modules (2026-12-03).
setdl() {  # setdl true|false; prints the setting after
  sed "s/__V__/$1/" "$K/.set.js" > "$K/.set-now.js"; cef 60000 "$K/.set-now.js" >/dev/null; js "$SETTING"
}
RUN="SteamClient.Apps.RunGame('$GAME','',-1,100); return 'game started'"
QUIT="SteamClient.Apps.TerminateApp('$GAME',false); return 'game quit'"
waitphase() {  # waitphase <regex on the last trace row> <max s>
  printf '%s\n' "JSON.stringify(((window.__trace||[]).at(-1)||[])[1])" > "$K/.last.js"; wait_expr "$K/.last.js" "$1" "$2" 3; }
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-32 $T_START =="
js "$SETTING" | tee -a "$LOG"
ORIG=$(js "String(settingsStore.clientSettings.download_while_app_running)"); log "original setting: $ORIG"
setdl false | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
start_download "$FOLDER" || { stop_helper; setdl "$ORIG"; exit 1; }
sampler_on "$FOLDER" 2400
trace_start 2400 2000 | tee -a "$LOG"
log "== 1. the game past 10 % =="
act_arm e32run1 900 1000 'd.phase==="downloading"&&d.percent>10' "$RUN" 0 | tee -a "$LOG"
waitphase '"pausedBy":"gameplay"' 900 | tee -a "$LOG"
sleep 15
js "$SETTING" | tee -a "$LOG"
r "$FOLDER" procs state_json net | cut -c1-200 | tee -a "$LOG"
sleep 30
r "$FOLDER" net | cut -c1-200 | tee -a "$LOG"
log "== quit the game =="
js "(()=>{$QUIT})()" | tee -a "$LOG"
waitphase '"phase":"downloading"' 120 | tee -a "$LOG"
log "== 2. the game again; the player's pause while it runs; quit =="
sleep 20
js "(()=>{$RUN})()" | tee -a "$LOG"
waitphase '"pausedBy":"gameplay"' 120 | tee -a "$LOG"
rpc install.pause '{}' 30000 | cut -c1-300 | tee -a "$LOG"
sleep 3
rpc install.downloadState '{}' 30000 | cut -c1-300 | tee -a "$LOG"
js "(()=>{$QUIT})()" | tee -a "$LOG"
sleep 45
js "$SETTING" | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | cut -c1-300 | tee -a "$LOG"
r "$FOLDER" procs state_json | cut -c1-200 | tee -a "$LOG"
rpc install.resume '{}' 120000 | cut -c1-300 | tee -a "$LOG"
waitphase '"phase":"downloading"' 120 | tee -a "$LOG"
log "== 3. the setting on, the game again, to the end =="
setdl true | tee -a "$LOG"
js "(()=>{$RUN})()" | tee -a "$LOG"
sleep 20
js "$SETTING" | tee -a "$LOG"
wait_trace 1500 | tee -a "$LOG"
js "(()=>{$QUIT})()" | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e32-trace.jsonl" | cut -c1-200 | tee -a "$LOG"
watch_off
rpc install.downloadState '{}' 30000 | tee "$EV/e32-download-end.json" | cut -c1-500 | tee -a "$LOG"
setdl "$ORIG" | tee -a "$LOG"
r "$FOLDER" procs state_json | cut -c1-200 | tee -a "$LOG"
log "== post =="
bash "$K/post.sh" e32 "$T_START" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match|POST' | cut -c1-260 | tee -a "$LOG"
cleanup_installations "$FOLDER"; stop_helper; rm_folder "$FOLDER"
r "$FOLDER" games procs mailbox | cut -c1-200 | tee -a "$LOG"
log "== E-32 end $(date '+%F %T') =="
