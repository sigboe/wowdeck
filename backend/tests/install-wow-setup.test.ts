/**
 * Setting up a new Battle.net, engine side: install.setupBattleNet. Given
 * the shortcut the frontend created, the engine checks it was saved, makes
 * its prefix, fetches Blizzard's installer, runs it headless and stops the
 * Battle.net it starts. A fake prefix runner stands in for Proton and a
 * fake fetch for downloader.battle.net: no test runs Wine or reaches the
 * network (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EventMap, InstallStep, SavedShortcut } from "../src/api/contracts";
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
  const registered: number[] = [];
  const steps: string[] = [];
  const progress: EventMap["install.progress"][] = [];
  const fetched: string[] = [];
  let running: string[] = [];
  let endSetup: ((outcome: RunOutcome) => void) | null = null;
  let completed!: (event: EventMap["install.setupCompleted"]) => void;
  const done = new Promise<EventMap["install.setupCompleted"]>((resolve) => (completed = resolve));
  const installWow = new InstallWow({
    runner: {
      async run(run) {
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
        steps.push("stop");
        running = stuck ? ["C:\\ProgramData\\Battle.net\\Agent\\Agent.exe"] : [];
        if (!unstoppable) endSetup?.({ status: "exited", code: 143 });
      },
    },
    compatRoot: async () => COMPAT,
    prefixes: { add: (appId) => void registered.push(appId), has: () => false },
    progress: (event) => {
      progress.push(event);
      steps.push(`${event.step} ${event.status}`);
    },
    completed: (event) => completed(event),
    download: () => {},
    register: async () => null,
    shortcuts: { find: async (appId) => (shortcut?.appId === appId ? shortcut : null) },
    steamShortcuts: async () => [],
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
  return {
    setup: (params: unknown) => call("install.setupBattleNet", params),
    job: () => call("install.setupJob", {}),
    launcher: (appId: unknown) => call("install.launcher", { appId }),
    done,
    runs,
    registered,
    steps,
    progress,
    fetched,
  };
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(COMPAT, { recursive: true });
});

afterEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("setting up a new Battle.net (install.setupBattleNet)", () => {
  test("answers at once, then runs every step in order and reports each", async () => {
    const e = engine();

    const response = await e.setup({ appId: APPID });
    const outcome = await e.done;

    expect(response.result).toEqual({ result: { appId: APPID }, error: null });
    expect(outcome).toEqual({ appId: APPID, error: null });
    expect(e.steps).toEqual([
      "shortcut running", "shortcut done",
      "prefix running", "prefix done",
      "installer running", "installer done",
      "setup running", "setup done",
      "stop running", "stop", "stop done",
    ]);
  });

  test("runs Blizzard's installer headless, with the language and Battle.net's own folder in the prefix", async () => {
    const e = engine();

    await e.setup({ appId: APPID, lang: "deDE" });
    await e.done;

    expect(e.runs).toEqual([
      { compatData: PREFIX, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] },
      {
        compatData: PREFIX,
        verb: "run",
        headless: true,
        command: [e.fetched[0]!, "--lang=deDE", "--installpath=C:\\Program Files (x86)\\Battle.net"],
      },
    ]);
    expect(e.runs[1]!.command.join(" ")).not.toContain("DefaultInstallPath");
  });

  test("registers the prefix only once Battle.net is in and stopped, and keeps no installer or config of its own", async () => {
    const e = engine();

    await e.setup({ appId: APPID });
    await e.done;

    expect(e.registered).toEqual([APPID]);
    expect(existsSync(e.fetched[0]!)).toBe(false);
    expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
    expect(existsSync(join(PREFIX, "pfx/drive_c/users/steamuser/AppData/Roaming/Battle.net/Battle.net.config"))).toBe(false);
  });

  test("tells Blizzard's installer the player's region, in its upper case", async () => {
    const e = engine();

    await e.setup({ appId: APPID, lang: "deDE", region: "eu" });
    await e.done;

    expect(e.runs[1]!.command.slice(1)).toEqual([
      "--lang=deDE",
      "--region=EU",
      "--installpath=C:\\Program Files (x86)\\Battle.net",
    ]);
  });

  test("leaves the region to Blizzard's installer when none is given", async () => {
    const e = engine();

    await e.setup({ appId: APPID });
    await e.done;

    expect(e.runs[1]!.command.some((arg) => arg.startsWith("--region"))).toBe(false);
  });

  test("uses English when no language is given", async () => {
    const e = engine();

    await e.setup({ appId: APPID });
    await e.done;

    expect(e.runs[1]!.command[1]).toBe("--lang=enUS");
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

  test.each(failures)("%s fails its step, reaches the frontend, and leaves no Battle.net registered", async (_name, options, step, code) => {
    const e = engine(options);

    const response = await e.setup({ appId: APPID });
    const outcome = await e.done;

    expect(response.result).toEqual({ result: { appId: APPID }, error: null });
    expect(outcome).toMatchObject({ appId: APPID, error: { code } });
    expect(e.progress.at(-1)).toEqual({ appId: APPID, step, status: "failed" });
    expect(e.registered).toEqual([]);
    expect(existsSync(PREFIX)).toBe(false);
    expect(readdirSync(COMPAT)).toEqual([]);
  });

  test("a failed setup stops whatever it started before removing the prefix", async () => {
    const e = engine({ setup: "never-starts-battle-net" });

    await e.setup({ appId: APPID });
    await e.done;

    expect(e.steps.slice(-2)).toEqual(["setup failed", "stop"]);
  });

  test("the running setup is the engine's job, so a reopened view can re-attach", async () => {
    const e = engine();

    expect((await e.job()).result).toEqual({ job: null });
    await e.setup({ appId: APPID, lang: "frFR" });
    // Started without a client download, so the job carries none.
    expect((await e.job()).result).toMatchObject({ job: { appId: APPID, lang: "frFR", region: null, download: null } });
    await e.done;
    expect((await e.job()).result).toEqual({ job: null });
  });

  test("the job carries the client download Start goes on with, so a view re-attached after a reload carries the run on", async () => {
    const e = engine();
    const download = { versionUid: "wow_classic_era", folder: "/home/deck/Games/World of Warcraft" };

    await e.setup({ appId: APPID, lang: "enUS", region: "kr", download });
    expect((await e.job()).result).toMatchObject({ job: { appId: APPID, lang: "enUS", region: "kr", download } });
    await e.done;
  });

  test("the job carries the branding the shortcut was created under, so Try again and a re-attached view keep its name and set", async () => {
    const e = engine();
    const branding = { branding: "world-of-warcraft-classic", set: "horde" };

    await e.setup({ appId: APPID, branding });
    expect((await e.job()).result).toMatchObject({ job: { appId: APPID, branding } });
    await e.done;
  });

  test("a setup started without a branding carries none", async () => {
    const e = engine();

    await e.setup({ appId: APPID });
    expect((await e.job()).result).toMatchObject({ job: { appId: APPID, branding: null } });
    await e.done;
  });

  test("a branding or set the catalogue doesn't have is refused before anything starts", async () => {
    const e = engine();

    for (const branding of [
      { branding: "world-of-warcraft", set: "horde" },
      { branding: "starcraft", set: "main" },
      "battle-net",
    ]) {
      const answer = await e.setup({ appId: APPID, branding });
      expect(answer.result).toMatchObject({ error: { code: "invalid_request" } });
    }
    expect((await e.job()).result).toEqual({ job: null });
  });

  test("a download that isn't a version UID and an absolute folder is refused before anything starts", async () => {
    const e = engine();

    for (const download of [{ versionUid: "wow_classic_era", folder: "Games" }, { versionUid: 3, folder: "/home/deck" }, "wow"]) {
      const answer = await e.setup({ appId: APPID, download });
      expect(answer.result).toMatchObject({ error: { code: "invalid_request" } });
    }
    expect((await e.job()).result).toEqual({ job: null });
  });

  test("a setup whose run never returns still ends, so the next one can start", async () => {
    const e = engine({ unstoppable: true });

    await e.setup({ appId: APPID });
    await e.done;

    expect((await e.job()).result).toEqual({ job: null });
    expect((await e.setup({ appId: APPID + 1 })).result).toMatchObject({ error: null });
  });

  test("a second setup is refused while one runs", async () => {
    const e = engine();

    await e.setup({ appId: APPID });
    const second = await e.setup({ appId: APPID + 1 });
    await e.done;

    expect(second.result).toMatchObject({ result: null, error: { code: "busy" } });
  });

  test.each([
    ["a shortcut that already has compat data", () => mkdirSync(PREFIX, { recursive: true }), { appId: APPID }, "prefix_exists"],
    ["an appid that isn't a shortcut's", () => {}, { appId: 0 }, "invalid_request"],
    ["a language that isn't Blizzard's form", () => {}, { appId: APPID, lang: "en; rm -rf" }, "invalid_request"],
    ["a region Blizzard's installer isn't given (China has none)", () => {}, { appId: APPID, region: "cn" }, "invalid_request"],
  ])("%s is refused before anything starts", async (_name, arrange, params, code) => {
    arrange();
    const e = engine();

    const response = await e.setup(params);

    expect(response.result).toMatchObject({ result: null, error: { code } });
    expect(e.runs).toEqual([]);
    expect(e.progress).toEqual([]);
  });

  test("on DroidDeck nothing starts", async () => {
    const e = engine({ owner: "droiddeck" });

    const response = await e.setup({ appId: APPID });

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
