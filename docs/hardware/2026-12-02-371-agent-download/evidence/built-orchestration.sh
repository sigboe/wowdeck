== e22.sh ==
#!/usr/bin/env bash
# E-22 on the built engine. Every engine call is an RPC through the kaptan
# runner; SSH supplies the process list, the screenshot and the state file's
# shape. Each output line carries the local time it was printed (a step's RPC
# has answered by then).
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
remote() { "$K/kssh" "bash -s $*" < "$K/remote.sh"; }
ms() { date +%s%3N; }

echo "== run A: status, start, status ==" | tee "$EV/built-e22-a-rpc.log"
"$K/deck" run -f "$K/e22-a.steps" 2>&1 | stamp | tee -a "$EV/built-e22-a-rpc.log"
rc=${PIPESTATUS[0]}
if [ "$rc" -ne 0 ]; then
  echo "run A exit $rc: the start did not answer; stopping whatever is there" | tee -a "$EV/built-e22-a-rpc.log"
  "$K/deck" run 'rpc install.agentStop --full --t=30000; rpc install.agentStatus --full' 2>&1 | stamp | tee -a "$EV/built-e22-a-rpc.log"
  remote procs mailbox | tee -a "$EV/built-e22-a-rpc.log"
  exit 1
fi
T0=$(ms)
echo "== during the idle wait (T0 = $(date '+%T.%N'), just after run A) ==" | tee "$EV/built-e22-during-wait.log"
remote procs state mailbox | tee -a "$EV/built-e22-during-wait.log"
remote shot | tee -a "$EV/built-e22-during-wait.log"
avif=$(grep -o '/tmp/gamescope_[0-9A-Za-z_.-]*\.avif' "$EV/built-e22-during-wait.log" | tail -1)
if [ -n "$avif" ]; then
  if "$K/kssh" "cat '$avif'" > "$EV/built-e22-during-wait.avif"; then
    "$K/kssh" "rm -f '$avif'"
    echo "saved $avif as built-e22-during-wait.avif ($(stat -c %s "$EV/built-e22-during-wait.avif") bytes); device copy removed" | tee -a "$EV/built-e22-during-wait.log"
  fi
fi
while (( $(ms) < T0 + 25000 )); do sleep 0.2; done
echo "== still idle, just before the second status read: $(( ($(ms) - T0) / 1000 )) s after run A ==" | tee -a "$EV/built-e22-during-wait.log"
remote procs state | tee -a "$EV/built-e22-during-wait.log"
while (( $(ms) < T0 + 28000 )); do sleep 0.2; done
echo "== run B: status, stop, status ==" | tee "$EV/built-e22-b-rpc.log"
"$K/deck" run -f "$K/e22-b.steps" 2>&1 | stamp | tee -a "$EV/built-e22-b-rpc.log"
rc=${PIPESTATUS[0]}
echo "== after stop (run B exit $rc) ==" | tee "$EV/built-e22-after-stop.log"
remote procs mailbox wow | tee "$EV/built-e22-after-stop.log"
exit "$rc"

== e23.sh ==
#!/usr/bin/env bash
# E-23 on the built engine: the install form twice through the helper the
# engine started, then stop, then a fresh start + form. Every engine call is an
# RPC through the kaptan runner; SSH brackets the form calls with the test
# folder, the network counters, the Agent's tree and its own log.
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
remote() { "$K/kssh" "bash -s $*" < "$K/remote.sh"; }
run() {  # run <steps file> <log>
  "$K/deck" run -f "$1" 2>&1 | stamp | tee -a "$2"
  return "${PIPESTATUS[0]}"
}
stop_all() { run "$K/e23-c.steps" "$1"; }

echo "== before: the test folder is made empty; the prefix is idle ==" | tee "$EV/built-e23-before.log"
remote procs mailbox folder mkfolder folder net agent_tree | tee -a "$EV/built-e23-before.log"

echo "== run A: status, start, status ==" | tee "$EV/built-e23-a-rpc.log"
run "$K/e23-a.steps" "$EV/built-e23-a-rpc.log"
rc=$?
if [ "$rc" -ne 0 ]; then
  echo "run A exit $rc: no helper; stopping whatever is there" | tee -a "$EV/built-e23-a-rpc.log"
  stop_all "$EV/built-e23-a-rpc.log"
  remote procs mailbox | tee -a "$EV/built-e23-a-rpc.log"
  remote folder rmfolder folder | tee -a "$EV/built-e23-before.log"
  exit 1
fi

echo "== idle baseline: the same helper, 10 s with no call ==" | tee "$EV/built-e23-idle-baseline.log"
remote net | tee -a "$EV/built-e23-idle-baseline.log"
sleep 10
remote net procs state | tee -a "$EV/built-e23-idle-baseline.log"

echo "== run B: the form, twice ==" | tee "$EV/built-e23-b-rpc.log"
remote net | tee -a "$EV/built-e23-b-rpc.log"
run "$K/e23-b.steps" "$EV/built-e23-b-rpc.log"
rc=$?
remote net folder agent_tree recent_files procs agent_log | tee -a "$EV/built-e23-b-rpc.log"

echo "== run C: stop, status (run B exit $rc) ==" | tee "$EV/built-e23-c-rpc.log"
if [ "$rc" -ne 0 ]; then stop_all "$EV/built-e23-c-rpc.log"; else run "$K/e23-c.steps" "$EV/built-e23-c-rpc.log"; fi
remote procs mailbox folder net agent_tree | tee -a "$EV/built-e23-c-rpc.log"

echo "== run D: a fresh start, the form again, stop, status ==" | tee "$EV/built-e23-d-rpc.log"
run "$K/e23-d.steps" "$EV/built-e23-d-rpc.log"
rc=$?
remote procs mailbox folder net agent_tree recent_files agent_log | tee -a "$EV/built-e23-d-rpc.log"

echo "== the test folder goes, only if empty ==" | tee -a "$EV/built-e23-before.log"
remote folder rmfolder folder | tee -a "$EV/built-e23-before.log"
exit "$rc"

== e23-net.sh ==
#!/usr/bin/env bash
# E-23, network cost of one form read: eno1's byte counters sampled every
# second while the engine starts the helper, idles 10 s, reads the form,
# idles 10 s, reads it again, idles 10 s and stops.
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
stamp() { while IFS= read -r l; do printf '[%s] %s\n' "$(date '+%T')" "$l"; done; }
remote() { "$K/kssh" "bash -s $*" < "$K/remote.sh"; }

remote folder mkfolder folder | tee "$EV/built-e23-net-rpc.log"

# The sampler: one SSH connection, one line a second, 75 s.
"$K/kssh" 'for i in $(seq 75); do printf "%s rx=%s tx=%s\n" "$(date +%T)" "$(cat /sys/class/net/eno1/statistics/rx_bytes)" "$(cat /sys/class/net/eno1/statistics/tx_bytes)"; sleep 1; done' > "$EV/built-e23-net-samples.log" &
SAMPLER=$!
sleep 2

"$K/deck" run -f "$K/e23-e.steps" 2>&1 | stamp | tee -a "$EV/built-e23-net-rpc.log"
rc=${PIPESTATUS[0]}
wait "$SAMPLER"
remote procs mailbox folder rmfolder folder | tee -a "$EV/built-e23-net-rpc.log"
exit "$rc"
