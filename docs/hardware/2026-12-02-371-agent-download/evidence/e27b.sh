#!/usr/bin/env bash
# E-27 part B: Steam restart, installations.list, Find WoW (installations.detect)
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e27; LOG="$EV/e27-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e27'
log "== E-27 part B $(date '+%F %T'): Steam restart =="
r "$FOLDER" steam | tee -a "$LOG"
echo "SteamClient.User.StartRestart(false); 'restart asked'" > "$K/.restart.js"
cef 20000 "$K/.restart.js" | tee -a "$LOG"
sleep 20
echo "JSON.stringify({ok:typeof DeckyBackend!=='undefined'})" > "$K/.decky.js"
wait_expr "$K/.decky.js" '"ok":true' 240 5 | tee -a "$LOG"
r "$FOLDER" steam | tee -a "$LOG"
sleep 10
for i in 1 2 3 4 5 6 7 8 9 10; do out=$(rpc installations.list '{}' 30000) && grep -q installations <<<"$out" && break; sleep 6; done
echo "$out" > "$EV/e27-installations-after-restart.json"; cut -c1-200 <<<"$out" | tee -a "$LOG"
rpc linkedGames.get '{}' 60000 | tee "$EV/e27-linked-after-restart.json" | cut -c1-600 | tee -a "$LOG"
log "== Find WoW =="
rpc installations.detect '{}' 120000 > "$EV/e27-detect.json"; cut -c1-200 "$EV/e27-detect.json" | tee -a "$LOG"
rpc installations.list '{}' 60000 > "$EV/e27-installations-after-detect.json"
rpc linkedGames.get '{}' 60000 | tee "$EV/e27-linked-after-detect.json" | cut -c1-600 | tee -a "$LOG"
for f in installations-after installations-after-restart detect installations-after-detect; do
  node -e 'const o=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const l=(o.r.installations||o.r.result&&o.r.result.installations)||[];const m=l.filter(i=>i.path.includes("wowdeck-e27"));console.log(process.argv[2],"restored="+(o.r.restored??"-"),"total="+l.length,"e27="+m.length,JSON.stringify(m.map(i=>[i.id,i.path,i.availability,i.source,i.steamGames])))' "$EV/e27-$f.json" "$f" | tee -a "$LOG"
done
log "== E-27 part B end $(date '+%F %T') =="
