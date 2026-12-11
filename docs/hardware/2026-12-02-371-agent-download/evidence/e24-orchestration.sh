== e24.sh ==
#!/usr/bin/env bash
# E-24 on the built engine: the Classic Era client download through the
# engine's RPC on kaptan. Every engine call is an RPC through the kaptan
# runner; SSH supplies the free space, the folder, the network counters and the
# prefix's processes. Each output line carries the local time it was printed
# (a step's RPC has answered by then). The Agent's own log, the engine log and
# the token check are read afterwards by e24-post.sh.
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
FOLDER='/home/sigurdb/Games/World of Warcraft Classic Era'
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
remote() { "$K/kssh" "bash -s $*" < "$K/e24-remote.sh"; }
steps() { "$K/deck" run -f "$1" 2>&1 | stamp | tee -a "$2"; return "${PIPESTATUS[0]}"; }
one() { "$K/deck" run "$1" 2>&1 | stamp | tee -a "$2"; return "${PIPESTATUS[0]}"; }
ms() { date +%s%3N; }
events_off() {
  "$K/deck" run "eval@SharedJSContext --file=$K/e24-events-read.js --full" > "$EV/e24-events.raw" 2>&1
  "$K/deck" run "eval@SharedJSContext --file=$K/e24-events-stop.js --full" 2>&1 | stamp | tee -a "$EV/e24-events.log"
  [ -n "${SAMPLER:-}" ] && { kill "$SAMPLER" 2>/dev/null; wait "$SAMPLER" 2>/dev/null; }
}
cleanup() {  # after a failure: stop the helper unless a download still runs through it
  echo "== cleanup: agentStop, status, downloadState ==" | tee "$EV/e24-cleanup.log"
  "$K/deck" run 'rpc install.agentStop --full --t=60000; rpc install.agentStatus --full; rpc install.downloadState --full' 2>&1 | stamp | tee -a "$EV/e24-cleanup.log"
  remote procs mailbox wow | tee -a "$EV/e24-cleanup.log"
}

echo "== before: free space on ~/Games, the empty WoW folder, the idle prefix ==" | tee "$EV/e24-before.log"
if "$K/kssh" "test -e '$FOLDER'"; then echo "STOP: $FOLDER already exists" | tee -a "$EV/e24-before.log"; exit 1; fi
remote free folder mkfolder folder procs mailbox wow agent_log | tee -a "$EV/e24-before.log"

echo "== run A: status, start, status ==" | tee "$EV/e24-a-rpc.log"
steps "$K/e24-a.steps" "$EV/e24-a-rpc.log"
rc=$?
if [ "$rc" -ne 0 ]; then
  echo "run A exit $rc: no helper to download through" | tee -a "$EV/e24-a-rpc.log"
  remote procs mailbox | tee -a "$EV/e24-a-rpc.log"
  exit 1
fi

echo "== run B: the form ==" | tee "$EV/e24-b-rpc.log"
steps "$K/e24-b.steps" "$EV/e24-b-rpc.log"
rc=$?
if [ "$rc" -ne 0 ]; then
  echo "run B exit $rc: the form was not read" | tee -a "$EV/e24-b-rpc.log"
  cleanup
  exit 1
fi

echo "== events: a listener on Decky's socket in Steam's SharedJSContext, kept in memory until read ==" | tee "$EV/e24-events.log"
"$K/deck" run "eval@SharedJSContext --file=$K/e24-events-start.js --full" 2>&1 | stamp | tee -a "$EV/e24-events.log"
# The sampler: one SSH connection, one line every 15 s, for up to 25 min.
"$K/kssh" "SECONDS_TO_SAMPLE=1500 bash -s sampler" < "$K/e24-remote.sh" > "$EV/e24-samples.log" 2>&1 &
SAMPLER=$!
sleep 1

echo "== run C: install.download, then install.download again at once (the second should be refused) ==" | tee "$EV/e24-c-rpc.log"
echo "T0 $(date '+%T.%N') just before run C" | tee -a "$EV/e24-c-rpc.log"
T0=$(ms)
steps "$K/e24-c.steps" "$EV/e24-c-rpc.log"
rcC=$?
echo "run C exit $rcC (1 is the expected outcome: the refused second call fails its step)" | tee -a "$EV/e24-c-rpc.log"
if ! grep -q '"phase":"preparing"' "$EV/e24-c-rpc.log"; then
  echo "the first install.download did not answer preparing" | tee -a "$EV/e24-c-rpc.log"
  remote folder procs | tee -a "$EV/e24-c-rpc.log"
  events_off
  cleanup
  exit 1
