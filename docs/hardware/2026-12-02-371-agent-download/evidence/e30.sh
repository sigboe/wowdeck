#!/usr/bin/env bash
# E-30 (2026-12-03, Claude): one download through an Agent kill past 10 %, a
# suspend past 30 % (woken by Wake-on-LAN a minute later) and a Steam restart
# past 50 %. The kill is a device watcher on the Agent's own progress; the
# suspend and the restart are in-page actions on install.downloadState.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e30; LOG="$EV/e30-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e30'
HOSTN=kaptan.local
T_START=$(date '+%F %T'); echo "$T_START" > "$K/.e30-start"
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-30 $T_START =="
r "$FOLDER" games procs mailbox | cut -c1-200 | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
"$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
printf '%s\n' '#!/usr/bin/env bash' 'echo "$(date "+%F %T.%N") agents before: $(pgrep -f "Agent.exe --internalclienttools" | tr "\n" " ")"' 'pkill -9 -f "Agent.exe --internalclienttools"; echo "$(date "+%F %T.%N") pkill exit $?"' | "$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/e30kill.sh"
start_download "$FOLDER" || { stop_helper; exit 1; }
sampler_on "$FOLDER" 2400
trace_start 2400 2000 | tee -a "$LOG"
r "$FOLDER" watch_percent_start e30kill 10 | tee -a "$LOG"
act_arm e30suspend 1200 1000 'd.phase==="downloading"&&d.percent>30' "SteamClient.System.SuspendPC(); return 'suspend asked'" 0 | tee -a "$LOG"
log "== waiting for the suspend (kaptan stops answering ping) =="
for i in $(seq 900); do ping -c1 -W1 "$HOSTN" >/dev/null 2>&1 || break; sleep 1; done
T_SUSP=$(date '+%T'); log "kaptan stopped answering ping at $T_SUSP"
sleep 3; ping -c1 -W2 "$HOSTN" >/dev/null 2>&1 && log "WARNING: it answers again" 
sleep 60
log "== Wake-on-LAN =="
(cd /home/sigurdb/project/wowdeck-370 && nix develop -c wakeonlan -i 10.10.1.255 e4:e7:49:4f:e9:09) 2>&1 | tail -1 | tee -a "$LOG"
for i in $(seq 120); do ping -c1 -W1 "$HOSTN" >/dev/null 2>&1 && break; sleep 1; done
log "kaptan answers ping again"
"$K/ctl.sh" down >/dev/null 2>&1; sleep 5
for i in $(seq 20); do ctl_up >/dev/null 2>&1 && break; sleep 5; done
ctl_up | stamp | tee -a "$LOG"
tunnel | stamp | tee -a "$LOG"
r "$FOLDER" watch_status e30kill | tail -5 | tee -a "$LOG"
page_out "$K/acts-page.js" "$EV/e30-acts-suspend.jsonl" e30suspend | cut -c1-200 | tee -a "$LOG"
trace_read "$EV/e30-trace-1.jsonl" | cut -c1-200 | tee -a "$LOG"
log "== the Steam restart past 50 % =="
act_arm e30restart 1200 1000 'd.phase==="downloading"&&d.percent>50' "SteamClient.User.StartRestart(false); return 'restart asked'" 0 | tee -a "$LOG"
echo "JSON.stringify({armed:!!(window.__acts&&window.__acts.e30restart),decky:typeof DeckyBackend!=='undefined'})" > "$K/.e30-gone.js"
wait_expr "$K/.e30-gone.js" '"armed":false,"decky":true' 1200 10 | tee -a "$LOG"
log "Steam is back with Decky"
sleep 10
trace_start 1500 2000 | tee -a "$LOG"
wait_trace 1200 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e30-trace-2.jsonl" | cut -c1-200 | tee -a "$LOG"
watch_off
rpc install.downloadState '{}' 30000 | tee "$EV/e30-download-end.json" | cut -c1-500 | tee -a "$LOG"
log "== post =="
bash "$K/post.sh" e30 "$T_START" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match|POST' | cut -c1-260 | tee -a "$LOG"
log "== cleanup =="
cleanup_installations "$FOLDER"; stop_helper; rm_folder "$FOLDER"
r "$FOLDER" games procs mailbox | cut -c1-200 | tee -a "$LOG"
log "== E-30 end $(date '+%F %T') =="
