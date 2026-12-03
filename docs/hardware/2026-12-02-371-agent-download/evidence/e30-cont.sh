#!/usr/bin/env bash
# E-30, continued after the first script stopped on a dropped ping (08:31:35):
# the suspend armed in the page fires past 30 %; then as e30.sh.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e30; LOG="$EV/e30-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e30'
HOSTN=kaptan.local
T_START=$(cat "$K/.e30-start")
log "== waiting for the suspend (kaptan stops answering ping) =="
# A saturated line drops single pings (08:31:35): a suspend is 20 s without one answer.
miss=0; for i in $(seq 1800); do if ping -c1 -W1 "$HOSTN" >/dev/null 2>&1; then miss=0; else miss=$((miss+1)); [ $miss = 1 ] && T_SUSP=$(date '+%T'); [ $miss -ge 20 ] && break; fi; sleep 1; done
log "kaptan stopped answering ping at $T_SUSP (20 s without an answer)"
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
