/**
 * A card's own Battle.net, engine side (ADR 0025): install.launcher and
 * install.setupBattleNet with a card, then the Agent helper and the client
 * download in the card's prefix. A fake prefix runner stands in for Proton
 * and a fake fetch for downloader.battle.net: no test runs Wine or reaches
 * the network (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EventMap, InstallDownload, SavedShortcut } from "../src/api/contracts";
import type { SavedDownload } from "../src/wow/install/ClientDownload";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { InstallWow } from "../src/wow/install/InstallWow";
import type { PrefixRunner, ProtonRun } from "../src/wow/install/PrefixRunner";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-wow-card";
const COMPAT = join(ROOT, "steamapps/compatdata");
const CARD = join(ROOT, "media/deck/WoWCard");
const WOW_FOLDER = join(CARD, "World of Warcraft");
const PREFIX = join(CARD, "WoWDeck/prefix");
const BATTLE_NET = join(PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net");
const CONFIG = join(PREFIX, "pfx/drive_c/users/steamuser/AppData/Roaming/Battle.net/Battle.net.config");
const APPID = 3434826859;
const LAUNCH_OPTIONS = `STEAM_COMPAT_DATA_PATH="${PREFIX}" %command%`;
const RUNNING_BATTLE_NET = "C:\\Program Files (x86)\\Battle.net\\Battle.net.exe --from-setup";

function file(path: string, text = "MZ"): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function shortcut(launchOptions = LAUNCH_OPTIONS): SavedShortcut {
  return { appId: APPID, name: "World of Warcraft", exe: '"x"', startDir: '"y"', icon: "", launchOptions };
}

function engine({ saved = shortcut() }: { saved?: SavedShortcut } = {}) {
  const runs: ProtonRun[] = [];
  const registered: number[] = [];
  const cards = new Map<number, string>();
  let running: string[] = [];
  let endSetup: (() => void) | null = null;
  let completed!: (event: EventMap["install.setupCompleted"]) => void;
  const done = new Promise<EventMap["install.setupCompleted"]>((resolve) => (completed = resolve));
  const runner: PrefixRunner = {
      async run(run) {
        runs.push(run);
        if (!run.headless) {
          if (!existsSync(run.compatData)) return { status: "exited", code: 1 };
          mkdirSync(join(run.compatData, "pfx/drive_c/windows"), { recursive: true });
          mkdirSync(join(run.compatData, "pfx/dosdevices"), { recursive: true });
          return { status: "exited", code: 0 };
        }
        file(join(run.compatData, "pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe"));
        running = [RUNNING_BATTLE_NET];
        return new Promise((resolve) => (endSetup = () => resolve({ status: "exited", code: 143 })));
      },
      async processes() {
        return running;
      },
      async stop() {
        running = [];
        endSetup?.();
      },
  };
  const installWow = new InstallWow({
    runner: { run: (run) => runner.run(run), processes: (c) => runner.processes(c), stop: (c) => runner.stop(c) },
    compatRoot: async () => COMPAT,
    prefixes: { add: (appId) => void registered.push(appId), has: (appId) => registered.includes(appId) },
    card: async (folder) => (folder === WOW_FOLDER ? { mount: CARD, name: "WoWCard" } : null),
    cards: { add: (appId, mount) => void cards.set(appId, mount), mount: (appId) => cards.get(appId) ?? null },
    progress: () => {},
    completed: (event) => completed(event),
    download: () => {},
    register: async () => null,
    shortcuts: { find: async (appId) => (saved.appId === appId ? saved : null) },
    steamShortcuts: async () => [],
    fetchInstaller: async (destination) => writeFileSync(destination, "MZ"),
    wait: async () => {},
    playOwner: "wowdeck",
    patchStatus: async () => "live",
    saved: { load: () => null, save: () => {} },
  });
  const call = async (method: string, params: unknown) => {
    let response: { result?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ installWow })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response.result as { result: Record<string, unknown> | null; error: { code: string } | null };
  };
  return {
    setup: (params: Record<string, unknown> = {}) => call("install.setupBattleNet", { appId: APPID, card: WOW_FOLDER, ...params }),
    launcher: (params: Record<string, unknown>) => call("install.launcher", { appId: APPID, ...params }),
    job: () => call("install.setupJob", {}) as unknown as Promise<{ job: Record<string, unknown> | null }>,
    done,
    runner,
    runs,
    registered,
    cards,
  };
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(COMPAT, { recursive: true });
  mkdirSync(CARD, { recursive: true });
});

afterEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("a card's Battle.net (install.setupBattleNet with a card)", () => {
  test("goes in <card>/WoWDeck/prefix, never in Steam's compatdata", async () => {
    const e = engine();

    expect((await e.setup()).error).toBeNull();
    expect(await e.done).toEqual({ appId: APPID, error: null });

    expect(e.runs.map((run) => run.compatData)).toEqual([PREFIX, PREFIX]);
    expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
    expect(existsSync(join(COMPAT, String(APPID)))).toBe(false);
    expect(e.registered).toEqual([APPID]);
    expect(e.cards.get(APPID)).toBe(CARD);
  });

  test("links the prefix's W: drive to the card's root, relative, so it holds wherever the card mounts", async () => {
    const e = engine();

    await e.setup();
    await e.done;

    const link = join(PREFIX, "pfx/dosdevices/w:");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe("../../../..");
    expect(realpathSync(link)).toBe(realpathSync(CARD));
  });

  test("sets Battle.net's DefaultInstallPath to W:/World of Warcraft before Blizzard's installer runs", async () => {
    const e = engine();
    let configAtSetup: string | null = null;
    const run = e.runner.run;
    e.runner.run = async (proton) => {
      if (proton.headless) configAtSetup = existsSync(CONFIG) ? readFileSync(CONFIG, "utf8") : null;
      return run(proton);
    };

    await e.setup();
    await e.done;

    expect(configAtSetup).not.toBeNull();
    expect(JSON.parse(configAtSetup!)).toEqual({ Client: { Install: { DefaultInstallPath: "W:/World of Warcraft" } } });
  });

  test("fails at the shortcut step when Steam didn't save the launch option naming the card's prefix", async () => {
    const e = engine({ saved: shortcut("") });

    await e.setup();

    expect(await e.done).toEqual({ appId: APPID, error: { code: "shortcut_missing", message: expect.any(String) } });
    expect(e.runs).toEqual([]);
    expect(e.registered).toEqual([]);
    expect(e.cards.size).toBe(0);
  });

  test("the job carries the card, so Try again and a re-attached view set it up on the same card", async () => {
    const e = engine();

    await e.setup();
    const { job } = await e.job();
    await e.done;

    expect(job?.card).toEqual({ folder: WOW_FOLDER, name: "WoWCard" });
  });

  test("a folder that isn't a card's offered WoW folder is refused before anything starts", async () => {
    const e = engine();

    const refused = await e.setup({ card: join(ROOT, "elsewhere/World of Warcraft") });

    expect(refused.error?.code).toBe("not_a_card");
    expect(e.runs).toEqual([]);
  });

  test("a card that already has WoWDeck's prefix is refused, and the prefix is left as it is", async () => {
    file(join(PREFIX, "pfx/system.reg"), "kept");
    const e = engine();

    const refused = await e.setup();

    expect(refused.error?.code).toBe("prefix_exists");
    expect(readFileSync(join(PREFIX, "pfx/system.reg"), "utf8")).toBe("kept");
  });
});

describe("a card Battle.net's shortcut target (install.launcher with a card)", () => {
  test("Battle.net's launcher in the card's prefix, and the launch option that sets the prefix", async () => {
    const e = engine();

    expect(await e.launcher({ card: WOW_FOLDER })).toEqual({
      result: { exe: join(BATTLE_NET, "Battle.net Launcher.exe"), startDir: BATTLE_NET, launchOptions: LAUNCH_OPTIONS },
      error: null,
    });
  });

  test("without a card: the shortcut's own compatdata prefix and no launch option", async () => {
    const e = engine();
    const own = join(COMPAT, String(APPID), "pfx/drive_c/Program Files (x86)/Battle.net");

    expect((await e.launcher({})).result).toEqual({ exe: join(own, "Battle.net Launcher.exe"), startDir: own, launchOptions: "" });
  });

  test("a folder that isn't a card's is refused", async () => {
    const e = engine();

    expect((await e.launcher({ card: "/home/deck/Games/World of Warcraft" })).error?.code).toBe("not_a_card");
  });
});

/** The engine with a card Battle.net already set up (APPID's prefix on CARD), and the fake Agent in it. */
function agentEngine(options: FakeAgentOptions & { saved?: SavedDownload } = {}) {
  mkdirSync(join(PREFIX, "pfx/dosdevices"), { recursive: true });
  symlinkSync("../../../..", join(PREFIX, "pfx/dosdevices/w:"));
  const agent = new FakeAgent(PREFIX, { writesClient: true, ...options });
  const downloads: InstallDownload[] = [];
  const listeners: ((event: InstallDownload) => void)[] = [];
  const installWow = new InstallWow({
    runner: agent.runner,
    compatRoot: async () => COMPAT,
    prefixes: { add: () => {}, has: (appId) => appId === APPID },
    card: async (folder) => (folder === WOW_FOLDER ? { mount: CARD, name: "WoWCard" } : null),
    cards: { add: () => {}, mount: (appId) => (appId === APPID ? CARD : null) },
    progress: () => {},
    completed: () => {},
    download: (event) => {
      downloads.push(event);
      for (const listener of listeners) listener(event);
    },
    register: async () => null,
    shortcuts: { find: async () => null },
    steamShortcuts: async () => [],
    fetchInstaller: async () => {},
    wait: (ms) => agent.advance(ms),
    playOwner: "wowdeck",
    patchStatus: async () => "live",
    saved: { load: () => options.saved ?? null, save: () => {} },
  });
  const call = async (method: string, params: unknown = {}) => {
    let response: { result?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ installWow })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response.result as { result: Record<string, unknown> | null; error: { code: string } | null };
  };
  const restore = () => installWow.restore();
  /** The first download event that matches; at once when one already came. */
  const until = (match: (event: InstallDownload) => boolean) =>
    new Promise<InstallDownload>((resolve) => {
      const seen = downloads.find(match);
      if (seen) return resolve(seen);
      listeners.push((event) => match(event) && resolve(event));
    });
  return { agent, downloads, call, until, restore, start: () => call("install.agentStart", { appId: APPID }) };
}

