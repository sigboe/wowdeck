#!/usr/bin/env bash
# Shared functions for the E-2x rows on kaptan (2026-12-03). Source it.
#   K      scratch folder (the kaptan runner and these helpers)
#   EV     the report's evidence folder
#   LOG    the current row's log; every line through log() carries its local time
# Calls: cef/rpc go through tunnel2.sh's tunnel (tolerant keepalives) with a
# long timeout; SSH probes go through ctl.sh's control master, opened before a
# download. Transport failures are retried; a page exception is not.
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
UI=/home/sigurdb/project/wowdeck-370/tools/deck-ui
APPID=3988958903
export DECK_UI_PORT=18081
TERMINAL='["finished","handoff","cancelled"].includes(d.phase)'
WATCHPIDS=(); SAMPID=""
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
ms() { date +%s%3N; }
log() { printf '[%s] %s\n' "$(date '+%T')" "$*" | tee -a "$LOG"; }
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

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
# rpc <method> [params json] [timeout ms] [no-retry]: one engine call through the plugin's rpc
rpc() {
  local f="$K/.rpc.js"
  printf "DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','%s',%s).then(r=>JSON.stringify({at:new Date().toISOString(),r}),e=>JSON.stringify({at:new Date().toISOString(),__error:String(e)}))\n" "$1" "${2:-{\}}" > "$f"
  if [ "${4:-}" = no-retry ]; then cef1 "${3:-60000}" "$f"; else cef "${3:-60000}" "$f"; fi
}
# r <folder> <probe…>: remote probes over the control master
r() { local f="$1"; shift; "$K/ctl.sh" ssh "WOW_FOLDER=$(q "$f") bash -s $*" < "$K/e2x-remote.sh"; }
ctl_up() { "$K/ctl.sh" up; ssh -S "$K/ctl.sock" -O check "${KSSH_HOST:-sigurdb@kaptan.local}" && log "control master open"; }

ev_start() { cef 60000 "$K/ev-start.js"; }
ev_stop() { cef 60000 "$K/ev-stop.js"; }
# ev_read <out.jsonl>: page the listener's records out (eval returns at most 64 KiB)
ev_read() {
  local off=0 n=0 info
  while :; do
    sed "s/__OFFSET__/$off/; s/__SIZE__/100/" "$K/ev-page.js" > "$K/.ev-page.js"
    info=$(cef 90000 "$K/.ev-page.js" | node "$K/ev-dump.mjs" "$1") || { log "ev_read failed at offset $off"; return 1; }
    read -r n _ _ <<<"$info"; off=$((off + 100))
    [ "$off" -ge "$n" ] && break
  done
  log "events: $info (n, frames, last page)"
}
# poll <out.jsonl> <max s> <every ms> <break expression on d>: install.downloadState read in the page, in a loop
poll() {
  local f="$K/.poll.js"
  cat > "$f" <<EOF
(async()=>{const out=[];const t0=Date.now();const DUR=${2}*1000,EVERY=${3};const BREAK=d=>d&&(${4});const WAIT=ms=>new Promise(r=>setTimeout(r,ms));
while(Date.now()-t0<DUR){let r;try{r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.downloadState',{})}catch(e){r={__error:String(e)}}
const d=r&&r.result&&r.result.download;out.push([new Date().toISOString(),d?{phase:d.phase,percent:d.percent,done:d.bytes&&d.bytes.done,total:d.bytes&&d.bytes.total,rate:d.bytesPerSecond,left:d.secondsLeft,playable:d.playable,code:d.error&&d.error.code,pausedBy:d.pausedBy,installationId:d.installationId,appId:d.appId}:r]);
if(BREAK(d))break;await WAIT(EVERY);}
return JSON.stringify(out)})()
EOF
  cef $(( $2 * 1000 + 30000 )) "$f" | node "$K/poll-dump.mjs" "$1"
}
# act <out.jsonl> <max s> <every ms> <predicate on d> <method> [params json] <after s>:
# wait for the predicate, call <method> at once in the page, then keep reading for <after> s
act() {
  local f="$K/.act.js"
  cat > "$f" <<EOF
(async()=>{const out=[];const t0=Date.now();const DUR=${2}*1000,EVERY=${3},AFTER=${7}*1000;const WAIT=ms=>new Promise(r=>setTimeout(r,ms));
const read=async()=>{try{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.downloadState',{});const d=r&&r.result&&r.result.download;return d?{phase:d.phase,percent:d.percent,done:d.bytes&&d.bytes.done,total:d.bytes&&d.bytes.total,rate:d.bytesPerSecond,left:d.secondsLeft,playable:d.playable,code:d.error&&d.error.code,pausedBy:d.pausedBy,installationId:d.installationId,appId:d.appId}:r}catch(e){return {__error:String(e)}}};
while(Date.now()-t0<DUR){const d=await read();out.push([new Date().toISOString(),d]);if(d&&d.phase&&(${4})){const at=new Date().toISOString();let a;try{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','${5}',${6:-{\}});a=r&&r.result&&r.result.download?{phase:r.result.download.phase,percent:r.result.download.percent,code:r.result.download.error&&r.result.download.error.code,pausedBy:r.result.download.pausedBy,bytesPerSecond:r.result.download.bytesPerSecond}:r}catch(e){a={__error:String(e)}}out.push([at,{action:'${5}',answer:a}]);break;}await WAIT(EVERY);}
const t1=Date.now();while(Date.now()-t1<AFTER){const d=await read();out.push([new Date().toISOString(),d]);if(d&&["finished","handoff","cancelled"].includes(d.phase))break;await WAIT(EVERY);}
return JSON.stringify(out)})()
EOF
  cef $(( ($2 + $7) * 1000 + 30000 )) "$f" | node "$K/poll-dump.mjs" "$1"
}
# watch_on <folder> <name> <script text>: a background SSH session over the control master that waits for fire <name>, then runs the script
watch_on() {
  "$K/ctl.sh" ssh "bash -c 'mkdir -p /tmp/wowdeck-e2x; rm -f /tmp/wowdeck-e2x/go-$2; base64 -d > /tmp/wowdeck-e2x/$2.sh'" <<<"$(printf '%s' "$3" | base64 -w0)" >/dev/null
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
