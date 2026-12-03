// install.form for wow_classic_era and __FOLDER__, read in the page every 2 s
// until estimating is false (at most __MAX__ s). Prints one line per read.
(async()=>{const out=[];const t0=Date.now();
const call=()=>DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.form',{versionUid:'wow_classic_era',folder:__FOLDER__});
const pick=r=>{const f=r&&r.result&&r.result.form;return f?{error:r.error??null,needsUpTo:f.needsUpTo,estimating:f.estimating,languages:f.languages,minSpec:f.minSpec,folder:f.folder}:r};
for(let i=1;;i++){const at=new Date().toISOString();const ms=Date.now();let a;try{a=pick(await call())}catch(e){a={__error:String(e)}}out.push({at,ms:Date.now()-ms,after_s:+((Date.now()-t0)/1000).toFixed(1),read:i,form:a});if(a&&a.estimating===false)break;if(Date.now()-t0>__MAX__*1000)break;await new Promise(r=>setTimeout(r,2000));}
return JSON.stringify(out)})()
