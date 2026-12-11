// Record every install.* event the engine sends. Decky's frames over
// DeckyBackend.ws read {"type":5,"event":"loader/plugin_event","args":[
// {"plugin":"WoWDeck","event":"backend_event","args":[{"event":"install.download",
// "params":{…}}]}]} (seen on kaptan 2026-12-03 06:33); the event object is
// also accepted at the top level or directly in args, so a reshape shows as
// a counted "other shape" with one masked sample instead of lost events.
// One brief record per install.download event, the other install.* events
// with their params (any authorization-like key redacted).
(()=>{if(window.__evL)return 'already installed';window.__ev=[];window.__evFrames=0;window.__evShapes={};window.__evSample=null;
window.__evL=(m)=>{try{const s=typeof m.data==='string'?m.data:null;if(!s||!s.includes('install.'))return;window.__evFrames++;const at=new Date().toISOString();let o;try{o=JSON.parse(s)}catch{window.__ev.push({at,raw:'<unparsed '+s.length+' chars>'});return}
const isEv=x=>x&&typeof x.event==='string'&&x.event.startsWith('install.')&&x.params;
let ev=isEv(o)?o:null;
if(!ev&&Array.isArray(o&&o.args)){for(const a of o.args){if(isEv(a)){ev=a;break}if(!ev&&Array.isArray(a&&a.args)){for(const b of a.args){if(isEv(b)){ev=b;break}}}}}
if(!ev){const k=Object.keys(o||{}).join(',');window.__evShapes[k]=(window.__evShapes[k]||0)+1;if(!window.__evSample){let t=String(s).replace(/("(?:authorization|token|session|secret|password)[^"]*"\s*:\s*)"[^"]*"/gi,'$1"<redacted>"').replace(/[A-Za-z0-9+\/=_-]{24,}/g,'<masked>');window.__evSample=t.slice(0,400)}return}
const p=ev.params||{};const d=p.download;
if(ev.event==='install.download'&&d&&d.phase){window.__ev.push({at,phase:d.phase,percent:d.percent,done:d.bytes&&d.bytes.done,total:d.bytes&&d.bytes.total,rate:d.bytesPerSecond,left:d.secondsLeft,playable:d.playable,code:d.error&&d.error.code,pausedBy:d.pausedBy,installationId:d.installationId,appId:d.appId})}
else{const t=JSON.stringify(p);window.__ev.push({at,event:ev.event,params:/authoriz|token/i.test(t)?'<redacted>':p})}}catch(e){}};
DeckyBackend.ws.addEventListener('message',window.__evL);return 'listener added to DeckyBackend.ws (readyState '+DeckyBackend.ws.readyState+')'})()
