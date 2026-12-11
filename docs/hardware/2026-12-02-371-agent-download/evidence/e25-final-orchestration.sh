#!/usr/bin/env bash
# E-25 on b94b33d, the valid run (2026-12-03): the Agent killed every second
# under a Classic Era download, so every recovery (#392) loses its Agent
# again, until the handoff with agent_lost.
# Every engine call is RPC through the plugin's rpc over tunnel2; SSH probes
# and the kill loop go through the control master, opened before the download.
# The kill loop starts from this script once install.downloadState read
# `downloading` past 5 % (the dry run e25-final-killloop-dryrun.log proved it).
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e25-final; LOG="$EV/e25-final-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e25'
: > "$LOG"
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
T_START=$(date '+%F %T')
log "== E-25 start $T_START: space, ~/Games, the prefix idle, no saved download; then the empty folder =="
r "$FOLDER" free games procs mailbox wow state_json | tee -a "$LOG"
r "$FOLDER" mkfolder | tee -a "$LOG"
ev_start | tee -a "$LOG"
log "== the helper, the form until its estimate, install.download =="
start_download "$FOLDER" || { r "$FOLDER" procs mailbox folder state_json | tee -a "$LOG"; rpc install.downloadState '{}' 60000 | tee -a "$LOG"; ev_stop | tee -a "$LOG"; exit 1; }
sampler_on "$FOLDER" 600
rpc install.downloadState '{}' 60000 | tee -a "$LOG"
log "== wait for downloading past 5 % =="
T1=$(ms)
wait_until "$EV/e25-final-poll-5pct.jsonl" 240 2000 "d.phase==='downloading'&&d.percent>5" | tee -a "$LOG"
T2=$(ms)
log "== the wait took $(( (T2 - T1) / 1000 )) s: start the kill loop (kills the fixture prefix's Agent every second) =="
r "$FOLDER" killloop_start e25kill 480 | tee -a "$LOG"
sleep 5
r "$FOLDER" killloop_status e25kill | tee -a "$LOG"
T3=$(ms)
log "== poll until the end (at most 9 min) =="
wait_until "$EV/e25-final-poll.jsonl" 540 2000 "$TERMINAL" | tee -a "$LOG"
T4=$(ms)
log "the poll saw the end $(( (T4 - T3) / 1000 )) s after the kill loop was started"
r "$FOLDER" killloop_stop e25kill | tee -a "$LOG"
watch_off
rpc install.downloadState '{}' 60000 | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
log "== the WoW folder, the prefix, Battle.net's folder, the saved state =="
r "$FOLDER" folder era procs mailbox wow bnet_folder state_json | cut -c1-220 | tee -a "$LOG"
log "== installations.list: entries for the test folder =="
rpc installations.list '{}' 60000 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);const l=o.r&&o.r.installations||[];console.log(o.at,"installations:",l.length);for(const i of l)console.log(" ",i.id,i.path,i.availability,i.source,JSON.stringify(i.steamGames));})' | tee -a "$LOG"
ev_read "$EV/e25-final-events.jsonl" | tee -a "$LOG"
ev_stop | tee -a "$LOG"
log "== start the Battle.net shortcut from the library =="
cef1 30000 "$K/e25-launch.js" | tee -a "$LOG"
sleep 25
r "$FOLDER" procs | cut -c1-200 | tee -a "$LOG"
SHOTOUT=$(r "$FOLDER" shot); echo "$SHOTOUT" | tee -a "$LOG"; SHOT=$(echo "$SHOTOUT" | sed -n 's/.*screenshot: //p')
if [ -n "$SHOT" ]; then scp -q -o ControlPath="$K/ctl.sock" -o ControlMaster=no "sigurdb@kaptan.local:$SHOT" "$EV/e25-final-battle-net-signin.avif" && ffmpeg -loglevel error -y -i "$EV/e25-final-battle-net-signin.avif" -frames:v 1 "$EV/e25-final-battle-net-signin.png" && log "saved $EV/e25-final-battle-net-signin.png"; r "$FOLDER" rm_shot "$SHOT" | tee -a "$LOG"; fi
cef1 30000 "$K/e25-stop.js" | tee -a "$LOG"
sleep 12
r "$FOLDER" procs mailbox wow | cut -c1-200 | tee -a "$LOG"
r "$FOLDER" rmdir_empty | tee -a "$LOG"
log "== post: Agent logs, token check, engine log =="
"$K/post.sh" e25-final "$T_START" 2>&1 | tee -a "$LOG" | cut -c1-300
log "== E-25 end $(date '+%F %T') =="
