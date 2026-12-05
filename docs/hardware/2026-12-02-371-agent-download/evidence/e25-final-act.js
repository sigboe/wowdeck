// Wait in the page until __PRED__ holds on d (the download), at most __DUR__ s
// (one read every __EVERY__ ms), then call __METHOD__ with __PARAMS__ at once
// and record its answer, then keep reading for __AFTER__ s.
(async()=>{const out=[];const t0=Date.now();const WAIT=ms=>new Promise(r=>setTimeout(r,ms));
const brief=d=>({phase:d.phase,percent:d.percent,done:d.bytes&&d.bytes.done,total:d.bytes&&d.bytes.total,rate:d.bytesPerSecond,left:d.secondsLeft,playable:d.playable,code:d.error&&d.error.code,pausedBy:d.pausedBy,installationId:d.installationId,appId:d.appId});
const read=async()=>{try{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.downloadState',{});const d=r&&r.result&&r.result.download||r&&r.download;return d?brief(d):r}catch(e){return {__error:String(e)}}};
while(Date.now()-t0<__DUR__*1000){const d=await read();out.push([new Date().toISOString(),d]);if(d&&d.phase&&(__PRED__)){const at=new Date().toISOString();let a;try{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc',__METHOD__,__PARAMS__);const w=r&&r.result&&r.result.download;a={answer:r&&r.result&&r.result.download?{phase:w.phase,percent:w.percent,code:w.error&&w.error.code,pausedBy:w.pausedBy,bytesPerSecond:w.bytesPerSecond,installationId:w.installationId}:r}}catch(e){a={__error:String(e)}}out.push([at,{action:__METHOD__,answer:a}]);break;}await WAIT(__EVERY__);}
const t1=Date.now();while(Date.now()-t1<__AFTER__*1000){const d=await read();out.push([new Date().toISOString(),d]);if(d&&["finished","handoff","cancelled"].includes(d.phase))break;await WAIT(__EVERY__);}
return JSON.stringify(out)})()
