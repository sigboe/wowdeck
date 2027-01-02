/**
 * The prefix runner (GLOSSARY: Prefix runner): the one boundary through
 * which Install WoW starts an outside process. Every run goes through
 * Steam Linux Runtime and Proton, in a Steam shortcut's compat data
 * (ADR 0020). How the runtime is reached differs by system (SteamOS runs
 * it directly, NixOS only inside `steam-run`); callers never see that.
 * Tests replace the runner with a fake.
 */

import { access, existsSync, lstat, mkdtemp, readdir, readFile, realpath, rm, stat } from "../fs/disk";
import { tmpdir } from "node:os";
import { X_OK } from "node:constants";
import { dirname, join } from "node:path";
import { readDiagnostic, runtimeFailedToStart } from "../utils/steamRuntime";
import { log } from "./InstallCommon";

/** One Proton run in a shortcut's compat data. */
export interface ProtonRun {
  /** Steam's compat data folder of the shortcut (`compatdata/<appid>`); Proton keeps the prefix in its `pfx`. */
  compatData: string;
  /**
   * Proton's verb. "waitforexitandrun" waits for the prefix's wineserver to
   * exit, so the run ends only when everything it started has.
   */
  verb: "waitforexitandrun" | "run";
  /** The Windows command line Proton runs, e.g. `["cmd.exe", "/c", "ver"]`. */
  command: string[];
  /**
   * Run inside `gamescope --backend headless`, so a program that opens a
   * window shows nothing in Game Mode (spike #366: Battle.net's setup and
   * the Battle.net it starts need a display, and got this one).
   */
  headless?: boolean;
}

/**
 * How a run ended. "runtime_missing": Steam Linux Runtime 4 isn't installed
 * or can't run on this system; "proton_missing": Proton Experimental isn't
 * installed; "gamescope_missing": a headless run found no gamescope. None
 * of those started a process.
 */
export type RunOutcome =
  | { status: "exited"; code: number }
  | { status: "runtime_missing" }
  | { status: "proton_missing" }
  | { status: "gamescope_missing" };

export interface PrefixRunner {
  run(run: ProtonRun): Promise<RunOutcome>;
  /** The command lines of the processes now running in this compat data. */
  processes(compatData: string): Promise<string[]>;
  /**
   * End every process running in this compat data: asked first, killed
   * when it doesn't end. A run waiting on them returns.
   */
  stop(compatData: string): Promise<void>;
}

/** A process the host found running in a compat data. */
export interface PrefixProcess {
  pid: number;
  command: string;
  /** The kernel's name for it (`/proc/<pid>/comm`): what a log names, never its command line. */
  name?: string;
  /** Its state letter from `/proc/<pid>/stat`: "D" is blocked in I/O, where even SIGKILL waits until the I/O ends. */
  state?: string;
}

