import fs from 'node:fs';
import {connect,evalIn} from '/home/sigurdb/project/wowdeck-370/tools/deck-ui/cdp.mjs';
const out='/home/sigurdb/project/wowdeck-370/docs/hardware/2026-12-02-370-battlenet-setup';
const c=await connect('QuickAccess');
for(let n=0;n<150;n++){
 const s=await evalIn('SharedJSContext','({view:window.wow370.setup.get(),at:Date.now(),log:window.wow370.log})');
 fs.appendFileSync(out+'/timeline.jsonl',JSON.stringify(s)+'\n');
 const r=await c.send('Page.captureScreenshot',{format:'png'});
 fs.writeFileSync(out+`/run-${String(n).padStart(3,'0')}.png`,Buffer.from(r.result.data,'base64'));
 console.log(n,JSON.stringify(s.view));
 if(n>1&&s.view.phase!=='running')break;
 await new Promise(r=>setTimeout(r,2000));
}
c.close();
