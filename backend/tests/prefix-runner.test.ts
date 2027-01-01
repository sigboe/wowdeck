/**
 * The local prefix runner: how a Proton run in a shortcut's compat data
 * becomes a process. It finds Steam Linux Runtime 4 and Proton
 * Experimental in Steam's libraries and reaches the runtime directly on a
 * system with Steam's usual FHS layout (SteamOS) or through `steam-run`
 * where there is none (NixOS). The process start itself is faked: no test
 * runs Wine.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { localPrefixRunner, prefixProcesses, type RunnerHost, runtimeDirsInUse } from "../src/wow/install/PrefixRunner";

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

interface FakeProcess {
  pid: number;
  command: string;
  compatData: string;
  ignoresTerm?: boolean;
  /** The kernel's name and state of it (/proc/<pid>/comm and stat). */
  name?: string;
  state?: string;
  /** Scans it still shows up in after SIGKILL, as a process blocked on I/O does; Infinity: it never goes. */
  lingers?: number;
  killed?: boolean;
}

function runner({
  fhs = true,
  steamRun = null as string | null,
  gamescope = "/usr/bin/gamescope" as string | null,
  exit = { code: 0, diagnostic: "" },
  running = [] as FakeProcess[],
  runtimeDirsInUse = async () => new Set<string>(),
}: {
  fhs?: boolean;
  steamRun?: string | null;
  gamescope?: string | null;
  exit?: { code: number; diagnostic: string };
  running?: FakeProcess[];
  runtimeDirsInUse?: RunnerHost["runtimeDirsInUse"];
} = {}) {
  const spawned: Spawned[] = [];
  const signals: string[] = [];
  const runtimeDirs: { path: string; mode: number; existed: boolean }[] = [];
  const host: RunnerHost = {
    home: join(ROOT, "home"),
    env: { HOME: join(ROOT, "home"), PATH: "/usr/bin:/bin", USER: "deck", LANG: "en_US.UTF-8", DISPLAY: ":0", SECRET_TOKEN: "x" },
    libraries: async () => [STEAM, CARD],
    steamClient: async () => STEAM,
    fhs: () => fhs,
    which: (name) => (name === "steam-run" ? steamRun : name === "gamescope" ? gamescope : null),
    tmp: join(ROOT, "tmp"),
    spawn: async (argv, env, cwd) => {
      spawned.push({ argv, env, cwd });
      if (env.XDG_RUNTIME_DIR) {
        runtimeDirs.push({ path: env.XDG_RUNTIME_DIR, mode: statSync(env.XDG_RUNTIME_DIR).mode & 0o777, existed: true });
      }
      return exit;
    },
    processes: async (compatData) => {
      for (const p of running.filter((p) => p.killed)) {
        if (p.lingers! <= 0) running.splice(running.indexOf(p), 1);
        else p.lingers!--;
      }
      return running
        .filter((p) => p.compatData === compatData)
        .map(({ pid, command, name, state }) => ({ pid, command, ...(name ? { name } : {}), ...(state ? { state } : {}) }));
    },
    runtimeDirsInUse,
    kill: (pid, signal) => {
      signals.push(`${signal} ${pid}`);
      const at = running.findIndex((p) => p.pid === pid);
      if (at < 0 || (signal === "SIGTERM" && running[at]!.ignoresTerm)) return;
      if (signal === "SIGKILL" && running[at]!.lingers) running[at]!.killed = true;
      else running.splice(at, 1);
    },
    wait: async () => {},
  };
  return { runner: localPrefixRunner(host), spawned, signals, runtimeDirs, running };
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(join(ROOT, "tmp"), { recursive: true });
  executable(RUNTIME);
  executable(PROTON);
});

