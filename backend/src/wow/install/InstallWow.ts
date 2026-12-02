/**
 * Install WoW, engine side (GLOSSARY: Install WoW). It answers every
 * `install.*` method; each step starts its processes only through the
 * prefix runner (ADR 0020).
 */

import { lstat, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { InstallProgress, PlayOwner } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import type { PrefixRunner } from "./PrefixRunner";

export interface InstallWowDeps {
  runner: PrefixRunner;
  /** Steam's `steamapps/compatdata` folder, where Steam looks for a shortcut's prefix; null when no Steam is found. */
  compatRoot: () => Promise<string | null>;
  /** The prefixes Install WoW made (ADR 0020: the engine runs Blizzard's programs only in those or the player's chosen one). */
  prefixes: { add(appId: number): void };
  progress: (event: InstallProgress) => void;
  playOwner: PlayOwner;
}

/** A Steam shortcut's appid: a positive 32-bit integer. */
function isShortcutAppId(appId: unknown): appId is number {
  return Number.isInteger(appId) && (appId as number) > 0 && (appId as number) < 2 ** 32;
}

/** Structured and path-free (AGENTS.md rule 8). */
function log(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ component: "install", ...fields }));
}

export class InstallWow {
  /** A step is running: Install WoW makes one prefix at a time. */
  #busy = false;

  constructor(private deps: InstallWowDeps) {}

  /** install.createPrefix (contracts.ts). Throws an EngineError naming the failure. */
  async createPrefix(appId: number): Promise<{ appId: number }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (this.deps.playOwner === "droiddeck") {
      throw new EngineError("not_on_droiddeck", "DroidDeck sets up Battle.net itself");
    }
    if (this.#busy) throw new EngineError("busy", "A prefix is already being made");
    this.#busy = true;
    try {
      return await this.#createPrefix(appId);
    } finally {
      this.#busy = false;
    }
  }

  async #createPrefix(appId: number): Promise<{ appId: number }> {
    const compatRoot = await this.deps.compatRoot();
    if (!compatRoot) throw new EngineError("steam_missing", "No Steam folder was found");
    const compatData = join(compatRoot, String(appId));
    if (await lstat(compatData).then(() => true, () => false)) {
      throw new EngineError("prefix_exists", "This shortcut already has a prefix");
    }
    this.deps.progress({ appId, step: "prefix", status: "running" });
    try {
      await this.#makePrefix(compatData);
    } catch (err) {
      // Proton may have written part of a prefix, which Steam would reuse.
      await rm(compatData, { recursive: true, force: true });
      log({ step: "prefix", appId, outcome: err instanceof EngineError ? err.code : "prefix_failed" });
      this.deps.progress({ appId, step: "prefix", status: "failed" });
      throw err;
    }
    this.deps.prefixes.add(appId);
    log({ step: "prefix", appId, outcome: "done" });
    this.deps.progress({ appId, step: "prefix", status: "done" });
    return { appId };
  }

  async #makePrefix(compatData: string): Promise<void> {
    let outcome;
    try {
      outcome = await this.deps.runner.run({ compatData, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] });
    } catch {
      throw new EngineError("prefix_failed", "Proton could not be started");
    }
    if (outcome.status === "runtime_missing") {
      throw new EngineError("runtime_missing", "Steam Linux Runtime 4 is not installed or cannot run here");
    }
    if (outcome.status === "proton_missing") {
      throw new EngineError("proton_missing", "Proton Experimental is not installed");
    }
    if (outcome.code !== 0) {
      throw new EngineError("prefix_failed", `Proton exited with code ${outcome.code}`);
    }
    const made = await stat(join(compatData, "pfx", "drive_c")).then((s) => s.isDirectory(), () => false);
    if (!made) throw new EngineError("prefix_failed", "Proton left no prefix");
  }
}
