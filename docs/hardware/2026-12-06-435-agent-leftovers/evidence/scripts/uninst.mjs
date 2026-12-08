// uninst.mjs <appId> <Agent dir> <WoW folder> <uid> [label]: have a Battle.net's Agent uninstall a client the way a fix would:
// a fresh Agent, POST /uninstall, a stop, a second Agent (the uninstall completes at a start), then a stop. Snapshots under ../435/<label>-*.
import { spawnSync } from "node:child_process";
import { rpc, log, useTimeline, sleep, procs, kaptanNow, agent, closeConn, engineLog } from "./lib.mjs";

const [APP, DIR, FOLDER, UID] = [Number(process.argv[2]), process.argv[3], process.argv[4], process.argv[5]];
const label = process.argv[6] ?? "uninst";
useTimeline(`${label}.jsonl`);
const snap = (name) => { const r = spawnSync("bash", ["./snapg", name, FOLDER, DIR], { encoding: "utf8" }); log({ snap: name, rc: r.status }); };
const a = (m, p, b = null) => agent(m, p, b, { dir: DIR }).replace(/\s+/g, " ").slice(0, 400);
const since = await kaptanNow();
log({ useBattleNet: await rpc("install.useBattleNet", { appId: APP }, 60000) });
let t = Date.now();
log({ agentStart: await rpc("install.agentStart", { appId: APP }, 260000), ms: Date.now() - t });
await sleep(8000);
log({ before: a("GET", `/install/${UID}`) });
log({ uninstall: a("POST", "/uninstall", { uid: UID, run_compaction: true }) });
await sleep(15000);
log({ uninstallState: a("GET", `/uninstall/${UID}`) });
log({ agentStop: await rpc("install.agentStop", {}, 120000), ms: Date.now() - t });
t = Date.now();
log({ agentStart2: await rpc("install.agentStart", { appId: APP }, 260000), ms: Date.now() - t });
await sleep(20000);
log({ uninstallState2: a("GET", `/uninstall/${UID}`) });
log({ uninstallAgain: a("POST", "/uninstall", { uid: UID, run_compaction: true }) });
log({ agentStop2: await rpc("install.agentStop", {}, 120000) });
await sleep(1500);
snap(`${label}-after`);
log({ procs: procs() });
log({ engineLog: engineLog(since) });
closeConn();
process.exit(0);
