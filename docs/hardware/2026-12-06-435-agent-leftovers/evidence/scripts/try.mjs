// #435: one attempt to start a new client download through WoWDeck on a (fresh) Agent, and how it ends.
//   node try.mjs <label> [--no-start] [--client=wow_classic] [--region=eu] [--to=<percent>] [--then=cancel|nothing]
// Start = install.useBattleNet + install.agentStart; then install.form + install.download; follow install.downloadState.
import { spawnSync } from "node:child_process";
import { rpc, until, log, useTimeline, sleep, procs, engineLog, kaptanNow, closeConn } from "./lib.mjs";

const arg = (name, dflt) => { const hit = process.argv.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : dflt; };
const flag = (name) => process.argv.includes(`--${name}`);
const APP = 2811602936;
const FOLDER = "/run/media/sigurdb/WoWCard/World of Warcraft";
const label = process.argv[2] ?? "try";
const client = arg("client", "wow_classic");
const to = Number(arg("to", 1.5));
const then = arg("then", "cancel");
useTimeline(`try-${label}.jsonl`);
const snap = (name) => { const r = spawnSync("bash", ["../435/snap", name], { encoding: "utf8" }); log({ snap: name, rc: r.status }); };
const since = await kaptanNow();
let t = Date.now();
if (!flag("no-start")) {
  log({ useBattleNet: await rpc("install.useBattleNet", { appId: APP }, 60000) });
  log({ agentStart: await rpc("install.agentStart", { appId: APP }, 260000), ms: Date.now() - t });
  await sleep(5000);
}
if (Number(arg("wait", 0))) { const t2 = Date.now(); await until((d) => false, { timeoutMs: Number(arg("wait", 0)) * 1000, quiet: true, label: "wait" }).catch(() => {}); log({ waited: Date.now() - t2 }); }
const t1 = Date.now();
const form = await rpc("install.form", { versionUid: client, folder: FOLDER, region: arg("region", "eu") }, 90000);
log({ form: form.__error ? form : { needsUpTo: form.form?.needsUpTo, estimating: form.form?.estimating }, ms: Date.now() - t1 });
t = Date.now();
const dl = await rpc("install.download", { versionUid: client, folder: FOLDER }, 200000);
log({ download: dl.__error ? dl : { phase: dl.download?.phase, client: dl.download?.versionUid }, ms: Date.now() - t });
const end = await until((d) => d.phase === "handoff" || d.phase === "cancelled" || d.phase === "finished" || (d.phase === "downloading" && (d.percent ?? 0) >= to), { timeoutMs: 480000, label: "handoff or downloading" });
snap(`${label}-end`);
log({ procs: procs() });
log({ engineLog: engineLog(since) });
if (end && end.phase === "downloading" && then === "cancel") {
  await sleep(2000);
  t = Date.now();
  const c = await rpc("install.cancel", {}, 120000);
  log({ cancel: c.__error ? c : { phase: c.download?.phase }, ms: Date.now() - t });
  await until((d) => d.phase === "cancelled", { timeoutMs: 120000, label: "cancelled" });
  await sleep(3000);
  snap(`${label}-cancelled`);
  log({ procs: procs() });
  log({ engineLog: engineLog(since) });
}
closeConn();
process.exit(0); // a CEF connection that stopped answering must not hold the script
