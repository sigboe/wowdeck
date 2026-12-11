#!/usr/bin/env bash
# E-31 part A (2026-12-03, Claude): one download through an engine restart past
# 10 %, a reboot past 40 %, and a pause, an engine restart and a resume past 60 %.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e31; LOG="$EV/e31-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e31'
HOSTN=kaptan.local
RELOAD="await DeckyBackend.call('loader/reload_plugin','WoWDeck'); return 'reloaded'"
T_START=$(date '+%F %T'); echo "$T_START" > "$K/.e31-start"
echo "JSON.stringify({decky:typeof DeckyBackend!=='undefined'})" > "$K/.decky.js"
engine_back() {  # wait until install.downloadState answers with a download
  local i out; for i in $(seq 60); do out=$(rpc install.downloadState '{}' 20000 2>/dev/null) && grep -q '"download":{' <<<"$out" && { echo "$out" | cut -c1-400; return 0; }; sleep 3; done; return 1; }
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-31 A $T_START =="
r "$FOLDER" games procs mailbox state_json | cut -c1-200 | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
start_download "$FOLDER" || { stop_helper; exit 1; }
sampler_on "$FOLDER" 2400
trace_start 2400 2000 | tee -a "$LOG"
log "== 1. engine restart past 10 % =="
act_arm e31reload1 900 1000 'd.phase==="downloading"&&d.percent>10' "$RELOAD" 0 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e31reload1||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e31-a1.js"
wait_expr "$K/.e31-a1.js" '"action"' 900 10 | tee -a "$LOG"
engine_back | tee -a "$LOG"
r "$FOLDER" state_json | tee -a "$LOG"
sleep 45
trace_read "$EV/e31-trace-1.jsonl" | cut -c1-200 | tee -a "$LOG"
page_out "$K/acts-page.js" "$EV/e31-acts-reload1.jsonl" e31reload1 | cut -c1-200 | tee -a "$LOG"
log "== 2. reboot past 40 % =="
act_arm e31reboot 1500 1000 'd.phase==="downloading"&&d.percent>40' "SteamClient.System.RestartPC(); return 'reboot asked'" 0 | tee -a "$LOG"
for i in $(seq 1500); do ping -c1 -W1 "$HOSTN" >/dev/null 2>&1 || break; sleep 1; done
log "kaptan stopped answering ping"
sleep 20
for i in $(seq 300); do ping -c1 -W1 "$HOSTN" >/dev/null 2>&1 && break; sleep 2; done
log "kaptan answers ping again"
"$K/ctl.sh" down >/dev/null 2>&1
for i in $(seq 60); do ctl_up >/dev/null 2>&1 && break; sleep 5; done
ctl_up | stamp | tee -a "$LOG"
for i in $(seq 60); do tunnel >/dev/null 2>&1 && break; sleep 5; done
wait_expr "$K/.decky.js" '"decky":true' 600 5 | tee -a "$LOG"
engine_back | tee -a "$LOG"
r "$FOLDER" procs mailbox state_json | cut -c1-200 | tee -a "$LOG"
trace_start 2400 2000 | tee -a "$LOG"
sampler_on "$FOLDER" 2400
log "== 3. pause past 60 %, engine restart, resume =="
act_arm e31pause 1500 1000 'd.phase==="downloading"&&d.percent>60' "return await $RPC_PAUSE" 3 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e31pause||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e31-a3.js"
wait_expr "$K/.e31-a3.js" '"action"' 1500 10 | tee -a "$LOG"
sleep 5
r "$FOLDER" procs state_json | cut -c1-200 | tee -a "$LOG"
printf '%s\n' "DeckyBackend.call('loader/reload_plugin','WoWDeck').then(()=>'reloaded')" > "$K/.reload.js"
cef 60000 "$K/.reload.js" | tee -a "$LOG"
engine_back | tee -a "$LOG"
sleep 5
rpc install.downloadState '{}' 20000 | cut -c1-400 | tee -a "$LOG"
r "$FOLDER" procs state_json | cut -c1-200 | tee -a "$LOG"
rpc install.resume '{}' 120000 | cut -c1-400 | tee -a "$LOG"
wait_trace 1500 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e31-trace-2.jsonl" | cut -c1-200 | tee -a "$LOG"
watch_off
rpc install.downloadState '{}' 30000 | tee "$EV/e31-download-end.json" | cut -c1-500 | tee -a "$LOG"
r "$FOLDER" procs state_json | cut -c1-200 | tee -a "$LOG"
cleanup_installations "$FOLDER"; stop_helper; rm_folder "$FOLDER"
log "== E-31 A end $(date '+%F %T') =="
