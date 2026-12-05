#!/usr/bin/env bash
# Like kssh, but with keepalives that survive the stalls a client download
# causes on kaptan's line (the runner's 5 s x 2 does not).
set -euo pipefail
exec ssh -S none -o ControlMaster=no -o ControlPath=none -o BatchMode=yes \
  -o ConnectTimeout=20 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o TCPKeepAlive=yes \
  "${KSSH_HOST:-sigurdb@kaptan.local}" "$@"
