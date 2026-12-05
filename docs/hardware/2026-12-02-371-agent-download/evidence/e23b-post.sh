#!/usr/bin/env bash
# After a row, read-only: Blizzard's own Agent logs for every start since a
# time (read on the device, secrets dropped or masked), the token check and
# the engine log. usage: post.sh <row prefix> "<YYYY-MM-DD HH:MM:SS, device time>"
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX="${1:?row prefix}"; SINCE="${2:?run start as "YYYY-MM-DD HH:MM:SS", device time}"
LOGS=/home/sigurdb/.local/share/Steam/steamapps/compatdata/3988958903/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs
"$K/ctl.sh" ssh "find $LOGS -name 'Agent-*.log' -newermt '$SINCE' | sed -E 's#.*/Agent-([0-9T]{15})\.log\$#\1#' | sort -u" > "$K/.stamps"
STAMPS=$(tr '\n' ' ' < "$K/.stamps")
echo "Agent log stamps since $SINCE: $STAMPS" | tee "$EV/$PFX-agent-stamps.log"
for s in $STAMPS; do
  "$K/ctl.sh" ssh "python3 - '$LOGS' $s calls" < "$K/e24-agent-progress.py" > "$EV/$PFX-agent-calls-$s.jsonl"
  "$K/ctl.sh" ssh "python3 - '$LOGS' $s lines" < "$K/e24-agent-progress.py" > "$EV/$PFX-agent-logs-redacted-$s.log"
  echo "$s: $(wc -l < "$EV/$PFX-agent-calls-$s.jsonl") HTTP requests and answers in $PFX-agent-calls-$s.jsonl; $(wc -l < "$EV/$PFX-agent-logs-redacted-$s.log") redacted log lines" | tee -a "$EV/$PFX-agent-stamps.log"
  node "$K/calls-summary.mjs" "$EV/$PFX-agent-calls-$s.jsonl" | tee -a "$EV/$PFX-agent-stamps.log"
done
echo "== token check (device; counts only) ==" | tee -a "$EV/$PFX-agent-stamps.log"
"$K/ctl.sh" ssh "python3 - '$LOGS' $STAMPS" < "$K/e24-token-check.py" | tee "$EV/$PFX-token-check.log"
echo "== the engine log since the deploy ==" | tee -a "$EV/$PFX-agent-stamps.log"
"$K/ctl.sh" ssh 'ls -t /var/lib/decky-loader/logs/wowdeck/*.log | head -3 | while IFS= read -r f; do echo "--- $f"; cat "$f"; done' > "$EV/$PFX-engine-log.log"
grep -E 'component":"install' "$EV/$PFX-engine-log.log" | cut -c1-240
