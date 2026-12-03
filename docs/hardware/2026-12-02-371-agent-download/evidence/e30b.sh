#!/usr/bin/env bash
# E-30 kill recheck and E-29 cancel recheck on f2fa8eb (2026-12-03, Claude):
# a kill past 10 %, the percent after the recovery, then a cancel past 20 %;
# the WoW folder must be empty afterwards.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e30b; LOG="$EV/e30b-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e30b'
T_START=$(date '+%F %T')
RPC_CANCEL_FULL="(async()=>{return await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.cancel',{})})()"
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-30 kill recheck $T_START =="
r "$FOLDER" mkfolder | tee -a "$LOG"
"$K/ctl.sh" ssh "mkdir -p /tmp/wowdeck-e2x; cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
printf '%s\n' '#!/usr/bin/env bash' 'echo "$(date "+%F %T.%N") agents before: $(pgrep -f "Agent.exe --internalclienttools" | tr "\n" " ")"' 'pkill -9 -f "Agent.exe --internalclienttools"; echo "$(date "+%F %T.%N") pkill exit $?"' | "$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/e30kill.sh"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 1500 2000 | tee -a "$LOG"
r "$FOLDER" watch_percent_start e30kill 10 | tee -a "$LOG"
act_arm e30bcancel 900 1000 'd.phase==="downloading"&&d.percent>20' "return await $RPC_CANCEL_FULL" 20 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e30bcancel||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e30b.js"
wait_expr "$K/.e30b.js" '"action"' 900 10 | cut -c1-300 | tee -a "$LOG"
sleep 25
r "$FOLDER" watch_status e30kill | tail -3 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e30b-trace.jsonl" | cut -c1-200 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | cut -c1-400 | tee -a "$LOG"
r "$FOLDER" procs mailbox folder bnet_folder | cut -c1-200 | tee -a "$LOG"
log "== post =="
bash "$K/post.sh" e30b "$T_START" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match|POST' | grep -v '^\[2026-12-0[23] (0[0-8]:|1|2)' | cut -c1-260 | tee -a "$LOG"
stop_helper; rm_folder "$FOLDER"
log "== end $(date '+%F %T') =="