const consoleError = console.error;
afterEach(() => {
  console.error = consoleError;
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

describe("a headless run (Battle.net's setup)", () => {
  const HEADLESS = { ...RUN, verb: "run" as const, headless: true, command: ["/x/Battle.net-Setup.exe", "--lang=enUS"] };

  test("runs inside gamescope's headless backend, with no display of the session and a private runtime folder", async () => {
    const { runner: r, spawned, runtimeDirs } = runner();

    expect(await r.run(HEADLESS)).toEqual({ status: "exited", code: 0 });
    expect(spawned[0]!.argv).toEqual([
      "/usr/bin/gamescope", "--backend", "headless", "-w", "640", "-h", "480", "--",
      RUNTIME, "--verb=run", "--", PROTON, "run", "/x/Battle.net-Setup.exe", "--lang=enUS",
    ]);
    expect(spawned[0]!.env.DISPLAY).toBeUndefined();
    expect(spawned[0]!.env.WAYLAND_DISPLAY).toBeUndefined();
    expect(runtimeDirs).toHaveLength(1);
    expect(runtimeDirs[0]!.mode).toBe(0o700);
    expect(existsSync(runtimeDirs[0]!.path)).toBe(false);
    expect(readdirSync(join(ROOT, "tmp"))).toEqual([]);
  });

  describe("the runtime folders of runs whose engine ended before them (a plugin reload)", () => {
    const TMP = join(ROOT, "tmp");
    const LEFT = join(TMP, "wowdeck-headless-aB3xY9");
    /** A folder last written to `minutes` ago. */
    const folder = (path: string, minutes: number) => {
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "gamescope-0.lock"), "");
      const then = Date.now() / 1000 - minutes * 60;
      utimesSync(path, then, then);
      return path;
    };

    test("the next headless run removes them", async () => {
      folder(LEFT, 10);

      await runner().runner.run(HEADLESS);

      expect(readdirSync(TMP)).toEqual([]);
    });

    test("one a process still uses stays, and so does one just made", async () => {
      folder(LEFT, 10);
      folder(join(TMP, "wowdeck-headless-justNw"), 0);

      await runner({ runtimeDirsInUse: async () => new Set([LEFT]) }).runner.run(HEADLESS);

      expect(readdirSync(TMP).sort()).toEqual(["wowdeck-headless-aB3xY9", "wowdeck-headless-justNw"]);
    });

    test("all stay when what runs can't be told", async () => {
      folder(LEFT, 10);

      await runner({ runtimeDirsInUse: async () => null }).runner.run(HEADLESS);

      expect(readdirSync(TMP)).toEqual(["wowdeck-headless-aB3xY9"]);
    });

    test("nothing else in the temp folder goes: another name, a file, or a link and what it points at", async () => {
      folder(join(TMP, "wowdeck-headless-"), 10);
      folder(join(TMP, "wowdeck-headless-notes-of-mine"), 10);
      folder(join(TMP, "nix-shell.aB3xY9"), 10);
      writeFileSync(join(TMP, "wowdeck-headless-aFile1"), "");
      const target = folder(join(ROOT, "elsewhere"), 10);
      symlinkSync(target, join(TMP, "wowdeck-headless-aLink1"));
      const before = readdirSync(TMP).sort();

      await runner().runner.run(HEADLESS);

      expect(readdirSync(TMP).sort()).toEqual(before);
      expect(readdirSync(target)).toEqual(["gamescope-0.lock"]);
    });
  });

  test("on NixOS gamescope starts steam-run, which starts the runtime", async () => {
    const { runner: r, spawned } = runner({ fhs: false, steamRun: "/bin/steam-run" });

    await r.run(HEADLESS);

    expect(spawned[0]!.argv.slice(7, 10)).toEqual(["--", "/bin/steam-run", RUNTIME]);
  });

  test("without gamescope nothing starts", async () => {
    const { runner: r, spawned } = runner({ gamescope: null });

    expect(await r.run(HEADLESS)).toEqual({ status: "gamescope_missing" });
    expect(spawned).toEqual([]);
  });
});