fi

echo "== run D: install.agentStop while the download runs (should be refused) ==" | tee "$EV/e24-d-rpc.log"
one 'rpc install.agentStop --full --t=30000' "$EV/e24-d-rpc.log"

echo "== poll: install.downloadState every 30 s ==" | tee "$EV/e24-poll.log"
TP=$(ms); n=0; d2=0
while :; do
  TP=$(ms)
  out=$("$K/deck" run 'rpc install.downloadState --full' 2>&1 | tr '\n' ' ')
  printf '[%s] read %d, %s s after run C began: %s\n' "$(date '+%T')" "$(( ($(ms) - T0) / 1000 ))" "$n" "$out" | tee -a "$EV/e24-poll.log"
  n=$((n + 1))
  if printf '%s' "$out" | grep -q -E '"phase":"(finished|failed)"'; then break; fi
  if [ "$d2" = 0 ] && printf '%s' "$out" | grep -q '"phase":"downloading"'; then
    pct=$(printf '%s' "$out" | sed -nE 's/.*"percent":([0-9.]+).*/\1/p' | head -1)
    if awk -v p="${pct:-0}" 'BEGIN { exit !(p + 0 >= 30) }'; then
      d2=1
      echo "== run D2: install.agentStop mid-download (should be refused) ==" | tee "$EV/e24-d2-rpc.log"
      one 'rpc install.agentStop --full --t=30000' "$EV/e24-d2-rpc.log"
    fi
  fi
  if (( $(ms) - T0 > 1800000 )); then echo "poll: 30 min without an end; leaving the download as it is" | tee -a "$EV/e24-poll.log"; break; fi
  while (( $(ms) < TP + 30000 )); do sleep 0.2; done
done
echo "the poll read the end at $(date '+%T.%N'), $(( ($(ms) - T0) / 1000 )) s after run C began" | tee -a "$EV/e24-poll.log"

echo "== after: the folder, the network, the Agent's tree and logs, the prefix ==" | tee "$EV/e24-after.log"
remote folder net agent_tree agent_log procs | tee -a "$EV/e24-after.log"

events_off

echo "== run E: agentStop (allowed now), status, downloadState ==" | tee "$EV/e24-e-rpc.log"
steps "$K/e24-e.steps" "$EV/e24-e-rpc.log"
rc=$?
echo "== after the stop (run E exit $rc) ==" | tee -a "$EV/e24-e-rpc.log"
remote procs mailbox wow folder | tee -a "$EV/e24-e-rpc.log"
exit "$rc"

== e24b.sh ==
#!/usr/bin/env bash
# E-24, part 2: the CEF tunnel dropped right after the first install.download
# answered (the download itself runs on), so this part reopens the tunnel when
# needed, reads install.downloadState every 30 s, tries the second download and
# the stop while the download runs, reads the install.download events and stops
# the helper afterwards. Same runner and probes as e24.sh.
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
remote() { "$K/kssh" "bash -s $*" < "$K/e24-remote.sh"; }
steps() { "$K/deck" run -f "$1" 2>&1 | stamp | tee -a "$2"; return "${PIPESTATUS[0]}"; }
one() { cef; "$K/deck" run "$1" 2>&1 | stamp | tee -a "$2"; return "${PIPESTATUS[0]}"; }
ms() { date +%s%3N; }
cef() {  # the tunnel died once under the download; reopen it (nothing changed, so no deploy, no reload)
  curl -s -m 3 http://localhost:18081/json/version >/dev/null && return 0
  echo "[$(date '+%T')] CEF tunnel down: reopening with deck up --no-build" | tee -a "$EV/e24-tunnel.log"
  "$K/deck" up --no-build 2>&1 | stamp | tee -a "$EV/e24-tunnel.log"
}
events_off() {
  "$K/deck" run "eval@SharedJSContext --file=$K/e24-events-read.js --full" > "$EV/e24-events.raw" 2>&1
  "$K/deck" run "eval@SharedJSContext --file=$K/e24-events-stop.js --full" 2>&1 | stamp | tee -a "$EV/e24-events.log"
  [ -n "${SAMPLER:-}" ] && { kill "$SAMPLER" 2>/dev/null; wait "$SAMPLER" 2>/dev/null; }
}
T0=$(date -d "2026-12-02 $(sed -n 's/^T0 \([0-9.]*\) .*/\1/p' "$EV/e24-c-rpc.log" | head -1 | cut -c1-8)" +%s%3N)

