#!/usr/bin/env bash
# E-29 (2026-12-03, Claude): cancel past 10 %, a second cancel, a new download
# to the end; then a pause and a cancel from paused in a second folder.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e29; LOG="$EV/e29-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e29'
T_START=$(date '+%F %T'); echo "$T_START" > "$K/.e29-start"
echo "JSON.stringify({shortcut:(appStore.GetAppOverviewByAppID(3988958903)||{}).display_name||null})" > "$K/.shortcut.js"
RPC_CANCEL_FULL="(async()=>{return await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.cancel',{})})()"
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-29 $T_START: before =="
cef 30000 "$K/.shortcut.js" | tee -a "$LOG"
r "$FOLDER" bnet_folder | cut -c1-200 | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
"$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 1500 2000 | tee -a "$LOG"
act_arm e29cancel 600 1000 'd.phase==="downloading"&&d.percent>10' "return await $RPC_CANCEL_FULL" 20 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e29cancel||[]).filter(x=>x[1]&&(x[1].action||x[1]._broke)))" > "$K/.e29-acted.js"
wait_expr "$K/.e29-acted.js" '"action"' 600 15 | tee -a "$LOG"
sleep 20
log "== after the cancel =="
rpc install.downloadState '{}' 30000 | tee "$EV/e29-after-cancel.json" | cut -c1-400 | tee -a "$LOG"
r "$FOLDER" procs mailbox folder bnet_folder | cut -c1-220 | tee -a "$LOG"
cef 30000 "$K/.shortcut.js" | tee -a "$LOG"
log "== the second cancel =="
rpc install.cancel '{}' 30000 | tee -a "$LOG"
log "== a new download into the same folder =="
trace_stop | tee -a "$LOG"; trace_read "$EV/e29-trace-1.jsonl" | cut -c1-200 | tee -a "$LOG"
page_out "$K/acts-page.js" "$EV/e29-acts-cancel.jsonl" e29cancel | cut -c1-200 | tee -a "$LOG"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 1200 2000 | tee -a "$LOG"
wait_trace 900 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e29-trace-2.jsonl" | cut -c1-200 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | tee "$EV/e29-download-2-end.json" | cut -c1-400 | tee -a "$LOG"
cleanup_installations "$FOLDER"; stop_helper; rm_folder "$FOLDER"
log "== from paused: a second folder =="
FOLDER='/home/sigurdb/Games/wowdeck-e29b'
r "$FOLDER" mkfolder | tee -a "$LOG"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 1200 2000 | tee -a "$LOG"
act_arm e29pause 600 1000 'd.phase==="downloading"&&d.percent>10' "return await $RPC_PAUSE" 3 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e29pause||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e29p-acted.js"
wait_expr "$K/.e29p-acted.js" '"action"' 600 15 | tee -a "$LOG"
sleep 8
r "$FOLDER" procs folder | cut -c1-220 | tee -a "$LOG"
rpc install.cancel '{}' 120000 | tee "$EV/e29-cancel-from-paused.json" | cut -c1-400 | tee -a "$LOG"
sleep 3
rpc install.downloadState '{}' 30000 | cut -c1-400 | tee -a "$LOG"
r "$FOLDER" procs mailbox folder bnet_folder | cut -c1-220 | tee -a "$LOG"
cef 30000 "$K/.shortcut.js" | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e29-trace-3.jsonl" | cut -c1-200 | tee -a "$LOG"
page_out "$K/acts-page.js" "$EV/e29-acts-pause.jsonl" e29pause | cut -c1-200 | tee -a "$LOG"
log "== post =="
bash "$K/post.sh" e29 "$T_START" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match|uninstall' | cut -c1-260 | tee -a "$LOG"
log "== cleanup =="
stop_helper; "$K/ctl.sh" ssh "rm -rf -- /home/sigurdb/Games/wowdeck-e29b"
r "$FOLDER" games procs mailbox | cut -c1-200 | tee -a "$LOG"
log "== E-29 end $(date '+%F %T') =="