/** What the local runner needs from the machine; tests fake `spawn`. */
export interface RunnerHost {
  /** The engine's home folder: each run's working directory. */
  home: string;
  /** The engine's environment; a run gets only the few variables it needs. */
  env: Record<string, string | undefined>;
  /** Steam's library folders, the Steam folder first. */
  libraries(): Promise<string[]>;
  /** Steam's own folder (STEAM_COMPAT_CLIENT_INSTALL_PATH); null when there is none. */
  steamClient(): Promise<string | null>;
  /** True when the host has the FHS layout the runtime's preflight needs (SteamOS, most distributions). */
  fhs(): boolean;
  which(name: string): string | null;
  /** Where a headless run's private runtime folder is made. */
  tmp: string;
  /** Start `argv` and wait for it; `diagnostic` is a bounded prefix of its stderr, never logged. */
  spawn(argv: string[], env: Record<string, string>, cwd: string): Promise<{ code: number; diagnostic: string }>;
  /** The processes whose STEAM_COMPAT_DATA_PATH is `compatData`. */
  processes(compatData: string): Promise<PrefixProcess[]>;
  /** The runtime folders running processes use (XDG_RUNTIME_DIR); null when that can't be told. */
  runtimeDirsInUse(): Promise<Set<string> | null>;
  kill(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  wait(ms: number): Promise<void>;
}

/** Proton Experimental's manifest requires Steam Linux Runtime 4 (tool 4183110). */
const RUNTIME = "steamapps/common/SteamLinuxRuntime_4/_v2-entry-point";
const PROTON = "steamapps/common/Proton - Experimental/proton";

/** The few variables a run keeps from the engine's environment. */
const KEPT = ["HOME", "PATH", "USER", "LOGNAME", "LANG", "LC_ALL"];

/** Where `steam-run` lives on NixOS when Decky's service PATH lacks it. */
const STEAM_RUN = ["steam-run", "/run/current-system/sw/bin/steam-run"];
/** gamescope on SteamOS, and on NixOS when Decky's service PATH lacks it. */
const GAMESCOPE = ["gamescope", "/usr/bin/gamescope", "/run/current-system/sw/bin/gamescope"];
/** DEVICE (spike #366): the size Battle.net's setup ran at on kaptan; nothing is shown. */
const HEADLESS = ["--backend", "headless", "-w", "640", "-h", "480", "--"];
/** How long `stop` waits for asked processes before it kills them: 10 × 0.5 s. */
const STOP_POLLS = 10;
const STOP_POLL_MS = 500;
/**
 * How long `stop` waits for killed processes to go: 10 × 0.5 s. A process
 * blocked in I/O (a slow card) ends only once the I/O does (#434: a pause
 * on kaptan logged "stop_failed" when the stop checked at once).
 */
const KILL_POLLS = 10;

/** A headless run's private runtime folder in `tmp`, and how mkdtemp names one. */
const RUNTIME_DIR = "wowdeck-headless-";
const LEFT_RUNTIME_DIR = new RegExp(`^${RUNTIME_DIR}[A-Za-z0-9]{6}$`);
/** A runtime folder written to this recently may be of a run that is just starting: it stays. */
const STARTING_MS = 60_000;

async function firstExecutable(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    if (await access(path, X_OK).then(() => true, () => false)) return path;
  }
  return undefined;
}

/** Steam's folders as the installation detector finds them. */
interface SteamFolders {
  steamHomes(): string[];
  steamLibraryFolders(): Promise<string[]>;
}

/** Steam's own folder: the first Steam home that exists, symlinks resolved. */
export async function steamClientFolder(steam: SteamFolders): Promise<string | null> {
  for (const home of steam.steamHomes()) {
    const path = await realpath(home).catch(() => null);
    if (path && (await stat(path).then((s) => s.isDirectory(), () => false))) return path;
  }
  return null;
}

/** True when the NUL-separated `environ` holds exactly the entry `wanted`. */
function hasEntry(environ: Buffer, wanted: Buffer): boolean {
  let start = 0;
  while (start < environ.length) {
    let end = environ.indexOf(0, start);
    if (end === -1) end = environ.length;
    if (end - start === wanted.length && environ.subarray(start, end).equals(wanted)) return true;
    start = end + 1;
  }
  return false;
}

/**
 * The processes under `procRoot` (`/proc`) whose environment names
 * `compatData` as STEAM_COMPAT_DATA_PATH: everything a run in that prefix
 * started (gamescope, the runtime, Wine and the Windows programs), as the
 * spike found them on kaptan.
 */
export async function prefixProcesses(procRoot: string, compatData: string): Promise<PrefixProcess[]> {
  // Compared as bytes: the kernel keeps no encoding, and the engine's paths are UTF-8.
  const wanted = Buffer.from(`STEAM_COMPAT_DATA_PATH=${compatData}`, "utf8");
  const found: PrefixProcess[] = [];
  for (const name of await readdir(procRoot).catch(() => [] as string[])) {
    if (!/^\d+$/.test(name)) continue;
    try {
      if (!hasEntry(await readFile(join(procRoot, name, "environ")), wanted)) continue;
      const cmdline = (await readFile(join(procRoot, name, "cmdline"), "utf8")).split("\0").filter(Boolean);
      found.push({ pid: Number(name), command: cmdline.join(" "), ...(await kernelView(procRoot, name)) });
    } catch {
      // Gone, or not ours to read.
    }
  }
  return found;
}

