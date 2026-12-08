// #435 P1: a fresh Agent on the leftover (stick, another client in the WoW folder). Read-only probes; then leaves it running.
import { spawnSync } from "node:child_process";
import { rpc, until, log, useTimeline, sleep, procs, engineLog, kaptanNow, agent, closeConn, AGENT_DIR, ssh } from "./lib.mjs";

const APP = 2811602936;
useTimeline(process.argv[3] ?? "a1.jsonl");
const snap = (label) => { const r = spawnSync("bash", ["../435/snap", label], { encoding: "utf8" }); log({ snap: label, rc: r.status }); };
const since = await kaptanNow();
const t = Date.now();
log({ useBattleNet: await rpc("install.useBattleNet", { appId: APP }, 60000) });
log({ agentStart: await rpc("install.agentStart", { appId: APP }, 260000), ms: Date.now() - t });
// Until the Agent answers with a state other than 1007 (starting), three minutes at most.
let last = "";
const t1 = Date.now();
for (;;) {
  const st = await rpc("install.agentStatus", {}, 30000);
  const s = JSON.stringify(st?.agent ? { state: st.agent.state, version: st.agent.version, polls: st.agent.polls } : st);
  if (s !== last) { log({ ms: Date.now() - t1, agentStatus: s }); last = s; }
  if (st?.agent && st.agent.state !== 1007) break;
  if (Date.now() - t1 > 200000) { log({ note: "Agent still starting after 200 s" }); break; }
  await sleep(2000);
}
await sleep(15000); // the Agent settles its records and folders in the first seconds
snap(process.argv[2] ?? "a1-started");
log({ procs: procs() });
log({ engineLog: engineLog(since) });
for (const p of ["/agent", "/install/wow_classic", "/update/wow_classic", "/install/wow_classic_era", "/game/agent"]) {
  const r = agent("GET", p);
  log({ agentGet: p, answer: r.replace(/\s+/g, " ").slice(0, 700) });
}
closeConn();
