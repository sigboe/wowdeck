#!/usr/bin/env bash
# E-27 (2026-12-03, Claude): a download into an empty folder registers the
# client as an installation linked to the Battle.net shortcut, without Find WoW.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e27; LOG="$EV/e27-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e27'
T_START=$(date '+%F %T')
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-27 $T_START: before =="
r "$FOLDER" games procs mailbox wow state_json | cut -c1-200 | tee -a "$LOG"
rpc installations.list '{}' 60000 > "$EV/e27-installations-before.json"; cat "$EV/e27-installations-before.json" | cut -c1-600 | tee -a "$LOG"
rpc linkedGames.get '{}' 60000 > "$EV/e27-linked-before.json"; cut -c1-600 "$EV/e27-linked-before.json" | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
"$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 900 2000 | tee -a "$LOG"
wait_trace 840 | tee -a "$LOG"
trace_stop | tee -a "$LOG"
trace_read "$EV/e27-trace.jsonl" | cut -c1-200 | tee -a "$LOG"
timeline "$EV/e27-trace.jsonl" | tee -a "$LOG"
rpc install.downloadState '{}' 60000 | tee "$EV/e27-download-end.json" | cut -c1-600 | tee -a "$LOG"
log "== after: installations and linked games, no Find WoW =="
rpc installations.list '{}' 60000 > "$EV/e27-installations-after.json"; cut -c1-1500 "$EV/e27-installations-after.json" | tee -a "$LOG"
rpc linkedGames.get '{}' 60000 > "$EV/e27-linked-after.json"; cut -c1-1500 "$EV/e27-linked-after.json" | tee -a "$LOG"
r "$FOLDER" era folder procs reg_grep | cut -c1-240 | tee -a "$LOG"
log "== E-27 part A end $(date '+%F %T') =="
echo "$T_START" > "$K/.e27-start"
