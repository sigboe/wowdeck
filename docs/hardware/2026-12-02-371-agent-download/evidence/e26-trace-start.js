(()=>{if(window.__traceL)return 'already running';window.__trace=[];window.__traceL=true;
const brief=d=>({phase:d.phase,percent:d.percent,done:d.bytes&&d.bytes.done,total:d.bytes&&d.bytes.total,rate:d.bytesPerSecond,left:d.secondsLeft,playable:d.playable,code:d.error&&d.error.code,pausedBy:d.pausedBy,installationId:d.installationId,appId:d.appId});
(async()=>{const WAIT=ms=>new Promise(r=>setTimeout(r,ms));const t0=Date.now();
while(window.__traceL&&Date.now()-t0<__DUR__*1000){let d;try{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.downloadState',{});const x=r&&r.result&&r.result.download||r&&r.download;d=x?brief(x):r}catch(e){d={__error:String(e)}}
window.__trace.push([new Date().toISOString(),d]);if(d&&["finished","handoff","cancelled"].includes(d.phase)){window.__trace.push([new Date().toISOString(),{_broke:true}]);break}await WAIT(__EVERY__)}
window.__traceL=false})();
return 'trace started: install.downloadState every __EVERY__ ms for at most __DUR__ s, kept in window.__trace'})()
