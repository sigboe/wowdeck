#!/usr/bin/env bash
# E-31 recheck on d0ce234 (2026-12-03, Claude): an engine restart past 10 % and
# a reboot past 30 %; the place after each; then a cancel past 40 %.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e31r; LOG="$EV/e31r-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e31r'; HOSTN=kaptan.local
T_START=$(date '+%F %T')
RELOAD="await DeckyBackend.call('loader/reload_plugin','WoWDeck'); return 'reloaded'"
RPC_CANCEL_FULL="(async()=>{return await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.cancel',{})})()"
echo "JSON.stringify({decky:typeof DeckyBackend!=='undefined'})" > "$K/.decky.js"
engine_back() { local i out; for i in $(seq 60); do out=$(rpc install.downloadState '{}' 20000 2>/dev/null) && grep -q '"download":{' <<<"$out" && { echo "$out" | cut -c1-400; return 0; }; sleep 2; done; return 1; }
tunnel | stamp | tee -a "$LOG"; ctl_up | stamp | tee -a "$LOG"
log "== E-31 recheck $T_START =="
r "$FOLDER" mkfolder | tee -a "$LOG"
start_download "$FOLDER" || { stop_helper; exit 1; }
trace_start 2400 2000 | tee -a "$LOG"
act_arm e31rreload 900 1000 'd.phase==="downloading"&&d.percent>10' "$RELOAD" 0 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e31rreload||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e31r.js"
wait_expr "$K/.e31r.js" '"action"' 900 5 | tee -a "$LOG"
engine_back | tee -a "$LOG"
r "$FOLDER" state_json | cut -c1-300 | tee -a "$LOG"
echo "JSON.stringify(((window.__trace||[]).at(-1)||[])[1])" > "$K/.last.js"
wait_expr "$K/.last.js" '"phase":"downloading"' 120 3 | tee -a "$LOG"
sleep 6; trace_read "$EV/e31r-trace-1.jsonl" | cut -c1-200 | tee -a "$LOG"
log "== reboot past 30 % =="
act_arm e31rreboot 1200 1000 'd.phase==="downloading"&&d.percent>30' "SteamClient.System.RestartPC(); return 'reboot asked'" 0 | tee -a "$LOG"
miss=0; for i in $(seq 1800); do if ping -c1 -W1 "$HOSTN" >/dev/null 2>&1; then miss=0; else miss=$((miss+1)); [ $miss = 1 ] && T_DOWN=$(date '+%T'); [ $miss -ge 8 ] && break; fi; sleep 1; done
log "kaptan stopped answering ping at $T_DOWN (8 s without an answer)"
for i in $(seq 300); do ping -c1 -W1 "$HOSTN" >/dev/null 2>&1 && break; sleep 2; done
log "kaptan answers ping again"
"$K/ctl.sh" down >/dev/null 2>&1; for i in $(seq 60); do ctl_up >/dev/null 2>&1 && break; sleep 5; done
"$K/ctl.sh" ssh 'uptime' | tee -a "$LOG"
for i in $(seq 60); do tunnel >/dev/null 2>&1 && break; sleep 5; done
wait_expr "$K/.decky.js" '"decky":true' 600 3 | tee -a "$LOG"
engine_back | tee -a "$LOG"
r "$FOLDER" state_json | cut -c1-300 | tee -a "$LOG"
trace_start 2400 2000 | tee -a "$LOG"
act_arm e31rcancel 1200 1000 'd.phase==="downloading"&&d.percent>40' "return await $RPC_CANCEL_FULL" 10 | tee -a "$LOG"
echo "JSON.stringify(((window.__acts||{}).e31rcancel||[]).filter(x=>x[1]&&x[1].action))" > "$K/.e31rc.js"
wait_expr "$K/.e31rc.js" '"action"' 1200 5 | cut -c1-300 | tee -a "$LOG"
sleep 12
trace_stop | tee -a "$LOG"; trace_read "$EV/e31r-trace-2.jsonl" | cut -c1-200 | tee -a "$LOG"
r "$FOLDER" procs mailbox folder state_json | cut -c1-200 | tee -a "$LOG"
bash "$K/post.sh" e31r "$T_START" 2>&1 | grep -E 'token|stamps|HTTP|occur|match|POST' | cut -c1-200 | tee -a "$LOG"
stop_helper; rm_folder "$FOLDER"
log "== end $(date '+%F %T') =="
