import { rpc, log, useTimeline, agent, closeConn } from "./lib.mjs";
useTimeline("a1c.jsonl");
for (const p of ["/install/wow_classic", "/update/wow_classic", "/install/wow_classic_era", "/update/wow_classic_era", "/install/wow_anniversary", "/game/agent"]) {
  log({ agentGet: p, answer: agent("GET", p).replace(/\s+/g, " ").slice(0, 700) });
}
closeConn();
