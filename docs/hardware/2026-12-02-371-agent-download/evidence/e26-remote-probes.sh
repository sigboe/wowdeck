#!/usr/bin/env bash
# Remote probes on kaptan for the E-2x rows (2026-12-03):
#   WOW_FOLDER='<WoW folder>' bash -s <command> [<command>…]
# Read-only unless named below. No token is ever printed: the helper's state
# file is read for its shape only, and the Agent's own logs are read through
# e24-agent-progress.py, which drops and masks secrets on the device.
# Changes: mkfolder (an empty test folder under ~/Games), rmdir_empty,
#   mv <new path>, del_exe, kill_agent, kill_loop <max s>, kill_loop_stop,
#   fire <name> (a trigger file), watch <name> (waits for the trigger, then
#   runs the script /tmp/wowdeck-e2x/<name>.sh), sampler <seconds>,
#   empty_folder, killloop_start|status|stop <name> (the 2026-12-03 rerun's
#   kill loop), agent_pids_short.
set -u
APPID=3988958903
FIX="$HOME/.local/share/Steam/steamapps/compatdata/$APPID"
AGENT="$FIX/pfx/drive_c/ProgramData/Battle.net/Agent"
FOLDER="${WOW_FOLDER:-}"
WORK=/tmp/wowdeck-e2x
mkdir -p "$WORK"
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

