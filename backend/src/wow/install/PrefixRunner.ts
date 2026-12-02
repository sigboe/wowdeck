/**
 * The prefix runner (GLOSSARY: Prefix runner): the one boundary through
 * which Install WoW starts an outside process. Every run goes through
 * Steam Linux Runtime and Proton, in a Steam shortcut's compat data
 * (ADR 0020). How the runtime is reached differs by system (SteamOS runs
 * it directly, NixOS only inside `steam-run`); callers never see that.
 * Tests replace the runner with a fake.
 */

import { existsSync } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { X_OK } from "node:constants";
import { dirname, join } from "node:path";
import { readDiagnostic, runtimeFailedToStart } from "../utils/steamRuntime";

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
}

/**
 * How a run ended. "runtime_missing": Steam Linux Runtime 4 isn't installed
 * or can't run on this system; "proton_missing": Proton Experimental isn't
 * installed. Neither started a process.
 */
export type RunOutcome =
  | { status: "exited"; code: number }
  | { status: "runtime_missing" }
  | { status: "proton_missing" };

export interface PrefixRunner {
  run(run: ProtonRun): Promise<RunOutcome>;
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
  /** Start `argv` and wait for it; `diagnostic` is a bounded prefix of its stderr, never logged. */
  spawn(argv: string[], env: Record<string, string>, cwd: string): Promise<{ code: number; diagnostic: string }>;
}

/** Proton Experimental's manifest requires Steam Linux Runtime 4 (tool 4183110). */
const RUNTIME = "steamapps/common/SteamLinuxRuntime_4/_v2-entry-point";
const PROTON = "steamapps/common/Proton - Experimental/proton";

/** The few variables a run keeps from the engine's environment. */
const KEPT = ["HOME", "PATH", "USER", "LOGNAME", "LANG", "LC_ALL"];

/** Where `steam-run` lives on NixOS when Decky's service PATH lacks it. */
const STEAM_RUN = ["steam-run", "/run/current-system/sw/bin/steam-run"];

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

/** This machine, for localPrefixRunner. */
export function localRunnerHost(home: string, steam: SteamFolders): RunnerHost {
  return {
    home,
    env: process.env,
    libraries: () => steam.steamLibraryFolders(),
    steamClient: () => steamClientFolder(steam),
    fhs: () => existsSync("/usr/bin/true"),
    which: (name) => Bun.which(name),
    async spawn(argv, env, cwd) {
      const child = Bun.spawn(argv, { cwd, env, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
      const diagnostic = await readDiagnostic(child.stderr).catch(() => "");
      return { code: await child.exited, diagnostic };
    },
  };
}

/**
 * The runner on this machine. On NixOS there is no FHS layout for the
 * runtime's preflight, so it runs inside `steam-run` (spike #366 on kaptan);
 * elsewhere the runtime's entry point is called directly.
 */
export function localPrefixRunner(host: RunnerHost): PrefixRunner {
  return {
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
      const { code, diagnostic } = await host.spawn(argv, env, host.home);
      if (runtimeFailedToStart(code, diagnostic)) return { status: "runtime_missing" };
      return { status: "exited", code };
    },
  };
}
