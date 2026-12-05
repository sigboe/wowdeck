#!/usr/bin/env bash
# E-28 (2026-12-03, Claude): pause past 20 %, a minute paused, a second pause,
# resume to the end; pause and resume before and after a download.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e28; LOG="$EV/e28-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e28'
T_START=$(date '+%F %T'); echo "$T_START" > "$K/.e28-start"
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-28 $T_START: pause and resume with no download running =="
rpc install.downloadState '{}' 30000 | cut -c1-200 | tee -a "$LOG"
rpc install.pause '{}' 30000 | tee -a "$LOG"
rpc install.resume '{}' 30000 | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
"$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
sampler_on "$FOLDER" 1200
start_download "$FOLDER" || { watch_off; stop_helper; exit 1; }
trace_start 1200 2000 | tee -a "$LOG"
act_arm e28pause 600 1000 'd.phase==="downloading"&&d.percent>20' "return await $RPC_PAUSE" 3 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e28pause||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e28-acted.js"
wait_expr "$K/.e28-acted.js" '"action"' 600 15 | tee -a "$LOG"
log "== paused: a minute of network, the prefix, the folder =="
for i in 1 2 3 4 5 6 7; do r "$FOLDER" net | grep -E 'eno1' | sed "s/^/[$(date +%T)] /" | tee -a "$LOG"; sleep 10; done
r "$FOLDER" procs mailbox era | cut -c1-200 | tee -a "$LOG"
r "$FOLDER" folder | head -3 | tee -a "$LOG"
log "== the second pause =="
rpc install.pause '{}' 30000 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | cut -c1-400 | tee -a "$LOG"
log "== resume =="
rpc install.resume '{}' 120000 | tee -a "$LOG"
wait_trace 900 | tee -a "$LOG"
trace_stop | tee -a "$LOG"
trace_read "$EV/e28-trace.jsonl" | cut -c1-200 | tee -a "$LOG"
page_out "$K/acts-page.js" "$EV/e28-acts.jsonl" e28pause | cut -c1-200 | tee -a "$LOG"
watch_off
rpc install.downloadState '{}' 30000 | tee "$EV/e28-download-end.json" | cut -c1-400 | tee -a "$LOG"
log "== pause and resume after the download =="
rpc install.pause '{}' 30000 | tee -a "$LOG"
rpc install.resume '{}' 30000 | tee -a "$LOG"
log "== post =="
bash "$K/post.sh" e28 "$T_START" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match' | cut -c1-260 | tee -a "$LOG"
log "== cleanup =="
cleanup_installations "$FOLDER"; stop_helper; rm_folder "$FOLDER"
r "$FOLDER" games procs mailbox | cut -c1-200 | tee -a "$LOG"
log "== E-28 end $(date '+%F %T') =="
