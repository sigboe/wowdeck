(async()=>{const out=[];const t0=Date.now();const call=()=>DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.form',{versionUid:'wow_classic_era',folder:'/home/sigurdb/Games/wowdeck-e23b-form-test'});
const pick=r=>{const f=r&&r.result&&r.result.form;return f?{error:r.error??null,needsUpTo:f.needsUpTo,estimating:f.estimating,languages:f.languages,minSpec:f.minSpec,folder:f.folder,versionUid:f.versionUid}:r};
const one=async(read,label)=>{const at=new Date().toISOString();const ms=Date.now();let a;try{a=pick(await call())}catch(e){a={__error:String(e)}}out.push({at,...label,ms:Date.now()-ms,after_s:+((Date.now()-t0)/1000).toFixed(1),read,form:a});return a};
await one(1,{first:true});await one(2,{});
for(let i=3;Date.now()-t0<60000;i++){await new Promise(r=>setTimeout(r,2000));const a=await one(i,{});if(a&&a.estimating===false)break;}
return JSON.stringify(out)})()
