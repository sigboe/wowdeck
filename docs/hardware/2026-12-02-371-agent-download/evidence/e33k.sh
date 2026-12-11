#!/usr/bin/env bash
# E-33 recheck on 453ea70 (2026-12-03, Claude): the forced eject of e33.sh, then
# the handoff must keep the partial client (wow_folder_lost). Then a proxy for
# "can Battle.net carry on": a fresh Agent download into the same folder, whose
# first sized answers show whether Blizzard's Agent reuses the files there.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e33k; LOG="$EV/e33k-run.log"; MNT=/run/media/sigurdb/Ventoy; FOLDER="$MNT/wowdeck-e33k"
T_START=$(date '+%F %T'); echo "$T_START" > "$K/.e33k-start"
waitphase() { printf '%s\n' "JSON.stringify(((window.__trace||[]).at(-1)||[])[1])" > "$K/.last.js"; wait_expr "$K/.last.js" "$1" "$2" 3; }
UD='systemd-run --user --wait --pipe --quiet udisksctl'
sizes() { "$K/ctl.sh" ssh "cd '$FOLDER' 2>/dev/null && { ls -A; du -sb . _classic_era_ Data 2>/dev/null; } || echo 'no folder'" 2>&1 | tee -a "$LOG"; }
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-33k $T_START: mount the stick =="
"$K/ctl.sh" ssh "$UD mount -b /dev/sda1; df -h $MNT; ls -la $MNT | head" 2>&1 | tee -a "$LOG"
"$K/ctl.sh" ssh "mkdir -- '$FOLDER' && echo created $FOLDER" | tee -a "$LOG"
"$K/ctl.sh" ssh "mkdir -p /tmp/wowdeck-e2x; cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
printf '%s\n' '#!/usr/bin/env bash' "echo \"\$(date '+%F %T.%N') unmount\"; $UD unmount -f -b /dev/sda1; echo \"\$(date '+%F %T.%N') unmount exit \$?\"; ls -d $MNT 2>&1" | "$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/e33eject.sh"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 3600 2000 | tee -a "$LOG"
r "$FOLDER" watch_percent_start e33eject 20 | tee -a "$LOG"
log "== waiting for the eject past 20 % and the pause =="
waitphase '"phase":"(paused|stopping|handoff)"' 900 | tee -a "$LOG"
r "$FOLDER" watch_status e33eject | tail -4 | tee -a "$LOG"
for i in 1 2 3; do rpc install.downloadState '{}' 20000 | cut -c1-420 | tee -a "$LOG"; sleep 4; done
r "$FOLDER" procs mailbox state_json | cut -c1-200 | tee -a "$LOG"
rpc install.resume '{}' 60000 | cut -c1-400 | tee -a "$LOG"
log "== insert again: mount the stick =="
"$K/ctl.sh" ssh "$UD mount -b /dev/sda1; date '+%F %T.%N mounted'" 2>&1 | tee -a "$LOG"
sizes
waitphase '"phase":"(finished|handoff|cancelled)"' 600 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e33k-trace.jsonl" | cut -c1-200 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | tee "$EV/e33k-download-end.json" | cut -c1-600 | tee -a "$LOG"
r "$FOLDER" procs | cut -c1-200 | tee -a "$LOG"
log "== the WoW folder after the handoff =="
sizes
log "== proxy: a fresh Agent download into the same folder =="
PFX=e33k-again
if start_download "$FOLDER"; then
  for i in $(seq 1 60); do
    s=$(rpc install.downloadState '{}' 20000 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s).r.download;console.log(JSON.stringify({phase:d.phase,percent:d.percent,bytes:d.bytes,code:d.error&&d.error.code}))})')
    log "again $i: $s"
    grep -q '"bytes":{' <<<"$s" && [ "$i" -ge 4 ] && break
    grep -q -E '"phase":"(finished|handoff|cancelled)"' <<<"$s" && break
    sleep 5
  done
  rpc install.cancel '{}' 120000 | cut -c1-400 | tee -a "$LOG"
fi
sizes
log "== post =="
bash "$K/post.sh" e33k "$T_START" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match|POST' | cut -c1-260 | tee -a "$LOG"
cleanup_installations "$FOLDER"; stop_helper
"$K/ctl.sh" ssh "rm -rf -- '$FOLDER'; ls -la $MNT | head; $UD unmount -b /dev/sda1; lsblk -o NAME,MOUNTPOINT /dev/sda1" 2>&1 | tee -a "$LOG"
r "$FOLDER" procs mailbox | cut -c1-200 | tee -a "$LOG"
log "== E-33k end $(date '+%F %T') =="
