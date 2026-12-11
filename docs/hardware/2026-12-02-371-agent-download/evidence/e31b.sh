#!/usr/bin/env bash
# E-31 part B (2026-12-03, Claude): an engine restart while the WoW folder is
# renamed away: paused for the WoW folder, resume refused, back within 30 s
# of the rename back, then on to the end.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e31; LOG="$EV/e31-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e31b'; AWAY='/home/sigurdb/Games/wowdeck-e31b-away'
RELOAD="await DeckyBackend.call('loader/reload_plugin','WoWDeck'); return 'reloaded'"
engine_back() { local i out; for i in $(seq 60); do out=$(rpc install.downloadState '{}' 20000 2>/dev/null) && grep -q '"download":{' <<<"$out" && { echo "$out" | cut -c1-400; return 0; }; sleep 3; done; return 1; }
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-31 B $(date '+%F %T') =="
r "$FOLDER" mkfolder | tee -a "$LOG"
"$K/ctl.sh" ssh "mkdir -p /tmp/wowdeck-e2x; cat > /tmp/wowdeck-e2x/remote.sh" < "$K/e2x-remote.sh"
printf '%s\n' '#!/usr/bin/env bash' 'sleep 2' "mv -- '$FOLDER' '$AWAY' && echo \"\$(date '+%F %T.%N') renamed the WoW folder away\"" | "$K/ctl.sh" ssh "cat > /tmp/wowdeck-e2x/e31mv.sh"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 2400 2000 | tee -a "$LOG"
r "$FOLDER" watch_percent_start e31mv 5 | tee -a "$LOG"
act_arm e31reload2 900 1000 'd.phase==="downloading"&&d.percent>5' "$RELOAD" 0 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e31reload2||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e31-b1.js"
wait_expr "$K/.e31-b1.js" '"action"' 900 10 | tee -a "$LOG"
engine_back | tee -a "$LOG"
sleep 20
r "$FOLDER" watch_status e31mv | tail -3 | tee -a "$LOG"
log "== with the folder away =="
rpc install.downloadState '{}' 20000 | tee "$EV/e31b-away-state.json" | cut -c1-500 | tee -a "$LOG"
"$K/ctl.sh" ssh "ls -la /home/sigurdb/Games; du -sb '$AWAY'" | tee -a "$LOG"
r "$FOLDER" procs mailbox state_json | cut -c1-200 | tee -a "$LOG"
rpc install.resume '{}' 60000 | cut -c1-400 | tee -a "$LOG"
sleep 3
rpc install.downloadState '{}' 20000 | cut -c1-300 | tee -a "$LOG"
log "== the folder back; WoWDeck loaded =="
"$K/ctl.sh" ssh "mv -- '$AWAY' '$FOLDER' && date '+%F %T.%N renamed back'" | tee -a "$LOG"
echo "JSON.stringify(((window.__trace||[]).at(-1)||[])[1])" > "$K/.last.js"
wait_expr "$K/.last.js" '"phase":"(resuming|downloading)"' 90 2 | tee -a "$LOG"
wait_trace 1500 | tee -a "$LOG"
trace_stop | tee -a "$LOG"; trace_read "$EV/e31-trace-b.jsonl" | cut -c1-200 | tee -a "$LOG"
page_out "$K/acts-page.js" "$EV/e31-acts-reload2.jsonl" e31reload2 | cut -c1-200 | tee -a "$LOG"
rpc install.downloadState '{}' 30000 | tee "$EV/e31b-download-end.json" | cut -c1-500 | tee -a "$LOG"
r "$FOLDER" procs state_json | cut -c1-200 | tee -a "$LOG"
log "== post =="
bash "$K/post.sh" e31 "$(cat $K/.e31-start)" 2>&1 | grep -E 'component":"install|token|stamps|HTTP|occur|match|POST' | cut -c1-260 | tee -a "$LOG"
cleanup_installations "$FOLDER"; stop_helper; rm_folder "$FOLDER"; "$K/ctl.sh" ssh "rm -rf -- '$AWAY'"
r "$FOLDER" games procs mailbox | cut -c1-200 | tee -a "$LOG"
log "== E-31 B end $(date '+%F %T') =="
