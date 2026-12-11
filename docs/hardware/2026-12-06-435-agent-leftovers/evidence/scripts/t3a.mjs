// #435 T3a: a fresh Agent with an unfinished operation of the cancelled client (it "resumes" it), probed directly.
//   node t3a.mjs <label> [--install] [--uninstall] [--probe-seconds=30]
// Start the Agent through WoWDeck; watch the resumed operation; with --uninstall ask POST /uninstall directly;
// with --install replay WoWDeck's form and finalize directly and follow the answers. Then stop the Agent.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { rpc, log, useTimeline, sleep, procs, engineLog, kaptanNow, agent, closeConn } from "./lib.mjs";

const arg = (name, dflt) => { const hit = process.argv.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : dflt; };
const flag = (name) => process.argv.includes(`--${name}`);
const APP = 2811602936;
const label = process.argv[2] ?? "t3a";
useTimeline(`${label}.jsonl`);
const snap = (name) => { const r = spawnSync("bash", ["../435/snap", name], { encoding: "utf8" }); log({ snap: name, rc: r.status }); };
const pick = (r) => { const m = /(\d{3}) (.*)$/s.exec(r); if (!m) return r.slice(0, 300); try { const d = JSON.parse(m[2]); return `${m[1]} ` + JSON.stringify({ state: d.state, installed: d.installed, playable: d.playable, progress: d.progress, error: d.error, error_details: d.error_details, conflict_uri: d.conflict_uri, response_uri: d.response_uri, current: d.extended_status?.current, total: d.extended_status?.total }); } catch { return `${m[1]} ${m[2].replace(/\s+/g, " ").slice(0, 300)}`; } };
const since = await kaptanNow();
let t = Date.now();
log({ useBattleNet: await rpc("install.useBattleNet", { appId: APP }, 60000) });
log({ agentStart: await rpc("install.agentStart", { appId: APP }, 260000), ms: Date.now() - t });
const probe = async (tag) => log({ t: tag, update: pick(agent("GET", "/update/wow_classic")), install: pick(agent("GET", "/install/wow_classic")) });
await sleep(3000);
await probe("resumed+3s");
snap(`${label}-resumed`);
const seconds = Number(arg("probe-seconds", 30));
for (let i = 1; i * 10 <= seconds; i += 10) { await sleep(10000); await probe(`resumed+${i + 3}s`); }
log({ procs: procs() });
if (flag("uninstall")) {
  const wait = Number(arg("pre-uninstall-wait", 0));
  if (wait) { await sleep(wait * 1000); await probe(`before-uninstall (after ${wait}s more)`); }
  t = Date.now();
  log({ uninstall: pick(agent("POST", "/uninstall", { uid: "wow_classic", run_compaction: true })) , ms: Date.now() - t });
  for (let i = 0; i < Number(arg("uninstall-polls", 6)); i++) { await sleep(5000); await probe(`after-uninstall+${(i + 1) * 5}s`); log({ uninstallState: pick(agent("GET", "/uninstall/wow_classic")) }); }
  snap(`${label}-after`);
}
if (flag("install")) {
  const form = JSON.parse(fs.readFileSync("reqs/t2-POST-install.json", "utf8"));
  const fin = JSON.parse(fs.readFileSync("reqs/t2-POST-install_wow_classic.json", "utf8"));
  t = Date.now();
  log({ form: pick(agent("POST", "/install", form)), ms: Date.now() - t });
  t = Date.now();
  log({ finalize: pick(agent("POST", "/install/wow_classic", fin)), ms: Date.now() - t });
  let last = "";
  for (let i = 0; i < Number(arg("follow", 120)); i++) {
    const a = pick(agent("GET", "/install/wow_classic"));
    const b = pick(agent("GET", "/update/wow_classic"));
    const line = `install ${a} | update ${b}`;
    if (line.replace(/"progress":[0-9.]+/g, "") !== last) { log({ s: i + 1, answers: line }); last = line.replace(/"progress":[0-9.]+/g, ""); }
    await sleep(1000);
  }
  snap(`${label}-after`);
}
t = Date.now();
log({ agentStop: await rpc("install.agentStop", {}, 120000), ms: Date.now() - t });
await sleep(2000);
log({ procs: procs() });
log({ engineLog: engineLog(since) });
closeConn();
process.exit(0); // a CEF connection that stopped answering must not hold the script