describe("the Agent helper in a card's Battle.net", () => {
  test("runs in the card's prefix, never in Steam's compatdata", async () => {
    const e = agentEngine();

    expect(await e.start()).toEqual({ result: { appId: APPID }, error: null });

    expect(e.agent.runs.map((run) => run.compatData)).toEqual([PREFIX]);
  });

  test("on a slow card the helper starts first and waits for the Agent, so the Agent finds a client before it quits", async () => {
    // DEVICE (spike #367, USB stick on kaptan): every Wine process starts 60–70 s late, and the Agent answered about 105 s after its start.
    const e = agentEngine({ startsAfterMs: 66_000, answersAfterMs: 105_000 });

    expect(await e.start()).toEqual({ result: { appId: APPID }, error: null });

    expect(e.agent.started).toHaveLength(1);
    expect(e.agent.agentRunning).toBe(true);
  });
});

describe("a client download in a card's Battle.net", () => {
  /** The helper runs and `versionUid`'s form was read for the card's WoW folder. */
  async function ready(versionUid: string) {
    file(join(BATTLE_NET, "Battle.net Launcher.exe"));
    const e = agentEngine();
    await e.start();
    expect((await e.call("install.form", { versionUid, folder: WOW_FOLDER })).error).toBeNull();
    return e;
  }

  test("the Agent installs into the card's WoW folder as W:/World of Warcraft, so nothing it records names the mount path", async () => {
    const e = await ready("wow_classic_era");

    expect((await e.call("install.download", { versionUid: "wow_classic_era", folder: WOW_FOLDER })).error).toBeNull();

    const finalize = e.agent.requests.find((request) => request.method === "POST" && request.path === "/install/wow_classic_era");
    expect(JSON.parse(finalize!.body).game_dir).toBe("W:/World of Warcraft");
    expect(existsSync(join(WOW_FOLDER, "_classic_era_"))).toBe(true);
    expect(await e.until((event) => event.phase === "finished" || event.phase === "handoff")).toMatchObject({ phase: "finished" });
  });

  test("Cancel removes the partial client and keeps the card's Battle.net, as for internal storage", async () => {
    const e = await ready("wow");
    await e.call("install.download", { versionUid: "wow", folder: WOW_FOLDER });
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(true);

    const cancelled = await e.call("install.cancel");

    expect(cancelled.result).toMatchObject({ download: { phase: "cancelled" } });
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(false);
    expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
    expect(e.agent.agentRunning).toBe(false);
  });
});

describe("a card's client download after an engine restart", () => {
  const saved: SavedDownload = {
    appId: APPID,
    versionUid: "wow_classic_era",
    folder: WOW_FOLDER,
    existed: false,
    sharedExisted: [],
    phase: "paused",
    percent: 42.5,
    bytes: { done: 1_870_000_000, total: 4_401_709_011 },
    playable: true,
    error: null,
    pausedBy: "player",
    folderLost: false,
  };

  test("finds the card's Battle.net in the card's prefix, so a paused download stays paused", async () => {
    file(join(BATTLE_NET, "Battle.net Launcher.exe"));
    mkdirSync(WOW_FOLDER, { recursive: true });
    const e = agentEngine({ saved });

    await e.restore();

    expect((await e.call("install.downloadState")) as unknown).toMatchObject({ download: { phase: "paused", pausedBy: "player" } });
  });

  test("with the card out, the download waits for it rather than ending as if Battle.net were gone", async () => {
    const e = agentEngine({ saved: { ...saved, phase: "downloading", pausedBy: null } });
    rmSync(CARD, { recursive: true, force: true });

    await e.restore();

    expect((await e.call("install.downloadState")) as unknown).toMatchObject({ download: { phase: "paused", pausedBy: "wow_folder" } });
  });
});

