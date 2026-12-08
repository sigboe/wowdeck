/**
 * Install WoW's install run (install.run, install.runState, the
 * `install.run` event; GLOSSARY: Install run): Start with an existing
 * Battle.net as one engine call. Driven through the real handler table, with
 * the recorded Agent (helpers/fakeAgent: the real helper script against the
 * Agent's answers recorded on kaptan). What a test checks is what the
 * frontend sees: the run's answers and events, the client download's state,
 * and the Agent calls the run made. No Wine, no network, no wall clock
 * (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InstallDownload, InstallRunRequest, InstallRunState } from "../src/api/contracts";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { readSavedDownload, type SavedDownload } from "../src/wow/install/ClientDownload";
import { readSavedRun } from "../src/wow/install/InstallRun";
import { InstallWow } from "../src/wow/install/InstallWow";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-run";
const COMPAT = join(ROOT, "steamapps/compatdata");
/** The player's own Battle.net, set up before Install WoW. */
const APPID = 3250576637;
const PREFIX = join(COMPAT, String(APPID));
const HOME = join(ROOT, "home/deck");
const FOLDER = join(HOME, "Games/World of Warcraft");
const BATTLE_NET = join(PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net");

const consoleError = console.error;

type Answer<T> = { result: T | null; error: { code: string; message: string } | null };

/** Start's request: Classic Era into ~/Games through the player's Battle.net, Steam in English in the US. */
const REQUEST: InstallRunRequest = { versionUid: "wow_classic_era", folder: FOLDER, lang: "enUS", region: "us", battleNet: APPID };

type EngineOptions = FakeAgentOptions & {
  /** Hears each run state as the engine publishes it, before the engine goes on. */
  onRun?: (run: InstallRunState) => void;
  /** The Agent of an engine before a restart: the same prefix, its helper maybe still running. */
  agent?: FakeAgent;
  saved?: { record: SavedDownload | null; run: InstallRunRequest | null };
};

function engine(options: EngineOptions = {}) {
  const agent = options.agent ?? new FakeAgent(PREFIX, options);
  const saved = options.saved ?? { record: null, run: null };
  const downloads: InstallDownload[] = [];
  const runs: InstallRunState[] = [];
  const listeners: (() => void)[] = [];
  const prefixes = new Set<number>();
  /** The engine process ended: its waits never return, so it reads and writes nothing more. */
  let exited = false;
  const alive = () => (exited ? new Promise<never>(() => {}) : Promise.resolve());
  const installWow = new InstallWow({
    runner: {
      run: async (run) => (await alive(), agent.runner.run(run)),
      processes: async (compatData) => (await alive(), agent.runner.processes(compatData)),
      stop: async (compatData) => (await alive(), agent.runner.stop(compatData)),
    },
    compatRoot: async () => COMPAT,
    prefixes: { add: (appId) => prefixes.add(appId), has: (appId) => prefixes.has(appId) },
    progress: () => {},
    completed: () => {},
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
    shortcuts: { find: async () => null },
    steamShortcuts: async () => [{ appId: APPID, name: "Battle.net" }],
    fetchInstaller: async () => {},
    wait: async (ms) => {
      await alive();
      return agent.advance(ms);
    },
    playOwner: "wowdeck",
    homeDir: HOME,
    patchStatus: async () => "live",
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
    downloads,
    runs,
    saved,
    run: (request: Partial<InstallRunRequest> = {}) => call<Answer<{ run: InstallRunState }>>("install.run", { ...REQUEST, ...request }),
    runState: async () => (await call<{ run: InstallRunState | null }>("install.runState")).run,
    downloadState: async () => (await call<{ download: InstallDownload | null }>("install.downloadState")).download,
    cancel: () => call<Answer<{ download: InstallDownload }>>("install.cancel"),
    restore: () => installWow.restore(),
    /** The engine process ends (a plugin reload): its helper runs on in the prefix, with nothing saved of the run. */
    exit: () => {
      exited = true;
    },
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
      branding: { branding: "world-of-warcraft-classic", set: "alliance" },
      onCard: false,
      step: "agent",
      ended: null,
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
