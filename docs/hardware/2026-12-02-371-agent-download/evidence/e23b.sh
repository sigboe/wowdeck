#!/usr/bin/env bash
# E-23 recheck on b94b33d: the install form now carries an `estimating` flag.
# Agent start, then install.form for wow_classic_era and an empty test folder:
# twice at once, then every 2 s until estimating is false (at most 60 s).
# Every call is RPC through the plugin's rpc over tunnel2; SSH supplies the
# folder, the prefix and the engine log.
set -uo pipefail
source /tmp/opencode/wowdeck-370-kaptan/e2x-lib.sh
PFX=e23b; LOG="$EV/e23b-run.log"; FOLDER='/home/sigurdb/Games/wowdeck-e23b-form-test'
: > "$LOG"
"$K/deck" down 2>&1 | stamp | tee -a "$LOG"
tunnel | stamp | tee -a "$LOG"
ctl_up | stamp | tee -a "$LOG"
log "== before: the prefix idle, the test folder absent, no helper =="
r "$FOLDER" games procs mailbox wow | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
T0=$(ms)
rpc install.agentStart '{"appId":3988958903}' 120000 | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
log "== the form: twice at once, then every 2 s until estimating is false (at most 60 s) =="
cat > "$K/e23b-forms.js" <<'EOF'
(async()=>{const out=[];const t0=Date.now();const call=()=>DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.form',{versionUid:'wow_classic_era',folder:'/home/sigurdb/Games/wowdeck-e23b-form-test'});
const pick=r=>{const f=r&&r.result&&r.result.form;return f?{error:r.error??null,needsUpTo:f.needsUpTo,estimating:f.estimating,languages:f.languages,minSpec:f.minSpec,folder:f.folder,versionUid:f.versionUid}:r};
const one=async(read,label)=>{const at=new Date().toISOString();const ms=Date.now();let a;try{a=pick(await call())}catch(e){a={__error:String(e)}}out.push({at,...label,ms:Date.now()-ms,after_s:+((Date.now()-t0)/1000).toFixed(1),read,form:a});return a};
await one(1,{first:true});await one(2,{});
for(let i=3;Date.now()-t0<60000;i++){await new Promise(r=>setTimeout(r,2000));const a=await one(i,{});if(a&&a.estimating===false)break;}
return JSON.stringify(out)})()
EOF
cef 130000 "$K/e23b-forms.js" > "$EV/e23b-forms.json" || log "the form loop did not answer"
node -e '
const rows=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
for(const r of rows){const f=r.form||{};console.log(`read ${String(r.read).padStart(2)} ${r.at.slice(11,23)} +${String(r.after_s).padStart(4)} s  ${String(r.ms).padStart(5)} ms  needsUpTo ${f.needsUpTo}  estimating ${f.estimating}  ${Array.isArray(f.languages)?f.languages.length+" languages, "+f.languages[0]+" first":JSON.stringify(f).slice(0,120)}  minSpec ${JSON.stringify(f.minSpec)}`)}
' "$EV/e23b-forms.json" | tee -a "$LOG"
log "== the folder, the prefix, the helper's state file =="
r "$FOLDER" folder procs mailbox state | tee -a "$LOG"
rpc install.agentStop '{}' 60000 | tee -a "$LOG"
rpc install.agentStatus '{}' 30000 | tee -a "$LOG"
r "$FOLDER" rmdir_empty procs mailbox wow | tee -a "$LOG"
log "== engine log: the install lines since the deploy =="
"$K/ctl.sh" ssh 'f=$(ls -t /var/lib/decky-loader/logs/wowdeck/*.log | head -1); echo "--- $f ($(wc -l < "$f") lines)"; grep -E "component\":\"install" "$f" | cut -c1-260' | tee "$EV/e23b-engine-install.log" | tee -a "$LOG"
log "== Agent log stamps of this start =="
r "$FOLDER" agent_log | tee -a "$LOG"
