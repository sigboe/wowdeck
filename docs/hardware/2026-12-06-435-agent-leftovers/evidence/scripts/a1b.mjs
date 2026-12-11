import { rpc, log, useTimeline, procs, engineLog, agent, closeConn } from "./lib.mjs";
useTimeline(process.argv[2] ?? "a1b.jsonl");
log({ agentStatus: await rpc("install.agentStatus", {}, 30000) });
log({ procs: procs() });
log({ engineLog: engineLog("2026-12-06 10:21:00") });
for (const p of ["/agent", "/install/wow_classic", "/update/wow_classic", "/install/wow_classic_era", "/install/wow_anniversary", "/game/agent"]) {
  const r = agent("GET", p);
  log({ agentGet: p, answer: r.replace(/\s+/g, " ").slice(0, 800) });
}
closeConn();
