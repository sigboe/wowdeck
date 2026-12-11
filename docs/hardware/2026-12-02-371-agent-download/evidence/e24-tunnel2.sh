#!/usr/bin/env bash
# A CEF tunnel to kaptan with tolerant keepalives, outside deck.mjs's ownership
# (deck down will report no owned tunnel; close it with: kill $(cat tunnel2.pid)).
set -euo pipefail
cd "$(dirname "$0")"
setsid nohup ssh -S none -o ControlMaster=no -o ControlPath=none -o BatchMode=yes \
  -o ConnectTimeout=20 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o TCPKeepAlive=yes \
  -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18081:localhost:8080 sigurdb@kaptan.local \
  > tunnel2.log 2>&1 < /dev/null &
echo $! > tunnel2.pid
for i in $(seq 100); do curl -s -m 3 http://localhost:18081/json/version >/dev/null && break; sleep 0.2; done
echo "tunnel2 pid $(cat tunnel2.pid): $(curl -s -m 5 http://localhost:18081/json/version | head -c 160)"
