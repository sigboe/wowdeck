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
export DECK_UI_PORT=18081
shopt -u patsub_replacement 2>/dev/null  # bash 5.2+: && in a replacement must stay literal
shopt -u patsub_replacement 2>/dev/null  # bash 5.2+: && in a replacement must stay literal
TERMINAL='["finished","handoff","cancelled"].includes(d.phase)'
WATCHPIDS=(); SAMPID=""
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
ms() { date +%s%3N; }
log() { printf '[%s] %s\n' "$(date '+%T')" "$*" | tee -a "$LOG"; }
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
json() { node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1"; }

tunnel() {  # the CEF tunnel with tolerant keepalives, opened if it is down
  curl -s -m 5 http://localhost:18081/json/version >/dev/null && return 0
  log "tunnel2 down: reopening"
  "$K/tunnel2.sh" 2>&1 | tee -a "$EV/e2x-tunnel.log"
  curl -s -m 5 http://localhost:18081/json/version >/dev/null
}
cef1() { node "$K/cef.mjs" "${TGT:-SharedJSContext}" "$1" "$2" 2>"$K/.cef.err"; local rc=$?; [ $rc = 0 ] || echo "[cef exit $rc: $(cat "$K/.cef.err")]" >&2; return $rc; }
# cef <timeout ms> <file.js>: retries transport failures (exit 3) up to 8 times
cef() {
  local a rc
  for a in 1 2 3 4 5 6 7 8; do
    cef1 "$1" "$2" && return 0
    rc=$?; [ $rc = 4 ] && return 4
    echo "[$(date '+%T')] transport attempt $a failed: $(cat "$K/.cef.err")" >&2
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
# start_download <folder>: the helper, the form until its estimate, then install.download; stops the row when the download did not start
start_download() {
  rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
  rpc install.agentStart '{"appId":3988958903}' 120000 | tee -a "$LOG" | grep -q '"appId":3988958903' || { log "STOP: the helper did not start"; return 1; }
  rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
  form_ready "$1" "$EV/$PFX-form.json" | tee -a "$LOG" || { log "STOP: the form never left estimating"; return 1; }
  T0=$(ms)
  rpc install.download "{\"versionUid\":\"wow_classic_era\",\"folder\":\"$1\"}" 120000 | tee -a "$LOG" > "$K/.download-answer"
  log "install.download answered $(( ($(ms) - T0) / 1000 )) s after it began"
  grep -q -E '"phase":"(starting|preparing|downloading)"' "$K/.download-answer" && return 0
  log "STOP: install.download did not start a download"
  return 1
}