"$K/kssh" "SECONDS_TO_SAMPLE=1200 bash -s sampler" < "$K/e24-remote.sh" > "$EV/e24-samples.log" 2>&1 &
SAMPLER=$!

echo "== run C2: install.download again, late (the tunnel had dropped), while the download runs (should be refused) ==" | tee "$EV/e24-c2-rpc.log"
one "rpc install.download '{\"versionUid\":\"wow_classic_era\",\"folder\":\"/home/sigurdb/Games/World of Warcraft Classic Era\"}' --full --t=60000" "$EV/e24-c2-rpc.log"
echo "== run D: install.agentStop while the download runs (should be refused) ==" | tee "$EV/e24-d-rpc.log"
one 'rpc install.agentStop --full --t=30000' "$EV/e24-d-rpc.log"

echo "== poll: install.downloadState every 30 s ==" | tee -a "$EV/e24-poll.log"
TP=$(ms); n=0; d2=0
while :; do
  TP=$(ms)
  out=$("$K/deck" run 'rpc install.downloadState --full' 2>&1 | tr '\n' ' ')
  if printf '%s' "$out" | grep -q 'no CEF'; then cef; out="$out $( "$K/deck" run 'rpc install.downloadState --full' 2>&1 | tr '\n' ' ')"; fi
  printf '[%s] read %d, %s s after run C began: %s\n' "$(date '+%T')" "$(( ($(ms) - T0) / 1000 ))" "$n" "$out" | tee -a "$EV/e24-poll.log"
  n=$((n + 1))
  if printf '%s' "$out" | grep -q -E '"phase":"(finished|failed)"'; then break; fi
  if [ "$d2" = 0 ] && printf '%s' "$out" | grep -q '"phase":"downloading"'; then
    pct=$(printf '%s' "$out" | sed -nE 's/.*"percent":([0-9.]+).*/\1/p' | tail -1)
    if awk -v p="${pct:-0}" 'BEGIN { exit !(p + 0 >= 60) }'; then
      d2=1
      echo "== run D2: install.agentStop later in the download (should be refused) ==" | tee "$EV/e24-d2-rpc.log"
      one 'rpc install.agentStop --full --t=30000' "$EV/e24-d2-rpc.log"
    fi
  fi
  if (( $(ms) - T0 > 1800000 )); then echo "poll: 30 min without an end; leaving the download as it is" | tee -a "$EV/e24-poll.log"; break; fi
  while (( $(ms) < TP + 30000 )); do sleep 0.2; done
done
echo "the poll read the end at $(date '+%T.%N'), $(( ($(ms) - T0) / 1000 )) s after run C began" | tee -a "$EV/e24-poll.log"

echo "== after: the folder, the network, the Agent's tree and logs, the prefix ==" | tee "$EV/e24-after.log"
remote folder net agent_tree agent_log procs | tee -a "$EV/e24-after.log"

cef
events_off

echo "== run E: agentStop (allowed now), status, downloadState ==" | tee "$EV/e24-e-rpc.log"
steps "$K/e24-e.steps" "$EV/e24-e-rpc.log"
rc=$?
echo "== after the stop (run E exit $rc) ==" | tee -a "$EV/e24-e-rpc.log"
remote procs mailbox wow folder | tee -a "$EV/e24-e-rpc.log"
exit "$rc"