describe("the processes of a prefix", () => {
  const OTHER = join(STEAM, "steamapps/compatdata/1");

  test("lists the command lines running in one compat data only", async () => {
    const { runner: r } = runner({
      running: [
        { pid: 10, command: "C:\\Program Files (x86)\\Battle.net\\Battle.net.exe", compatData: COMPAT },
        { pid: 11, command: "C:\\other.exe", compatData: OTHER },
      ],
    });

    expect(await r.processes(COMPAT)).toEqual(["C:\\Program Files (x86)\\Battle.net\\Battle.net.exe"]);
  });

  test("stop asks every process in the prefix to end, and kills the ones that don't", async () => {
    const { runner: r, signals, running } = runner({
      running: [
        { pid: 10, command: "gamescope", compatData: COMPAT },
        { pid: 12, command: "Agent.exe", compatData: COMPAT, ignoresTerm: true },
        { pid: 11, command: "other", compatData: OTHER },
      ],
    });

    await r.stop(COMPAT);

    expect(signals).toEqual(["SIGTERM 10", "SIGTERM 12", "SIGKILL 12"]);
    expect(running.map((p) => p.pid)).toEqual([11]);
  });

  test("stop answers once a killed process is gone, not while it still finishes its I/O", async () => {
    const { runner: r, running } = runner({
      running: [{ pid: 12, command: "C:\\windows\\system32\\services.exe", compatData: COMPAT, ignoresTerm: true, lingers: 3 }],
    });

    await r.stop(COMPAT);

    expect(running).toEqual([]);
  });

  test("a process that outlives the kill is logged by its kernel name and state, with how long the stop waited for it", async () => {
    const { runner: r } = runner({
      running: [{ pid: 12, command: "C:\\windows\\system32\\services.exe", compatData: COMPAT, ignoresTerm: true, lingers: Infinity, name: "services.exe", state: "D" }],
    });
    const logged: string[] = [];
    console.error = (line: string) => logged.push(String(line));

    await r.stop(COMPAT);

    expect(logged.map((line) => JSON.parse(line))).toContainEqual({ component: "install", prefix: "kill", killed: ["services.exe D"], left: ["services.exe D"], waitedMs: 5000 });
  });

  test("the local scan reads each process's compat data from its environment", async () => {
    const proc = join(ROOT, "proc");
    const fake = (pid: number, environ: string[], cmdline: string[]) => {
      mkdirSync(join(proc, String(pid)), { recursive: true });
      writeFileSync(join(proc, String(pid), "environ"), environ.map((e) => `${e}\0`).join(""));
      writeFileSync(join(proc, String(pid), "cmdline"), cmdline.map((c) => `${c}\0`).join(""));
    };
    fake(10, ["HOME=/h", `STEAM_COMPAT_DATA_PATH=${COMPAT}`], ["C:\\Battle.net.exe", "--session=1"]);
    fake(11, [`STEAM_COMPAT_DATA_PATH=${COMPAT}/x`], ["other"]);
    fake(12, ["HOME=/h"], ["bash"]);
    mkdirSync(join(proc, "self"));

    expect(await prefixProcesses(proc, COMPAT)).toEqual([{ pid: 10, command: "C:\\Battle.net.exe --session=1" }]);
  });

  test("the local scan gives each process's kernel name and state, which a log names instead of its command line", async () => {
    const proc = join(ROOT, "proc");
    mkdirSync(join(proc, "10"), { recursive: true });
    writeFileSync(join(proc, "10", "environ"), `STEAM_COMPAT_DATA_PATH=${COMPAT}\0`);
    writeFileSync(join(proc, "10", "cmdline"), "C:\\windows\\system32\\services.exe\0");
    writeFileSync(join(proc, "10", "comm"), "services.exe\n");
    // The name sits in parentheses and may hold its own: the state follows the last one.
    writeFileSync(join(proc, "10", "stat"), "10 (services.exe) D 1 10 10 0 -1");

    expect(await prefixProcesses(proc, COMPAT)).toEqual([
      { pid: 10, command: "C:\\windows\\system32\\services.exe", name: "services.exe", state: "D" },
    ]);
  });

  describe("the runtime folders in use", () => {
    const proc = join(ROOT, "proc");
    const fake = (pid: number, environ: string[] | null, cmdline: string[]) => {
      mkdirSync(join(proc, String(pid)), { recursive: true });
      // gamescope may run with a capability, which hides its environment from its own user.
      if (environ) writeFileSync(join(proc, String(pid), "environ"), environ.map((e) => `${e}\0`).join(""));
      writeFileSync(join(proc, String(pid), "cmdline"), cmdline.map((c) => `${c}\0`).join(""));
    };

    test("are read from each process's environment", async () => {
      fake(10, ["HOME=/h", "XDG_RUNTIME_DIR=/tmp/wowdeck-headless-aB3xY9"], ["gamescope", "--backend", "headless"]);
      fake(11, ["XDG_RUNTIME_DIR=/run/user/1000"], ["steam"]);
      fake(12, null, ["gamescope", "--steam"]);
      fake(13, ["HOME=/h"], ["bash"]);

      expect(await runtimeDirsInUse(proc)).toEqual(new Set(["/tmp/wowdeck-headless-aB3xY9", "/run/user/1000"]));
    });

    test("can't be told while a headless gamescope's environment can't be read, nor without the processes", async () => {
      expect(await runtimeDirsInUse(proc)).toBeNull();
      fake(12, null, ["/usr/bin/gamescope", "--backend", "headless", "-w", "640"]);

      expect(await runtimeDirsInUse(proc)).toBeNull();
    });
  });

  test("a compat data under a home with non-ASCII letters is found by its UTF-8 bytes", async () => {
    const proc = join(ROOT, "proc");
    const compat = "/home/josé/.local/share/Steam/steamapps/compatdata/3434826859";
    mkdirSync(join(proc, "20"), { recursive: true });
    // The kernel hands back the environment's raw bytes, as the process's UTF-8 locale wrote them.
    writeFileSync(join(proc, "20", "environ"), Buffer.from(`LANG=C.UTF-8\0STEAM_COMPAT_DATA_PATH=${compat}\0`, "utf8"));
    writeFileSync(join(proc, "20", "cmdline"), "C:\\Battle.net.exe\0");

    expect(await prefixProcesses(proc, compat)).toEqual([{ pid: 20, command: "C:\\Battle.net.exe" }]);
  });
});
