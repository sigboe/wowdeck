// install.downloadState read in the page in a loop (one CEF round trip for
// many reads): at most __DUR__ s, one read every __EVERY__ ms, until
// __BREAK__ (an expression on d, the download) holds, then a {_broke:true} row.
(async()=>{const out=[];const t0=Date.now();const WAIT=ms=>new Promise(r=>setTimeout(r,ms));
const brief=d=>({phase:d.phase,percent:d.percent,done:d.bytes&&d.bytes.done,total:d.bytes&&d.bytes.total,rate:d.bytesPerSecond,left:d.secondsLeft,playable:d.playable,code:d.error&&d.error.code,pausedBy:d.pausedBy,installationId:d.installationId,appId:d.appId});
const read=async()=>{try{const r=await DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc','install.downloadState',{});const d=r&&r.result&&r.result.download||r&&r.download;return d?brief(d):r}catch(e){return {__error:String(e)}}};
while(Date.now()-t0<__DUR__*1000){const d=await read();out.push([new Date().toISOString(),d]);const BREAK=d=>d&&(__BREAK__);if(BREAK(d)){out.push([new Date().toISOString(),{_broke:true}]);break;}await WAIT(__EVERY__);}
return JSON.stringify(out)})()
