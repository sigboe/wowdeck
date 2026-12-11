#!/usr/bin/env bash
# Remote probes on kaptan for the E-22/E-23 run:  bash -s <command> [<command>…]
# Read-only except `shot` (SIGUSR2 to the compositor, as the earlier run did),
# `mkfolder` and `rmfolder` (the E-23 test folder, removed only when empty).
# No token is ever printed: the helper's state file is read for its shape only.
set -u
APPID=3988958903
FIX="$HOME/.local/share/Steam/steamapps/compatdata/$APPID"
AGENT="$FIX/pfx/drive_c/ProgramData/Battle.net/Agent"
FOLDER="$HOME/Games/wowdeck-e23-form-test"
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

shot() {  # a full gamescope compositor screenshot: SIGUSR2 to the compositor
  local pid new
  pid=$(for p in /proc/[0-9]*; do
    tr '\0' ' ' < "$p/cmdline" 2>/dev/null | grep -q -E '/bin/gamescope --generate-drm-mode' && echo "${p#/proc/}"
  done | head -1)
  [ -z "$pid" ] && { echo "$(now) gamescope compositor: not found"; return 1; }
  echo "$(now) gamescope compositor pid $pid: $(tr '\0' ' ' < "/proc/$pid/cmdline" | cut -c1-160)"
  kill -USR2 "$pid" && sleep 1.5
  new=$(ls -t /tmp/gamescope_*.avif 2>/dev/null | head -1)
  echo "$(now) screenshot requested: $new"
}

folder() {  # the E-23 test folder
  if [ -d "$FOLDER" ]; then
    echo "$(now) folder $FOLDER: exists; entries other than . and ..: $(find "$FOLDER" -mindepth 1 | wc -l); size: $(du -sb "$FOLDER" | cut -f1) bytes"
    stat --format='  inode %i  mtime %y' "$FOLDER"
    find "$FOLDER" -mindepth 1 | head -20
  else
    echo "$(now) folder $FOLDER: absent"
  fi
}

mkfolder() { mkdir "$FOLDER" && echo "$(now) created empty folder $FOLDER"; }
rmfolder() { rmdir "$FOLDER" && echo "$(now) removed empty folder $FOLDER"; }

net() {  # bytes received and sent per interface
  local f
  echo "$(now) network bytes:"
  for f in /sys/class/net/*/statistics/rx_bytes; do
    i=${f#/sys/class/net/}; i=${i%/statistics/rx_bytes}
    echo "  $i rx=$(cat "$f") tx=$(cat "/sys/class/net/$i/statistics/tx_bytes")"
  done
}

agent_tree() {  # the Agent root in the prefix: what is there and how big, to see a download
  echo "$(now) Agent root: $(du -sb "$AGENT" 2>/dev/null | cut -f1) bytes; Agent.*/data: $(du -sb "$AGENT"/Agent.*/data 2>/dev/null | awk '{s+=$1} END {print s+0}') bytes"
  ls "$AGENT" | tr '\n' ' '; echo
}

recent_files() {  # files under the prefix changed in the last $1 minutes (default 10), biggest first
  local mins="${1:-10}"
  echo "$(now) files under the prefix changed in the last $mins minutes: $(find "$FIX" -type f -mmin "-$mins" 2>/dev/null | wc -l); of those over 1 MB:"
  find "$FIX" -type f -mmin "-$mins" -size +1M -printf '  %s bytes  %TY-%Tm-%Td %TH:%TM:%.2TS  %p\n' 2>/dev/null | sort -rn | head -12 | sed "s#$FIX#<compatdata>/#"
}

agent_log() {  # Blizzard's own Agent logs, one set per start (UTC stamps in the names)
  echo "$(now) Agent logs in Agent.9886/Logs: $(ls "$AGENT/Agent.9886/Logs" 2>/dev/null | wc -l) files, $(du -sb "$AGENT/Agent.9886/Logs" 2>/dev/null | cut -f1) bytes"
}

for cmd in "$@"; do
  case "$cmd" in
    procs) prefix_procs ;;
    wow) wow_procs ;;
    mailbox) mailbox ;;
    state) state ;;
    shot) shot ;;
    folder) folder ;;
    mkfolder) mkfolder ;;
    rmfolder) rmfolder ;;
    net) net ;;
    agent_tree) agent_tree ;;
    recent_files) recent_files "${MINUTES:-10}" ;;
    agent_log) agent_log ;;
    *) echo "unknown probe $cmd"; exit 2 ;;
  esac
done
