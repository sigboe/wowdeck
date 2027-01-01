/**
 * Install WoW's install run (install.run, install.runState, the
 * `install.run` event; GLOSSARY: Install run): Start as one engine call,
 * through an existing Battle.net or a new one the run sets up first. Driven
 * through the real handler table, with the recorded Agent (helpers/fakeAgent:
 * the real helper script against the Agent's answers recorded on kaptan)
 * and, for a new Battle.net, a fake Blizzard setup that installs Battle.net
 * and that Agent into the shortcut's prefix. What a test checks is what the
 * frontend sees: the run's answers and events, the client download's state,
 * the files in the prefix and the Agent calls the run made. No Wine, no
 * network, no wall clock (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InstallDownload, InstallRunRequest, InstallRunState, SavedShortcut } from "../src/api/contracts";
import { installHandlers } from "../src/api/handlers/install";
import { EngineError, JsonlServer } from "../src/bridge/jsonl";
import { readSavedDownload, type SavedDownload } from "../src/wow/install/ClientDownload";
import { readSavedRun, type SavedRun } from "../src/wow/install/InstallRun";
import { InstallWow } from "../src/wow/install/InstallWow";
import { PatchServiceUnreachable, type PatchStatus } from "../src/wow/install/PatchVersions";
import type { RunOutcome } from "../src/wow/install/PrefixRunner";
import { FakeAgent, type FakeAgentOptions, type RecordedAnswer } from "./helpers/fakeAgent";
import leftovers from "./fixtures/install/agent/leftovers.json";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-run";
const COMPAT = join(ROOT, "steamapps/compatdata");
/** The player's own Battle.net, set up before Install WoW. */
const APPID = 3250576637;
const PREFIX = join(COMPAT, String(APPID));
const HOME = join(ROOT, "home/deck");
const FOLDER = join(HOME, "Games/World of Warcraft");
const BATTLE_NET = join(PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net");
/** The shortcut the frontend just created for a new Battle.net (ADR 0021), and the prefix its setup makes. */
const NEW_APPID = 3434826859;
const NEW_PREFIX = join(COMPAT, String(NEW_APPID));
const NEW_SHORTCUT: SavedShortcut = { appId: NEW_APPID, name: "World of Warcraft Classic", exe: '"x"', startDir: '"y"', icon: "", launchOptions: "" };
/** What Blizzard's setup leaves running at its end (spike #366): Battle.net, which the engine stops. */
const RUNNING_BATTLE_NET = "C:\\Program Files (x86)\\Battle.net\\Battle.net.exe --from-setup";

const consoleError = console.error;

type Answer<T> = { result: T | null; error: { code: string; message: string } | null };

/** Start's request: Classic Era into ~/Games through the player's Battle.net, Steam in English in the US. */
const REQUEST: InstallRunRequest = { versionUid: "wow_classic_era", folder: FOLDER, lang: "enUS", region: "us", battleNet: APPID };
/** Start's request through a new Battle.net: the shortcut the frontend just created under the client's branding. */
const NEW_REQUEST: Partial<InstallRunRequest> = {
  battleNet: NEW_APPID,
  setup: { branding: { branding: "world-of-warcraft-classic", set: "horde" } },
};

type EngineOptions = FakeAgentOptions & {
  /** Hears each run state as the engine publishes it, before the engine goes on. */
  onRun?: (run: InstallRunState) => void;
  /** The Agent of an engine before a restart: the same prefix, its helper maybe still running. */
  agent?: FakeAgent;
  saved?: { record: SavedDownload | null; run: SavedRun | null };
  /** What fetching Blizzard's installer for a new Battle.net does; default: it saves it. */
  installer?: EngineError;
  /** Fetching the installer waits for this first. */
  installerGate?: Promise<void>;
  /** The new Battle.net's prefix as an earlier engine left it: its setup still running there, its Agent installed or not. */
  fresh?: FreshPrefix;
  /** What Blizzard's patch service answers about a client; default: it is live. */
  patchStatus?: (patchProduct: string) => Promise<PatchStatus>;
  /** What the new prefix's Agent log holds while Blizzard's setup runs (SetupProgress). */
  setupLog?: string;
};

/**
 * A new Battle.net's prefix, as the fake Blizzard setup makes it: Proton's
 * prefix, then Battle.net and its Agent (the recorded one), with Battle.net
 * running until the engine stops it. `setupRuns`: setup runs so far.
 */
interface FreshPrefix {
  agent: FakeAgent | null;
  running: string[];
  end: ((outcome: RunOutcome) => void) | null;
  setupRuns: number;
}

/** Ends the engines a test made, after it: one still cleaning up would write into the next test's prefix, the same folder. */
const exits: (() => void)[] = [];

function engine(options: EngineOptions = {}) {
  const agent = options.agent ?? new FakeAgent(PREFIX, options);
  const fresh: FreshPrefix = options.fresh ?? { agent: null, running: [], end: null, setupRuns: 0 };
  const saved = options.saved ?? { record: null, run: null };
  const downloads: InstallDownload[] = [];
  const runs: InstallRunState[] = [];
  const listeners: (() => void)[] = [];
  const prefixes = new Set<number>();
  /** The engine process ended: its waits never return, so it reads and writes nothing more. */
  let exited = false;
  const alive = () => (exited ? new Promise<never>(() => {}) : Promise.resolve());
  const exit = () => {
    exited = true;
  };
  exits.push(exit);
  /** Blizzard's setup in the new Battle.net's prefix: it installs Battle.net and its Agent, and leaves Battle.net running. */
  const setUp = (): Promise<RunOutcome> => {
    fresh.setupRuns++;
    const battleNet = join(NEW_PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net");
    mkdirSync(battleNet, { recursive: true });
    writeFileSync(join(battleNet, "Battle.net Launcher.exe"), "MZ");
    writeFileSync(join(battleNet, "Battle.net.exe"), "MZ");
    fresh.agent = new FakeAgent(NEW_PREFIX, options);
    fresh.running = [RUNNING_BATTLE_NET];
    return new Promise((resolve) => (fresh.end = resolve));
  };
  const prefixOf = (compatData: string) => (compatData === NEW_PREFIX ? fresh.agent : agent);
  const installWow = new InstallWow({
    runner: {
      run: async (run) => {
        await alive();
        if (run.compatData !== NEW_PREFIX) return agent.runner.run(run);
        if (run.command[0] === "cmd.exe") {
          // Proton makes the prefix in the folder Steam would have made.
          mkdirSync(join(NEW_PREFIX, "pfx/drive_c/windows"), { recursive: true });
          if (options.setupLog !== undefined) {
            // Already there when the setup step's first poll reads it, as on a slower real setup.
            const logs = join(NEW_PREFIX, "pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs");
            mkdirSync(logs, { recursive: true });
            writeFileSync(join(logs, "Agent-20261208T205050.log"), options.setupLog);
          }
          return { status: "exited", code: 0 };
        }
        if (run.command[0]!.endsWith("Battle.net-Setup.exe")) return setUp();
        return fresh.agent!.runner.run(run);
      },
      processes: async (compatData) => {
        await alive();
        const inPrefix = (await prefixOf(compatData)?.runner.processes(compatData)) ?? [];
        return compatData === NEW_PREFIX ? [...fresh.running, ...inPrefix] : inPrefix;
      },
      stop: async (compatData) => {
        await alive();
        if (compatData === NEW_PREFIX) {
          fresh.running = [];
          fresh.end?.({ status: "exited", code: 143 });
          fresh.end = null;
        }
        await prefixOf(compatData)?.runner.stop(compatData);
      },
    },
    compatRoot: async () => COMPAT,
    prefixes: { add: (appId) => prefixes.add(appId), has: (appId) => prefixes.has(appId) },
    download: (event) => {
      if (exited) return;
      downloads.push(event);
      listeners.forEach((listener) => listener());
    },
    run: (event) => {
      if (exited) return;
      runs.push(event);
      options.onRun?.(event);
      listeners.forEach((listener) => listener());
    },
    register: async () => "ea10c2ff0f95",
    shortcuts: { find: async (appId) => (appId === NEW_APPID ? NEW_SHORTCUT : null) },
    steamShortcuts: async () => [
      { appId: APPID, name: "Battle.net" },
      { appId: NEW_APPID, name: NEW_SHORTCUT.name },
    ],
    fetchInstaller: async (destination) => {
      await options.installerGate;
      if (options.installer) throw options.installer;
      writeFileSync(destination, "MZ");
    },
    wait: async (ms) => {
      await alive();
      await fresh.agent?.advance(ms);
      return agent.advance(ms);
    },
    playOwner: "wowdeck",
    homeDir: HOME,
    patchStatus: options.patchStatus ?? (async () => "live"),
    saved: {
      load: () => readSavedDownload(saved.record && structuredClone(saved.record)),
      save: (record) => {
        if (!exited) saved.record = record && structuredClone(record);
      },
    },
    savedRun: {
      // As StateStore reads it back: through readSavedRun.
      load: () => readSavedRun(saved.run && structuredClone(saved.run)),
      save: (run) => {
        if (!exited) saved.run = run && structuredClone(run);
      },
    },
  });
  const call = async <T>(method: string, params: unknown = {}) => {
    let response: { result?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ installWow })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response.result as T;
  };
  /** Resolves once `check` holds, re-checked on every event. */
  const when = <T>(check: () => T | undefined | null | false) =>
    new Promise<T>((resolve) => {
      const now = check();
      if (now) return resolve(now);
      listeners.push(() => {
        const later = check();
        if (later) resolve(later);
      });
    });
  return {
    agent,
    fresh,
    downloads,
    runs,
    saved,
    run: (request: Partial<InstallRunRequest> = {}) => call<Answer<{ run: InstallRunState }>>("install.run", { ...REQUEST, ...request }),
    runState: async () => (await call<{ run: InstallRunState | null }>("install.runState")).run,
    downloadState: async () => (await call<{ download: InstallDownload | null }>("install.downloadState")).download,
    cancel: () => call<Answer<{ download: InstallDownload }>>("install.cancel"),
    restore: () => installWow.restore(),
    /** The engine process ends (a plugin reload): its helper runs on in the prefix, with nothing saved of the run. */
    exit,
    when,
    /** The run's end, once it comes. */
    ended: () => when(() => runs.find((run) => run.ended !== null)),
    /** The first download state that matches. */
    download: (match: (download: InstallDownload) => boolean) => when(() => downloads.find(match)),
  };
}

const finished = (download: InstallDownload) => download.phase === "finished" || download.phase === "handoff";

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(BATTLE_NET, { recursive: true });
  writeFileSync(join(BATTLE_NET, "Battle.net Launcher.exe"), "MZ");
  console.error = () => {};
});