/** The kernel's name and state letter of a process, where it still has them. */
async function kernelView(procRoot: string, pid: string): Promise<{ name?: string; state?: string }> {
  const comm = await readFile(join(procRoot, pid, "comm"), "utf8").catch(() => null);
  const stat = await readFile(join(procRoot, pid, "stat"), "utf8").catch(() => null);
  // `pid (comm) S ...`: the name may hold spaces and parentheses, so the state follows the last ")".
  const state = stat === null ? undefined : /^\s*(\S)/.exec(stat.slice(stat.lastIndexOf(")") + 1))?.[1];
  return { ...(comm ? { name: comm.trim() } : {}), ...(state ? { state } : {}) };
}

/**
 * The XDG_RUNTIME_DIR of every process under `procRoot` whose environment
 * can be read. Null when a headless gamescope's can't (one with a
 * capability hides it from its own user), or the processes can't be listed.
 */
export async function runtimeDirsInUse(procRoot: string): Promise<Set<string> | null> {
  const found = new Set<string>();
  const names = await readdir(procRoot).catch(() => null);
  if (!names) return null;
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const environ = await readFile(join(procRoot, name, "environ"), "utf8").catch(() => null);
    if (environ === null) {
      const command = await readFile(join(procRoot, name, "cmdline"), "utf8").catch(() => "");
      if (command.includes("gamescope") && command.includes("\0headless\0")) return null;
    }
    for (const entry of environ?.split("\0") ?? []) {
      if (entry.startsWith("XDG_RUNTIME_DIR=")) found.add(entry.slice("XDG_RUNTIME_DIR=".length));
    }
  }
  return found;
}

/**
 * Remove the runtime folders of headless runs whose engine ended before
 * them, as a plugin reload during a download leaves one. Only this user's
 * own folders with mkdtemp's name, that no process uses, and that are older
 * than `made`, the folder of the run about to start, by STARTING_MS. Never
 * throws: what stays is looked at again before the next headless run.
 */
async function removeLeftRuntimeDirs(host: RunnerHost, made: string): Promise<void> {
  try {
    const own = await lstat(made);
    const left: string[] = [];
    for (const name of await readdir(host.tmp)) {
      if (!LEFT_RUNTIME_DIR.test(name)) continue;
      const path = join(host.tmp, name);
      const stats = await lstat(path).catch(() => null);
      if (stats?.isDirectory() && stats.uid === own.uid && own.mtimeMs - stats.mtimeMs > STARTING_MS) left.push(path);
    }
    if (left.length === 0) return;
    const used = await host.runtimeDirsInUse();
    if (!used) return;
    const unused = left.filter((path) => !used.has(path));
    for (const path of unused) await rm(path, { recursive: true, force: true });
    if (unused.length > 0) log({ headless: "removed_left", folders: unused.length });
  } catch (err) {
    log({ headless: "left_failed", code: (err as NodeJS.ErrnoException).code ?? "unknown" });
  }
}

/** How a log names a process: its kernel name and state, never its command line. */
function described(p: PrefixProcess): string {
  return [p.name ?? "?", p.state].filter(Boolean).join(" ");
}

