/**
 * Setting up a new Battle.net, engine side: the setup an install run
 * (install.run with `setup`) runs first. Given the shortcut the frontend
 * created, the engine checks it was saved, makes its prefix, fetches
 * Blizzard's installer, runs it headless and stops the Battle.net it
 * starts, publishing each step as the run's. A fake prefix runner stands
 * in for Proton and a fake fetch for downloader.battle.net: no test runs
 * Wine or reaches the network (AGENTS.md rule 7). No Agent is installed
 * here: a run whose setup succeeds goes on to its Agent step and hands off
 * there, past what these tests look at (install-run-engine.test.ts follows
 * a run to its download).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InstallRunRequest, InstallRunState, InstallStep, SavedShortcut } from "../src/api/contracts";
import { installHandlers } from "../src/api/handlers/install";
import { EngineError, JsonlServer } from "../src/bridge/jsonl";
import { InstallWow } from "../src/wow/install/InstallWow";
import type { ProtonRun, RunOutcome } from "../src/wow/install/PrefixRunner";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-wow-setup";
const COMPAT = join(ROOT, "steamapps/compatdata");
const APPID = 3434826859;
const PREFIX = join(COMPAT, String(APPID));
const BATTLE_NET = join(PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net");
const RUNNING_BATTLE_NET = "C:\\Program Files (x86)\\Battle.net\\Battle.net.exe --from-setup";
const SHORTCUT: SavedShortcut = { appId: APPID, name: "Battle.net", exe: '"x"', startDir: '"y"', icon: "", launchOptions: "" };
/** Start through a new Battle.net in the shortcut the frontend just created: Classic Era, Steam in English in the US. */
const REQUEST: InstallRunRequest = {
  versionUid: "wow_classic_era",
  folder: join(ROOT, "home/deck/Games/World of Warcraft"),
  lang: "enUS",
  region: "us",
  battleNet: APPID,
  setup: { branding: { branding: "world-of-warcraft-classic", set: "horde" } },
};

interface Options {
  shortcut?: SavedShortcut | null;
  prefix?: RunOutcome;
  /** What fetching the installer does. */
  installer?: "ok" | EngineError;
  /** How the headless setup run behaves. */
  setup?: "installs" | "never-starts-battle-net" | "exits-early" | "installs-then-errors" | RunOutcome;
  /** A process that survives stop. */
  stuck?: boolean;
  /** Stop finds nothing to end, so the setup run never returns. */
  unstoppable?: boolean;
  owner?: "wowdeck" | "droiddeck";
}

function file(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "MZ");
}