afterEach(() => {
  exits.splice(0).forEach((exit) => exit());
  console.error = consoleError;
  rmSync(ROOT, { recursive: true, force: true });
});

describe("an install run into an existing Battle.net (install.run)", () => {
  test("answers at once on the Agent step, then reaches a started download of the client, in English from region us", async () => {
    const e = engine();

    const answer = await e.run();

    expect(answer.error).toBeNull();
    expect(answer.result!.run).toEqual({
      appId: APPID,
      versionUid: "wow_classic_era",
      clientName: "Classic Era",
      folder: FOLDER,
      lang: "enUS",
      region: "us",
      // An existing Battle.net's shortcut keeps its own branding.
      branding: null,
      newBattleNet: false,
      card: null,
      adopts: false,
      onCard: false,
      step: "agent",
      setupProgress: null,
      ended: null,
      error: null,
    });
    const end = await e.ended();
    expect(end).toMatchObject({ step: "download", ended: "started" });
    expect(e.runs.map((run) => `${run.step}:${run.ended}`)).toEqual(["agent:null", "form:null", "download:null", "download:started"]);
    expect(await e.runState()).toEqual(end);
    const download = await e.downloadState();
    expect(download).toMatchObject({ appId: APPID, versionUid: "wow_classic_era", folder: FOLDER, running: true });
    const finalize = e.agent.requests.find((request) => request.path === "/install/wow_classic_era" && request.method === "POST")!;
    expect(JSON.parse(finalize.body)).toMatchObject({ selected_locale: "enus", account_country: "USA" });
    expect(await e.download(finished)).toMatchObject({ phase: "finished" });
  });

  test("picks the client's language from its form: German in region eu as asked, Italian in English since Classic Era's form lacks it", async () => {
    const german = engine();
    await german.run({ lang: "deDE", region: "eu" });
    await german.ended();
    const finalize = (agent: FakeAgent) =>
      JSON.parse(agent.requests.find((request) => request.path === "/install/wow_classic_era" && request.method === "POST")!.body);
    expect(finalize(german.agent)).toMatchObject({ selected_locale: "dede", account_country: "FRA" });
    await german.download(finished);

    rmSync(join(FOLDER, "_classic_era_"), { recursive: true, force: true });
    const italian = engine();
    await italian.run({ lang: "itIT", region: "eu" });
    await italian.ended();
    expect(finalize(italian.agent)).toMatchObject({ selected_locale: "enus" });
    await italian.download(finished);
  });

  test("with another WoWDeck download under way, the run ends refused at once and starts nothing", async () => {
    const e = engine();
    await e.run();
    await e.ended();
    await e.download((download) => download.phase === "downloading");
    const posts = () => e.agent.requests.filter((request) => request.method === "POST").length;
    const before = posts();

    const again = await e.run({ versionUid: "wow" });

    expect(again.error).toBeNull();
    expect(again.result!.run).toMatchObject({ versionUid: "wow", clientName: "Retail", step: "agent", ended: "refused" });
    expect(await e.runState()).toMatchObject({ versionUid: "wow", ended: "refused" });
    expect(posts()).toBe(before);
    expect(e.agent.runs).toHaveLength(1);
    expect(await e.downloadState()).toMatchObject({ versionUid: "wow_classic_era", running: true });
    expect(await e.download(finished)).toMatchObject({ phase: "finished", versionUid: "wow_classic_era" });
  });

  test("a run under way refuses a second one as busy, and install.runState shows its step", async () => {
    const e = engine();
    await e.run();

    const again = await e.run();

    expect(again.error?.code).toBe("busy");
    expect(await e.runState()).toMatchObject({ ended: null });
    await e.ended();
    await e.download(finished);
  });

  test.each([
    ["not a shortcut appid", { battleNet: 0 }, "invalid_request"],
    ["not an absolute folder", { folder: "Games/World of Warcraft" }, "invalid_request"],
    ["not a locale", { lang: "german" }, "invalid_request"],
    ["not a region", { region: "cn" as never }, "invalid_request"],
    ["not an installable client", { versionUid: "wowt" }, "not_installable"],
  ])("refuses %s, starting nothing", async (_, request, code) => {
    const e = engine();

    const answer = await e.run(request);

    expect(answer.error?.code).toBe(code);
    expect(await e.runState()).toBeNull();
    expect(e.agent.runs).toHaveLength(0);
  });
});

