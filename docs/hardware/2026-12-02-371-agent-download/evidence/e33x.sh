#!/usr/bin/env bash
# E-33 follow-up (2026-12-03, Claude): does a resume on the stick work when it
# was unmounted cleanly? The player pauses past 10 % (the Agent stops), the
# stick is unmounted without force and mounted again, then install.resume.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e33x; LOG="$EV/e33x-run.log"; MNT=/run/media/sigurdb/Ventoy; FOLDER="$MNT/wowdeck-e33x"
T_START=$(date '+%F %T')
UD='systemd-run --user --wait --pipe --quiet udisksctl'
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-33 follow-up $T_START =="
"$K/ctl.sh" ssh "$UD mount -b /dev/sda1; date '+%T mounted'; mkdir -- '$FOLDER'" 2>&1 | tee -a "$LOG"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 2400 2000 | tee -a "$LOG"
act_arm e33xpause 900 1000 'd.phase==="downloading"&&d.percent>10' "return await $RPC_PAUSE" 3 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e33xpause||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e33x.js"
wait_expr "$K/.e33x.js" '"action"' 900 5 | cut -c1-300 | tee -a "$LOG"
sleep 8
r "$FOLDER" procs | cut -c1-120 | tee -a "$LOG"
"$K/ctl.sh" ssh "date '+%T unmount'; $UD unmount -b /dev/sda1; echo exit \$?; date '+%T'; ls -d $MNT 2>&1" 2>&1 | tee -a "$LOG"
sleep 5
rpc install.downloadState '{}' 20000 | cut -c1-300 | tee -a "$LOG"
"$K/ctl.sh" ssh "date '+%T mount'; $UD mount -b /dev/sda1; date '+%T mounted'; ls '$FOLDER' | head" 2>&1 | tee -a "$LOG"
rpc install.resume '{}' 120000 | cut -c1-300 | tee -a "$LOG"
echo "JSON.stringify(((window.__trace||[]).at(-1)||[])[1])" > "$K/.last.js"
wait_expr "$K/.last.js" '"phase":"(downloading|handoff|stopping)"' 180 3 | cut -c1-300 | tee -a "$LOG"
sleep 6
rpc install.downloadState '{}' 20000 | cut -c1-300 | tee -a "$LOG"
rpc install.cancel '{}' 120000 | cut -c1-200 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e33x-trace.jsonl" | cut -c1-200 | tee -a "$LOG"
bash "$K/post.sh" e33x "$T_START" 2>&1 | grep -E 'update|2421|stamps|HTTP|occur|match' | cut -c1-200 | tee -a "$LOG"
stop_helper
"$K/ctl.sh" ssh "rm -rf -- '$FOLDER'; $UD unmount -b /dev/sda1; lsblk -o NAME,MOUNTPOINT /dev/sda1" 2>&1 | tee -a "$LOG"
log "== end $(date '+%F %T') =="
