#!/usr/bin/env bash
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e27; LOG="$EV/e27-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e27'
log "== post =="
bash "$K/post.sh" e27 "$(cat $K/.e27-start)" 2>&1 | grep -E '07:4[2-9]|07:5|token|stamps|HTTP|POST|occur|match' | cut -c1-260 | tee -a "$LOG"
log "== cleanup =="
cleanup_installations "$FOLDER"; stop_helper; rm_folder "$FOLDER"
r "$FOLDER" games procs mailbox | cut -c1-200 | tee -a "$LOG"