== e24c.sh ==
#!/usr/bin/env bash
# E-24, part 3 (foreground): through tunnel2.sh's tunnel. The refused calls
# while the download runs, a bounded poll of install.downloadState every 30 s,
# then the end-of-run probes, the events, and the stop. `deck run` answers are
# retried when the saturated line makes CEF time out (no CEF / timed out), never
# when the engine answered.
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
remote() { "$K/kssh2" "bash -s $*" < "$K/e24-remote.sh"; }
ms() { date +%s%3N; }
cef() {
  curl -s -m 5 http://localhost:18081/json/version >/dev/null && return 0
  echo "[$(date '+%T')] tunnel2 not answering; waiting up to 30 s" | tee -a "$EV/e24-tunnel.log"
  for i in $(seq 15); do sleep 2; curl -s -m 5 http://localhost:18081/json/version >/dev/null && return 0; done
  return 1
}
# call <steps text> <log> <pattern that means "the engine answered">: retry transport failures only
call() {
  local out a
  for a in 1 2 3 4; do
    cef || { sleep 5; continue; }
    out=$("$K/deck" run "$1" 2>&1 | tr '\n' ' ')
    if printf '%s' "$out" | grep -q -v -E 'no CEF|timed out|CEF connection|ECONNRESET|socket hang up' ; then break; fi
    if printf '%s' "$out" | grep -q -E 'download_running|"result"' ; then break; fi
    printf '[%s] attempt %d did not reach the engine: %s\n' "$(date '+%T')" "$a" "$(printf '%s' "$out" | cut -c1-160)" | tee -a "$EV/e24-tunnel.log"
    sleep 3
  done
  printf '[%s] %s\n' "$(date '+%T')" "$out" | tee -a "$2"
}
T0=$(date -d "2026-12-02 $(sed -n 's/^T0 \([0-9.]*\) .*/\1/p' "$EV/e24-c-rpc.log" | head -1 | cut -c1-8)" +%s%3N)

echo "== run C2: install.download again, late (the tunnel had dropped), while the download runs (should be refused) ==" | tee "$EV/e24-c2-rpc.log"
call "rpc install.download '{\"versionUid\":\"wow_classic_era\",\"folder\":\"/home/sigurdb/Games/World of Warcraft Classic Era\"}' --full --t=60000" "$EV/e24-c2-rpc.log"
echo "== run D: install.agentStop while the download runs (should be refused) ==" | tee "$EV/e24-d-rpc.log"
call 'rpc install.agentStop --full --t=30000' "$EV/e24-d-rpc.log"

echo "== poll: install.downloadState every 30 s ==" | tee -a "$EV/e24-poll.log"
TP=$(ms); n=0; d2=0
while :; do
  TP=$(ms)
  call 'rpc install.downloadState --full' "$EV/e24-poll.log"
  out=$(tail -1 "$EV/e24-poll.log")
  printf '[%s] read %d, %s s after run C began\n' "$(date '+%T')" "$n" "$(( ($(ms) - T0) / 1000 ))" | tee -a "$EV/e24-poll.log"
  n=$((n + 1))
  if printf '%s' "$out" | grep -q -E '"phase":"(finished|failed)"'; then break; fi
  if [ "$d2" = 0 ] && printf '%s' "$out" | grep -q '"phase":"downloading"'; then
    pct=$(printf '%s' "$out" | sed -nE 's/.*"percent":([0-9.]+).*/\1/p' | tail -1)
    if awk -v p="${pct:-0}" 'BEGIN { exit !(p + 0 >= 60) }'; then
      d2=1
      echo "== run D2: install.agentStop later in the download (should be refused) ==" | tee "$EV/e24-d2-rpc.log"
      call 'rpc install.agentStop --full --t=30000' "$EV/e24-d2-rpc.log"
    fi
  fi
  if (( $(ms) - T0 > 1500000 )); then echo "poll: 25 min without an end; leaving the download as it is" | tee -a "$EV/e24-poll.log"; break; fi
  while (( $(ms) < TP + 30000 )); do sleep 0.2; done
done
echo "the poll read the end at $(date '+%T.%N'), $(( ($(ms) - T0) / 1000 )) s after run C began" | tee -a "$EV/e24-poll.log"

echo "== after: the folder, the network, the Agent's tree and logs, the prefix ==" | tee "$EV/e24-after.log"
remote folder net agent_tree agent_log procs | tee -a "$EV/e24-after.log"

echo "== events: read, then remove the listener ==" | tee -a "$EV/e24-events.log"
call "eval@SharedJSContext --file=$K/e24-events-read.js --full" "$EV/e24-events.raw"
call "eval@SharedJSContext --file=$K/e24-events-stop.js --full" "$EV/e24-events.log"

echo "== run E: agentStop (allowed now), status, downloadState ==" | tee "$EV/e24-e-rpc.log"
call 'rpc install.agentStop --full --t=60000; rpc install.agentStatus --full; rpc install.downloadState --full' "$EV/e24-e-rpc.log"
echo "== after the stop ==" | tee -a "$EV/e24-e-rpc.log"
remote procs mailbox wow folder | tee -a "$EV/e24-e-rpc.log"

