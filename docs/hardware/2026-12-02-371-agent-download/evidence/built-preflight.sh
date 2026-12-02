#!/usr/bin/env bash
# Read-only pre-flight on kaptan. Prints state only; changes nothing.
set -u
FIX="$HOME/.local/share/Steam/steamapps/compatdata/3988958903"
echo "device time: $(date '+%F %T %Z')  host: $(hostname)"
echo "uptime: $(uptime -p 2>/dev/null)"
echo "session: $(loginctl list-sessions --no-legend 2>/dev/null | head -3 | tr '\n' ';')"
echo "--- WoW / Battle.net / Agent / helper processes (any prefix) ---"
ps -eo pid,etimes,args | grep -i -E 'Wow\.exe|WowClassic|World of Warcraft|Battle\.net|Agent\.exe|cscript|wineserver|gamescope' | grep -v grep || echo "(none)"
echo "--- processes in the fixture prefix (STEAM_COMPAT_DATA_PATH or WINEPREFIX names it) ---"
found=0
for p in /proc/[0-9]*; do
  pid=${p#/proc/}
  env=$(cat "$p/environ" 2>/dev/null | tr '\0' '\n' | grep -E '^(STEAM_COMPAT_DATA_PATH|WINEPREFIX)=' || true)
  if [ -n "$env" ] && printf '%s' "$env" | grep -q "3988958903"; then
    found=1; echo "pid $pid: $(tr '\0' ' ' < "$p/cmdline" 2>/dev/null | cut -c1-160)"
  fi
done
[ "$found" = 0 ] && echo "[]"
echo "--- fixture prefix ---"
[ -d "$FIX/pfx/drive_c/Program Files (x86)/Battle.net" ] && echo "Battle.net folder: present" || echo "Battle.net folder: MISSING"
ls -d "$FIX"/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.*/Agent.exe 2>/dev/null || echo "Agent.exe: MISSING"
echo "Agent.dat: $(cat "$FIX/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.dat" 2>/dev/null || echo MISSING)"
[ -e "$FIX/wowdeck-agent" ] && echo "mailbox wowdeck-agent: PRESENT (unexpected)" || echo "mailbox wowdeck-agent: absent"
ls "$FIX" | tr '\n' ' '; echo
echo "--- Nix ELF loader for the engine ---"
ls /nix/store/pqyiidz5mi73wv5f91d48s9plcqyj5bz-glibc-2.44-57/lib/ld-linux-x86-64.so.2 >/dev/null 2>&1 && echo "loader: present" || echo "loader: MISSING"
echo "--- installed build ---"
sha256sum /var/lib/decky-loader/plugins/wowdeck/bin/wowdeck-x86_64 /var/lib/decky-loader/plugins/wowdeck/dist/index.js /var/lib/decky-loader/plugins/wowdeck/main.py 2>&1
echo "engine process: $(ps -eo pid,etimes,args | grep -E 'plugins/wowdeck/bin/wowdeck-x86_64' | grep -v grep | cut -c1-120 || true)"
echo "--- gamescope ---"
for p in /proc/[0-9]*; do
  [ "$(cat "$p/comm" 2>/dev/null)" = "gamescope" ] && echo "pid ${p#/proc/}: $(tr '\0' ' ' < "$p/cmdline" 2>/dev/null | cut -c1-200)"
done
echo "--- ~/Games ---"
if [ -d "$HOME/Games" ]; then echo "exists"; ls -la "$HOME/Games" | head -20; else echo "MISSING"; fi
echo "--- engine logs ---"
ls -la --time-style=long-iso /var/lib/decky-loader/logs/wowdeck/ | tail -5
echo "--- network counters (rx/tx bytes, all interfaces) ---"
awk '{s[$1]+=$2} END {for (i in s) printf "%s %s\n", i, s[i]}' <(for f in /sys/class/net/*/statistics/rx_bytes; do echo "${f#/sys/class/net/} $(cat "$f")"; done | sed 's#/statistics/rx_bytes##')
