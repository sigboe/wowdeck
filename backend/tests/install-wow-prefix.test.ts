/**
 * A shortcut's Proton prefix (ProtonPrefix), as Install WoW's setup makes a
 * new Battle.net's: the engine makes it itself through the prefix runner,
 * before Steam ever launches the shortcut. A fake runner stands in for
 * Steam Linux Runtime and Proton, so no test runs Wine (deterministic
 * tests, AGENTS.md).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePrefix } from "../src/wow/install/ProtonPrefix";
import type { ProtonRun, RunOutcome } from "../src/wow/install/PrefixRunner";

const ROOT = "/tmp/opencode/wowdeck-tests/install-wow-prefix";
const COMPAT_DATA = join(ROOT, "steamapps/compatdata/3434826859");

/** A runner standing in for Proton: `outcome` is what it answers, `writes` whether it leaves Proton's prefix layout behind. */
function proton({ outcome = { status: "exited", code: 0 } as RunOutcome | Error, writes = true } = {}) {
  const runs: ProtonRun[] = [];
  return {
    runs,
    async run(run: ProtonRun): Promise<RunOutcome> {
      runs.push(run);
      // Like Proton: it locks `<compatData>/pfx.lock` first, and exits 1 when
      // the shortcut's compat data folder doesn't exist yet (kaptan, 2026-12-02).
      if (!existsSync(run.compatData)) return { status: "exited", code: 1 };
      if (writes) {
        mkdirSync(join(run.compatData, "pfx/drive_c/windows"), { recursive: true });
        writeFileSync(join(run.compatData, "version"), "11.0-100");
      }
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
}

/** The code `makePrefix` throws; null when it made the prefix. */
const failure = (made: Promise<void>) => made.then(() => null, (err: { code?: string }) => err.code);

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(join(ROOT, "steamapps/compatdata"), { recursive: true });
});

afterEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("making a shortcut's prefix", () => {
  test("runs Proton's waitforexitandrun in the shortcut's compat data, which it makes first", async () => {
    const runner = proton();

    expect(await failure(makePrefix(runner, COMPAT_DATA))).toBeNull();

    expect(runner.runs).toEqual([{ compatData: COMPAT_DATA, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] }]);
    expect(existsSync(join(COMPAT_DATA, "pfx/drive_c"))).toBe(true);
  });

  test.each([
    ["a non-zero exit", { status: "exited", code: 1 } as RunOutcome, "prefix_failed"],
    ["a missing Steam Linux Runtime", { status: "runtime_missing" } as RunOutcome, "runtime_missing"],
    ["a missing Proton", { status: "proton_missing" } as RunOutcome, "proton_missing"],
    ["a runner that throws", new Error("spawn failed"), "prefix_failed"],
  ])("%s is reported", async (_name, outcome, code) => {
    expect(await failure(makePrefix(proton({ outcome }), COMPAT_DATA))).toBe(code);
  });

  test("an exit 0 that leaves no prefix is a failure", async () => {
    expect(await failure(makePrefix(proton({ writes: false }), COMPAT_DATA))).toBe("prefix_failed");
  });
});
