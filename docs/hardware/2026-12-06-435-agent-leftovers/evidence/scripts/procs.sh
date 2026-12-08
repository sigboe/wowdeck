# List the processes whose prefix is on the card (any label), with their prefix variables.
# Only processes owned by the SSH user are scanned, so nothing unreadable is touched.
for pid in $(pgrep -u sigurdb); do
  env=$({ tr '\0' '\n' < "/proc/$pid/environ"; } 2>/dev/null | grep -E '^(STEAM_COMPAT_DATA_PATH|WINEPREFIX)=' | tr '\n' ' ')
  case "$env" in *WoWCard*) printf '%s\t%s\t%s\n' "$pid" "$(cat "/proc/$pid/comm" 2>/dev/null)" "$env";; esac
done
echo "procs-scan-done"
ps -eo pid,comm,args | grep -E "[A]gent\.exe|[B]attle\.net\.exe|[W]ow[A-Za-z_]*\.exe|[w]ineserver" | cut -c1-200
echo "wine-procs-done"