describe("a failed step ends the run in the client download's handoff, with the helper stopped", () => {
  /** The handoff every view draws: the download in "handoff" through the run's Battle.net. */
  async function expectHandoff(e: ReturnType<typeof engine>, step: string, code: string) {
    expect(await e.ended()).toMatchObject({ step, ended: "handoff" });
    const download = await e.downloadState();
    expect(download).toMatchObject({ appId: APPID, versionUid: "wow_classic_era", phase: "handoff", running: false, error: { code } });
    // Nothing is left running in Battle.net's prefix, so the player's Battle.net has it to itself.
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    // Nothing of the client was written, so nothing is removed, and the run can be started again.
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(false);
  }

  test("a Battle.net that is gone by Start: no helper starts", async () => {
    rmSync(BATTLE_NET, { recursive: true, force: true });
    const e = engine();

    await e.run();

    await expectHandoff(e, "agent", "no_battle_net");
    expect(e.agent.runs).toHaveLength(0);
  });

  test("the Agent helper's start: the Agent refuses the helper", async () => {
    const e = engine({ answers: "host" });

    await e.run();

    await expectHandoff(e, "agent", "unauthorized");
  });

  test("the install form: the Agent answers something unexpected, and the helper it leaves running is stopped", async () => {
    const e = engine({
      answer: (request) => (request.method === "POST" && request.path === "/install" ? { status: 500, text: "{}" } : undefined),
    });

    await e.run();

    await expectHandoff(e, "form", "agent_unexpected");
    expect(e.agent.stops).toBeGreaterThan(0);
  });

  test("the download's start: install.download hands off itself, once", async () => {
    const e = engine({
      answer: (request) => (request.method === "POST" && request.path === "/install/wow_classic_era" ? { status: 500, text: "{}" } : undefined),
    });

    await e.run();

    await expectHandoff(e, "download", "agent_unexpected");
    expect(e.downloads.filter((download) => download.phase === "handoff")).toHaveLength(1);
  });

  test("the download refused on WoWDeck's side: a WoW folder on a drive that isn't there", async () => {
    const e = engine();
    const onCard = join(ROOT, "run/media/deck/WoWCard/World of Warcraft");

    await e.run({ folder: onCard });

    expect(await e.ended()).toMatchObject({ step: "download", ended: "handoff" });
    expect(await e.downloadState()).toMatchObject({ phase: "handoff", folder: onCard, error: { code: "wow_folder_unavailable" } });
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("a run after a handoff starts again, and reaches the download", async () => {
    let refuse = true;
    const e = engine({
      answer: (request) => (refuse && request.method === "POST" && request.path === "/install" ? { status: 500, text: "{}" } : undefined),
    });
    await e.run();
    await expectHandoff(e, "form", "agent_unexpected");
    refuse = false;
    e.runs.length = 0;
    e.downloads.length = 0;

    expect((await e.run()).error).toBeNull();

    expect(await e.ended()).toMatchObject({ ended: "started" });
    expect(await e.download(finished)).toMatchObject({ phase: "finished" });
  });
  test("a helper stop that fails after a failed step leaves no helper behind: the next run starts its own, and reaches the download", async () => {
    let refuse = true;
    let outlive = true;
    const e = engine({
      answer: (request) => (refuse && request.method === "POST" && request.path === "/install" ? { status: 500, text: "{}" } : undefined),
      // The first stop finds a Wine process blocked on I/O, which ends only after the stop gave up on it.
      onStop: () => {
        if (outlive) e.agent.stuck = "C:\\windows\\system32\\conhost.exe";
      },
    });
    await e.run();
    expect(await e.ended()).toMatchObject({ step: "form", ended: "handoff" });
    outlive = false;
    e.agent.stuck = null;
    refuse = false;
    e.runs.length = 0;
    e.downloads.length = 0;

    expect((await e.run()).error).toBeNull();

    expect(await e.ended()).toMatchObject({ ended: "started" });
    expect(await e.download(finished)).toMatchObject({ phase: "finished" });
  });
});

describe("a start that fails without a connection (#577): the handoff names it, and the same run starts again", () => {
  const UNREACHABLE = { code: "patch_unreachable", message: "Blizzard's servers didn't answer. Check your connection and try again." };
  let logged: string[] = [];
  beforeEach(() => {
    logged = [];
    console.error = (line: string) => logged.push(String(line));
  });

  /**
   * A machine whose network is `up` or not. Without it the Agent answers as
   * it did on kaptan: the form with status 500 ("form"), the install call
   * with an error ("finalize"), or the install with state 1200 once the run
   * had started it ("install"; "tact" with error 5016, which reads the form
   * once more first, ADR 0026). `lost`: with packets dropped the same call
   * never gets an answer, and the helper says the Agent couldn't be reached
   * (kaptan, 2027-01-01). `asked`: each client the patch service was asked
   * about.
   */
  function network(at: "form" | "finalize" | "install" | "tact", patch?: (product: string) => Promise<PatchStatus>, lost = false) {
    const line = { up: false, asked: [] as string[] };
    const failed = leftovers.tactInstanceFailed as RecordedAnswer;
    const answers = {
      form: { method: "POST", path: "/install", answer: { status: 500, text: "{}" } },
      finalize: { method: "POST", path: "/install/wow_classic_era", answer: { status: 500, text: "{}" } },
      install: { method: "GET", path: "/install/wow_classic_era", answer: { status: 200, text: failed.body.replace("5016", "0") } },
      tact: { method: "GET", path: "/install/wow_classic_era", answer: { status: 200, text: failed.body } },
    }[at];
    const options: EngineOptions = {
      writesClient: true,
      answer: (request) => {
        if (line.up || request.method !== answers.method || request.path !== answers.path) return undefined;
        if (lost) throw new Error("timed out");
        return answers.answer;
      },
      patchStatus: async (product) => {
        line.asked.push(product);
        if (patch) return patch(product);
        if (!line.up) throw new PatchServiceUnreachable(product, "no connection");
        return "live";
      },
    };
    return { line, options };
  }

  const handedOff = (download: InstallDownload) => download.phase === "handoff";
  const phases = (e: ReturnType<typeof engine>) => e.downloads.map((download) => download.phase).filter((phase, i, all) => phase !== all[i - 1]);

  test.each([
    ["at the install form (status 500)", "form", ["checkingConnection", "handoff"], "handoff"],
    ["at the install call", "finalize", ["starting", "checkingConnection", "stopping", "handoff"], "handoff"],
    ["one step later (state 1200)", "install", ["starting", "preparing", "checkingConnection", "stopping", "handoff"], "started"],
    ["one step later (state 1200, error 5016 twice)", "tact", ["starting", "preparing", "checkingConnection", "stopping", "handoff"], "started"],
  ] as const)("%s: the patch service is asked once, and the download ends naming the connection, with nothing left behind", async (_, at, expected, end) => {
    const { line, options } = network(at);
    const e = engine(options);

    await e.run();

    const last = await e.download(handedOff);
    expect(last).toMatchObject({ appId: APPID, versionUid: "wow_classic_era", folder: FOLDER, running: false, error: UNREACHABLE });
    expect(await e.ended()).toMatchObject({ ended: end, error: end === "handoff" ? UNREACHABLE : null });
    expect(phases(e)).toEqual([...expected]);
    expect(line.asked).toEqual(["wow_classic_era"]);
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(false);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    // The log says why, with no URL in it.
    const checked = logged.filter((line) => line.includes('"connection"'));
    expect(checked).toHaveLength(1);
    expect(JSON.parse(checked[0]!)).toMatchObject({ connection: "unreachable", lost: "agent_unexpected", reason: "no connection" });
    expect(logged.join("\n")).not.toContain("http");
  });

  test.each([
    ["at the install form", "form", ["checkingConnection", "handoff"], "handoff"],
    ["at the install call", "finalize", ["starting", "checkingConnection", "stopping", "handoff"], "handoff"],
    ["one step later", "install", ["starting", "preparing", "checkingConnection", "stopping", "handoff"], "started"],
  ] as const)("packets dropped %s: the Agent gives no answer at all, and the download ends naming the connection too", async (_, at, expected, end) => {
    const { line, options } = network(at, undefined, true);
    const e = engine(options);

    await e.run();

    expect(await e.download(handedOff)).toMatchObject({ error: UNREACHABLE });
    expect(await e.ended()).toMatchObject({ ended: end, error: end === "handoff" ? UNREACHABLE : null });
    expect(phases(e)).toEqual([...expected]);
    expect(line.asked).toEqual(["wow_classic_era"]);
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(false);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(JSON.parse(logged.find((line) => line.includes('"connection"'))!)).toMatchObject({ connection: "unreachable", lost: "agent_unreachable" });
  });

  test("the Agent lost one step after the install call, with the patch service answering: it is started again, and the download goes on", async () => {
    const { line, options } = network("install", async () => "live", true);
    const e = engine(options);
    await e.run();

    const resuming = await e.download((download) => download.phase === "resuming");
    line.up = true;

    expect(resuming).toMatchObject({ running: true, error: null });
    expect(await e.download(finished)).toMatchObject({ phase: "finished", error: null });
    expect(phases(e).slice(0, 4)).toEqual(["starting", "preparing", "checkingConnection", "resuming"]);
  });

  /** A cancelled client the Agent still holds, as any cancel leaves one, and then a start. */
  async function startWithHeld(patch: (product: string) => Promise<PatchStatus>) {
    const asked: string[] = [];
    const e = engine({
      writesClient: true,
      leftovers: { uninstallDeferred: "every start" },
      patchStatus: (product) => {
        asked.push(product);
        return patch(product);
      },
    });
    await e.run();
    await e.ended();
    await e.download((download) => download.phase === "downloading");
    expect((await e.cancel()).error).toBeNull();
    e.runs.length = 0;
    e.downloads.length = 0;
    const from = e.agent.now;
    await e.run();
    const ended = await e.ended();
    return { e, asked, ended, tookMs: e.agent.now - from };
  }

  test("the Agent holding a cancelled client without a connection: the connection is named, not the earlier download, and soon", async () => {
    const { e, asked, ended, tookMs } = await startWithHeld(async (product) => {
      throw new PatchServiceUnreachable(product, "no connection");
    });

    expect(ended).toMatchObject({ step: "agent", ended: "handoff", error: UNREACHABLE });
    expect(await e.downloadState()).toMatchObject({ phase: "handoff", running: false, error: UNREACHABLE });
    expect(asked).toEqual(["wow_classic_era"]);
    // The wait for the Agent to let go, which takes 50 s twice, ends with the check.
    expect(tookMs).toBeLessThan(45_000);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("the Agent holding a cancelled client with a connection is still what the run names", async () => {
    const { ended, asked } = await startWithHeld(async () => "live");

    expect(ended).toMatchObject({ ended: "unstarted", error: { code: "forget_held" } });
    // Once in each of the two Agent starts.
    expect(asked).toEqual(["wow_classic_era", "wow_classic_era"]);
  });

  test.each(["form", "finalize", "install"] as const)("with the patch service answering, a start that fails (%s) ends in today's handoff", async (at) => {
    const { line, options } = network(at, async () => "live");
    const e = engine(options);

    await e.run();

    expect(await e.download(handedOff)).toMatchObject({ error: { code: "agent_unexpected" } });
    expect(line.asked).toEqual(["wow_classic_era"]);
    await e.ended();
  });

  test("a failure the connection can't cause asks nothing", async () => {
    const { line, options } = network("form");
    const e = engine({ ...options, answers: "host" });

    await e.run();

    expect(await e.ended()).toMatchObject({ ended: "handoff", error: { code: "unauthorized" } });
    expect(line.asked).toEqual([]);
  });

  test("an unexpected answer once the client downloads keeps what was downloaded, and the pause names the connection", async () => {
    const { line, options } = network("install");
    line.up = true;
    const e = engine(options);
    await e.run();
    await e.download((download) => download.phase === "downloading");
    line.up = false;

    expect(await e.download((download) => download.phase === "paused")).toMatchObject({ pausedBy: "agent", error: UNREACHABLE });
    expect(line.asked).toEqual(["wow_classic_era"]);
    // The pause shows before the Agent's stop ends, which takes the helper's mailbox away last: the next test uses the same one.
    while (existsSync(join(PREFIX, "wowdeck-agent"))) await new Promise((resolve) => setImmediate(resolve));
  });

  test.each(["form", "finalize", "install"] as const)("the same run again, with the connection back (%s), starts the download from a clean folder", async (at) => {
    const { line, options } = network(at);
    const e = engine({ ...options, leftovers: {} });
    await e.run();
    await e.download(handedOff);
    await e.ended();
    line.up = true;
    e.runs.length = 0;
    e.downloads.length = 0;

    expect((await e.run()).error).toBeNull();

    expect(await e.ended()).toMatchObject({ ended: "started" });
    expect(await e.download(finished)).toMatchObject({ phase: "finished", error: null });
  });

  test.each([
    ["form", false],
    ["finalize", false],
    ["install", false],
    ["form", true],
    ["install", true],
  ] as const)("a cancel while the connection is checked (%s, packets dropped: %p) doesn't wait for the answer, and another run can start", async (at, lost) => {
    const { line, options } = network(at, () => new Promise<never>(() => {}), lost);
    const e = engine(options);
    await e.run();
    const checking = await e.download((download) => download.phase === "checkingConnection");
    expect(checking).toMatchObject({ running: true, actions: { cancel: { accepted: true }, pause: { accepted: false }, resume: { accepted: false } } });

    const cancelled = await e.cancel();

    expect(cancelled.error).toBeNull();
    expect(cancelled.result!.download).toMatchObject({ phase: "cancelled", error: null });
    expect(await e.ended()).toMatchObject(at === "install" ? { ended: "started" } : { ended: "cancelled", error: null });
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(false);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    line.up = true;
    e.runs.length = 0;
    e.downloads.length = 0;
    expect((await e.run()).error).toBeNull();
    expect(await e.ended()).toMatchObject({ ended: "started" });
    expect(await e.download(finished)).toMatchObject({ phase: "finished" });
  });

  test("an answer that comes after the cancel changes nothing", async () => {
    let refuse = (_: Error) => {};
    const { options } = network("install", () => new Promise<never>((_, reject) => (refuse = reject)));
    const e = engine(options);
    await e.run();
    await e.download((download) => download.phase === "checkingConnection");
    await e.cancel();

    refuse(new PatchServiceUnreachable("wow_classic_era", "no connection"));
    await new Promise((resolve) => setImmediate(resolve));

    expect(await e.downloadState()).toMatchObject({ phase: "cancelled", error: null });
  });

  test("an engine restarted during the check asks again, and removes the partial client as the first would have", async () => {
    const before = engine(network("install", () => new Promise<never>(() => {})).options);
    await before.run();
    await before.download((download) => download.phase === "checkingConnection");
    before.exit();
    const { line, options } = network("install");
    const after = engine({ ...options, agent: before.agent, saved: before.saved });

    await after.restore();

    expect(await after.downloadState()).toMatchObject({ phase: "checkingConnection", running: true });
    expect(await after.download(handedOff)).toMatchObject({ error: UNREACHABLE });
    expect(line.asked).toEqual(["wow_classic_era"]);
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(false);
    expect(after.saved.record).toBeNull();
  });
});

describe("a reload mid-run (#433): the run lives in the engine", () => {
  test("a frontend reloaded mid-run reads the run's step from the engine, and the run goes on to the download", async () => {
    const e = engine();
    await e.run();

    // The frontend reloads here: it keeps nothing, and asks the engine.
    expect(await e.runState()).toMatchObject({ versionUid: "wow_classic_era", clientName: "Classic Era", step: "agent", ended: null });

    expect(await e.ended()).toMatchObject({ ended: "started" });
    expect(await e.runState()).toMatchObject({ ended: "started" });
    expect(await e.download(finished)).toMatchObject({ phase: "finished" });
  });

  test("an engine restarted mid-run carries the run on at its start: the helper the earlier engine left is stopped, a fresh one starts, and the run reaches the download", async () => {
    let atForm = () => {};
    const formReached = new Promise<void>((resolve) => (atForm = resolve));
    const before = engine({ onRun: (run) => run.step === "form" && atForm() });
    await before.run({ lang: "deDE", region: "eu" });
    await formReached;
    // The plugin reloads with the helper started: the engine ends, the helper runs on in the prefix.
    before.exit();
    const after = engine({ agent: before.agent, saved: before.saved });
    expect(await after.agent.runner.processes(PREFIX)).toContainEqual(expect.stringMatching(/agent-helper\.js/));

    await after.restore();

    // A wizard opened now finds the run, not an idle engine.
    expect(await after.runState()).toMatchObject({ versionUid: "wow_classic_era", ended: null });
    expect(await after.ended()).toMatchObject({ ended: "started" });
    expect(after.agent.stops).toBe(1);
    expect(after.agent.runs).toHaveLength(2);
    // In the language and region the run was started in.
    const finalize = after.agent.requests.find((request) => request.path === "/install/wow_classic_era" && request.method === "POST")!;
    expect(JSON.parse(finalize.body)).toMatchObject({ selected_locale: "dede", account_country: "FRA" });
    expect(await after.download(finished)).toMatchObject({ phase: "finished" });
    expect(after.saved.run).toBeNull();
  });

  test("an engine restarted once the download started has no run to carry on: the restored download is the state", async () => {
    const before = engine();
    await before.run();
    await before.ended();
    await before.download((download) => download.phase === "downloading");
    before.exit();
    const after = engine({ agent: before.agent, saved: before.saved });

    await after.restore();

    expect(await after.runState()).toBeNull();
    expect(await after.downloadState()).toMatchObject({ versionUid: "wow_classic_era", running: true });
    expect(after.saved.run).toBeNull();
  });

  test("a run the earlier engine ended is not carried on", async () => {
    const before = engine({ answers: "host" });
    await before.run();
    await before.ended();
    before.exit();

    const after = engine({ agent: before.agent, saved: before.saved });
    await after.restore();

    expect(await after.runState()).toBeNull();
    expect(after.saved.run).toBeNull();
  });
});

describe("after a cancel, the next run through that Battle.net has the Agent forget the client first (#436)", () => {
  test("a cancel beside another client: the next run's Agent start has the Agent forget it, and the new download goes on to the end", async () => {
    mkdirSync(join(FOLDER, "_retail_"), { recursive: true });
    writeFileSync(join(FOLDER, "_retail_", "Wow.exe"), "MZ");
    const e = engine({ writesClient: true, leftovers: {} });
    await e.run();
    await e.ended();
    await e.download((download) => download.phase === "downloading" && download.percent > 5);
    await e.cancel();
    await e.download((download) => download.phase === "cancelled");
    e.runs.length = 0;
    e.downloads.length = 0;

    expect((await e.run()).error).toBeNull();

    expect(await e.ended()).toMatchObject({ ended: "started" });
    expect(e.agent.requests.filter((request) => request.method === "POST" && request.path === "/uninstall").length).toBeGreaterThan(0);
    expect(await e.download(finished)).toMatchObject({ phase: "finished", error: null });
    expect(readdirSync(join(FOLDER, "_retail_"))).toEqual(["Wow.exe"]);
  });
});

describe("an install run through a new Battle.net: its setup runs inside the run (#441)", () => {
  /** The run's steps as published, `step:ended`. */
  const published = (e: ReturnType<typeof engine>) => e.runs.map((run) => `${run.step}:${run.ended}`);
  const SETUP_STEPS = ["shortcut:null", "prefix:null", "installer:null", "setup:null", "stop:null"];

  test("publishes Battle.net's install progress from the Agent's log during the setup step, and none after it", async () => {
    const e = engine({ setupLog: '[I 2026-12-08 20:51:11.0079] Response\n{\n  "estimated_time_in_sec": 31,\n  "progress": 0.3693,\n}\n' });

    await e.run(NEW_REQUEST);
    await e.ended();

    const during = e.runs.filter((run) => run.setupProgress !== null);
    expect(during.map((run) => [run.step, run.setupProgress])).toEqual([["setup", { percent: 36, secondsLeft: 31 }]]);
    expect(e.runs[e.runs.length - 1]!.setupProgress).toBeNull();
  });

  test("sets Battle.net up in the new shortcut's prefix, publishing every setup step, then goes straight on to a started download", async () => {
    const e = engine();

    const answer = await e.run(NEW_REQUEST);

    expect(answer.error).toBeNull();
    expect(answer.result!.run).toEqual({
      appId: NEW_APPID,
      versionUid: "wow_classic_era",
      clientName: "Classic Era",
      folder: FOLDER,
      lang: "enUS",
      region: "us",
      branding: { branding: "world-of-warcraft-classic", set: "horde" },
      newBattleNet: true,
      card: null,
      adopts: false,
      onCard: false,
      step: "shortcut",
      setupProgress: null,
      ended: null,
      error: null,
    });
    expect(await e.ended()).toMatchObject({ appId: NEW_APPID, step: "download", ended: "started", newBattleNet: true });
    expect(published(e)).toEqual([...SETUP_STEPS, "agent:null", "form:null", "download:null", "download:started"]);
    expect(existsSync(join(NEW_PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe"))).toBe(true);
    // The installer is gone, and the Battle.net setup started was stopped before the helper ran.
    expect(existsSync(join(NEW_PREFIX, "wowdeck-setup"))).toBe(false);
    expect(e.fresh.running).toEqual([]);
    expect(await e.downloadState()).toMatchObject({ appId: NEW_APPID, versionUid: "wow_classic_era", folder: FOLDER, running: true });
    expect(e.agent.runs).toHaveLength(0);
    expect(e.saved.run).toBeNull();
    expect(await e.download(finished)).toMatchObject({ phase: "finished" });
  });

  test("a setup that fails ends the run reporting it, with the prefix removed: no handoff, since there is no Battle.net", async () => {
    const e = engine({ installer: new EngineError("installer_failed", "Couldn't download Blizzard's installer") });

    await e.run(NEW_REQUEST);

    expect(await e.ended()).toMatchObject({
      appId: NEW_APPID,
      step: "installer",
      ended: "setupFailed",
      error: { code: "installer_failed" },
    });
    expect(published(e)).toEqual(["shortcut:null", "prefix:null", "installer:null", "installer:setupFailed"]);
    expect(existsSync(NEW_PREFIX)).toBe(false);
    expect(await e.downloadState()).toBeNull();
    expect(e.fresh.agent).toBeNull();
    expect(e.saved.run).toBeNull();
    expect(await e.runState()).toMatchObject({ ended: "setupFailed", error: { code: "installer_failed" } });
  });

  test("with another WoWDeck download under way, it ends refused at once and sets nothing up", async () => {
    const e = engine();
    await e.run();
    await e.ended();
    await e.download((download) => download.phase === "downloading");

    const again = await e.run({ ...NEW_REQUEST, versionUid: "wow" });

    expect(again.result!.run).toMatchObject({ appId: NEW_APPID, newBattleNet: true, step: "shortcut", ended: "refused" });
    expect(existsSync(NEW_PREFIX)).toBe(false);
    await e.download(finished);
  });

  test("a frontend reloaded mid-setup reads the setup's step from the engine, and the run goes on to the download", async () => {
    let fetch = () => {};
    const installerGate = new Promise<void>((resolve) => (fetch = resolve));
    const e = engine({ installerGate });
    await e.run(NEW_REQUEST);
    await e.when(() => e.runs.some((run) => run.step === "installer"));

    // The frontend reloads here: it keeps nothing, and asks the engine.
    expect(await e.runState()).toMatchObject({ appId: NEW_APPID, newBattleNet: true, step: "installer", ended: null });

    fetch();
    expect(await e.ended()).toMatchObject({ ended: "started" });
    await e.download(finished);
  });

  test("an engine restarted mid-setup sets Battle.net up again from the start: what the earlier setup left in the prefix is stopped and removed first", async () => {
    let atSetup = () => {};
    const setupReached = new Promise<void>((resolve) => (atSetup = resolve));
    const before = engine({ onRun: (run) => run.step === "setup" && atSetup() });
    await before.run({ ...NEW_REQUEST, lang: "deDE", region: "eu" });
    await setupReached;
    // The plugin reloads with Blizzard's installer still running in the half-made prefix.
    before.exit();
    before.fresh.running = ["C:\\wowdeck-setup\\Battle.net-Setup.exe --lang=deDE"];
    const after = engine({ saved: before.saved, fresh: before.fresh });

    await after.restore();

    expect(await after.runState()).toMatchObject({ appId: NEW_APPID, newBattleNet: true, ended: null });
    expect(await after.ended()).toMatchObject({ ended: "started", newBattleNet: true });
    expect(published(after)).toEqual([...SETUP_STEPS, "agent:null", "form:null", "download:null", "download:started"]);
    // The earlier engine's setup, cut short, and this one's.
    expect(after.fresh.setupRuns).toBe(2);
    expect(after.fresh.running).toEqual([]);
    const finalize = after.fresh.agent!.requests.find((request) => request.path === "/install/wow_classic_era" && request.method === "POST")!;
    expect(JSON.parse(finalize.body)).toMatchObject({ selected_locale: "dede", account_country: "FRA" });
    expect(await after.download(finished)).toMatchObject({ phase: "finished" });
  });

  test("an engine restarted once Battle.net is set up carries the run on from the Agent step, with no second setup", async () => {
    let atForm = () => {};
    const formReached = new Promise<void>((resolve) => (atForm = resolve));
    const before = engine({ onRun: (run) => run.step === "form" && atForm() });
    await before.run(NEW_REQUEST);
    await formReached;
    before.exit();
    const after = engine({ saved: before.saved, fresh: before.fresh });

    await after.restore();

    expect(await after.runState()).toMatchObject({ appId: NEW_APPID, newBattleNet: true, step: "agent", ended: null });
    expect(await after.ended()).toMatchObject({ ended: "started", newBattleNet: true, branding: { set: "horde" } });
    expect(published(after)).toEqual(["agent:null", "form:null", "download:null", "download:started"]);
    expect(after.fresh.setupRuns).toBe(1);
    expect(await after.download(finished)).toMatchObject({ phase: "finished" });
  });
});
