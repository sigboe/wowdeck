#!/usr/bin/env bash
# E-26 part 2, try 3 (2026-12-03): a fresh helper, the form, install.download
# into the empty folder B. The deletion of _classic_era_/WoWClassic.exe is a
# detached watcher on the device (at the Agent's own 90 %), since SSH and CEF
# stall for minutes while the line is saturated; the in-page trace reads
# install.downloadState every 2 s from the start. Then post reads and cleanup.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e26; LOG="$EV/e26-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e26b'
T_START='2026-12-03 06:09:52'
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-26 part 2, try 3 $(date '+%F %T'): the prefix idle, then the empty folder B =="
r "$FOLDER" games procs mailbox wow state_json | cut -c1-200 | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
"$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"; "$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/e26del.sh" < "$K/e26del.sh"
ev_start | tee -a "$LOG"
start_download "$FOLDER" || { r "$FOLDER" procs mailbox folder | cut -c1-200 | tee -a "$LOG"; rpc install.downloadState '{}' 60000 | tee -a "$LOG"; ev_read "$EV/e26-events.jsonl" | cut -c1-200 | tee -a "$LOG"; ev_stop | tee -a "$LOG"; stop_helper; exit 1; }
log "== in-page trace every 2 s; the device watcher deletes WowClassic.exe at the Agent's 90 % =="
trace_start 900 2000 | tee -a "$LOG"
r "$FOLDER" watch_percent_start e26del 90 | tee -a "$LOG"
wait_trace 780 | tee -a "$LOG"
log "== the end $(date '+%T'): the watcher's log =="
r "$FOLDER" watch_status e26del agent_progress | tee -a "$LOG"
trace_stop | tee -a "$LOG"
trace_read "$EV/e26-trace-b.jsonl" | cut -c1-200 | tee -a "$LOG"
timeline "$EV/e26-trace-b.jsonl" | cut -c1-200 | tee -a "$LOG"
rpc install.downloadState '{}' 60000 | tee -a "$LOG"
r "$FOLDER" era folder procs mailbox state_json | cut -c1-200 | tee -a "$LOG"
ev_read "$EV/e26-events.jsonl" | cut -c1-300 | tee -a "$LOG"
ev_stop | tee -a "$LOG"
log "== installations =="
rpc installations.list '{}' 60000 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);const l=o.r&&o.r.installations||[];for(const i of l)console.log(" ",i.id,i.path,i.availability,i.source,JSON.stringify(i.steamGames));})' | tee -a "$LOG"
log "== post: Agent logs, token check, engine log =="
bash "$K/post.sh" e26 "$T_START" 2>&1 | grep -v -E '^\[2026-12-0[23] (0[0-5]|17|1[6-9]|2[0-3]):' | tee -a "$LOG" | cut -c1-300
log "== cleanup: the installations of the folder, the helper, the folder =="
cleanup_installations "$FOLDER"
stop_helper
rm_folder "$FOLDER"
r "$FOLDER" games procs mailbox wow | cut -c1-200 | tee -a "$LOG"
log "== E-26 end $(date '+%F %T') =="
