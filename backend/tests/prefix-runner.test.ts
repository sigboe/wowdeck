/**
 * The local prefix runner: how a Proton run in a shortcut's compat data
 * becomes a process. It finds Steam Linux Runtime 4 and Proton
 * Experimental in Steam's libraries and reaches the runtime directly on a
 * system with Steam's usual FHS layout (SteamOS) or through `steam-run`
 * where there is none (NixOS). The process start itself is faked: no test
 * runs Wine.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { localPrefixRunner, type RunnerHost } from "../src/wow/install/PrefixRunner";

const ROOT = "/tmp/opencode/wowdeck-tests/prefix-runner";
const STEAM = join(ROOT, "home/.local/share/Steam");
const CARD = join(ROOT, "card");
const RUNTIME = join(STEAM, "steamapps/common/SteamLinuxRuntime_4/_v2-entry-point");
const PROTON = join(CARD, "steamapps/common/Proton - Experimental/proton");
const COMPAT = join(STEAM, "steamapps/compatdata/3434826859");
const RUN = { compatData: COMPAT, verb: "waitforexitandrun" as const, command: ["cmd.exe", "/c", "ver"] };

function executable(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
}

interface Spawned { argv: string[]; env: Record<string, string>; cwd: string }

function runner({
  fhs = true,
  steamRun = null as string | null,
  exit = { code: 0, diagnostic: "" },
}: { fhs?: boolean; steamRun?: string | null; exit?: { code: number; diagnostic: string } } = {}) {
  const spawned: Spawned[] = [];
  const host: RunnerHost = {
    home: join(ROOT, "home"),
    env: { HOME: join(ROOT, "home"), PATH: "/usr/bin:/bin", USER: "deck", LANG: "en_US.UTF-8", DISPLAY: ":0", SECRET_TOKEN: "x" },
    libraries: async () => [STEAM, CARD],
    steamClient: async () => STEAM,
    fhs: () => fhs,
    which: (name) => (name === "steam-run" ? steamRun : null),
    spawn: async (argv, env, cwd) => {
      spawned.push({ argv, env, cwd });
      return exit;
    },
  };
  return { runner: localPrefixRunner(host), spawned };
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  executable(RUNTIME);
  executable(PROTON);
});

afterEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("the local prefix runner", () => {
  test("on SteamOS it calls the runtime's entry point directly, with Proton inside it", async () => {
    const { runner: r, spawned } = runner();

    expect(await r.run(RUN)).toEqual({ status: "exited", code: 0 });
    expect(spawned.map((s) => s.argv)).toEqual([[
      RUNTIME, "--verb=waitforexitandrun", "--", PROTON, "waitforexitandrun", "cmd.exe", "/c", "ver",
    ]]);
  });

  test("hands Proton the compat data, Steam and both tools, and nothing it doesn't need", async () => {
    const { runner: r, spawned } = runner();

    await r.run(RUN);

    expect(spawned[0]!.env).toEqual({
      HOME: join(ROOT, "home"),
      PATH: "/usr/bin:/bin",
      USER: "deck",
      LANG: "en_US.UTF-8",
      STEAM_COMPAT_DATA_PATH: COMPAT,
      STEAM_COMPAT_CLIENT_INSTALL_PATH: STEAM,
      STEAM_COMPAT_TOOL_PATHS: `${dirname(PROTON)}:${dirname(RUNTIME)}`,
      PROTON_USE_XALIA: "0",
    });
    expect(spawned[0]!.cwd).toBe(join(ROOT, "home"));
  });

  test("on NixOS it reaches the runtime through steam-run", async () => {
    const { runner: r, spawned } = runner({ fhs: false, steamRun: "/run/current-system/sw/bin/steam-run" });

    expect(await r.run(RUN)).toEqual({ status: "exited", code: 0 });
    expect(spawned[0]!.argv.slice(0, 3)).toEqual(["/run/current-system/sw/bin/steam-run", RUNTIME, "--verb=waitforexitandrun"]);
  });

  test("without Steam's FHS layout or steam-run the runtime can't run", async () => {
    const { runner: r, spawned } = runner({ fhs: false });

    expect(await r.run(RUN)).toEqual({ status: "runtime_missing" });
    expect(spawned).toEqual([]);
  });

  test("a missing runtime is reported without starting anything", async () => {
    rmSync(dirname(RUNTIME), { recursive: true });
    const { runner: r, spawned } = runner();

    expect(await r.run(RUN)).toEqual({ status: "runtime_missing" });
    expect(spawned).toEqual([]);
  });

  test("a missing Proton is reported without starting anything", async () => {
    rmSync(dirname(PROTON), { recursive: true });
    const { runner: r, spawned } = runner();

    expect(await r.run(RUN)).toEqual({ status: "proton_missing" });
    expect(spawned).toEqual([]);
  });

  test("a runtime that fails its own start is a missing runtime, not a Proton failure", async () => {
    const { runner: r } = runner({ exit: { code: 1, diagnostic: "bwrap: execvp true: No such file or directory\n" } });

    expect(await r.run(RUN)).toEqual({ status: "runtime_missing" });
  });

  test("any other exit code is Proton's", async () => {
    const { runner: r } = runner({ exit: { code: 5, diagnostic: "wine: something failed\n" } });

    expect(await r.run(RUN)).toEqual({ status: "exited", code: 5 });
  });
});