function engine({
  shortcut = SHORTCUT,
  prefix = { status: "exited", code: 0 },
  installer = "ok",
  setup = "installs",
  stuck = false,
  unstoppable = false,
  owner = "wowdeck",
}: Options = {}) {
  const runs: ProtonRun[] = [];
  /** What happened, in order: the run's steps as it published them, and each stop the runner was asked for. */
  const steps: string[] = [];
  const published: InstallRunState[] = [];
  const listeners: (() => void)[] = [];
  const fetched: string[] = [];
  let running: string[] = [];
  let endSetup: ((outcome: RunOutcome) => void) | null = null;
  const installWow = new InstallWow({
    runner: {
      async run(run) {
        // The Agent helper: there is no Agent here, so it never comes up.
        if (run.command[0]!.endsWith("cscript.exe")) return { status: "exited", code: 1 };
        runs.push(run);
        if (!run.headless) {
          // Like Proton: no compat data folder, no prefix (it can't take `pfx.lock`).
          if (!existsSync(run.compatData)) return { status: "exited", code: 1 };
          mkdirSync(join(run.compatData, "pfx/drive_c/windows"), { recursive: true });
          return prefix;
        }
        if (typeof setup === "object") return setup;
        if (setup === "exits-early") return { status: "exited", code: 0 };
        file(join(BATTLE_NET, "Battle.net Launcher.exe"));
        file(join(BATTLE_NET, "Battle.net.exe"));
        if (setup === "installs-then-errors") return { status: "exited", code: 1 };
        running = ["gamescope --backend headless", "C:\\windows\\system32\\services.exe"];
        if (setup === "installs") running.push(RUNNING_BATTLE_NET);
        return new Promise((resolve) => (endSetup = resolve));
      },
      async processes() {
        return running;
      },
      async stop() {
        steps.push("runner stop");
        running = stuck ? ["C:\\ProgramData\\Battle.net\\Agent\\Agent.exe"] : [];
        if (!unstoppable) endSetup?.({ status: "exited", code: 143 });
      },
    },
    compatRoot: async () => COMPAT,
    prefixes: { add: () => {}, has: () => true },
    download: () => {},
    run: (run) => {
      published.push(run);
      if (run.ended === null && steps.at(-1) !== run.step) steps.push(run.step);
      listeners.forEach((listener) => listener());
    },
    register: async () => null,
    shortcuts: { find: async (appId) => (shortcut?.appId === appId ? shortcut : null) },
    steamShortcuts: async () => [{ appId: APPID, name: SHORTCUT.name }],
    fetchInstaller: async (destination) => {
      fetched.push(destination);
      if (installer !== "ok") throw installer;
      writeFileSync(destination, "MZ");
    },
    wait: async () => {},
    playOwner: owner,
    patchStatus: async () => "live",
    saved: { load: () => null, save: () => {} },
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
  /** Resolves once the run published a state that `match` takes. */
  const when = (match: (run: InstallRunState) => boolean) =>
    new Promise<InstallRunState>((resolve) => {
      const check = () => {
        const found = published.find(match);
        if (found) resolve(found);
        return found !== undefined;
      };
      if (!check()) listeners.push(check);
    });
  const e = {
    /** A run was published and hasn't ended: it carries on after the test unless the test waits. */
    running: () => published.length > 0 && !published.some((run) => run.ended !== null),
    /** Start through the new Battle.net (install.run): `REQUEST`, changed by `request`. */
    start: (request: Record<string, unknown> = {}) => call("install.run", { ...REQUEST, ...request }),
    /** The setup is over: it failed, or the run went on to its Agent step. */
    setUp: () => when((run) => run.ended !== null || run.step === "agent"),
    /** The run's end. */
    ended: () => when((run) => run.ended !== null),
    launcher: (appId: unknown) => call("install.launcher", { appId }),
    runs,
    steps,
    fetched,
  };
  last = e;
  return e;
}

/** The test's engine, whose run afterEach lets finish. */
let last: { running: () => boolean; ended: () => Promise<InstallRunState> } | null = null;

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(COMPAT, { recursive: true });
});

afterEach(async () => {
  // A run a test left on its Agent step goes on to its handoff; ended here, it can't
  // reach into the next test's prefix (CI, 2026-12-08: the next test found it there).
  if (last?.running()) await last.ended();
  last = null;
  rmSync(ROOT, { recursive: true, force: true });
});

