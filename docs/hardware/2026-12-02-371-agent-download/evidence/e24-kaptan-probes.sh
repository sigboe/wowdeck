#!/usr/bin/env bash
# Remote probes on kaptan for the E-24 run:  bash -s <command> [<command>…]
# Read-only except `mkfolder` (the E-24 WoW folder, made empty, never removed)
# and `sampler <seconds>` (a 15 s sampler of folder size, network counters and
# prefix processes, one line a sample). No token is ever printed: the helper's
# state file is read for its shape only, and the Agent's logs are read through
# e24-agent-progress.py, which drops and masks secrets on the device.
set -u
APPID=3988958903
FIX="$HOME/.local/share/Steam/steamapps/compatdata/$APPID"
AGENT="$FIX/pfx/drive_c/ProgramData/Battle.net/Agent"
FOLDER="$HOME/Games/World of Warcraft Classic Era"
now() { date '+%F %T.%N %Z'; }

prefix_procs() {  # every process whose environment names the fixture prefix
  local n=0 p pid
  for p in /proc/[0-9]*; do
    pid=${p#/proc/}
    if cat "$p/environ" 2>/dev/null | tr '\0' '\n' | grep -q -E "^(STEAM_COMPAT_DATA_PATH|WINEPREFIX)=.*$APPID"; then
      n=$((n + 1))
      printf '%s pid=%s ppid=%s %s\n' "$(now)" "$pid" "$(awk '/^PPid:/{print $2}' "$p/status" 2>/dev/null)" \
        "$(cat "$p/cmdline" 2>/dev/null | tr '\0' ' ' | cut -c1-230)"
    fi
  done
  [ "$n" = 0 ] && echo "$(now) prefix processes: []"
}

prefix_count() {  # how many processes run in the fixture prefix
  local n=0 p
  for p in /proc/[0-9]*; do
    if cat "$p/environ" 2>/dev/null | tr '\0' '\n' | grep -q -E "^(STEAM_COMPAT_DATA_PATH|WINEPREFIX)=.*$APPID"; then n=$((n + 1)); fi
  done
  echo "$n"
}

wow_procs() {  # WoW, Battle.net, Agent, helper or Wine processes anywhere
  local out
  out=$(ps -eo pid,args | grep -i -E 'Wow\.exe|WowClassic|World of Warcraft|Battle\.net|Agent\.exe|cscript|wineserver|gamescope --backend' | grep -v grep | cut -c1-200)
  [ -n "$out" ] && echo "$out" || echo "WoW, Battle.net, Agent, cscript, wineserver, headless gamescope processes: []"
}

mailbox() {
  if [ -d "$FIX/wowdeck-agent" ]; then
    echo "$(now) mailbox wowdeck-agent: present; files: $(ls "$FIX/wowdeck-agent" | tr '\n' ' ')"
  else
    echo "$(now) mailbox wowdeck-agent: gone"
  fi
}

state() {  # the helper's state file: fields and the shape of `authorization`, never its value
  local f="$FIX/wowdeck-agent/state"
  if [ ! -f "$f" ]; then echo "$(now) state: absent"; return; fi
  python3 - "$f" <<'EOF'
import json, re, sys, time
b = open(sys.argv[1], 'rb').read()
t = b[2:].decode('utf-16le') if b[:2] == b'\xff\xfe' else b.decode('utf-8', 'replace')
s = json.loads(t)
agent = s.get('agent')
try:
    agent = json.loads(agent) if isinstance(agent, str) else agent
except Exception:
    pass
d = agent if isinstance(agent, dict) else {}
v = d.get('authorization')
value = '<redacted>' if v == '<redacted>' else 'absent' if v is None else 'UNREDACTED (length %d)' % len(str(v))
raw = len(re.findall(r'authorization\\?"\s*:\s*\\?"(?!<redacted>)[^"\\]{8,}', t))  # any other authorization value in the raw text
print(json.dumps({'at': time.strftime('%F %T'), 'state': s.get('state'), 'polls': s.get('polls'),
                  'authorization': value, 'other_authorization_values_in_file': raw, 'agent_keys': sorted(d),
                  'version': d.get('version'), 'region': d.get('region'), 'agent_state': d.get('state')}))
EOF
}

free() {  # the space the WoW folder's filesystem has
  echo "$(now) free space on $HOME/Games:"
  df -h "$HOME/Games" | sed 's/^/  /'
  df -B1 "$HOME/Games" | sed 's/^/  /'
  echo "  filesystem: $(df --output=source "$HOME/Games" | tail -1)"
}

folder() {  # the E-24 WoW folder: top level, size and file count
  if [ -d "$FOLDER" ]; then
    echo "$(now) folder $FOLDER: exists; size: $(du -sb "$FOLDER" | cut -f1) bytes; files: $(find "$FOLDER" -type f | wc -l); top-level entries: $(find "$FOLDER" -mindepth 1 -maxdepth 1 | wc -l)"
    stat --format='  inode %i  mtime %y' "$FOLDER"
    ls -la "$FOLDER" | tail -n +2
  else
    echo "$(now) folder $FOLDER: absent"
  fi
}

mkfolder() { mkdir "$FOLDER" && echo "$(now) created empty folder $FOLDER"; }

net() {  # bytes received and sent per interface
  local f
  echo "$(now) network bytes:"
  for f in /sys/class/net/*/statistics/rx_bytes; do
    i=${f#/sys/class/net/}; i=${i%/statistics/rx_bytes}
    echo "  $i rx=$(cat "$f") tx=$(cat "/sys/class/net/$i/statistics/tx_bytes")"
  done
}

rx() { echo "$(now) eno1 rx=$(cat /sys/class/net/eno1/statistics/rx_bytes)"; }

sampler() {  # sampler <seconds>: one line every 15 s: time, folder bytes, files, eno1 rx, prefix processes
  local end=$(( $(date +%s) + ${1:-600} ))
  while (( $(date +%s) < end )); do
    printf '%s folder_bytes=%s files=%s eno1_rx=%s prefix_procs=%s\n' "$(date '+%T')" \
      "$(du -sb "$FOLDER" 2>/dev/null | cut -f1)" "$(find "$FOLDER" -type f 2>/dev/null | wc -l)" \
      "$(cat /sys/class/net/eno1/statistics/rx_bytes)" "$(prefix_count)"
    sleep 15
  done
}

agent_tree() {  # the Agent root in the prefix: what is there and how big, to see a download
  echo "$(now) Agent root: $(du -sb "$AGENT" 2>/dev/null | cut -f1) bytes; Agent.*/data: $(du -sb "$AGENT"/Agent.*/data 2>/dev/null | awk '{s+=$1} END {print s+0}') bytes"
  ls "$AGENT" | tr '\n' ' '; echo
}

agent_log() {  # Blizzard's own Agent logs, one set per start (UTC stamps in the names)
  local d="$AGENT/Agent.9886/Logs"
  echo "$(now) Agent logs in Agent.9886/Logs: $(ls "$d" 2>/dev/null | wc -l) files, $(du -sb "$d" 2>/dev/null | cut -f1) bytes"
  echo "  newest stamp: $(ls "$d" 2>/dev/null | sed -E 's/^Agent-([0-9T]{15}).*/\1/' | sort -u | tail -1)"
  ls -la --time-style=long-iso "$d" | tail -n 12
}

for cmd in "$@"; do
  case "$cmd" in
    procs) prefix_procs ;;
    wow) wow_procs ;;
    mailbox) mailbox ;;
    state) state ;;
    free) free ;;
    folder) folder ;;
    mkfolder) mkfolder ;;
    net) net ;;
    rx) rx ;;
    sampler) sampler "${SECONDS_TO_SAMPLE:-600}" ;;
    agent_tree) agent_tree ;;
    agent_log) agent_log ;;
    *) echo "unknown probe $cmd"; exit 2 ;;
  esac
done
