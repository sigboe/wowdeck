#!/usr/bin/env bash
# E-25 rerun (2026-12-03): dry run of the kill loop before it is relied on.
# The helper runs idle (no download); the loop runs for a few seconds; the
# Agent of the fixture prefix must die and the loop's log must say so.
# Then the loop is stopped and the helper with it. Every engine call is RPC.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e25-final; LOG="$EV/e25-final-killloop-dryrun.log"; FOLDER='/home/sigurdb/Games/wowdeck-e25'
: > "$LOG"
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== dry run $(date '+%F %T %Z'): the prefix idle, no helper =="
r "$FOLDER" procs mailbox agent_pids_short | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
log "== install.agentStart (idle helper, no download) =="
T0=$(date '+%F %T %S')
rpc install.agentStart '{"appId":3988958903}' 120000 | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
r "$FOLDER" agent_pids_short state | tee -a "$LOG"
log "== start the kill loop (at most 30 s), wait 8 s =="
r "$FOLDER" killloop_start e25dry 30 | tee -a "$LOG"
sleep 8
r "$FOLDER" killloop_status e25dry agent_pids_short state | tee -a "$LOG"
log "== the engine's view =="
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | tee -a "$LOG" | cut -c1-200
log "== stop the loop =="
r "$FOLDER" killloop_stop e25dry | tee -a "$LOG"
log "== stop the helper =="
rpc install.agentStop '{}' 60000 | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
r "$FOLDER" procs mailbox wow | cut -c1-200 | tee -a "$LOG"
log "== the loop's script as it ran on the device =="
"$K/ctl.sh" ssh 'cat /tmp/wowdeck-e2x/e25dry.sh' | tee -a "$LOG"
log "== engine log: install lines since $T0 =="
"$K/ctl.sh" ssh "ls -t /var/lib/decky-loader/logs/wowdeck/*.log | head -1" > "$K/.newest-engine-log"
f=$(cat "$K/.newest-engine-log")
"$K/ctl.sh" ssh "cat '$f'" > "$EV/e25-final-killloop-dryrun-engine-log.log"
grep -E 'component":"install' "$EV/e25-final-killloop-dryrun-engine-log.log" | awk -v t0="$T0" 'substr($0,2,19) >= t0' | cut -c1-260 | tee -a "$LOG"
log "== dry run end =="