describe("setting up a new Battle.net, as an install run's first steps (install.run)", () => {
  test("answers at once, then runs every setup step in order, publishing each, and goes on to the Agent", async () => {
    const e = engine();

    const response = await e.start();
    const setUp = await e.setUp();

    expect(response.result).toMatchObject({ result: { run: { appId: APPID, step: "shortcut", ended: null } }, error: null });
    expect(setUp).toMatchObject({ step: "agent", ended: null, error: null });
    expect(e.steps).toEqual(["shortcut", "prefix", "installer", "setup", "stop", "runner stop", "agent"]);
  });

  test("runs Blizzard's installer headless, with the language, the region in its upper case, and Battle.net's own folder in the prefix", async () => {
    const e = engine();

    await e.start({ lang: "deDE", region: "eu" });
    await e.setUp();

    expect(e.runs).toEqual([
      { compatData: PREFIX, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] },
      {
        compatData: PREFIX,
        verb: "run",
        headless: true,
        command: [e.fetched[0]!, "--lang=deDE", "--region=EU", "--installpath=C:\\Program Files (x86)\\Battle.net"],
      },
    ]);
    expect(e.runs[1]!.command.join(" ")).not.toContain("DefaultInstallPath");
  });

  test("keeps no installer or config of its own once Battle.net is in", async () => {
    const e = engine();

    await e.start();
    await e.setUp();

    expect(existsSync(e.fetched[0]!)).toBe(false);
    expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
    expect(existsSync(join(PREFIX, "pfx/drive_c/users/steamuser/AppData/Roaming/Battle.net/Battle.net.config"))).toBe(false);
  });

  const failures: [string, Options, InstallStep, string][] = [
    ["the shortcut Steam never saved", { shortcut: null }, "shortcut", "shortcut_missing"],
    ["a prefix Proton couldn't make", { prefix: { status: "exited", code: 1 } }, "prefix", "prefix_failed"],
    ["an installer that couldn't be fetched", { installer: new EngineError("installer_failed", "offline") }, "installer", "installer_failed"],
    ["an installer from the wrong host", { installer: new EngineError("installer_refused", "no") }, "installer", "installer_refused"],
    ["no gamescope", { setup: { status: "gamescope_missing" } }, "setup", "gamescope_missing"],
    ["a setup that ends without installing Battle.net", { setup: "exits-early" }, "setup", "setup_failed"],
    ["a setup that exits with an error after writing Battle.net's launcher", { setup: "installs-then-errors" }, "setup", "setup_failed"],
    ["a setup that never starts Battle.net", { setup: "never-starts-battle-net" }, "setup", "setup_timeout"],
    ["a Battle.net that won't stop", { stuck: true }, "stop", "stop_failed"],
    ["a setup run that never returns after stop", { unstoppable: true }, "stop", "stop_failed"],
    ["a timed-out setup whose run never returns after stop", { setup: "never-starts-battle-net", unstoppable: true }, "setup", "setup_timeout"],
  ];

  test.each(failures)("%s ends the run setupFailed on its step, and leaves no Battle.net behind", async (_name, options, step, code) => {
    const e = engine(options);

    await e.start();
    const ended = await e.ended();

    expect(ended).toMatchObject({ appId: APPID, ended: "setupFailed", step, error: { code } });
    expect(existsSync(PREFIX)).toBe(false);
    expect(readdirSync(COMPAT)).toEqual([]);
  });

  test("a failed setup stops whatever it started before removing the prefix", async () => {
    const e = engine({ setup: "never-starts-battle-net" });

    await e.start();
    await e.ended();

    expect(e.steps).toEqual(["shortcut", "prefix", "installer", "setup", "runner stop"]);
  });

  test("a setup whose run never returns still ends, so the next run can start", async () => {
    const e = engine({ unstoppable: true });

    await e.start();
    await e.ended();

    expect((await e.start({ battleNet: APPID + 1 })).result).toMatchObject({ error: null });
  });

  test("a second run is refused while one sets Battle.net up", async () => {
    const e = engine();

    await e.start();
    const second = await e.start({ battleNet: APPID + 1 });
    await e.setUp();

    expect(second.result).toMatchObject({ result: null, error: { code: "busy" } });
  });

  test("a shortcut that already has compat data keeps it as it is: the setup fails before anything runs", async () => {
    mkdirSync(join(PREFIX, "pfx"), { recursive: true });
    writeFileSync(join(PREFIX, "pfx/player.reg"), "kept");
    const e = engine();

    await e.start();

    expect(await e.ended()).toMatchObject({ ended: "setupFailed", error: { code: "prefix_exists" } });
    expect(e.runs).toEqual([]);
    expect(existsSync(join(PREFIX, "pfx/player.reg"))).toBe(true);
  });

  test.each([
    ["an appid that isn't a shortcut's", { battleNet: 0 }],
    ["a language that isn't Blizzard's form", { lang: "en; rm -rf" }],
    ["a region Blizzard's installer isn't given (China has none)", { region: "cn" }],
    ["a branding the catalogue doesn't have", { setup: { branding: { branding: "starcraft", set: "main" } } }],
    ["a set its branding doesn't have", { setup: { branding: { branding: "world-of-warcraft", set: "horde" } } }],
    ["no branding", { setup: { branding: "battle-net" } }],
  ])("%s is refused before anything starts", async (_name, request) => {
    const e = engine();

    const response = await e.start(request);

    expect(response.result).toMatchObject({ result: null, error: { code: "invalid_request" } });
    expect(e.runs).toEqual([]);
    expect(e.steps).toEqual([]);
  });

  test("on DroidDeck nothing starts", async () => {
    const e = engine({ owner: "droiddeck" });

    const response = await e.start();

    expect(response.result).toMatchObject({ result: null, error: { code: "not_on_droiddeck" } });
    expect(e.runs).toEqual([]);
  });
});

describe("where the shortcut points (install.launcher)", () => {
  test("Battle.net's launcher inside the shortcut's own prefix, with no launch option", async () => {
    const e = engine();

    const response = await e.launcher(APPID);

    expect(response.result).toEqual({
      result: { exe: join(BATTLE_NET, "Battle.net Launcher.exe"), startDir: BATTLE_NET, launchOptions: "" },
      error: null,
    });
  });

  test("an appid that isn't a shortcut's is refused", async () => {
    const e = engine();

    expect((await e.launcher(-1)).result).toMatchObject({ result: null, error: { code: "invalid_request" } });
  });
});