/** This machine, for localPrefixRunner. */
export function localRunnerHost(home: string, steam: SteamFolders): RunnerHost {
  return {
    home,
    env: process.env,
    libraries: () => steam.steamLibraryFolders(),
    steamClient: () => steamClientFolder(steam),
    fhs: () => existsSync("/usr/bin/true"),
    which: (name) => Bun.which(name),
    tmp: tmpdir(),
    async spawn(argv, env, cwd) {
      const child = Bun.spawn(argv, { cwd, env, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
      const diagnostic = await readDiagnostic(child.stderr).catch(() => "");
      return { code: await child.exited, diagnostic };
    },
    processes: (compatData) => prefixProcesses("/proc", compatData),
    runtimeDirsInUse: () => runtimeDirsInUse("/proc"),
    kill(pid, signal) {
      try {
        process.kill(pid, signal);
      } catch {
        // Already gone.
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

function outcome({ code, diagnostic }: { code: number; diagnostic: string }): RunOutcome {
  if (runtimeFailedToStart(code, diagnostic)) return { status: "runtime_missing" };
  return { status: "exited", code };
}

/**
 * The runner on this machine. On NixOS there is no FHS layout for the
 * runtime's preflight, so it runs inside `steam-run` (spike #366 on kaptan);
 * elsewhere the runtime's entry point is called directly. A headless run
 * puts `gamescope --backend headless` outside all of that, as the spike did.
 */
export function localPrefixRunner(host: RunnerHost): PrefixRunner {
  return {
    async processes(compatData) {
      return (await host.processes(compatData)).map((p) => p.command);
    },
    async stop(compatData) {
      for (const p of await host.processes(compatData)) host.kill(p.pid, "SIGTERM");
      for (let poll = 0; poll < STOP_POLLS; poll++) {
        if ((await host.processes(compatData)).length === 0) return;
        await host.wait(STOP_POLL_MS);
      }
      const killed = await host.processes(compatData);
      if (killed.length === 0) return;
      for (const p of killed) host.kill(p.pid, "SIGKILL");
      let left = killed;
      let polls = 0;
      for (; polls < KILL_POLLS; polls++) {
        left = await host.processes(compatData);
        if (left.length === 0) break;
        await host.wait(STOP_POLL_MS);
      }
      log({ prefix: "kill", killed: killed.map(described), left: left.map(described), waitedMs: polls * STOP_POLL_MS });
    },
    async run(run) {
      const libraries = await host.libraries();
      const runtime = await firstExecutable(libraries.map((library) => join(library, RUNTIME)));
      if (!runtime) return { status: "runtime_missing" };
      const proton = await firstExecutable(libraries.map((library) => join(library, PROTON)));
      if (!proton) return { status: "proton_missing" };
      const steamClient = await host.steamClient();
      if (!steamClient) return { status: "runtime_missing" };
      let wrapper: string[] = [];
      if (!host.fhs()) {
        const steamRun = STEAM_RUN.map((name) => host.which(name)).find((path) => path !== null);
        if (!steamRun) return { status: "runtime_missing" };
        wrapper = [steamRun];
      }
      let gamescope: string | undefined;
      if (run.headless) {
        gamescope = GAMESCOPE.map((name) => host.which(name)).find((path) => path !== null) ?? undefined;
        if (!gamescope) return { status: "gamescope_missing" };
      }

      const env: Record<string, string> = {};
      for (const name of KEPT) {
        const value = host.env[name];
        if (value !== undefined) env[name] = value;
      }
      Object.assign(env, {
        STEAM_COMPAT_DATA_PATH: run.compatData,
        STEAM_COMPAT_CLIENT_INSTALL_PATH: steamClient,
        STEAM_COMPAT_TOOL_PATHS: `${dirname(proton)}:${dirname(runtime)}`,
        // Proton's accessibility helper wants a desktop session; Install WoW's runs have none.
        PROTON_USE_XALIA: "0",
      });
      const argv = [...wrapper, runtime, `--verb=${run.verb}`, "--", proton, run.verb, ...run.command];
      if (!gamescope) return outcome(await host.spawn(argv, env, host.home));
      // gamescope's headless backend wants a runtime folder of its own, not the session's.
      const runtimeDir = await mkdtemp(join(host.tmp, RUNTIME_DIR));
      try {
        await removeLeftRuntimeDirs(host, runtimeDir);
        return outcome(await host.spawn([gamescope, ...HEADLESS, ...argv], { ...env, XDG_RUNTIME_DIR: runtimeDir }, host.home));
      } finally {
        await rm(runtimeDir, { recursive: true, force: true });
      }
    },
  };
}
