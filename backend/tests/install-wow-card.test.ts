/**
 * A card's own Battle.net, engine side (ADR 0025): install.launcher with a
 * card, an install run (install.run) that sets a Battle.net up on the card,
 * then the Agent helper and the client download in the card's prefix. A fake prefix runner stands in for Proton
 * and a fake fetch for downloader.battle.net: no test runs Wine or reaches
 * the network (AGENTS.md rule 7). The card is the shared card fixture,
 * with no Battle.net or marker until Install WoW sets them up, and the card
 * module keeps its record in a state file.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InstallDownload, InstallRunState, SavedShortcut } from "../src/api/contracts";
import type { SavedDownload } from "../src/wow/install/ClientDownload";
import { installHandlers } from "../src/api/handlers/install";
import { EngineError, JsonlServer } from "../src/bridge/jsonl";
import { AGENT_CALL_MS, CARD_START_MS, CARD_STOP_MS } from "../src/wow/install/AgentHelper";
import { FORGET_WAIT_MS } from "../src/wow/install/LeftClients";
import { Cards } from "../src/wow/cards/Cards";
import { Presence } from "../src/wow/cards/Presence";
import { installCards } from "../src/wow/install/InstallCards";
import { InstallWow } from "../src/wow/install/InstallWow";
import type { PrefixRunner, ProtonRun } from "../src/wow/install/PrefixRunner";
import { StateStore } from "../src/wow/storage/StateStore";
import { card, CARD_ID } from "./helpers/card";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-wow-card";
const COMPAT = join(ROOT, "steamapps/compatdata");
const CARD = join(ROOT, "run/media/deck/WoWCard");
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

/** The install run's states as the engine publishes them (the `install.run` event). */
function runEvents() {
  const published: InstallRunState[] = [];
  const listeners: (() => void)[] = [];
  return {
    publish: (run: InstallRunState) => {
      published.push(run);
      listeners.forEach((listener) => listener());
    },
    /** The first state from the `from`th on that `match` takes. */
    when: (from: number, match: (run: InstallRunState) => boolean) =>
      new Promise<InstallRunState>((resolve) => {
        const check = () => {
          const found = published.slice(from).find(match);
          if (found) resolve(found);
          return found !== undefined;
        };
        if (!check()) listeners.push(check);
      }),
    get count() {
      return published.length;
    },
  };
}

