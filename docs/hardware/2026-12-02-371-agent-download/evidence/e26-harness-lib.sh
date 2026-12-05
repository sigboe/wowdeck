#!/usr/bin/env bash
# Shared functions for the E-2x rows on kaptan (2026-12-03). Source it.
#   K      scratch folder (the kaptan runner and these helpers)
#   EV     the report's evidence folder
#   LOG    the current row's log; every line through log() carries its local time
# Calls: cef/rpc go through tunnel2.sh's tunnel (tolerant keepalives) with a
# long timeout; SSH probes go through ctl.sh's control master, opened before a
# download. Transport failures are retried; a page exception is not.
# Engine answers: Settled methods answer {result, error}; install.downloadState
# answers {download}; the page loops read both shapes.
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
UI=/home/sigurdb/project/wowdeck-370/tools/deck-ui
APPID=3988958903
export DECK_UI_PORT=18082
shopt -u patsub_replacement 2>/dev/null  # bash 5.2+: && in a replacement must stay literal
shopt -u patsub_replacement 2>/dev/null  # bash 5.2+: && in a replacement must stay literal
TERMINAL='["finished","handoff","cancelled"].includes(d.phase)'
# UNTIL <expr>: <expr> or a terminal phase, so a wait never sits on a handoff
UNTIL() { printf '%s||["finished","handoff","cancelled"].includes(d.phase)' "$1"; }
WATCHPIDS=(); SAMPID=""
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
ms() { date +%s%3N; }
log() { printf '[%s] %s\n' "$(date '+%T')" "$*" | tee -a "$LOG"; }
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
json() { node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1"; }

tunnel() {  # the CEF forward, carried by the control master (tolerant keepalives), re-added when it is down
  # tunnel2 (its own ssh -L) died during E-26's first download ("Timeout, server kaptan.local not
  # responding", 30 s x 10) while the control master lived: the forward now rides on the master.
  curl -s -m 5 "http://localhost:$DECK_UI_PORT/json/version" >/dev/null && return 0
  log "CEF forward down: re-adding it to the control master"
  "$K/ctl.sh" up
  ssh -S "$K/ctl.sock" -O forward -L "127.0.0.1:$DECK_UI_PORT:localhost:8080" "${KSSH_HOST:-sigurdb@kaptan.local}" 2>&1 | tee -a "$EV/e2x-tunnel.log"
  local i; for i in $(seq 25); do curl -s -m 2 "http://localhost:$DECK_UI_PORT/json/version" >/dev/null && break; sleep 0.2; done
  curl -s -m 5 "http://localhost:$DECK_UI_PORT/json/version" >/dev/null
}
cef1() { node "$K/cef.mjs" "${TGT:-SharedJSContext}" "$1" "$2" 2>"$K/.cef.err"; local rc=$?; [ $rc = 0 ] || echo "[cef exit $rc: $(cat "$K/.cef.err")]" >&2; return $rc; }
# cef <timeout ms> <file.js>: retries transport failures (exit 3) up to 8 times, each time after the forward was checked
cef() {
  local a rc
  for a in 1 2 3 4 5 6 7 8; do
    cef1 "$1" "$2" && return 0
    rc=$?; [ $rc = 4 ] && return 4
    echo "[$(date '+%T')] transport attempt $a failed: $(cat "$K/.cef.err")" >&2
    tunnel
    sleep 3
  done
  return 3
}
# rpc <method> [params json] [timeout ms]: one engine call through the plugin's rpc (transport failures retried)
rpc() {
  local f="$K/.rpc.js"
  printf "DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','%s',%s).then(r=>JSON.stringify({at:new Date().toISOString(),r}),e=>JSON.stringify({at:new Date().toISOString(),__error:String(e)}))\n" "$1" "${2:-{\}}" > "$f"
  cef "${3:-60000}" "$f"
}
# r <folder> <probe…>: remote probes over the control master
r() { local f="$1" a args=""; shift; for a in "$@"; do args+=" $(q "$a")"; done; "$K/ctl.sh" ssh "WOW_FOLDER=$(q "$f") bash -s$args" < "$K/e2x-remote.sh"; }
ctl_up() { "$K/ctl.sh" up; ssh -S "$K/ctl.sock" -O check "${KSSH_HOST:-sigurdb@kaptan.local}" && log "control master open"; }

ev_start() { cef 60000 "$K/ev-start.js"; }
ev_stop() { cef 60000 "$K/ev-stop.js"; }
# ev_read <out.jsonl>: page the listener's records out (eval returns at most 64 KiB)
ev_read() {
  local off=0 n=0 info
  while :; do
    sed "s/__OFFSET__/$off/g; s/__SIZE__/100/g" "$K/ev-page.js" > "$K/.ev-page.js"
    info=$(cef 90000 "$K/.ev-page.js" | node "$K/ev-dump.mjs" "$1") || { log "ev_read failed at offset $off"; return 1; }
    read -r n _ _ <<<"$info"; off=$((off + 100))
    [ "$off" -ge "$n" ] && break
  done
  log "events: $info (n, frames, last page)"
}
# poll <out.jsonl> <max s> <every ms> <break expression on d>: install.downloadState read in the page, in a loop
poll() {
  local t; t=$(cat "$K/poll.js"); t=${t//__DUR__/$2}; t=${t//__EVERY__/$3}; t=${t//__BREAK__/$4}; printf '%s\n' "$t" > "$K/.poll.js"
  cef $(( $2 * 1000 + 30000 )) "$K/.poll.js" | node "$K/poll-dump.mjs" "$1"
}
# wait_until <out.jsonl> <max total s> <every ms> <break expression on d>: poll in 50 s rounds until the break or the time
wait_until() {
  local end=$(( $(ms) + $2 * 1000 )) out
  while (( $(ms) < end )); do
    out=$(poll "$1" 50 "$3" "$4" 2>/dev/null) && { log "poll: $out"; grep -q '_broke' <<<"$out" && return 0; }
    sleep 2
  done
  log "wait_until: $2 s over without the break"
  return 1
}
# act <out.jsonl> <max s> <every ms> <predicate on d> <method> [params json] [after s]:
# wait for the predicate, call <method> at once in the page, then keep reading for <after> s. One attempt: a lost answer may still have acted.
act() {
  local t; t=$(cat "$K/act.js"); t=${t//__DUR__/$2}; t=${t//__EVERY__/$3}; t=${t//__PRED__/$4}; t=${t//__METHOD__/'$5'}; t=${t//__PARAMS__/${6:-{\}}}; t=${t//__AFTER__/${7:-5}}; printf '%s\n' "$t" > "$K/.act.js"
  cef $(( ($2 + ${7:-5}) * 1000 + 30000 )) "$K/.act.js" | node "$K/poll-dump.mjs" "$1"
}
# form_ready <folder> <out.json> [max s]: install.form every 2 s until estimating is false; exit 1 when it never was
form_ready() {
  local t; t=$(cat "$K/form-ready.js"); t=${t//__FOLDER__/$(json "$1")}; t=${t//__MAX__/${3:-60}}; printf '%s\n' "$t" > "$K/.form.js"
  cef $(( ${3:-60} * 1000 + 30000 )) "$K/.form.js" > "$2" || { log "form_ready: no answer"; return 1; }
  node -e '
const rows=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));let ok=false;
for(const r of rows){const f=r.form||{};if(f.estimating===false)ok=true;console.log(`form read ${String(r.read).padStart(2)} ${r.at.slice(11,23)} +${String(r.after_s).padStart(5)} s ${String(r.ms).padStart(4)} ms needsUpTo ${f.needsUpTo} estimating ${f.estimating}${f.error?" error "+JSON.stringify(f.error):""}${f.__error?" "+f.__error:""}`)}
process.exit(ok?0:1)' "$2"
}
# watch_on <folder> <name> <script text>: a background SSH session over the control master that waits for fire <name>, then runs the script
watch_on() {
  "$K/ctl.sh" ssh "mkdir -p /tmp/wowdeck-e2x; rm -f /tmp/wowdeck-e2x/go-$2; base64 -d > /tmp/wowdeck-e2x/$2.sh" <<<"$(printf '%s' "$3" | base64 -w0)" >/dev/null
  ( "$K/ctl.sh" ssh "WOW_FOLDER=$(q "$1") bash -s watch $2" < "$K/e2x-remote.sh" > "$K/watch-$2.log" 2>&1 ) &
  WATCHPIDS+=($!)
  sleep 1
}
fire() { r "$1" fire "$2"; }
sampler_on() {  # sampler_on <folder> <seconds>: one line every 10 s until the time or sampler_stop
  ( "$K/ctl.sh" ssh "WOW_FOLDER=$(q "$1") SECONDS_TO_SAMPLE=$2 bash -s sampler" < "$K/e2x-remote.sh" > "$EV/${PFX}-samples.log" 2>&1 ) &
  SAMPID=$!
  sleep 1
}
watch_off() {  # stop the sampler and the watchers; wait for them
  [ -n "$SAMPID" ] && { r "$FOLDER" sampler_stop >/dev/null 2>&1; wait "$SAMPID" 2>/dev/null; SAMPID=""; }
  local p; for p in "${WATCHPIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  for p in "${WATCHPIDS[@]:-}"; do [ -n "$p" ] && wait "$p" 2>/dev/null; done
  WATCHPIDS=()
}
# start_download <folder>: the helper (install.agentStart when none runs), the form until its estimate,
# then install.download; stops the row when the download did not start. The Agent answers the finalize
# with 201 and a new, unfinalized form now and then (3 of 9 starts on 2026-12-03); the engine reads that
# as agent_unexpected and hands off, which stops the helper. So one retry starts anew; the log says RETRY.
start_download() {
  local t st T0
  for t in 1 2; do
    st=$(rpc install.agentStatus '{}' 30000 | tee -a "$LOG")
    if grep -q '"agent":null' <<<"$st"; then
      rpc install.agentStart '{"appId":3988958903}' 120000 | tee -a "$LOG" | grep -q '"appId":3988958903' || { log "STOP: the helper did not start"; return 1; }
    fi
    rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
    form_ready "$1" "$EV/$PFX-form$([ "$t" = 1 ] || echo "-retry$t").json" | tee -a "$LOG" || { log "STOP: the form never left estimating"; return 1; }
    T0=$(ms)
    rpc install.download "{\"versionUid\":\"wow_classic_era\",\"folder\":\"$1\"}" 120000 | tee -a "$LOG" > "$K/.download-answer"
    log "install.download answered $(( ($(ms) - T0) / 1000 )) s after it began (try $t)"
    grep -q -E '"phase":"(starting|preparing|downloading)"' "$K/.download-answer" && return 0
    grep -q '"code":"agent_unexpected"' "$K/.download-answer" || { log "STOP: install.download did not start a download"; return 1; }
    sleep 4; rpc install.downloadState '{}' 60000 | cut -c1-260 | tee -a "$LOG"
    [ "$t" = 1 ] && log "RETRY: the finalize was refused (agent_unexpected); a fresh helper, form and download follow"
    sleep 3
  done
  log "STOP: install.download answered agent_unexpected twice"
  return 1
}
# cleanup_installations <folder>: remove every installation whose path is under <folder> (RPC). Prints their ids.
cleanup_installations() {
  local ids id
  ids=$(rpc installations.list '{}' 60000 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);for(const i of o.r&&o.r.installations||[])if(String(i.path).startsWith(process.argv[1]+"/"))console.log(i.id)})' "$1")
  for id in $ids; do rpc installations.remove "{\"installationId\":\"$id\"}" 60000 | tee -a "$LOG"; done
  [ -n "$ids" ] && echo "removed installations under $1: $(echo $ids)" | tee -a "$LOG" || echo "no installation under $1" | tee -a "$LOG"
}
# rm_folder <folder>: remove a test folder under ~/Games; its name must start with wowdeck-e
rm_folder() {
  case "$1" in /home/sigurdb/Games/wowdeck-e*) ;; *) log "rm_folder: refused $1"; return 1 ;; esac
  "$K/ctl.sh" ssh "rm -rf -- $(q "$1")" && log "removed $1 ($(date '+%T'))"
}
# stop_helper: install.agentStop, install.agentStatus, then the prefix and the mailbox
stop_helper() {
  rpc install.agentStop '{}' 60000 | tee -a "$LOG"
  rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
  r "$FOLDER" procs mailbox | cut -c1-200 | tee -a "$LOG"
}
# playable_since <poll.jsonl>…: the first read with playable true, and the phase transitions (for the row's timeline)
timeline() { node "$K/poll-timeline.mjs" "$@" | cut -c1-200; }
# RPC call snippets for act_arm's <call js> (the engine's answer, brief)
RPC_PAUSE="(async()=>{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.pause',{});const w=r&&r.result&&r.result.download;return r&&r.result&&r.result.download?{phase:w.phase,percent:w.percent,done:w.bytes&&w.bytes.done,code:w.error&&w.error.code,pausedBy:w.pausedBy,bytesPerSecond:w.bytesPerSecond}:r})()"
RPC_CANCEL="(async()=>{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.cancel',{});const w=r&&r.result&&r.result.download;return r&&r.result&&r.result.download?{phase:w.phase,percent:w.percent,code:w.error&&w.error.code,pausedBy:w.pausedBy}:r})()"
# trace_start <max s> <every ms>: install.downloadState read in the page into window.__trace; the call returns at once
trace_start() { local t; t=$(cat "$K/trace-start.js"); t=${t//__DUR__/$1}; t=${t//__EVERY__/$2}; printf '%s\n' "$t" > "$K/.trace-start.js"; cef 60000 "$K/.trace-start.js"; }
trace_stop() { cef 60000 "$K/trace-stop.js"; }
# page_out <template.js> <out.jsonl> [name]: page an array out of the page (eval returns at most 64 KiB); the template holds __OFFSET__, __SIZE__ [and __NAME__]
page_out() {
  local off=0 n=0 info
  while :; do
    sed "s/__OFFSET__/$off/g; s/__SIZE__/100/g; s/__NAME__/${3:-}/g" "$1" > "$K/.page.js"
    info=$(cef 90000 "$K/.page.js" | node "$K/ev-dump.mjs" "$2") || { log "page_out failed at offset $off"; return 1; }
    read -r n _ _ <<<"$info"; off=$((off + 100))
    [ "$off" -ge "$n" ] && break
  done
  log "records: $info (n, got in the last page)"
}
trace_read() { page_out "$K/trace-page.js" "$1"; }
# act_arm <name> <max s> <every ms> <predicate on d> <call js> <after s>: an in-page action once the predicate holds; rows in window.__acts[<name>]
act_arm() {
  local t; t=$(cat "$K/do.js"); t=${t//__NAME__/$1}; t=${t//__DUR__/$2}; t=${t//__EVERY__/$3}; t=${t//__PRED__/$4}; t=${t//__CALL__/$5}; t=${t//__AFTER__/${6:-5}}; printf '%s\n' "$t" > "$K/.do-$1.js"
  cef 60000 "$K/.do-$1.js"
}
acts_read() { page_out "$K/acts-page.js" "$1" "$2"; }
# wait_expr <js file> <regex> <max s> <every s>: evaluate a page expression until its output matches; transport failures are retried by cef
wait_expr() {
  local end=$(( $(ms) + $3 * 1000 )) out tries=0
  while (( $(ms) < end )); do
    out=$(cef 120000 "$1") && grep -q -E "$2" <<<"$out" && { log "wait_expr: $out"; return 0; }
    tries=$((tries + 1)); sleep "$4"
  done
  log "wait_expr: $3 s over without a match ($tries evaluations)"
  return 1
}
# wait_trace <max s>: wait until the in-page trace broke on a terminal phase or is no longer live (checks every 30 s)
wait_trace() {
  local f="$K/.trace-live.js"
  echo "JSON.stringify({n:(window.__trace||[]).length,live:!!window.__traceL,last:((window.__trace||[]).at(-1)||[null,null])[1]})" > "$f"
  wait_expr "$f" '"live":false|"phase":"(finished|handoff|cancelled)"' "${1:-600}" 30
}
