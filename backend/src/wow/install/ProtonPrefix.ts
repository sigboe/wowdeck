/**
 * A shortcut's Proton prefix, made before Steam ever launches the shortcut
 * (ADR 0020): Proton runs `cmd.exe /c ver` with `waitforexitandrun` in the
 * shortcut's compat data folder, which makes the prefix as Steam's own
 * first launch would; Steam's launch then reuses it. Install WoW's setup
 * makes a new Battle.net's prefix this way (about 6 s).
 */

import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { EngineError } from "../../bridge/jsonl";
import type { PrefixRunner, RunOutcome } from "./PrefixRunner";

/** Make the prefix in `compatData`; throws "runtime_missing", "proton_missing", "gamescope_missing" or "prefix_failed". */
export async function makePrefix(runner: Pick<PrefixRunner, "run">, compatData: string): Promise<void> {
  let outcome;
  try {
    // Steam makes this folder at a shortcut's first launch; before that it
    // doesn't exist, and Proton fails on its `pfx.lock`.
    await mkdir(compatData, { recursive: true });
    outcome = await runner.run({ compatData, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] });
  } catch {
    throw new EngineError("prefix_failed", "Proton could not be started");
  }
  if (outcome.status !== "exited") throwIfNotStarted(outcome);
  if (outcome.status === "exited" && outcome.code !== 0) {
    throw new EngineError("prefix_failed", `Proton exited with code ${outcome.code}`);
  }
  const made = await stat(join(compatData, "pfx", "drive_c")).then((s) => s.isDirectory(), () => false);
  if (!made) throw new EngineError("prefix_failed", "Proton left no prefix");
}

/** A run the prefix runner couldn't start: what was missing. */
export function throwIfNotStarted(outcome: RunOutcome): void {
  if (outcome.status === "runtime_missing") {
    throw new EngineError("runtime_missing", "Steam Linux Runtime 4 is not installed or cannot run here");
  }
  if (outcome.status === "proton_missing") {
    throw new EngineError("proton_missing", "Proton Experimental is not installed");
  }
  if (outcome.status === "gamescope_missing") {
    throw new EngineError("gamescope_missing", "gamescope was not found");
  }
}
