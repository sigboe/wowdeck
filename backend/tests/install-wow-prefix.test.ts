/**
 * Install WoW's prefix step, engine side: install.createPrefix. Given a
 * shortcut's appid, the engine makes that shortcut's Proton prefix itself
 * through the prefix runner. A fake runner stands in for Steam Linux
 * Runtime and Proton, so no test runs Wine (deterministic tests, AGENTS.md).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EventMap } from "../src/api/contracts";
import { installHandlers } from "../src/api/handlers/install";
import { subset } from "./helpers/subset";
import { JsonlServer } from "../src/bridge/jsonl";
import { InstallWow } from "../src/wow/install/InstallWow";
import type { ProtonRun, RunOutcome } from "../src/wow/install/PrefixRunner";

const ROOT = "/tmp/opencode/wowdeck-tests/install-wow-prefix";
const COMPAT = join(ROOT, "steamapps/compatdata");
const APPID = 3434826859;

/** What only install.setupBattleNet uses; this file never calls it. */
const SETUP_ONLY = {
  completed: () => {},
  download: () => {},
  register: async () => null,
  shortcuts: { find: async () => null },
  steamShortcuts: async () => [],
  fetchInstaller: async () => {},
  wait: async () => {},
  patchStatus: async () => "live" as const,
  saved: { load: () => null, save: () => {} },
};

interface Options {
  /** What the fake runner answers. */
  outcome?: RunOutcome | Error;
  /** Whether the fake runner leaves Proton's prefix layout behind. */
  writes?: boolean;
  /** Steam's compatdata folder, or null when no Steam is found. */
  compatRoot?: string | null;
  owner?: "wowdeck" | "droiddeck";
}

function engine({ outcome = { status: "exited", code: 0 }, writes = true, compatRoot = COMPAT, owner = "wowdeck" }: Options = {}) {
  const runs: ProtonRun[] = [];
  const registered: number[] = [];
  const progress: EventMap["install.progress"][] = [];
  const runner = {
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
    processes: async () => [],
    stop: async () => {},
  };
  const installWow = new InstallWow({
    runner,
    compatRoot: async () => compatRoot,
    prefixes: { add: (appId) => void registered.push(appId), has: () => false },
    progress: (event) => progress.push(event),
    ...SETUP_ONLY,
    playOwner: owner,
  });
  const call = async (method: string, params: unknown) => {
    let response: { result?: unknown; error?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ installWow })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response;
  };
  return {
    createPrefix: (appId: unknown) => call("install.createPrefix", { appId }),
    runs,
    registered,
    progress,
  };
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(COMPAT, { recursive: true });
});

afterEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("creating a shortcut's prefix (install.createPrefix)", () => {
  test("runs Proton's waitforexitandrun in the shortcut's compat data and registers the prefix", async () => {
    const e = engine();

    const response = await e.createPrefix(APPID);

    expect(response.result).toEqual({ result: { appId: APPID }, error: null });
    expect(e.runs).toEqual([
      { compatData: join(COMPAT, String(APPID)), verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] },
    ]);
    expect(existsSync(join(COMPAT, String(APPID), "pfx/drive_c"))).toBe(true);
    expect(e.registered).toEqual([APPID]);
  });

  test.each([
    ["a non-zero exit", { status: "exited", code: 1 } as RunOutcome, "prefix_failed"],
    ["a missing Steam Linux Runtime", { status: "runtime_missing" } as RunOutcome, "runtime_missing"],
    ["a missing Proton", { status: "proton_missing" } as RunOutcome, "proton_missing"],
    ["a runner that throws", new Error("spawn failed"), "prefix_failed"],
  ])("%s is reported, and no half-made prefix stays or is registered", async (_name, outcome, code) => {
    const e = engine({ outcome });

    const response = await e.createPrefix(APPID);

    expect(response.result).toMatchObject({ result: null, error: { code } });
    expect(existsSync(join(COMPAT, String(APPID)))).toBe(false);
    expect(e.registered).toEqual([]);
  });

  test("an exit 0 that leaves no prefix is a failure", async () => {
    const e = engine({ writes: false });

    const response = await e.createPrefix(APPID);

    expect(response.result).toMatchObject({ result: null, error: { code: "prefix_failed" } });
    expect(e.registered).toEqual([]);
  });

  test("a shortcut that already has compat data keeps it as it is", async () => {
    mkdirSync(join(COMPAT, String(APPID), "pfx"), { recursive: true });
    writeFileSync(join(COMPAT, String(APPID), "pfx/player.reg"), "kept");
    const e = engine();

    const response = await e.createPrefix(APPID);

    expect(response.result).toMatchObject({ result: null, error: { code: "prefix_exists" } });
    expect(e.runs).toEqual([]);
    expect(existsSync(join(COMPAT, String(APPID), "pfx/player.reg"))).toBe(true);
    expect(e.registered).toEqual([]);
  });

  test("no Steam folder is reported without running anything", async () => {
    const e = engine({ compatRoot: null });

    const response = await e.createPrefix(APPID);

    expect(response.result).toMatchObject({ result: null, error: { code: "steam_missing" } });
    expect(e.runs).toEqual([]);
  });

  test.each([0, -1, 1.5, 2 ** 32, "3434826859", null])("appid %p is refused without running anything", async (appId) => {
    const e = engine();

    const response = await e.createPrefix(appId);

    expect(response.result).toMatchObject({ result: null, error: { code: "invalid_request" } });
    expect(e.runs).toEqual([]);
  });

  test("on DroidDeck nothing runs", async () => {
    const e = engine({ owner: "droiddeck" });

    const response = await e.createPrefix(APPID);

    expect(response.result).toMatchObject({ result: null, error: { code: "not_on_droiddeck" } });
    expect(e.runs).toEqual([]);
  });

  test("a second prefix is refused while one is being made", async () => {
    let finish!: (outcome: RunOutcome) => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const runs: ProtonRun[] = [];
    const installWow = new InstallWow({
      runner: {
        run: (run) => {
          runs.push(run);
          mkdirSync(join(run.compatData, "pfx/drive_c"), { recursive: true });
          started();
          return new Promise((resolve) => (finish = resolve));
        },
        processes: async () => [],
        stop: async () => {},
      },
      compatRoot: async () => COMPAT,
      prefixes: { add: () => {}, has: () => false },
      progress: () => {},
      ...SETUP_ONLY,
      playOwner: "wowdeck",
    });

    const first = installWow.createPrefix(APPID);
    await running;
    const second = await installWow.createPrefix(APPID + 1).then(() => null, (err: { code?: string }) => err.code);
    finish({ status: "exited", code: 0 });

    expect(second).toBe("busy");
    expect(await first).toEqual({ appId: APPID });
    expect(runs.map((run) => run.compatData)).toEqual([join(COMPAT, String(APPID))]);
  });

  test("reports the prefix step as running, then done", async () => {
    const e = engine();

    await e.createPrefix(APPID);

    expect(e.progress).toEqual([
      { appId: APPID, step: "prefix", status: "running" },
      { appId: APPID, step: "prefix", status: "done" },
    ]);
  });

  test("reports the prefix step as running, then failed", async () => {
    const e = engine({ outcome: { status: "exited", code: 3 } });

    await e.createPrefix(APPID);

    expect(e.progress).toEqual([
      { appId: APPID, step: "prefix", status: "running" },
      { appId: APPID, step: "prefix", status: "failed" },
    ]);
  });
});
