// Kaptan run helpers for the #435 investigation and the E-56..E-63 rows (local, git-ignored).
// Run with the host's node from this checkout: DECK_UI_PORT=18082 (this run's own CEF tunnel, see ./tun).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

process.env.DECK_UI_PORT ||= "18082";
export const HERE = path.dirname(fileURLToPath(import.meta.url));
const SSH = ["-o", "ConnectTimeout=10", "-o", "BatchMode=yes", "-o", "ControlMaster=no", "-o", "ControlPath=none",
  "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=4", "sigurdb@kaptan.local"];
const KAPTAN_SSH_TIMEOUT = 15000;

/** One bounded, isolated SSH command on kaptan (no control master of the owner's is touched). Returns stdout+stderr. */
export function ssh(cmd, timeout = 120000) {
  const r = spawnSync("ssh", [...SSH, cmd], { encoding: "utf8", timeout });
  return `${r.stdout}${r.stderr}`;
}
/** A script read from stdin by bash on kaptan. */
export function sshStdin(script, timeout = 120000) {
  const r = spawnSync("ssh", [...SSH, "bash -s"], { input: script, encoding: "utf8", timeout });
  return `${r.stdout}${r.stderr}`;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const now = () => {
  const d = new Date(), p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
};

// ---- timeline -------------------------------------------------------------------------------
let timeline = null;
export function useTimeline(file) { timeline = file; fs.appendFileSync(file, JSON.stringify({ t: now(), start: process.argv[1] }) + "\n"); }
export function log(obj) {
  const text = typeof obj === "string" ? JSON.stringify({ t: now(), note: obj }) : JSON.stringify({ t: now(), ...obj });
  if (timeline) fs.appendFileSync(timeline, text + "\n");
  console.log(text);
  return obj;
}

// ---- engine RPC over CEF ---------------------------------------------------------------------
const { connect } = await import("../../tools/deck-ui/cdp.mjs");
let conn = null;
async function open() {
  for (let i = 0; i < 20 && !conn; i++) {
    try { conn = await connect("SharedJSContext"); } catch (e) { if (i === 19) throw e; await sleep(1000); }
  }
}
/** The engine's answer: the result object, or `{ __error: { code, message } }`. Throws only after retries failed. */
export async function rpc(method, params = {}, timeoutMs = 150000) {
  await open();
  for (let attempt = 0; ; attempt++) {
    const expr = `Promise.race([DeckyBackend.call('loader/call_plugin_method','WoWDeck','rpc',${JSON.stringify(method)},${JSON.stringify(params)}),new Promise((_,j)=>setTimeout(()=>j(new Error('no answer in ${timeoutMs} ms')),${timeoutMs}))])`;
    try {
      const r = await conn.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, timeoutMs + 3000);
      if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "evaluation failed");
      const v = r.result?.result?.value;
      // A Settled method answers { result, error } (main.py); the download state answers { download } itself.
      if (v && typeof v === "object" && "result" in v && "error" in v) return v.error ? { __error: v.error } : v.result;
      return v;
    } catch (e) {
      conn = null;
      if (attempt >= 2) throw e;
      log({ rpcRetry: method, error: String(e.message).split("\n")[0].slice(0, 160) });
      await open();
    }
  }
}
export const closeConn = () => { try { conn?.close(); } catch {} conn = null; };

export const downloadState = async () => { const r = await rpc("install.downloadState", {}, 20000); return r?.__error ? r : r?.download ?? null; };
const keyOf = (d) => d ? [d.phase, d.folder, Math.floor(d.percent ?? -1), d.pausedBy, d.error?.code ?? "", Math.floor((d.bytes?.done ?? 0) / 20e6)].join("|") : "null";
const brief = (d) => d ? { phase: d.phase, pct: d.percent, done: d.bytes?.done, pausedBy: d.pausedBy, actions: d.actions, error: d.error?.code, folder: d.folder } : null;
/**
 * Poll install.downloadState once a second until `pred(download)` holds. Prints and records a line on every change
 * of phase, folder, percent (floor), pauser, error or bytes (per 20 MB). Resolves with the download, or null at the timeout.
 */
