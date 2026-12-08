// #435 Q5 on internal storage (no other client in the WoW folder): one download attempt through WoWDeck on a fresh Agent.
//   node tryg.mjs <label> --app=<appId> --folder=<WoW folder> --agent=<Agent dir> [--client=wow_classic_era] [--region=eu]
//                [--to=<percent>] [--until-record] [--then=cancel|nothing] [--wait=<seconds>]
import { spawnSync } from "node:child_process";
import { rpc, until, log, useTimeline, sleep, procs, engineLog, kaptanNow, ssh, closeConn } from "./lib.mjs";

const arg = (name, dflt) => { const hit = process.argv.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : dflt; };
const label = process.argv[2] ?? "tryg";
const APP = Number(arg("app")), FOLDER = arg("folder"), AGENT = arg("agent");
const client = arg("client", "wow_classic_era");
const to = Number(arg("to", 1));
const then = arg("then", "cancel");
useTimeline(`${label}.jsonl`);
const snap = (name) => { const r = spawnSync("bash", ["./snapg", name, FOLDER, AGENT], { encoding: "utf8" }); log({ snap: name, rc: r.status }); };
const recordThere = () => ssh(`f='${FOLDER}/.product.db'; [ -s "$f" ] && echo "record file $(stat -c %s "$f") B" || echo absent`, 20000).trim();
const since = await kaptanNow();
let t = Date.now();
log({ useBattleNet: await rpc("install.useBattleNet", { appId: APP }, 60000) });
log({ agentStart: await rpc("install.agentStart", { appId: APP }, 260000), ms: Date.now() - t });
await sleep(Number(arg("wait", 5)) * 1000);
t = Date.now();
const form = await rpc("install.form", { versionUid: client, folder: FOLDER, region: arg("region", "eu") }, 90000);
log({ form: form.__error ? form : { needsUpTo: form.form?.needsUpTo, estimating: form.form?.estimating }, ms: Date.now() - t });
t = Date.now();
const dl = await rpc("install.download", { versionUid: client, folder: FOLDER }, 200000);
log({ download: dl.__error ? dl : { phase: dl.download?.phase, client: dl.download?.versionUid }, ms: Date.now() - t });
const stop = (d) => d.phase === "handoff" || d.phase === "cancelled" || d.phase === "finished" || (d.phase === "downloading" && (d.percent ?? 0) >= to);
let end = await until(stop, { timeoutMs: arg("until-record") ? 30000 : 480000, label: "handoff or downloading" });
if (end && arg("until-record") && end.phase === "downloading") {
  const t2 = Date.now();
  for (;;) {
    const r = recordThere();
    const d = (await rpc("install.downloadState", {}, 20000))?.download;
    if (!/absent/.test(r) || Date.now() - t2 > 300000 || d?.phase !== "downloading") { log({ record: r, ms: Date.now() - t2, d: { phase: d?.phase, pct: d?.percent } }); end = d; break; }
    await sleep(10000);
  }
}
snap(`${label}-end`);
log({ procs: procs() });
log({ engineLog: engineLog(since) });
if (end && end.phase === "downloading" && then === "cancel") {
  t = Date.now();
  const c = await rpc("install.cancel", {}, 120000);
  log({ cancel: c.__error ? c : { phase: c.download?.phase }, ms: Date.now() - t });
  await until((d) => d.phase === "cancelled", { timeoutMs: 120000, label: "cancelled" });
  await sleep(3000);
  snap(`${label}-cancelled`);
  log({ folder: ssh(`ls -A '${FOLDER}' | tr '\\n' ' '`, 20000).trim() || "(empty)" });
  log({ engineLog: engineLog(since) });
}
closeConn();
process.exit(0); // a CEF connection that stopped answering must not hold the script
