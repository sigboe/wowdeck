#!/usr/bin/env bash
# Copy this run's evidence files to a scratch folder on kaptan, search them
# there for this run's Agent token values, and remove the copy. The token
# values never leave the device: the check prints counts only.
# usage: e24-evidence-check.sh "<stamp> [<stamp>…]"
set -uo pipefail
K=/tmp/opencode/wowdeck-370-kaptan
EV=/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-371-agent-download/evidence
LOGS=/home/sigurdb/.local/share/Steam/steamapps/compatdata/3988958903/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs
STAMPS="${1:?Agent log stamps}"
"$K/kssh2" 'rm -rf /tmp/wowdeck-e24-check; mkdir -p /tmp/wowdeck-e24-check'
tar -C "$EV" -cf - . | "$K/kssh2" 'tar -C /tmp/wowdeck-e24-check -xf -'
"$K/kssh2" "python3 - '$LOGS' $STAMPS /tmp/wowdeck-e24-check" < "$K/e24-token-check.py" > "$EV/e24-evidence-token-check.log"
"$K/kssh2" 'rm -rf /tmp/wowdeck-e24-check; [ -e /tmp/wowdeck-e24-check ] && echo "scratch copy STILL THERE" || echo "device scratch copy removed"' | tee -a "$EV/e24-evidence-token-check.log"
tail -4 "$EV/e24-evidence-token-check.log"
