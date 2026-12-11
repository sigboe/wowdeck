#!/usr/bin/env bash
# Pre-flight for the E-25..E-33 run on kaptan (2026-12-03, after the usage
# limit cut the earlier run in E-25's fourth attempt). Read-only.
# usage: e25-final-preflight.sh <phase>   phase: before | after
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PHASE="${1:?before|after}"
PFX=e25-final; LOG="$EV/e25-preflight.log"
[ "$PHASE" = before ] && : > "$LOG"
log "== pre-flight ($PHASE): local $(date '+%F %T %Z') =="
log "checkout: $(git -C /home/sigurdb/project/wowdeck-370 rev-parse --abbrev-ref HEAD) at $(git -C /home/sigurdb/project/wowdeck-370 rev-parse HEAD); tracked changes: $(git -C /home/sigurdb/project/wowdeck-370 status --short | grep -v '^??' | wc -l)"
( cd /home/sigurdb/project/wowdeck-370 && sha256sum backend/out/wowdeck-x86_64 dist/index.js main.py ) | tee -a "$LOG"
log "== local tunnels and masters =="
ps -eo pid,lstart,args | grep -E '[s]sh .*(kaptan|18081|ctl.sock)' | cut -c1-200 | tee -a "$LOG"
tunnel | stamp | tee -a "$LOG"
ctl_up | stamp | tee -a "$LOG"
log "== device: installed build, engine process =="
"$K/ctl.sh" ssh 'sha256sum /var/lib/decky-loader/plugins/wowdeck/bin/wowdeck-x86_64 /var/lib/decky-loader/plugins/wowdeck/dist/index.js /var/lib/decky-loader/plugins/wowdeck/main.py; echo "engine pid:   $(pgrep -f "/var/lib/decky-loader/plugins/wowdeck/bin/wowdeck-x86_64" | tr "\n" " ")"; date "+device time %F %T %Z"; uptime' | tee -a "$LOG"
log "== device: ~/Games, the held E-24 client, free space =="
r '/home/sigurdb/Games/wowdeck-e25' free games | tee -a "$LOG"
"$K/ctl.sh" ssh 'ls -la --time-style=long-iso /home/sigurdb/wowdeck-held/ 2>&1 | tail -n +2; ls /home/sigurdb/wowdeck-held/*/ 2>/dev/null | head -20; df -h /run/media 2>/dev/null | tail -n +2; ls -la /run/media/sigurdb/ 2>&1 | tail -n +2; lsblk -o NAME,SIZE,FSTYPE,MOUNTPOINTS,TRAN 2>/dev/null' | tee -a "$LOG"
log "== device: the prefix's processes, the helper, the saved state =="
r '/home/sigurdb/Games/wowdeck-e25' procs mailbox wow state_json state | tee -a "$LOG"
log "== device: the earlier run's work folder (why the kill loop ended) =="
"$K/ctl.sh" ssh 'ls -la --time-style=full-iso /tmp/wowdeck-e2x/ 2>&1 | tail -n +2; for f in /tmp/wowdeck-e2x/e25kill.sh /tmp/wowdeck-e2x/killloop.sh /tmp/wowdeck-e2x/killloop.out /tmp/wowdeck-e2x/killloop.pid; do [ -f "$f" ] && { echo "--- $f"; cat "$f"; }; done; pgrep -af "wowdeck-e2x|killloop" | grep -v pgrep || echo "no kill loop or watcher process"' | tee -a "$LOG"
log "== RPC: install.agentStatus, install.downloadState =="
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | tee -a "$LOG"
rpc install.agentStop '{}' 60000 | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | tee -a "$LOG"
log "== device after the stop call =="
r '/home/sigurdb/Games/wowdeck-e25' procs mailbox wow state_json | tee -a "$LOG"
log "== pre-flight ($PHASE) end =="
