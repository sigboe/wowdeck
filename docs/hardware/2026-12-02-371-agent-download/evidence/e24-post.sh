#!/usr/bin/env bash
# After the E-24 run, read-only: Blizzard's own Agent logs for the start(s)
# since the run began (read on the device, secrets dropped or masked), the
# engine log since the reload, and the token check.usage: e24-post.sh "<run start, device time>"
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
LOGS=/home/sigurdb/.local/share/Steam/steamapps/compatdata/3988958903/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs
SINCE="${1:?run start as "YYYY-MM-DD HH:MM:SS", device time}"
STAMPS=$("$K/kssh2" "find $LOGS -name 'Agent-*.log' -newermt '$SINCE' | sed -E 's#.*/Agent-([0-9T]{15})\.log\$#\1#' | sort -u" | tr '\n' ' ')
echo "Agent log stamps changed since $SINCE: $STAMPS"
for s in $STAMPS; do
  "$K/kssh2" "python3 - '$LOGS' $s calls" < "$K/e24-agent-progress.py" > "$EV/e24-agent-install-calls-$s.jsonl"
  "$K/kssh2" "python3 - '$LOGS' $s lines" < "$K/e24-agent-progress.py" > "$EV/e24-agent-logs-redacted-$s.log"
  echo "$s: $(wc -l < "$EV/e24-agent-install-calls-$s.jsonl") HTTP requests and answers in e24-agent-install-calls-$s.jsonl; $(wc -l < "$EV/e24-agent-logs-redacted-$s.log") redacted log lines in e24-agent-logs-redacted-$s.log"
done
echo "== token check (device; counts only) =="
"$K/kssh2" "python3 - '$LOGS' $STAMPS" < "$K/e24-token-check.py" | tee "$EV/e24-token-check.log"
echo "== the engine log since the reload =="
"$K/kssh2" 'ls -t /var/lib/decky-loader/logs/wowdeck/*.log | head -2 | while IFS= read -r f; do echo "--- $f"; cat "$f"; done' > "$EV/e24-engine-log.log"
echo "$(wc -l < "$EV/e24-engine-log.log") lines in e24-engine-log.log; install lines:"
grep -E 'component":"install"' "$EV/e24-engine-log.log" | cut -c1-220