agent_pids() {  # Blizzard's Agent processes (pid, start time)
  local out
  out=$(ps -eo pid,lstart,args | grep -E 'Agent\.exe' | grep -v grep | cut -c1-200)
  [ -n "$out" ] && echo "$out" || echo "$(now) Agent processes: []"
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

free() {  # the space ~/Games is on
  echo "$(now) free space on $HOME/Games:"
  df -h "$HOME/Games" | sed 's/^/  /'
  df -B1 "$HOME/Games" | sed 's/^/  /'
  echo "  filesystem: $(df --output=source "$HOME/Games" | tail -1)"
}

ls_dir() {  # ls_dir <path>: top level, size and file count
  local d="$1"
  if [ -d "$d" ]; then
    echo "$(now) folder $d: exists; size: $(du -sb "$d" | cut -f1) bytes; files: $(find "$d" -type f | wc -l); top-level entries: $(find "$d" -mindepth 1 -maxdepth 1 | wc -l)"
    stat --format='  inode %i  mtime %y' "$d"
    ls -la --time-style=long-iso "$d" | tail -n +2
  else
    echo "$(now) folder $d: absent"
  fi
}
folder() { ls_dir "$FOLDER"; }
games() {  # ~/Games: what is there
  echo "$(now) $HOME/Games:"; ls -la --time-style=long-iso "$HOME/Games" | tail -n +2
}
mkfolder() { mkdir "$FOLDER" && echo "$(now) created empty folder $FOLDER"; }
rmdir_empty() { rmdir "$FOLDER" && echo "$(now) removed empty folder $FOLDER"; }
mv() { mv -- "$FOLDER" "$1" && echo "$(now) renamed $FOLDER -> $1"; }

exe_by_readdir() {  # the client's WowClassic.exe as readdir lists it (exact name), or nothing
  ( cd "$FOLDER/_classic_era_" 2>/dev/null && find . -maxdepth 1 -iname 'wowclassic.exe' -printf '%f|%s|%i\n' ) 2>/dev/null | head -1
}
era() {  # the client folder in the WoW folder
  ls_dir "$FOLDER/_classic_era_"
  local e; e=$(exe_by_readdir)
  if [ -n "$e" ]; then echo "  WoWClassic.exe: present by readdir ($(echo "$e" | cut -d'|' -f2) bytes, inode $(echo "$e" | cut -d'|' -f3))"; else echo "  WoWClassic.exe: absent by readdir"; fi
  ( cd "$FOLDER/_classic_era_" 2>/dev/null && stat --format='  stat WowClassic.exe: %F %s' WowClassic.exe ) 2>&1 | sed 's/^/  /' | tail -1
}
del_exe() {  # delete _classic_era_/WoWClassic.exe by its readdir name, relatively; verify by readdir and stat
  local e name
  e=$(exe_by_readdir); name=${e%%|*}
  if [ -z "$e" ]; then echo "$(now) del_exe: no WowClassic.exe in $FOLDER/_classic_era_ by readdir"; ls -la --time-style=long-iso "$FOLDER/_classic_era_" | head -14; return 1; fi
  echo "$(now) before: $e"
  ( cd "$FOLDER/_classic_era_" && rm -f -- "./$name" ); echo "$(now) rm exit $? on ./$name"
  e=$(exe_by_readdir)
  if [ -n "$e" ]; then echo "$(now) STILL LISTED by readdir: $e"; ( cd "$FOLDER/_classic_era_" && find . -maxdepth 1 -iname 'wowclassic.exe' -delete ); e=$(exe_by_readdir); fi
  [ -z "$e" ] && echo "$(now) deleted $FOLDER/_classic_era_/$name: absent by readdir" || echo "$(now) delete FAILED: $e"
  ( cd "$FOLDER/_classic_era_" && stat --format='  stat WowClassic.exe after: %F %s' WowClassic.exe ) 2>&1 | tail -1
}

net() {  # bytes received and sent per interface
  local f
  echo "$(now) network bytes:"
  for f in /sys/class/net/*/statistics/rx_bytes; do
    i=${f#/sys/class/net/}; i=${i%/statistics/rx_bytes}
    echo "  $i rx=$(cat "$f") tx=$(cat "/sys/class/net/$i/statistics/tx_bytes")"
  done
}
netdelta() {  # netdelta <seconds>: bytes received on every interface over a span
  local secs="${1:-10}" a=() b=() i f out
  for f in /sys/class/net/*/statistics/rx_bytes; do a+=("$(cat "$f")"); done
  sleep "$secs"
  for f in /sys/class/net/*/statistics/rx_bytes; do b+=("$(cat "$f")"); done
  echo "$(now) bytes received over ${secs} s:"
  i=0; for f in /sys/class/net/*/statistics/rx_bytes; do
    n=${f#/sys/class/net/}; n=${n%/statistics/rx_bytes}
    echo "  $n rx $(( b[$i] - a[$i] )) ($(( (b[$i] - a[$i]) / secs )) B/s)"; i=$((i + 1)); done
  out=$(ps -eo pid,args | grep -i -E 'Wow\.exe|WowClassic|Battle\.net|Agent\.exe|cscript|wineserver|gamescope --backend' | grep -v grep | cut -c1-200)
  [ -n "$out" ] && echo "$out" || echo "  WoW, Battle.net, Agent, cscript, wineserver, headless gamescope processes: []"
}

sampler() {  # sampler <seconds>: one line every 10 s: time, folder bytes, files, eno1 rx, prefix processes; stops at <seconds> or $WORK/sampler.stop
  local end=$(( $(date +%s) + ${1:-600} ))
  rm -f "$WORK/sampler.stop"
  while (( $(date +%s) < end )) && [ ! -e "$WORK/sampler.stop" ]; do
    printf '%s folder_bytes=%s files=%s eno1_rx=%s prefix_procs=%s\n' "$(date '+%T')" \
      "$(du -sb "$FOLDER" 2>/dev/null | cut -f1)" "$(find "$FOLDER" -type f 2>/dev/null | wc -l)" \
      "$(cat /sys/class/net/eno1/statistics/rx_bytes)" "$(prefix_count)"
    sleep 10
  done
  echo "$(now) sampler end"
}
sampler_stop() { touch "$WORK/sampler.stop"; echo "$(now) sampler stop asked"; }

agent_tree() {  # the Agent root in the prefix
  echo "$(now) Agent root: $(du -sb "$AGENT" 2>/dev/null | cut -f1) bytes; Agent.*/data: $(du -sb "$AGENT"/Agent.*/data 2>/dev/null | awk '{s+=$1} END {print s+0}') bytes"
  ls "$AGENT" | tr '\n' ' '; echo
}

agent_log() {  # Blizzard's own Agent logs: the stamps (UTC) newer than a time, if given
  local d="$AGENT/Agent.9886/Logs"
  echo "$(now) Agent logs in Agent.9886/Logs: $(ls "$d" 2>/dev/null | wc -l) files, $(du -sb "$d" 2>/dev/null | cut -f1) bytes"
  if [ -n "${1:-}" ]; then
    echo "  stamps with files newer than $1: $(find "$d" -name 'Agent-*.log' -newermt "$1" | sed -E 's#.*/Agent-([0-9T]{15})\.log$#\1#' | sort -u | tr '\n' ' ')"
  fi
  echo "  newest stamp: $(ls "$d" 2>/dev/null | sed -E 's/^Agent-([0-9T]{15}).*/\1/' | sort -u | tail -1)"
}

bnet_folder() {  # Battle.net's folder and launcher in the prefix
  local b="$FIX/pfx/drive_c/Program Files (x86)/Battle.net"
  ls_dir "$b" | head -4
  [ -f "$b/Battle.net Launcher.exe" ] && echo "  Battle.net Launcher.exe: present" || echo "  Battle.net Launcher.exe: ABSENT"
  [ -f "$FIX/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.dat" ] && echo "  Agent.dat: present ($(cat "$FIX/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.dat"))" || echo "  Agent.dat: ABSENT"
}

state_json() {  # WoWDeck's state file: the installWowDownload entry only
  python3 - <<'EOF'
import json, os, time
p = '/var/lib/decky-loader/data/wowdeck/state.json'
s = json.load(open(p))
d = s.get('installWowDownload')
print(time.strftime('%F %T'), 'state.json installWowDownload:', 'ABSENT' if d is None else json.dumps(d, separators=(',', ':')))
EOF
}

reg_grep() {  # does the prefix's system.reg name the WoW folder?
  local f="$FIX/pfx/system.reg" n
  n=$(grep -a -c -F "$FOLDER" "$f" 2>/dev/null)
  echo "$(now) system.reg lines naming $FOLDER: ${n:-0}"
  [ "${n:-0}" != 0 ] && grep -a -n -F "$FOLDER" "$f" | cut -c1-260 | head -20
  n=$(grep -a -c -i 'World of Warcraft' "$f" 2>/dev/null)
  echo "  lines naming any 'World of Warcraft': ${n:-0}"
  grep -a -n -i -E 'InstallPath|InstallLocation|ProgramWorldOfWarcraft|Uninstall\\\\World of Warcraft' "$f" | cut -c1-220 | head -12
}

kill_agent() { pkill -9 -f 'Agent.exe --internalclienttools'; echo "$(now) pkill -9 Agent.exe exit $?"; }

kill_loop() {  # kill_loop <max seconds>: kill the Agent every second in the background, until the time or kill_loop_stop
  cat > "$WORK/killloop.sh" <<'EOF'
#!/usr/bin/env bash
end=$(( $(date +%s) + ${1:-600} )); n=0
while (( $(date +%s) < end )) && [ ! -e /tmp/wowdeck-e2x/killloop.stop ]; do
  pkill -9 -f 'Agent.exe --internalclienttools' && n=$((n + 1))
  sleep 1
done
echo "$(date '+%F %T.%N') kill loop ended after $n kills"
EOF
  rm -f "$WORK/killloop.stop" "$WORK/killloop.out"
  setsid nohup bash "$WORK/killloop.sh" "${1:-600}" > "$WORK/killloop.out" 2>&1 < /dev/null &
  echo $! > "$WORK/killloop.pid"
  echo "$(now) kill loop started: pid $(cat "$WORK/killloop.pid"), at most ${1:-600} s"
}

kill_loop_stop() {
  local pid
  touch "$WORK/killloop.stop"
  if [ -f "$WORK/killloop.pid" ]; then
    pid=$(cat "$WORK/killloop.pid")
    for i in $(seq 40); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid"
    echo "$(now) kill loop stopped (pid $pid)"
  fi
  cat "$WORK/killloop.out" 2>/dev/null
}

fire() { touch "$WORK/go-$1"; echo "$(now) fired $1"; }

watch() {  # watch <name>: wait for fire <name> (up to 40 min), then run $WORK/<name>.sh and print its output
  local name="$1" end=$(( $(date +%s) + 2400 ))
  rm -f "$WORK/go-$name"
  while [ ! -e "$WORK/go-$name" ] && (( $(date +%s) < end )); do sleep 0.25; done
  if [ ! -e "$WORK/go-$name" ]; then echo "$(now) watch $name: nothing fired in 40 min"; return 1; fi
  echo "$(now) watch $name: fired; running $WORK/$name.sh"
  bash "$WORK/$name.sh"
  echo "$(now) watch $name: done, exit $?"
}

put() {  # put <name>: save the script on stdin as $WORK/<name>.sh
  cat > "$WORK/$1.sh"; echo "saved $WORK/$1.sh ($(wc -c < "$WORK/$1.sh") bytes)"
}

steam() {  # Steam's process and its CEF port, on the device
  echo "$(now) steam processes:"; ps -eo pid,lstart,args | grep -E '/steam( |$)|steamwebhelper' | grep -v grep | cut -c1-140 | head -6
  echo "  CEF 8080 on the device: $(curl -s -m 3 http://localhost:8080/json/version | head -c 80)"
}

shot() {  # a full gamescope compositor screenshot (SIGUSR2), as the earlier runs took it
  local pid new
  pid=$(for p in /proc/[0-9]*; do
    tr '\0' ' ' < "$p/cmdline" 2>/dev/null | grep -q -E '/bin/gamescope --generate-drm-mode' && echo "${p#/proc/}"
  done | head -1)
  [ -z "$pid" ] && { echo "$(now) gamescope compositor: not found"; return 1; }
  kill -USR2 "$pid" && sleep 1.5
  new=$(ls -t /tmp/gamescope_*.avif 2>/dev/null | head -1)
  echo "$(now) screenshot: $new"
}
rm_shot() { rm -f "$1" && echo "$(now) removed $1 on the device"; }
reg_install() {  # the registry entries that name a World of Warcraft install
  local f="$FIX/pfx/system.reg"
  grep -a -n -i -E 'InstallPath|InstallLocation|DisplayIcon' "$f" | grep -i -E 'warcraft|battle' | cut -c1-240 | head -12
  echo "$(now) 'World of Warcraft' keys in system.reg: $(grep -a -c -i 'World of Warcraft' "$f")"
}

cleanup_work() { rm -f "$WORK"/go-* "$WORK"/*.sh "$WORK"/killloop.* "$WORK/sampler.stop"; ls "$WORK" | tr '\n' ' '; echo "$(now) work folder cleaned"; }

killloop_start() {  # killloop_start <name> <max s>: a detached loop on the device that kills the fixture prefix's Agent every second
  # The script runs from a file, so pgrep never matches its own shell's command line (the
  # regression plan's inline `while …; do pkill -f …; done` sent as `ssh host "…"` would
  # kill its own parent shell with the first kill). Its stop file is unique to <name> and
  # removed first: the earlier run's loop saw a stale killloop.stop from another attempt
  # and ended at once. Only an Agent whose environment names the fixture prefix is killed.
  # One line per kill goes to $WORK/<name>.out.
  local name="$1" max="${2:-480}"
  cat > "$WORK/$name.sh" <<EOF
#!/usr/bin/env bash
WORK=$WORK; NAME=$name; APPID=$APPID
rm -f "\$WORK/\$NAME.stop"
end=\$(( \$(date +%s) + $max )); n=0
echo "\$(date '+%F %T.%N') loop pid \$\$ started: kills the fixture prefix's Agent every second, at most $max s, until \$WORK/\$NAME.stop"
while (( \$(date +%s) < end )) && [ ! -e "\$WORK/\$NAME.stop" ]; do
  for pid in \$(pgrep -f 'Agent.exe --internalclienttools'); do
    if tr '\\0' '\\n' < "/proc/\$pid/environ" 2>/dev/null | grep -q -E "^(STEAM_COMPAT_DATA_PATH|WINEPREFIX)=.*\$APPID"; then
      if kill -9 "\$pid" 2>/dev/null; then n=\$((n + 1)); echo "\$(date '+%F %T.%N') killed Agent pid \$pid (kill \$n)"; fi
    fi
  done
  sleep 1
done
echo "\$(date '+%F %T.%N') loop ended after \$n kills"
EOF
  rm -f "$WORK/$name.out" "$WORK/$name.stop"
  setsid nohup bash "$WORK/$name.sh" > "$WORK/$name.out" 2>&1 < /dev/null &
  echo $! > "$WORK/$name.pid"
  sleep 0.3
  echo "$(now) kill loop $name started: pid $(cat "$WORK/$name.pid") alive=$(kill -0 "$(cat "$WORK/$name.pid")" 2>/dev/null && echo yes || echo NO), at most $max s; script $WORK/$name.sh"
}
killloop_status() {  # killloop_status <name>: the loop's pid alive? its log so far
  local name="$1" pid
  pid=$(cat "$WORK/$name.pid" 2>/dev/null) || { echo "$(now) kill loop $name: no pid file"; return 1; }
  echo "$(now) kill loop $name: pid $pid alive=$(kill -0 "$pid" 2>/dev/null && echo yes || echo no), stop file $([ -e "$WORK/$name.stop" ] && echo present || echo absent)"
  cat "$WORK/$name.out" 2>/dev/null
}
killloop_stop() {  # killloop_stop <name>: ask the loop to stop, wait for it, print its log
  local name="$1" pid i
  pid=$(cat "$WORK/$name.pid" 2>/dev/null) || { echo "$(now) kill loop $name: no pid file"; cat "$WORK/$name.out" 2>/dev/null; return 1; }
  touch "$WORK/$name.stop"
  for i in $(seq 40); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
  kill -0 "$pid" 2>/dev/null && kill -9 "$pid"
  echo "$(now) kill loop $name stopped (pid $pid)"
  cat "$WORK/$name.out" 2>/dev/null
}
agent_pids_short() {  # the Agent processes of the fixture prefix: pid and start time
  local p pid out=""
  for p in /proc/[0-9]*; do
    pid=${p#/proc/}
    if tr '\0' ' ' < "$p/cmdline" 2>/dev/null | grep -q 'Agent.exe --internalclienttools' && tr '\0' '\n' < "$p/environ" 2>/dev/null | grep -q -E "^(STEAM_COMPAT_DATA_PATH|WINEPREFIX)=.*$APPID"; then
      out+="$(now) fixture Agent: pid $pid started $(ps -o lstart= -p "$pid")"$'\n'
    fi
  done
  [ -n "$out" ] && printf '%s' "$out" || echo "$(now) fixture Agent: []"
}
empty_folder() {  # remove everything inside the WoW folder (a test folder under ~/Games)
  [ -d "$FOLDER" ] || { echo "$(now) $FOLDER: absent"; return 1; }
  find "$FOLDER" -mindepth 1 -delete; echo "$(now) emptied $FOLDER: $(find "$FOLDER" -mindepth 1 | wc -l) entries left"
}

agent_progress() {  # the newest Agent log's last progress (0..1) and the file's stamp
  local f p
  f=$(ls -t "$AGENT/Agent.9886/Logs"/Agent-*.log 2>/dev/null | head -1)
  p=$(grep -a '"progress"' "$f" 2>/dev/null | tail -1 | sed -E 's/.*"progress": *([0-9.eE+-]+).*/\1/')
  echo "$(now) newest Agent log $(basename "$f" 2>/dev/null): last progress ${p:-none}"
}
watch_percent_start() {  # watch_percent_start <name> <percent>: detached; runs $WORK/<name>.sh once the newest Agent log's progress reaches <percent>
  local name="$1" pct="$2"
  [ -s "$WORK/$name.sh" ] || { echo "$(now) watcher $name: no script $WORK/$name.sh"; return 1; }
  cat > "$WORK/$name.watch.sh" <<EOF
#!/usr/bin/env bash
WORK=$WORK; LOGS=$AGENT/Agent.9886/Logs; name=$name; pct=$pct
while :; do
  f=\$(ls -t "\$LOGS"/Agent-*.log 2>/dev/null | head -1)
  p=\$(grep -a '"progress"' "\$f" 2>/dev/null | tail -1 | sed -E 's/.*"progress": *([0-9.eE+-]+).*/\1/')
  if [ -n "\$p" ] && awk -v p="\$p" -v c="\$pct" 'BEGIN { exit !(p + 0 >= c / 100) }'; then
    echo "\$(date '+%F %T.%N') progress \$p reached \$pct % in \$(basename "\$f"): running \$WORK/\$name.sh"
    WOW_FOLDER="$FOLDER" bash "\$WORK/\$name.sh"; echo "\$(date '+%F %T.%N') \$name done, exit \$?"; break
  fi
  [ -e "\$WORK/\$name.cancel" ] && { echo "\$(date '+%F %T.%N') cancelled before it fired"; break; }
  sleep 1
done
EOF
  rm -f "$WORK/$name.out" "$WORK/$name.cancel"
  setsid nohup bash "$WORK/$name.watch.sh" > "$WORK/$name.out" 2>&1 < /dev/null &
  echo $! > "$WORK/$name.pid"
  echo "$(now) watcher $name started: pid $!, waits for the newest Agent log's progress to reach $pct %, then runs $WORK/$name.sh (WOW_FOLDER set)"
}
watch_status() {  # watch_status <name>: watcher alive? its log so far
  local name="$1" pid
  pid=$(cat "$WORK/$name.pid" 2>/dev/null) || { echo "$(now) watcher $name: no pid file"; cat "$WORK/$name.out" 2>/dev/null; return 1; }
  echo "$(now) watcher $name: pid $pid alive=$(kill -0 "$pid" 2>/dev/null && echo yes || echo no)"
  cat "$WORK/$name.out" 2>/dev/null
}
watch_cancel() {  # watch_cancel <name>: stop a watcher that has not fired
  local name="$1" pid
  touch "$WORK/$name.cancel"; pid=$(cat "$WORK/$name.pid" 2>/dev/null) && kill "$pid" 2>/dev/null
  echo "$(now) watcher $name cancelled"; cat "$WORK/$name.out" 2>/dev/null
}

while [ $# -gt 0 ]; do
  cmd=$1
  case "$cmd" in
    procs) prefix_procs ;;
    count) prefix_count ;;
    agent_pids) agent_pids ;;
    wow) wow_procs ;;
    mailbox) mailbox ;;
    state) state ;;
    free) free ;;
    folder) folder ;;
    games) games ;;
    mkfolder) mkfolder ;;
    rmdir_empty) rmdir_empty ;;
    era) era ;;
    del_exe) del_exe ;;
    net) net ;;
    sampler) sampler "${SECONDS_TO_SAMPLE:-600}" ;;
    sampler_stop) sampler_stop ;;
    agent_tree) agent_tree ;;
    agent_log) agent_log "${LOG_SINCE:-}" ;;
    bnet_folder) bnet_folder ;;
    state_json) state_json ;;
    reg_grep) reg_grep ;;
    kill_agent) kill_agent ;;
    kill_loop) kill_loop "${SECONDS_TO_SAMPLE:-600}" ;;
    kill_loop_stop) kill_loop_stop ;;
    steam) steam ;;
    shot) shot ;;
    rm_shot) rm_shot "$2"; shift ;;
    mvpath) mv -- "$FOLDER" "$2" && echo "$(now) moved $FOLDER -> $2"; shift ;;
    rmpath) rm -rf -- "$2" && echo "$(now) removed $2"; shift ;;
    reg_install) reg_install ;;
    cleanup_work) cleanup_work ;;
    killloop_start) killloop_start "$2" "$3"; shift 2 ;;
    watch_percent_start) watch_percent_start "$2" "$3"; shift 2 ;;
    watch_status) watch_status "$2"; shift ;;
    watch_cancel) watch_cancel "$2"; shift ;;
    agent_progress) agent_progress ;;
    killloop_status) killloop_status "$2"; shift ;;
    killloop_stop) killloop_stop "$2"; shift ;;
    agent_pids_short) agent_pids_short ;;
    empty_folder) empty_folder ;;
    mv) mv "$2"; shift ;;
    fire) fire "$2"; shift ;;
    watch) watch "$2"; shift ;;
    put) put "$2"; shift ;;
    *) echo "unknown probe $cmd"; exit 2 ;;
  esac
  shift
done
