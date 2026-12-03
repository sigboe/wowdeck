#!/usr/bin/env bash
# E-33 (2026-12-03, Claude): a download onto the USB stick that stands in for
# an SD card (local-kaptan.md); past 20 % the stick is unmounted (forced, as
# udisks lets the session user), then mounted again.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e33; LOG="$EV/e33-run.log"; MNT=/run/media/sigurdb/Ventoy; FOLDER="$MNT/wowdeck-e33"
T_START=$(date '+%F %T'); echo "$T_START" > "$K/.e33-start"
waitphase() { printf '%s\n' "JSON.stringify(((window.__trace||[]).at(-1)||[])[1])" > "$K/.last.js"; wait_expr "$K/.last.js" "$1" "$2" 3; }
UD='systemd-run --user --wait --pipe --quiet udisksctl'
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-33 $T_START: mount the stick =="
"$K/ctl.sh" ssh "$UD mount -b /dev/sda1; df -h $MNT; ls -la $MNT | head" 2>&1 | tee -a "$LOG"
"$K/ctl.sh" ssh "mkdir -- '$FOLDER' && echo created $FOLDER" | tee -a "$LOG"
"$K/ctl.sh" ssh "mkdir -p /tmp/wowdeck-e2x; cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
printf '%s\n' '#!/usr/bin/env bash' "echo \"\$(date '+%F %T.%N') unmount\"; $UD unmount -f -b /dev/sda1; echo \"\$(date '+%F %T.%N') unmount exit \$?\"; ls -d $MNT 2>&1" | "$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/e33eject.sh"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 2400 2000 | tee -a "$LOG"
r "$FOLDER" watch_percent_start e33eject 20 | tee -a "$LOG"
log "== waiting for the eject past 20 % and the pause =="
waitphase '"phase":"(paused|stopping|handoff)"' 900 | tee -a "$LOG"
T_PAUSE=$(date '+%T')
r "$FOLDER" watch_status e33eject | tail -4 | tee -a "$LOG"
for i in 1 2 3 4 5; do rpc install.downloadState '{}' 20000 | cut -c1-420 | tee -a "$LOG"; sleep 4; done
r "$FOLDER" procs mailbox state_json | cut -c1-200 | tee -a "$LOG"
"$K/ctl.sh" ssh "ls -d $MNT 2>&1; lsblk -o NAME,MOUNTPOINT /dev/sda1" | tee -a "$LOG"
rpc install.resume '{}' 60000 | cut -c1-400 | tee -a "$LOG"
sleep 3; rpc install.downloadState '{}' 20000 | cut -c1-300 | tee -a "$LOG"
log "== insert again: mount the stick =="
"$K/ctl.sh" ssh "$UD mount -b /dev/sda1; date '+%F %T.%N mounted'; ls -la '$FOLDER' | head -5" 2>&1 | tee -a "$LOG"
waitphase '"phase":"(resuming|downloading)"' 90 | tee -a "$LOG"
wait_trace 1500 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e33-trace.jsonl" | cut -c1-200 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | tee "$EV/e33-download-end.json" | cut -c1-500 | tee -a "$LOG"
r "$FOLDER" procs state_json | cut -c1-200 | tee -a "$LOG"
log "== post =="
bash "$K/post.sh" e33 "$T_START" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match|POST' | cut -c1-260 | tee -a "$LOG"
cleanup_installations "$FOLDER"; stop_helper
"$K/ctl.sh" ssh "rm -rf -- '$FOLDER'; ls -la $MNT | head; $UD unmount -b /dev/sda1; lsblk -o NAME,MOUNTPOINT /dev/sda1" 2>&1 | tee -a "$LOG"
r "$FOLDER" procs mailbox | cut -c1-200 | tee -a "$LOG"
log "== E-33 end $(date '+%F %T') =="
