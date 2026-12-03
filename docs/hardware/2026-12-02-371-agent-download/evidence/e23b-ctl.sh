#!/usr/bin/env bash
# An isolated SSH control master to kaptan with tolerant keepalives. Open it
# before a client download starts: while the line is saturated kaptan stops
# answering new SSH connections, but sessions over an established one work.
#   ctl.sh up           open (stays until "ssh -O exit")
#   ctl.sh ssh '<cmd>'  run over it
#   ctl.sh down         close
# The owner's SSH masters and sessions are never touched (ControlPath=none elsewhere).
set -uo pipefail
SOCK=/tmp/opencode/wowdeck-370-kaptan/ctl.sock
HOST="${KSSH_HOST:-sigurdb@kaptan.local}"
case "${1:-}" in
  up)
    ssh -S "$SOCK" -O check "$HOST" 2>/dev/null && { echo "ctl: already open"; exit 0; }
    ssh -S "$SOCK" -o ControlMaster=yes -o ControlPersist=no -o BatchMode=yes -o ConnectTimeout=20 \
      -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o TCPKeepAlive=yes -fN "$HOST" ;;
  ssh) shift; exec ssh -S "$SOCK" -o ControlMaster=no -o BatchMode=yes "$HOST" "$@" ;;
  down)
    if ssh -S "$SOCK" -O check "$HOST" 2>/dev/null; then ssh -S "$SOCK" -O exit "$HOST"; else echo "ctl: not open"; fi
    rm -f "$SOCK" ;;
  *) echo "usage: ctl.sh up|ssh …|down"; exit 2 ;;
esac