function engine({ saved = shortcut(), inSteam = [] as { appId: number; name: string }[] } = {}) {
  const runs: ProtonRun[] = [];
  /** The Agent helper's runs: there is no Agent here, so a run past its setup hands off at its Agent step. */
  const helperRuns: ProtonRun[] = [];
  const registered: number[] = [];
  const events = runEvents();
  let running: string[] = [];
  let endSetup: (() => void) | null = null;
  const runner: PrefixRunner = {
      async run(run) {
        if (run.command[0]!.endsWith("cscript.exe")) {
          helperRuns.push(run);
          return { status: "exited", code: 1 };
        }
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
  const shortcuts = { find: async (appId: number) => (saved.appId === appId ? saved : null) };
  const store = new StateStore(join(ROOT, "state.json"));
  const cards = cardsOver(store, runner, shortcuts);
  // Any folder on the card is the card's (WowFolders.card): the offered one or a Custom pick.
  const onCard = async (folder: string) => (folder === CARD || folder.startsWith(`${CARD}/`) ? (await cards.mounts())[0]! : null);
  const installWow = new InstallWow({
    runner: { run: (run) => runner.run(run), processes: (c) => runner.processes(c), stop: (c) => runner.stop(c) },
    compatRoot: async () => COMPAT,
    prefixes: { add: (appId) => void registered.push(appId), has: (appId) => registered.includes(appId) },
    cards: installCards(cards, { card: onCard }, noAdopt),
    download: () => {},
    run: (run) => events.publish(run),
    register: async () => null,
    shortcuts,
    steamShortcuts: async () => inSteam,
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
  /**
   * Install WoW's Start (install.run) of Classic Era into `folder` on the
   * card: through a new Battle.net set up on the card under `branding`, or
   * with `own`, through the card's own one. Answers the run's end (with
   * no Agent here, a run past its setup hands off at its Agent step), or
   * the run's refusal.
   */
  const start = async ({ folder = WOW_FOLDER, branding = { branding: "world-of-warcraft-classic", set: "horde" }, own = false } = {}) => {
    const from = events.count;
    const setup = own ? {} : { setup: { branding, card: { folder, name: "WoWCard" } } };
    const answer = await call("install.run", { versionUid: "wow_classic_era", folder, lang: "enUS", region: "us", battleNet: APPID, ...setup });
    if (answer.error) return answer.error;
    return events.when(from, (run) => run.ended !== null);
  };
  return {
    start,
    brand: (branding: unknown, appId = APPID) => call("install.cardBranding", { appId, branding }),
    launcher: (params: Record<string, unknown>) => call("install.launcher", { appId: APPID, ...params }),
    battleNets: () => call("install.battleNets", {}),
    runner,
    runs,
    helperRuns,
    registered,
    /** The machine's record of the card shortcut APPID's card, as the card module keeps it. */
    record: () => store.installWowCard(APPID),
  };
}

/** No card is adopted here: CardAdopt's own refusal. */
const noAdopt = {
  adopt: async (): Promise<never> => {
    throw new EngineError("not_adoptable", "No card WoWDeck can adopt holds this WoW folder");
  },
};

/** The card module over `store`, with the fixture's media folder; a mounted card shows as "WoWCard". */
function cardsOver(store: StateStore, runner: Pick<PrefixRunner, "run">, shortcuts: { find(appId: number): Promise<SavedShortcut | null> } = { find: async () => null }) {
  return new Cards({
    heldClients: () => [],
    store,
    presence: new Presence({ homeDir: "/home/deck", removableMedia: join(ROOT, "run/media"), mountId: async () => null }),
    cardName: async () => "WoWCard",
    runner,
    shortcuts,
    gettingReadyChanged: () => {},
  });
}

const MARKER = join(WOW_FOLDER, "wowdeck.json");

function marker(): Record<string, unknown> {
  return JSON.parse(readFileSync(MARKER, "utf8"));
}

/** Ends the download of each engine a test made; afterEach runs them. */
const endDownloads: (() => Promise<unknown>)[] = [];

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(COMPAT, { recursive: true });
  // A Linux-formatted card with nothing on it yet.
  card({ root: ROOT, battleNet: false, marker: null });
  rmSync(WOW_FOLDER, { recursive: true });
});

afterEach(async () => {
  // A download a test left running goes on in the next test's prefix, the same folder:
  // its stop takes that test's Agent mailbox away, or asks that test's helper to stop.
  for (const end of endDownloads.splice(0)) await end();
  rmSync(ROOT, { recursive: true, force: true });
});

describe("WoWDeck's marker on the card", () => {
  test("once the card's Battle.net exists, the WoW folder holds the marker: branding, artwork set, the prefix relative to it and a card id", async () => {
    const e = engine();

    await e.start({ branding: { branding: "world-of-warcraft-classic", set: "horde" } });

    expect(marker()).toEqual({
      branding: "world-of-warcraft-classic",
      artworkSet: "horde",
      prefix: "../WoWDeck/prefix",
      cardId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  test("the machine records the card id against the card Battle.net's shortcut", async () => {
    const e = engine();

    await e.start();

    expect(e.record()?.cardId).toBe(marker().cardId as string);
  });

  test("the machine records the card's name, so Play can name the card while it is out", async () => {
    const e = engine();

    await e.start();

    expect(e.record()?.name).toBe("WoWCard");
  });

  test("the log never carries the marker, its card id or the card's paths (rule 8)", async () => {
    const lines = await logged(async () => {
      const e = engine();
      await e.start();
    });

    expect(lines.some((line) => line.includes("marker"))).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain(CARD);
      expect(line).not.toContain(marker().cardId as string);
      expect(line).not.toContain("WoWDeck/prefix");
    }
  });
});

describe("a second Install WoW onto the same card", () => {
  test("goes through the card's Battle.net, found by its marker, rather than setting up another; the Battle.net page never offers it", async () => {
    const e = engine({ inSteam: [{ appId: APPID, name: "World of Warcraft" }] });
    await e.start();
    e.registered.length = 0;
    e.helperRuns.length = 0;

    expect((await e.battleNets()).result).toEqual({ battleNets: [] });
    expect(await e.start({ own: true })).toMatchObject({ appId: APPID, newBattleNet: false, onCard: true, step: "agent" });
    expect(e.registered).toEqual([APPID]);
    expect(e.helperRuns.map((run) => run.compatData)).toEqual([PREFIX]);
    expect(e.runs.map((run) => run.compatData)).toEqual([PREFIX, PREFIX]);
  });
});

describe("the marker follows the branding page (install.cardBranding)", () => {
  test("a branding or artwork set the player picks is written into the card's marker; the card id and prefix stay", async () => {
    const e = engine();
    await e.start({ branding: { branding: "world-of-warcraft-classic", set: "alliance" } });
    const before = marker();

    expect(await e.brand({ branding: "world-of-warcraft-classic", set: "horde" })).toEqual({ result: { appId: APPID }, error: null });
    expect(marker()).toEqual({ ...before, artworkSet: "horde" });

    await e.brand({ branding: "battle-net", set: "main" });
    expect(marker()).toEqual({ ...before, branding: "battle-net", artworkSet: "main" });
  });

  test("a shortcut that isn't a card Battle.net's on this machine is refused", async () => {
    const e = engine();

    expect((await e.brand({ branding: "battle-net", set: "main" })).error?.code).toBe("not_a_card");
  });

  test("a card at that mount whose marker carries another card id is left as it is", async () => {
    const e = engine();
    await e.start();
    const other = { ...marker(), cardId: "00000000-0000-4000-8000-000000000000" };
    writeFileSync(MARKER, JSON.stringify(other));

    expect((await e.brand({ branding: "battle-net", set: "main" })).error?.code).toBe("card_unavailable");
    expect(marker()).toEqual(other);
  });

  test("with the card out, nothing is written and it says so", async () => {
    const e = engine();
    await e.start();
    rmSync(CARD, { recursive: true, force: true });

    expect((await e.brand({ branding: "battle-net", set: "main" })).error?.code).toBe("card_unavailable");
    expect(existsSync(CARD)).toBe(false);
  });

  test("a branding Install WoW doesn't know is refused", async () => {
    const e = engine();

    expect((await e.brand({ branding: "world-of-warcraft", set: "horde" })).error?.code).toBe("invalid_request");
  });
});

describe("a card's Battle.net, set up by an install run onto the card", () => {
  test("goes in <card>/WoWDeck/prefix, never in Steam's compatdata", async () => {
    const e = engine();

    expect(await e.start()).toMatchObject({ step: "agent", ended: "handoff", error: { code: "no_battle_net" } });

    expect(e.runs.map((run) => run.compatData)).toEqual([PREFIX, PREFIX]);
    expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
    expect(existsSync(join(COMPAT, String(APPID)))).toBe(false);
    expect(e.registered).toContain(APPID);
    expect(e.record()?.mount).toBe(CARD);
  });

  test("links the prefix's W: drive to the card's root, relative, so it holds wherever the card mounts", async () => {
    const e = engine();

    await e.start();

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

    await e.start();

    expect(configAtSetup).not.toBeNull();
    expect(JSON.parse(configAtSetup!)).toEqual({ Client: { Install: { DefaultInstallPath: "W:/World of Warcraft" } } });
  });

  test("fails at the shortcut step when Steam didn't save the launch option naming the card's prefix", async () => {
    const e = engine({ saved: shortcut("") });

    expect(await e.start()).toMatchObject({ ended: "setupFailed", step: "shortcut", error: { code: "shortcut_missing" } });
    expect(e.runs).toEqual([]);
    expect(e.registered).toEqual([]);
    expect(e.record()).toBeUndefined();
  });

  test("a folder that isn't on a card fails the setup before anything runs", async () => {
    const e = engine();

    expect(await e.start({ folder: join(ROOT, "elsewhere/World of Warcraft") })).toMatchObject({ ended: "setupFailed", error: { code: "not_a_card" } });
    expect(e.runs).toEqual([]);
  });

  test("a card that already has WoWDeck's prefix, with no marker, is refused, and the prefix is left as it is", async () => {
    file(join(PREFIX, "pfx/system.reg"), "kept");
    const e = engine();

    expect(await e.start()).toMatchObject({ code: "unknown_battle_net" });
    expect(readFileSync(join(PREFIX, "pfx/system.reg"), "utf8")).toBe("kept");
  });
});

describe("a WoW folder the player picked elsewhere on the card (Custom)", () => {
  const PICKED = join(CARD, "Games/WoW");

  test("gets the card's own Battle.net, which installs there as W:/<its path on the card>", async () => {
    const e = engine();
    let configAtSetup: string | null = null;
    const run = e.runner.run;
    e.runner.run = async (proton) => {
      if (proton.headless) configAtSetup = existsSync(CONFIG) ? readFileSync(CONFIG, "utf8") : null;
      return run(proton);
    };

    expect(await e.start({ folder: PICKED })).toMatchObject({ step: "agent", ended: "handoff", error: { code: "no_battle_net" } });

    expect(e.runs.map((run) => run.compatData)).toEqual([PREFIX, PREFIX]);
    expect(JSON.parse(configAtSetup!)).toEqual({ Client: { Install: { DefaultInstallPath: "W:/Games/WoW" } } });
    expect(e.record()?.mount).toBe(CARD);
  });

  test("its marker names the card's prefix relative to it, and a second Install WoW finds the card's Battle.net there", async () => {
    const e = engine({ inSteam: [{ appId: APPID, name: "World of Warcraft" }] });

    await e.start({ folder: PICKED });

    const written = JSON.parse(readFileSync(join(PICKED, "wowdeck.json"), "utf8"));
    expect(written.prefix).toBe("../../WoWDeck/prefix");
    expect(existsSync(MARKER)).toBe(false);
    expect(await e.start({ folder: PICKED, own: true })).toMatchObject({ newBattleNet: false, onCard: true, step: "agent" });
    expect(await e.brand({ branding: "battle-net", set: "main" })).toEqual({ result: { appId: APPID }, error: null });
    expect(JSON.parse(readFileSync(join(PICKED, "wowdeck.json"), "utf8"))).toMatchObject({ branding: "battle-net", artworkSet: "main" });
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

/** The engine with a card Battle.net already set up (APPID's prefix on CARD, its shortcut in Steam), and the fake Agent in it. */
/** The engine's log lines (console.error) while `run` runs. */
async function logged(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await run();
  } finally {
    console.error = original;
  }
  return lines;
}

function agentEngine(options: FakeAgentOptions & { saved?: SavedDownload } = {}) {
  // The card as Install WoW left it: its Battle.net, W: drive and marker, and this machine's record of it.
  rmSync(CARD, { recursive: true, force: true });
  card({ root: ROOT });
  const store = new StateStore(join(ROOT, "state.json"));
  store.addInstallWowCard(APPID, CARD, CARD_ID, "WoWCard");
  const agent = new FakeAgent(PREFIX, { writesClient: true, ...options });
  const shortcuts = { find: async (appId: number) => (appId === APPID ? shortcut() : null) };
  const cards = cardsOver(store, agent.runner, shortcuts);
  const downloads: InstallDownload[] = [];
  const listeners: ((event: InstallDownload) => void)[] = [];
  const events = runEvents();
  const onCard = async (folder: string) => (folder === WOW_FOLDER ? (await cards.mounts())[0]! : null);
  const installWow = new InstallWow({
    runner: agent.runner,
    compatRoot: async () => COMPAT,
    prefixes: { add: () => {}, has: (appId) => appId === APPID },
    cards: installCards(cards, { card: onCard }, noAdopt),
    download: (event) => {
      downloads.push(event);
      for (const listener of listeners) listener(event);
    },
    run: (run) => events.publish(run),
    register: async () => null,
    shortcuts,
    steamShortcuts: async () => [{ appId: APPID, name: "World of Warcraft" }],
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
  endDownloads.push(async () => {
    if ((await call("install.cancel")).error?.code === "not_cancellable") await until((event) => !event.running);
  });
  const restore = () => installWow.restore();
  /** The first download event that matches; at once when one already came. */
  const until = (match: (event: InstallDownload) => boolean) =>
    new Promise<InstallDownload>((resolve) => {
      const seen = downloads.find(match);
      if (seen) return resolve(seen);
      listeners.push((event) => match(event) && resolve(event));
    });
  /** Install WoW's Start (install.run): `versionUid` into the card's WoW folder through its own Battle.net, until the run ends. */
  const install = async (versionUid = "wow_classic_era") => {
    const from = events.count;
    const answer = await call("install.run", { versionUid, folder: WOW_FOLDER, lang: "enUS", region: "us", battleNet: APPID });
    expect(answer.error).toBeNull();
    return events.when(from, (run) => run.ended !== null);
  };
  return { agent, downloads, call, until, restore, install };
}

describe("the Agent helper in a card's Battle.net", () => {
  test("runs in the card's prefix, never in Steam's compatdata", async () => {
    const e = agentEngine();

    expect(await e.install()).toMatchObject({ ended: "started" });

    expect(e.agent.runs.map((run) => run.compatData)).toEqual([PREFIX]);
  });

  test("on a slow card the helper starts first and waits for the Agent, so the Agent finds a client before it quits", async () => {
    // DEVICE (spike #367, USB stick on kaptan): every Wine process starts 60–70 s late, and the Agent answered about 105 s after its start.
    const e = agentEngine({ startsAfterMs: 66_000, answersAfterMs: 105_000 });

    expect(await e.install()).toMatchObject({ ended: "started" });

    expect(e.agent.started).toHaveLength(1);
    expect(e.agent.agentRunning).toBe(true);
  });
});

describe("how long a card's Agent start may take", () => {
  /** main.py's deadline for install.pause, install.resume and install.cancel, which start the Agent helper or wait on its start or its stop, in ms. */
  const bridgeDeadlineMs = () => {
    const main = readFileSync(join(import.meta.dir, "../../main.py"), "utf8");
    return Number(/^AGENT_START_TIMEOUT = ([\d.]+)/m.exec(main)![1]) * 1000;
  };

  test("a helper that never comes up ends the start within the card's bound, plus the seconds its stop takes", async () => {
    const e = agentEngine({ startsAfterMs: 3_600_000 });

    expect(await e.install()).toMatchObject({ ended: "handoff", step: "agent" });
    expect((await e.call("install.downloadState")) as unknown).toMatchObject({ download: { phase: "handoff", error: { code: "agent_no_answer" } } });

    expect(e.agent.now).toBeLessThanOrEqual(CARD_START_MS + 5_000);
  });

  test("the bridge waits for the slowest card start plus a resume's update call, with a minute to spare", () => {
    expect(bridgeDeadlineMs()).toBeGreaterThanOrEqual(CARD_START_MS + AGENT_CALL_MS + 60_000);
  });

  test("the bridge waits for a resume behind a pause's slowest card stop (#452), the slowest card start and an update call, with a minute to spare", () => {
    // A card's stop: CARD_STOP_MS for the run to end by itself, then up to 15 s more for the runner's ending of the prefix.
    expect(bridgeDeadlineMs()).toBeGreaterThanOrEqual(CARD_STOP_MS + 15_000 + CARD_START_MS + AGENT_CALL_MS + 60_000);
  });

  test("the bridge waits for the slowest card start, the Agent forgetting a cancelled client (#436) and an Agent call that never answers, with 40 s to spare", () => {
    expect(bridgeDeadlineMs()).toBeGreaterThanOrEqual(CARD_START_MS + FORGET_WAIT_MS + AGENT_CALL_MS + 40_000);
  });
});

describe("a client download in a card's Battle.net", () => {
  test("the Agent installs into the card's WoW folder as W:/World of Warcraft, so nothing it records names the mount path", async () => {
    const e = agentEngine();

    expect(await e.install("wow_classic_era")).toMatchObject({ ended: "started" });

    const finalize = e.agent.requests.find((request) => request.method === "POST" && request.path === "/install/wow_classic_era");
    expect(JSON.parse(finalize!.body).game_dir).toBe("W:/World of Warcraft");
    expect(existsSync(join(WOW_FOLDER, "_classic_era_"))).toBe(true);
    expect(await e.until((event) => event.phase === "finished" || event.phase === "handoff")).toMatchObject({ phase: "finished" });
  });

  test("Cancel removes the partial client and keeps the card's Battle.net, as for internal storage", async () => {
    const e = agentEngine();
    await e.install("wow");
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(true);

    const cancelled = await e.call("install.cancel");

    expect(cancelled.result).toMatchObject({ download: { phase: "cancelled" } });
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(false);
    expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
    expect(e.agent.agentRunning).toBe(false);
  });
});

describe("Cancel while the Agent still writes to the card (#452)", () => {
  // DEVICE (#451, kaptan 2026-12-10): Agent.exe sat in fsync on the WoWCard stick for more than 122 s, and the cancel's kill landed while it still wrote.
  async function downloadingWhileTheAgentFlushes() {
    file(join(BATTLE_NET, "Battle.net Launcher.exe"));
    const e = agentEngine({ flushesForMs: 150_000 });
    expect(await e.install("wow")).toMatchObject({ ended: "started" });
    await e.until((event) => event.phase === "downloading");
    return e;
  }

  test("waits for the Agent to end by itself, never ends the prefix under it, and removes the partial client", async () => {
    const e = await downloadingWhileTheAgentFlushes();
    let cancelled: Awaited<ReturnType<typeof e.call>> | undefined;

    const lines = await logged(async () => void (cancelled = await e.call("install.cancel")));

    expect(cancelled!.result).toMatchObject({ download: { phase: "cancelled" } });
    expect(e.agent.killedWhileWriting).toBe(false);
    expect(lines.join("\n")).not.toContain("stop_failed");
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(false);
  });

  test("after a pause and a resume, as in E-71, neither stop ends the prefix under the Agent", async () => {
    const e = await downloadingWhileTheAgentFlushes();
    const lines = await logged(async () => {
      expect((await e.call("install.pause")).error).toBeNull();
      expect((await e.call("install.resume")).error).toBeNull();
      expect((await e.call("install.cancel")).result).toMatchObject({ download: { phase: "cancelled" } });
    });

    expect(e.agent.killedWhileWriting).toBe(false);
    expect(lines.join("\n")).not.toContain("stop_failed");
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(false);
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


describe("Cancel while a card's download resumes (#434)", () => {
  /** Paused on a slow card, then resumed: the Agent helper starts again, and the cancel comes while it does. */
  async function resumingOnSlowCard() {
    file(join(BATTLE_NET, "Battle.net Launcher.exe"));
    // DEVICE (spike #367, USB stick on kaptan): every Wine process starts 60–70 s late, and the Agent answered about 105 s after its start.
    const e = agentEngine({ startsAfterMs: 66_000, answersAfterMs: 105_000 });
    expect(await e.install("wow")).toMatchObject({ ended: "started" });
    await e.until((event) => event.phase === "downloading");
    expect((await e.call("install.pause")).error).toBeNull();
    const resumed = e.call("install.resume");
    await e.until((event) => event.phase === "resuming");
    return { e, resumed };
  }

  test("answers without waiting for the Agent's start, stops what it started and removes the partial client", async () => {
    // DEVICE (kaptan, 2026-12-05): the cancel waited out the helper's start and took 92 s.
    const { e, resumed } = await resumingOnSlowCard();
    const from = e.agent.now;

    const cancelled = await e.call("install.cancel");

    expect(cancelled.result).toMatchObject({ download: { phase: "cancelled" } });
    expect(e.agent.now - from).toBeLessThan(15_000);
    expect((await resumed).error?.code).toBe("cancelled");
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(false);
    expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
  });

  test("keeps the partial client while something still runs in the card's prefix, and still answers at once", async () => {
    const { e, resumed } = await resumingOnSlowCard();
    e.agent.stuck = "C:\\windows\\system32\\services.exe";
    const from = e.agent.now;

    const cancelled = await e.call("install.cancel");

    expect(cancelled.result).toMatchObject({ download: { phase: "cancelled" } });
    expect(e.agent.now - from).toBeLessThan(15_000);
    expect((await resumed).error?.code).toBe("cancelled");
    expect(existsSync(join(WOW_FOLDER, "_retail_"))).toBe(true);
  });
});