export async function until(pred, { timeoutMs = 60000, everyMs = 1000, label = "", quiet = false } = {}) {
  const t0 = Date.now();
  let lastKey = "", last = null;
  for (;;) {
    try { last = await downloadState(); } catch (e) { log({ pollError: String(e.message).split("\n")[0].slice(0, 120) }); }
    const key = keyOf(last);
    if (key !== lastKey && !quiet) log({ ms: Date.now() - t0, d: brief(last) });
    lastKey = key;
    let done = false;
    try { done = last !== null && pred(last); } catch {}
    if (done) return last;
    if (last === null && key === "null" && key !== lastKey) { /* first null */ }
    if (Date.now() - t0 >= timeoutMs) { log({ timeout: label || "until", ms: Date.now() - t0, last: brief(last) }); return null; }
    await sleep(everyMs);
  }
}
export const untilPhase = (phase, timeoutMs, label) => until((d) => d.phase === phase, { timeoutMs, label: label ?? `phase ${phase}` });
/** Wait until no download is held (downloadState null). */
export const untilNone = (timeoutMs, label = "no download") => until((d) => false, { timeoutMs, quiet: true, label }).then(() => downloadState());

// ---- kaptan: stick, state, processes, logs ----------------------------------------------------
const STICK = "/dev/sda1";
const runInSession = (args) => ssh(`systemd-run --user --wait --pipe --quiet ${args}`, 60000).split("\n").filter((l) => l && !/^(Running as unit|Finished with|Main processes|Service runtime|CPU time|Memory peak)/.test(l)).join("\n");
export const mountStick = () => runInSession(`udisksctl mount -b ${STICK}`);
export const unmountStick = (force = false) => runInSession(`udisksctl unmount ${force ? "--force " : ""}-b ${STICK}`);
/** Relabel the stick without sudo through UDisks, in the Game Mode session (stick unmounted). */
export const relabelStick = (label) => runInSession(`busctl call org.freedesktop.UDisks2 /org/freedesktop/UDisks2/block_devices/sda1 org.freedesktop.UDisks2.Filesystem SetLabel "sa{sv}" ${label} 0`);
export const stickInfo = () => ssh('lsblk -no LABEL,FSSIZE,MOUNTPOINT /dev/sda1', 20000);
/** The engine's state file: installWowDownload and the card records. */
export const stateFile = () => ssh(`python3 -c 'import json;d=json.load(open("/var/lib/decky-loader/data/wowdeck/state.json"));print(json.dumps({k:d.get(k) for k in ("installWowDownload","installWowCards","installWowFolders","installWowPrefixes")},sort_keys=True))'`, 20000);
/** Processes whose prefix is on the card (any label), then the Wine processes by name. */
export const procs = () => sshStdin(fs.readFileSync(path.join(HERE, "procs.sh"), "utf8"), 30000).split("\n").filter((l) => l && !/Permission denied|No such process/.test(l) && !/gamescope|Xwayland|dbus|bwrap|at-spi|pv-adverb|reaper|^procs-scan-done$/.test(l)).map((l) => l.replace(/STEAM_COMPAT_DATA_PATH=\S+\s*/, "").slice(0, 150)).slice(0, 24);
/** The engine's Install WoW log lines since `since` (kaptan local time, `YYYY-MM-DD HH:MM:SS`). */
export const engineLog = (since = "0") => sshStdin(`cat /var/lib/decky-loader/logs/wowdeck/*.log | grep -a '"component":"install"' | awk -v s='${since}' 'substr($0,2,19) >= s' | cut -c1-400\n`, 30000).split("\n").filter(Boolean);
export const kaptanNow = () => ssh('date +"%Y-%m-%d %H:%M:%S"', 20000);

// ---- direct Agent calls on kaptan (the investigation's own; WoWDeck itself never sends /uninstall) ----
export const AGENT_DIR = "/run/media/sigurdb/WoWCard/WoWDeck/prefix/pfx/drive_c/ProgramData/Battle.net/Agent";
const AGENT_PY = fs.readFileSync(path.join(HERE, "agentcall.py"), "utf8");
const q = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
/** One Agent call from kaptan's Linux side (the Agent listens on the host's loopback through Wine). The token is never printed. */
export const agent = (method, p, body = null, { auth = true, dir = AGENT_DIR } = {}) =>
  spawnSync("ssh", [...SSH, `python3 - ${q(dir)} ${q(method)} ${q(p)} ${body === null ? "''" : q(JSON.stringify(body))} ${auth ? "auth" : ""} ${q(dir + "/Agent.9886/Logs")}`],
    { input: AGENT_PY, encoding: "utf8", timeout: 120000 }).stdout.trim();
