/**
 * Install WoW's client download (install.downloadState, the
 * `install.download` event), started by an install run (install.run)
 * through the player's Battle.net: the engine finalizes a client's install
 * form on Blizzard's Agent and follows its progress to the end. The fake
 * runner runs the real helper script against the Agent's answers recorded
 * on kaptan (spike #366): Classic Era's whole download, from finalize to
 * done, and Retail's first two minutes. Each poll gets the next recorded
 * answer, whatever the clock says: no Wine, no network, no wall clock
 * (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_HANDOFF_CODES, type InstallDownload, type InstallRunState } from "../src/api/contracts";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { InstallWow } from "../src/wow/install/InstallWow";
import { readSavedDownload, type SavedDownload } from "../src/wow/install/ClientDownload";
import type { LeftClient, LeftClientStore } from "../src/wow/install/LeftClients";
import { PatchServiceUnreachable, type PatchStatus } from "../src/wow/install/PatchVersions";
import { FakeAgent, type FakeAgentOptions, gameRecording, leftoversRecording, progressRecording, type RecordedAnswer, resumeRecording, TOKEN } from "./helpers/fakeAgent";
import { PRODUCT_DB, productDb, writeProductDb } from "./helpers/productDb";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-download";
const COMPAT = join(ROOT, "steamapps/compatdata");
const APPID = 3434826859;
const PREFIX = join(COMPAT, String(APPID));
const OTHER_APPID = 2789567361;
const OTHER_PREFIX = join(COMPAT, String(OTHER_APPID));
/** The WoW folder: under the test's root, since the handoff removes a partial client from it. */
const HOME = join(ROOT, "home/deck");
const FOLDER = join(HOME, "Games/World of Warcraft");
/** Battle.net in the shortcut's prefix, which the handoff keeps. */
const BATTLE_NET = join(PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net");

const consoleError = console.error;
let logged: string[] = [];

type Answer<T> = { result: T | null; error: { code: string; message: string } | null };

/** The engine's state file, as far as the download goes: the saved record, and every write of it. */
interface SavedStore {
  record: SavedDownload | null;
  writes: (SavedDownload | null)[];
}

type EngineOptions = FakeAgentOptions & {
  playOwner?: "wowdeck" | "droiddeck";
  registerFails?: boolean;
  /** The Agent of an engine before a restart: the same prefix, its helper maybe still running. */
  agent?: FakeAgent;
  /** Another Battle.net of the player's, in its own prefix (OTHER_PREFIX). */
  other?: FakeAgent;
  /** The state file an engine before a restart wrote. */
  saved?: SavedStore;
  /** The clients the Agent still holds, as the state file keeps them; absent: the engine's own memory. */
  leftClients?: LeftClientStore;
  /** Called as the engine has looked at what runs in the prefix, before it goes on; what it answers, if anything, was running. */
  onProcesses?: () => string[] | void;
  /** What Blizzard's patch service answers about a client; default: it is live. */
  patchStatus?: (patchProduct: string) => Promise<PatchStatus>;
};

function engine(options: EngineOptions = {}) {
  const agent = options.agent ?? new FakeAgent(PREFIX, options);
  const { other } = options;
  const runnerIn = (compatData: string) => (other?.compatData === compatData ? other : agent).runner;
  const saved: SavedStore = options.saved ?? { record: null, writes: [] };
  const events: InstallDownload[] = [];
  const listeners: ((event: InstallDownload) => void)[] = [];
  const registered: { appId: number; folder: string; clientFolder: string }[] = [];
  /** Each install run state the engine published, with the client download as it was when the run started it. */
  const runs: { run: InstallRunState; started: InstallDownload | null }[] = [];
  const runListeners: (() => void)[] = [];
  /** While set, the engine's waits hold: the download stays in the phase it reached. */
  let held: { promise: Promise<void>; release: () => void } | null = null;
  /** The engine process ended (exit): it starts, stops, saves and reports nothing more. */
  let exited = false;
  const alive = () => (exited ? new Promise<never>(() => {}) : Promise.resolve());
  const installWow = new InstallWow({
    runner: {
      run: async (run) => (await alive(), runnerIn(run.compatData).run(run)),
      processes: async (compatData) => {
        await alive();
        const running = await runnerIn(compatData).processes(compatData);
        return options.onProcesses?.() ?? running;
      },
      stop: async (compatData) => (await alive(), runnerIn(compatData).stop(compatData)),
    },
    compatRoot: async () => COMPAT,
    prefixes: { add: () => {}, has: (appId) => appId === APPID || (!!other && appId === OTHER_APPID) },
    download: (event) => {
      if (exited) return;
      events.push(event);
      for (const listener of listeners) listener(event);
    },
    register: async (download) => {
      while (held) await held.promise;
      registered.push(download);
      if (options.registerFails) throw new Error("state file refused the write");
      return "ea10c2ff0f95";
    },
    run: (run) => {
      if (exited) return;
      runs.push({ run, started: run.ended === "started" ? installWow.downloadState().download : null });
      for (const listener of runListeners) listener();
    },
    shortcuts: { find: async () => null },
    // The player's Battle.net: Battle.net is in its prefix.
    steamShortcuts: async () => [{ appId: APPID, name: "Battle.net" }, ...(other ? [{ appId: OTHER_APPID, name: "Battle.net 2" }] : [])],
    fetchInstaller: async () => {},
    wait: async (ms) => {
      while (held) await held.promise;
      await Promise.all([agent.advance(ms), other?.advance(ms)]);
    },
    playOwner: options.playOwner ?? "wowdeck",
    homeDir: HOME,
    patchStatus: options.patchStatus ?? (async () => "live"),
    ...(options.leftClients ? { leftClients: options.leftClients } : {}),
    saved: {
      // As StateStore reads it back: through readSavedDownload.
      load: () => readSavedDownload(saved.record && structuredClone(saved.record)),
      save: (record) => {
        if (exited) return;
        saved.record = record && structuredClone(record);
        saved.writes.push(saved.record);
      },
    },
  });
  const call = async <T = Record<string, unknown>>(method: string, params: unknown = {}) => {
    let response: { result?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ installWow })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response.result as T;
  };
  const e = {
    agent,
    events,
    registered,
    saved,
    call,
    /** Engine start: what install.downloadState answers once it returns, the rest carried on in the background. */
    restore: () => installWow.restore(),
    /** The engine process ends: its waits never return, so it reads and writes nothing more; its helper may run on in the prefix. */
    exit: () => {
      exited = true;
      held = { promise: new Promise<void>(() => {}), release: () => {} };
    },
    /**
     * Install WoW's Start (install.run) through the player's Battle.net
     * `appId`, waited out to the run's end: the client download as the run
     * started it, or why it didn't: the run's refusal, "download_running"
     * when another download ran, the error of a run that started nothing
     * ("unstarted"), or the handoff's error.
     */
    install: async (
      versionUid: string,
      folder: unknown = FOLDER,
      lang: unknown = "enUS",
      region = "us",
      appId = APPID,
    ): Promise<Answer<{ download: InstallDownload }>> => {
      const before = runs.length;
      const answer = await call<Answer<{ run: InstallRunState }>>("install.run", { versionUid, folder, lang, region, battleNet: appId });
      if (answer.error) return { result: null, error: answer.error };
      const end = await new Promise<{ run: InstallRunState; started: InstallDownload | null }>((resolve) => {
        const check = () => {
          const found = runs.slice(before).find(({ run }) => run.ended !== null);
          if (found) resolve(found);
          return found !== undefined;
        };
        if (!check()) runListeners.push(check);
      });
      if (end.run.ended === "started") return { result: { download: end.started! }, error: null };
      if (end.run.ended === "refused") return { result: null, error: { code: "download_running", message: "" } };
      if (end.run.ended === "unstarted") return { result: null, error: end.run.error };
      return { result: null, error: (await call<{ download: InstallDownload | null }>("install.downloadState")).download!.error };
    },
    /**
     * What `look` sees the moment the next run has its Agent helper started
     * (the run moves on to the form, or ends there): before the run reads
     * the form or downloads anything.
     */
    agentStarted: <T>(look: () => T) =>
      new Promise<T>((resolve) => {
        const before = runs.length;
        let seen = false;
        runListeners.push(() => {
          if (seen) return;
          const latest = runs.slice(before).at(-1);
          if (!latest || (latest.run.step !== "form" && latest.run.ended === null)) return;
          seen = true;
          resolve(look());
        });
      }),
    state: async () => (await call<{ download: InstallDownload | null }>("install.downloadState")).download,
    pause: () => call<Answer<{ download: InstallDownload }>>("install.pause"),
    resume: () => call<Answer<{ download: InstallDownload }>>("install.resume"),
    cancel: () => call<Answer<{ download: InstallDownload }>>("install.cancel"),
    /** The frontend's report of Steam's "Allow downloads during gameplay" and whether a game runs. */
    gameplay: (gameRunning: boolean | null, downloadsAllowed: boolean | null) =>
      call<{ download: InstallDownload | null }>("install.gameplay", { gameRunning, downloadsAllowed }),
    /** The engine's mount watcher saw a drive mounted or unmounted (#438). */
    mounted: () => installWow.learn({ type: "mounts" }),
    /** Hold the engine's waits from the first event that matches, until `release`: the download stays in that phase. */
    holdAt: (match: (event: InstallDownload) => boolean) => {
      let used = false;
      const hold = (event: InstallDownload) => {
        if (used || held || !match(event)) return;
        used = true;
        let release = () => {};
        const promise = new Promise<void>((resolve) => (release = resolve));
        held = { promise, release };
      };
      listeners.push(hold);
    },
    /** Nothing runs in the prefix any more: a pause stopped the Agent. */
    agentQuiet: async () => {
      // Its mailbox goes last: a second engine's helper started before that would lose its own.
      while ((await agent.runner.processes(PREFIX)).length > 0 || existsSync(join(PREFIX, "wowdeck-agent"))) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      await installWow.downloadState();
    },
    release: () => {
      const was = held;
      held = null;
      was?.release();
    },
    /** The first event that matches; resolves at once when one already came. */
    until: (match: (event: InstallDownload) => boolean) =>
      new Promise<InstallDownload>((resolve) => {
        const seen = events.find(match);
        if (seen) return resolve(seen);
        listeners.push((event) => match(event) && resolve(event));
      }),
    /** The state that ends the following, a handoff or the engine's own pause, once the Agent stopped for it. */
    over: async () => {
      const last = await e.until(endedOrKept);
      await e.agentQuiet();
      return last;
    },
  };
  return e;
}

const ended = (event: InstallDownload) => event.phase === "finished" || event.phase === "handoff";
/** The engine paused it itself: it can't go on, and keeps what it downloaded. */
const kept = (event: InstallDownload) => event.phase === "paused" && event.pausedBy === "agent";
const endedOrKept = (event: InstallDownload) => ended(event) || kept(event);

/**
 * The engine finished stopping the Agent. An empty prefix comes earlier: the
 * engine then still deletes the helper's mailbox, and a second engine that
 * starts its own helper meanwhile would lose its new one.
 */
async function agentStopped(): Promise<void> {
  while (!logged.some((line) => line.includes('"agent":"stopped"'))) await new Promise((resolve) => setImmediate(resolve));
}

/** The download calls the fake Agent saw, past the helper's GET /agent and the form. */
function downloadCalls(agent: FakeAgent) {
  return agent.requests.filter((request) => request.path.startsWith("/install/"));
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(BATTLE_NET, { recursive: true });
  writeFileSync(join(BATTLE_NET, "Battle.net Launcher.exe"), "MZ");
  // The player's WoW folder is there, as the Agent leaves it after the finalize (spike #366): a missing one means an SD card out.
  mkdirSync(FOLDER, { recursive: true });
  logged = [];
  console.error = (line: string) => logged.push(String(line));
});

afterEach(() => {
  console.error = consoleError;
  rmSync(ROOT, { recursive: true, force: true });
});

describe("a client download an install run starts", () => {
  test("finalizes Classic Era's form into the WoW folder itself, with no account, and answers once the Agent took it", async () => {
    const e = engine();

    const answer = await e.install("wow_classic_era");

    expect(answer.error).toBeNull();
    expect(answer.result!.download).toMatchObject({
      appId: APPID,
      versionUid: "wow_classic_era",
      folder: FOLDER,
      phase: "preparing",
      percent: 0,
      bytes: null,
      error: null,
    });
    const finalize = downloadCalls(e.agent)[0]!;
    expect(finalize).toMatchObject({ method: "POST", path: "/install/wow_classic_era", authorization: TOKEN });
    // As the spike's finalize on kaptan, with the folder as Wine sees it.
    expect(JSON.parse(finalize.body)).toEqual({
      account_country: "USA",
      finalized: true,
      game_dir: `Z:${FOLDER}`,
      geo_ip_country: "US",
      language: ["enus"],
      selected_asset_locale: "enus",
      selected_locale: "enus",
      shortcut: "none",
      tome_torrent: "",
    });
    await e.until(ended);
  });

  test.each([
    ["eu", "FRA", "FR"],
    ["kr", "KOR", "KR"],
    ["tw", "TWN", "TW"],
    ["us", "USA", "US"],
  ])("a form read for region %s finalizes with that region's countries, %s and %s", async (region, account, geoIp) => {
    const e = engine();

    await e.install("wow_classic_era", FOLDER, "deDE", region);

    expect(JSON.parse(downloadCalls(e.agent)[0]!.body)).toMatchObject({
      account_country: account,
      geo_ip_country: geoIp,
      language: ["dede"],
      selected_locale: "dede",
    });
    await e.until(ended);
  });

  test("follows Classic Era's recorded download to the end: preparing, downloading, finished at 4.4 GB", async () => {
    const e = engine();

    await e.install("wow_classic_era");
    const last = await e.until(ended);

    expect(last).toEqual({
      appId: APPID,
      versionUid: "wow_classic_era",
      folder: FOLDER,
      phase: "finished",
      percent: 100,
      bytes: { done: 4_401_709_011, total: 4_401_709_011 },
      bytesPerSecond: 0,
      secondsLeft: null,
      playable: true,
      error: null,
      installationId: "ea10c2ff0f95",
      pausedBy: null,
      running: false,
      actions: {
        pause: { accepted: false, reason: { code: "no_download", message: "No WoW client download is running" } },
        resume: { accepted: false, reason: { code: "no_download", message: "No WoW client download is running" } },
        cancel: { accepted: false, reason: { code: "no_download", message: "No WoW client download is running" } },
      },
    });
    const phases = e.events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);
    expect(phases).toEqual(["starting", "preparing", "downloading", "checking", "registering", "finished"]);
    // Registered once, from the WoW folder, for the shortcut the download ran in.
    expect(e.registered).toEqual([{ appId: APPID, folder: FOLDER, clientFolder: "_classic_era_" }]);
    // One poll per recorded answer up to the first "done": 43 working, then 1004.
    expect(downloadCalls(e.agent).filter((call) => call.method === "GET")).toHaveLength(44);
    expect(await e.state()).toEqual(last);
  });

  test("reports each recorded answer's percentage, size and rate; sizes only once the Agent knows the total", async () => {
    const e = engine();

    await e.install("wow_classic_era");
    await e.until(ended);

    const samples = e.events.filter((event) => event.phase === "preparing" || event.phase === "downloading");
    // 14:19:17, the Agent reads its file lists (189 MB): no size, no estimate (it says 14 449 s).
    expect(samples[1]).toMatchObject({ phase: "preparing", percent: 0, bytes: null, secondsLeft: null });
    // 14:19:47, the first answer with bytes down.
    expect(samples.find((s) => s.percent > 0)).toMatchObject({
      phase: "downloading",
      percent: 4.08,
      bytes: { done: 179_419_307, total: 4_401_709_011 },
      bytesPerSecond: 11_124_572,
      secondsLeft: 375,
      playable: false,
    });
    // 14:26:24, the last answer before done.
    expect(samples.at(-1)).toMatchObject({ percent: 98.36, bytes: { done: 4_329_558_961, total: 4_401_709_011 }, secondsLeft: 8 });
    const percents = samples.map((s) => s.percent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
  });

  test("the readable state turns playable with the Agent, at 12.89 %, before the download ends", async () => {
    const e = engine();
    let read: InstallDownload | null = null;

    await e.install("wow_classic_era");
    await e.until((event) => event.playable);
    read = await e.state();
    await e.until(ended);

    expect(read).toMatchObject({ phase: "downloading", percent: 12.89, playable: true });
  });

  test("Retail's recorded start: a stage of 0 bytes is no size yet, then 126 GB", async () => {
    const e = engine();

    await e.install("wow");
    await e.until((event) => event.bytes !== null);
    // Retail's recording goes on forever once the engine recovers from its 404: end it here.
    await e.cancel();

    const sized = e.events.filter((event) => event.bytes);
    expect(e.events.some((event) => event.phase === "downloading" && event.bytes === null)).toBe(true);
    // 14:31:26, the first answer with a total.
    expect(sized[0]).toMatchObject({ percent: 0.23, bytes: { done: 295_081_071, total: 126_475_650_452 }, secondsLeft: 24_369 });
  });

  test("one WoWDeck download at a time: a second start is refused, and the Agent helper runs on under the first", async () => {
    const e = engine();

    await e.install("wow_classic_era");
    const second = await e.install("wow_anniversary");
    const again = await e.install("wow_classic_era");
    const last = await e.until(ended);

    expect(second.error?.code).toBe("download_running");
    expect(again.error?.code).toBe("download_running");
    expect(last).toMatchObject({ versionUid: "wow_classic_era", phase: "finished" });
    expect(downloadCalls(e.agent).filter((call) => call.method === "POST")).toHaveLength(1);
  });

  test("two starts sent together (the RPC server runs them at once): one downloads, the other is refused as busy, and the Agent gets one install call", async () => {
    const e = engine();

    const answers = await Promise.all([e.install("wow_classic_era"), e.install("wow_anniversary")]);
    const last = await e.until(ended);

    expect(answers.map((answer) => answer.error?.code ?? "ok")).toEqual(["ok", "busy"]);
    expect(last).toMatchObject({ versionUid: "wow_classic_era", phase: "finished" });
    expect(downloadCalls(e.agent).filter((call) => call.method === "POST")).toHaveLength(1);
    expect(e.events.every((event) => event.versionUid === "wow_classic_era")).toBe(true);
  });

  test("a start refused after its checks began frees the slot: the next start goes on", async () => {
    const real = join(ROOT, "home/deck/sd/World of Warcraft");
    mkdirSync(real, { recursive: true });
    mkdirSync(join(FOLDER, ".."), { recursive: true });
    const linked = join(ROOT, "home/deck/Games/Linked");
    symlinkSync(real, linked);
    const e = engine();

    expect((await e.install("wow_anniversary", linked)).error?.code).toBe("not_a_folder");
    expect((await e.install("wow_classic_era")).error).toBeNull();
    expect(await e.until((event) => event.versionUid === "wow_classic_era" && ended(event))).toMatchObject({ phase: "finished" });
  });

  test("after one finishes, the next run starts its own Agent helper, and then downloads", async () => {
    const e = engine();
    await e.install("wow_classic_era");
    await e.until(ended);

    const next = await e.install("wow");

    expect(next.error).toBeNull();
    // The finished download stopped its helper: the next run started another.
    expect(e.agent.runs).toHaveLength(2);
    expect(await e.state()).toMatchObject({ versionUid: "wow" });
    await e.until((event) => event.versionUid === "wow" && event.phase === "downloading");
    await e.cancel();
  });

  test("by the time it is finished, the Agent helper and the Agent are stopped: nothing is left running in Battle.net's prefix", async () => {
    const e = engine();
    let runningAtFinished = null as boolean | null;
    const finished = e.until((event) => {
      if (event.phase !== "finished") return false;
      runningAtFinished = e.agent.agentRunning;
      return true;
    });

    await e.install("wow_classic_era");
    await finished;

    expect(runningAtFinished).toBe(false);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("a registration that throws still finishes the playable client, with no installation, and keeps its files", async () => {
    const e = engine({ registerFails: true, writesClient: true });

    await e.install("wow_classic_era");
    const last = await e.until(ended);

    expect(last).toMatchObject({ phase: "finished", playable: true, error: null, installationId: null });
    expect(e.registered).toHaveLength(1);
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(true);
    expect(logged.map((line) => JSON.parse(line))).toContainEqual({ component: "install", register: "failed", client: "_classic_era_", code: "unknown" });
  });

  describe("the playable check: ready only once the Agent says the downloaded client is playable", () => {
    const classicEra = gameRecording.game.wow_classic_era!;
    const gameCalls = (agent: FakeAgent) => agent.requests.filter((request) => request.path === "/game/wow_classic_era");
    const updateCalls = (agent: FakeAgent) => agent.requests.filter((request) => request.path === "/update");
    const phasesOf = (events: InstallDownload[]) => events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);

    test("after the Agent's done, it reads GET /game once; the recorded playable client is finished without a repair", async () => {
      const e = engine();

      await e.install("wow_classic_era");
      const last = await e.until(ended);

      expect(last).toMatchObject({ phase: "finished", playable: true, percent: 100 });
      const installCalls = downloadCalls(e.agent);
      // Read after the Agent's last progress answer, never before.
      expect(gameCalls(e.agent)).toHaveLength(1);
      expect(gameCalls(e.agent)[0]!.at).toBeGreaterThan(installCalls.at(-1)!.at);
      expect(gameCalls(e.agent)[0]).toMatchObject({ method: "GET", authorization: TOKEN });
      expect(updateCalls(e.agent)).toEqual([]);
    });

    test("Forever: the Agent's answer names wowf; the client is finished and kept", async () => {
      // Only Forever's GET /game was recorded (PR #461); its finalize and progress are Classic Era's with the uid swapped.
      const asForever = (answer: RecordedAnswer): RecordedAnswer => ({ ...answer, body: answer.body.replaceAll("wow_classic_era", "wowf") });
      const e = engine({
        writesClient: true,
        finalize: { wowf: asForever(progressRecording.finalize.wow_classic_era!) },
        progress: { wowf: progressRecording.sequences.wow_classic_era!.map(asForever) },
      });

      await e.install("wowf");
      const last = await e.until(ended);

      expect(JSON.parse(gameRecording.game.wowf.ready.body).product).toBe("wowf");
      expect(last).toMatchObject({ phase: "finished", playable: true, error: null });
      expect(e.agent.requests.filter((request) => request.path === "/game/wowf")).toHaveLength(1);
      expect(existsSync(join(FOLDER, "_forever_"))).toBe(true);
    });

    test("the recorded unplayable client: the engine sends POST /update, reads again until the recorded repair, then it is finished", async () => {
      const e = engine({
        game: {
          wow_classic_era: {
            answers: [classicEra.unplayable],
            // The Agent still reads unplayable twice while it repairs, then playable.
            afterUpdate: [classicEra.unplayable, classicEra.unplayable, classicEra.repaired],
          },
        },
      });

      await e.install("wow_classic_era");
      const repairing = await e.until((event) => event.phase === "repairing");
      const refused = await e.install("wow_classic_era");
      const last = await e.until(ended);

      expect(repairing).toMatchObject({ playable: false, percent: 100, error: null });
      expect(refused.error?.code).toBe("download_running");
      expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "checking", "repairing", "registering", "finished"]);
      expect(last).toMatchObject({ phase: "finished", playable: true, error: null });
      expect(updateCalls(e.agent)).toHaveLength(1);
      expect(updateCalls(e.agent)[0]).toMatchObject({ method: "POST", authorization: TOKEN });
      // As the spike's /update on kaptan.
      expect(JSON.parse(updateCalls(e.agent)[0]!.body)).toEqual({ uid: "wow_classic_era", priority: { insert_at_head: true, value: 900 } });
      // The first read, then three after /update.
      expect(gameCalls(e.agent)).toHaveLength(4);
      expect(await e.state()).toEqual(last);
    });

    test("the Agent's playable at 13 % is not ready: the client is finished only after the download's done and the check", async () => {
      const e = engine();

      await e.install("wow_classic_era");
      await e.until(ended);

      const firstPlayable = e.events.findIndex((event) => event.playable);
      const firstFinished = e.events.findIndex((event) => event.phase === "finished");
      expect(e.events[firstPlayable]!.phase).toBe("downloading");
      expect(e.events.slice(firstPlayable, firstFinished).some((event) => event.phase === "checking")).toBe(true);
    });

    test("a client that stays unplayable after the repair ends in the handoff with not_playable: Agent stopped, its files kept for Battle.net's Scan and Repair", async () => {
      const e = engine({ writesClient: true, game: { wow_classic_era: { answers: [classicEra.unplayable] } } });
      const startedAt = e.agent.now;

      await e.install("wow_classic_era");
      const last = await e.until(ended);

      expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "checking", "repairing", "stopping", "handoff"]);
      expect(last).toMatchObject({ phase: "handoff", appId: APPID, playable: false, error: { code: "not_playable" } });
      expect(AGENT_HANDOFF_CODES).toContain(last.error!.code as (typeof AGENT_HANDOFF_CODES)[number]);
      // /update asked once, never retried; the re-reads are bounded: the first read and 150 after /update, a poll apart.
      expect(updateCalls(e.agent)).toHaveLength(1);
      expect(gameCalls(e.agent)).toHaveLength(151);
      const reads = gameCalls(e.agent);
      expect(reads.at(-1)!.at - reads[1]!.at).toBeGreaterThanOrEqual(149 * 2000);
      expect(e.agent.now - startedAt).toBeLessThan(10 * 60_000);
      expect(e.agent.agentRunning).toBe(false);
      expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
      // Fully downloaded: Battle.net's Scan and Repair reuses the files rather than downloading it all again.
      expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(true);
      expect(last.error!.message).toContain("Battle.net");
      expect(last.error!.message).toContain("Scan and Repair");
      expect(logged.join("\n")).toContain('"cleanup":"kept","reason":"not_playable"');
      expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
    });

    const ready = JSON.parse(classicEra.ready.body) as Record<string, unknown>;
    const gameWith = (change: (body: Record<string, unknown>) => void) => {
      const body = structuredClone(ready);
      change(body);
      return JSON.stringify(body);
    };
    test.each([
      ["a 404 (the Agent doesn't know the client)", 404, "{}"],
      ["a body that isn't JSON", 200, "<html>Service Unavailable</html>"],
      ["another client's answer", 200, gameWith((b) => (b.product = "wow_classic"))],
      ["no playable", 200, gameWith((b) => delete b.playable)],
    ])("an unexpected GET /game answer, %s, pauses the download, never retried", async (_, status, body) => {
      const e = engine({ game: { wow_classic_era: { answers: [{ status, body }] } } });

      await e.install("wow_classic_era");
      const last = await e.over();

      expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" } });
      expect(gameCalls(e.agent)).toHaveLength(1);
      expect(updateCalls(e.agent)).toEqual([]);
    });

    test.each([
      ["refused", { status: 404, body: "{}" }],
      ["for another client", gameRecording.update],
      ["with no operation", { status: 200, body: "{}" }],
    ])("an unexpected answer to POST /update, %s, pauses the download without a re-read", async (_, answer) => {
      const e = engine({
        game: { wow_classic_era: { answers: [classicEra.unplayable] } },
        answer: (request) => (request.method === "POST" && request.path === "/update" ? { status: answer.status, text: answer.body } : undefined),
      });

      await e.install("wow_classic_era");
      const last = await e.over();

      expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" } });
      expect(updateCalls(e.agent)).toHaveLength(1);
      expect(gameCalls(e.agent)).toHaveLength(1);
    });

    test("an Agent helper that ends during the repair pauses the download with the helper's error", async () => {
      const e = engine({ game: { wow_classic_era: { answers: [classicEra.unplayable] } } });

      await e.install("wow_classic_era");
      await e.until((event) => event.phase === "repairing");
      await e.agent.runner.stop("");
      const last = await e.over();

      expect(last.phase).toBe("paused");
      expect(last.error!.code).not.toBe("not_playable");
      expect(AGENT_HANDOFF_CODES).toContain(last.error!.code as (typeof AGENT_HANDOFF_CODES)[number]);
    });
  });

  describe("refused before the Agent is called", () => {
    test("a WoW folder that is a symlink or a file is refused (not_a_folder), since its cleanup couldn't run; nothing reaches the Agent", async () => {
    const real = join(ROOT, "home/deck/sd/World of Warcraft");
    mkdirSync(real, { recursive: true });
    rmSync(FOLDER, { recursive: true });
    symlinkSync(real, FOLDER);
    const e = engine();

    const answer = await e.install("wow_classic_era");

    expect(answer.error?.code).toBe("not_a_folder");
    expect(downloadCalls(e.agent)).toEqual([]);
    expect(lstatSync(FOLDER).isSymbolicLink()).toBe(true);
    expect(existsSync(real)).toBe(true);

    rmSync(FOLDER);
    writeFileSync(FOLDER, "a file");
    expect((await e.install("wow_classic_era")).error?.code).toBe("not_a_folder");
    expect(downloadCalls(e.agent)).toEqual([]);
  });

  test("a client Install WoW can't download, a relative folder, a language that isn't a locale, DroidDeck", async () => {
      const e = engine();

      expect((await e.install("wow_beta")).error?.code).toBe("not_installable");
      expect((await e.install("wow_classic_era", "Games/World of Warcraft")).error?.code).toBe("invalid_request");
      expect((await e.install("wow_classic_era", FOLDER, "english")).error?.code).toBe("invalid_request");
      expect(downloadCalls(e.agent)).toEqual([]);

      const droid = engine({ playOwner: "droiddeck" });
      expect((await droid.install("wow_classic_era")).error?.code).toBe("not_on_droiddeck");
    });
  });

  describe("a WoW folder that doesn't exist yet (Install WoW's offered folders)", () => {
    test("the default folder is created, with its missing parents in the home folder, before the Agent is asked", async () => {
      rmSync(join(HOME, "Games"), { recursive: true });
      const e = engine();

      const answer = await e.install("wow_classic_era");

      expect(answer.error).toBeNull();
      expect(lstatSync(FOLDER).isDirectory()).toBe(true);
      expect(JSON.parse(downloadCalls(e.agent)[0]!.body).game_dir).toBe(`Z:${FOLDER}`);
      await e.until(ended);
    });

    test("a drive's folder is created on the drive; with the drive gone nothing is created and nothing reaches the Agent", async () => {
      const drive = join(ROOT, "run/media/deck/SD");
      const onDrive = join(drive, "World of Warcraft");
      mkdirSync(drive, { recursive: true });
      const e = engine();

      expect((await e.install("wow_classic_era", onDrive)).error).toBeNull();
      expect(lstatSync(onDrive).isDirectory()).toBe(true);
      await e.until(ended);

      rmSync(drive, { recursive: true });
      const calls = downloadCalls(e.agent).length;
      const refused = await e.install("wow_classic_era", onDrive);

      expect(refused.error?.code).toBe("wow_folder_unavailable");
      expect(existsSync(drive)).toBe(false);
      expect(downloadCalls(e.agent)).toHaveLength(calls);
    });
  });

  test("the chosen language goes to the Agent in its lower-case form", async () => {
    const e = engine();

    await e.install("wow_classic_era", FOLDER, "deDE");
    await e.until(ended);

    expect(JSON.parse(downloadCalls(e.agent)[0]!.body)).toMatchObject({
      language: ["dede"],
      selected_asset_locale: "dede",
      selected_locale: "dede",
    });
  });

  test("a folder with non-ASCII letters reaches the Agent escaped, so WinHttp sends plain ASCII", async () => {
    const folder = join(HOME, "Spill/Wörld of Warcraft");
    const e = engine();

    await e.install("wow_classic_era", folder);
    await e.until(ended);

    const body = downloadCalls(e.agent)[0]!.body;
    expect(body).toContain("W\\u00f6rld");
    expect(/^[\x20-\x7e]*$/.test(body)).toBe(true);
    expect(JSON.parse(body).game_dir).toBe(`Z:${folder}`);
  });

  describe("a finalize the Agent hands back unfinalized (201) while it still estimates the folder's space", () => {
    /** The first `times` finalizes answer as recorded on kaptan (3 of 12 starts, 2026-12-03); the rest fall through. */
    const estimating = (times: number) => {
      let left = times;
      return (request: { method: string; path: string }) =>
        request.method === "POST" && request.path === "/install/wow_classic_era" && left-- > 0
          ? { status: progressRecording.finalizeEstimating.status, text: progressRecording.finalizeEstimating.body }
          : undefined;
    };
    const finalizes = (agent: FakeAgent) => agent.requests.filter((r) => r.method === "POST" && r.path === "/install/wow_classic_era");

    test("the engine asks again, the same, 2 s later, and the download starts", async () => {
      const e = engine({ answer: estimating(2) });

      const answer = await e.install("wow_classic_era");

      expect(answer.error).toBeNull();
      expect(answer.result!.download.phase).toBe("preparing");
      const sent = finalizes(e.agent);
      expect(sent).toHaveLength(3);
      expect(new Set(sent.map((r) => r.body)).size).toBe(1);
      expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(2000);
      expect(await e.until(ended)).toMatchObject({ phase: "finished" });
      expect(e.events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]).slice(0, 2)).toEqual(["starting", "preparing"]);
      expect(logged.join("\n")).toContain('"finalize":"estimating"');
    });

    test("an Agent that never takes it: after ten tries the start ends in the handoff (agent_unexpected)", async () => {
      const e = engine({ answer: estimating(Infinity) });

      const answer = await e.install("wow_classic_era");

      expect(answer.error?.code).toBe("agent_unexpected");
      expect(finalizes(e.agent)).toHaveLength(10);
      expect(await e.state()).toMatchObject({ phase: "handoff", error: { code: "agent_unexpected" } });
    });

    test("a 201 that isn't the form handed back (another client's operation) is unexpected at once", async () => {
      const body = JSON.parse(progressRecording.finalizeEstimating.body);
      body.response_uri = "/install/wow";
      const e = engine({
        answer: (r) => (r.method === "POST" && r.path === "/install/wow_classic_era" ? { status: 201, text: JSON.stringify(body) } : undefined),
      });

      expect((await e.install("wow_classic_era")).error?.code).toBe("agent_unexpected");
      expect(finalizes(e.agent)).toHaveLength(1);
    });
  });

  describe("an unexpected answer stops the download, asked once and never retried", () => {
    test("a finalize the Agent refuses: the start answers the error and the state is the handoff", async () => {
      const e = engine({
        answer: (request) => (request.method === "POST" && request.path === "/install/wow_classic_era" ? { status: 405, text: "{}" } : undefined),
      });

      const answer = await e.install("wow_classic_era");

      expect(answer.error?.code).toBe("agent_unexpected");
      expect(await e.state()).toMatchObject({ phase: "handoff", error: { code: "agent_unexpected" } });
      expect(downloadCalls(e.agent)).toHaveLength(1);
    });

    test("a finalize answer that names another client", async () => {
      const e = engine({
        answer: (request) =>
          request.method === "POST" && request.path === "/install/wow_classic_era"
            ? { status: 200, text: progressRecording.finalize.wow!.body }
            : undefined,
      });

      expect((await e.install("wow_classic_era")).error?.code).toBe("agent_unexpected");
    });

    const classicEra = progressRecording.sequences.wow_classic_era!;
    const changed = (change: (body: Record<string, unknown>) => void) => {
      const body = JSON.parse(classicEra[5]!.body);
      change(body);
      return JSON.stringify(body);
    };
    test.each([
      ["a body that isn't JSON", 200, "<html>Service Unavailable</html>"],
      ["a state never seen on kaptan", 200, changed((b) => (b.state = 1007))],
      ["done without download_complete", 200, changed((b) => (b.state = 1004))],
      ["no progress", 200, changed((b) => delete b.progress)],
      ["no stage", 200, changed((b) => delete b.extended_status)],
      ["a 500", 500, "{}"],
    ])("%s", async (_, status, body) => {
      const e = engine({
        progress: { wow_classic_era: [...classicEra.slice(0, 5), { status, body }, ...classicEra.slice(5)] },
      });

      await e.install("wow_classic_era");
      const last = await e.over();

      expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" }, percent: 7.58 });
      expect(downloadCalls(e.agent).filter((call) => call.method === "GET")).toHaveLength(6);
    });
  });

  test("the engine log names the client and the phases, never the token or the folder", async () => {
    const e = engine();

    await e.install("wow_classic_era");
    await e.until(ended);

    const log = logged.join("\n");
    expect(log).toContain('"download":"finished"');
    expect(log).not.toContain(TOKEN);
    expect(log).not.toContain("World of Warcraft");
  });

  describe("the handoff (ADR 0022): the engine stops the Agent, removes the partial client and keeps Battle.net", () => {
    const classicEra = progressRecording.sequences.wow_classic_era!;
    /** Classic Era's recording with a 500 while the Agent still reads the file lists: an unexpected answer with nothing downloaded yet. */
    const unexpected = { wow_classic_era: [...classicEra.slice(0, 2), { status: 500, body: "{}" }] };
    const wowFolder = () => (existsSync(FOLDER) ? readdirSync(FOLDER).sort() : []);
    const battleNetKept = () => existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"));

    test("an unexpected answer before anything is downloaded: stopping, then the handoff naming Battle.net's shortcut; the WoW folder is emptied", async () => {
      const e = engine({ writesClient: true, progress: unexpected });

      await e.install("wow_classic_era");
      const last = await e.until(ended);

      expect(last).toMatchObject({ phase: "handoff", appId: APPID, versionUid: "wow_classic_era", error: { code: "agent_unexpected" } });
      const phases = e.events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);
      expect(phases).toEqual(["starting", "preparing", "stopping", "handoff"]);
      // Alone in its WoW folder: the client folder and Battle.net's shared root files went; the folder stays.
      expect(existsSync(FOLDER)).toBe(true);
      expect(wowFolder()).toEqual([]);
      expect(battleNetKept()).toBe(true);
      expect(e.agent.agentRunning).toBe(false);
      expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
      expect(await e.state()).toEqual(last);
    });

    test("an unexpected answer to the install call, after the Agent already made the client folder: the start answers the error, in the handoff", async () => {
      const e = engine({
        answer: (request) => {
          if (request.method !== "POST" || request.path !== "/install/wow_classic_era") return undefined;
          mkdirSync(join(FOLDER, "_classic_era_"), { recursive: true });
          writeFileSync(join(FOLDER, ".product.db"), "db");
          return { status: 200, text: progressRecording.finalize.wow!.body };
        },
      });

      const answer = await e.install("wow_classic_era");

      expect(answer.error?.code).toBe("agent_unexpected");
      expect(e.events.map((event) => event.phase)).toEqual(["starting", "checkingConnection", "stopping", "handoff"]);
      expect(await e.state()).toMatchObject({ phase: "handoff", appId: APPID, error: { code: "agent_unexpected" } });
      expect(wowFolder()).toEqual([]);
      expect(battleNetKept()).toBe(true);
      expect(e.agent.agentRunning).toBe(false);
    });

    test("the Agent refuses /uninstall mid-job (recorded 2410), so the engine stops the Agent before it removes a file, and never asks /uninstall", async () => {
      const atStop: { agentRunning: boolean; folder: string[] }[] = [];
      const e = engine({
        writesClient: true,
        progress: unexpected,
        onStop: () => atStop.push({ agentRunning: e.agent.agentRunning, folder: wowFolder() }),
      });

      await e.install("wow_classic_era");
      await e.until((event) => event.phase === "preparing");
      const refused = e.agent.ask("POST", "/uninstall", JSON.stringify({ uid: "wow_classic_era", run_compaction: true }));
      await e.until(ended);

      expect(JSON.parse(refused.text)).toMatchObject({ error: 2410, error_details: { conflict_op: "update", requested_op: "uninstall", requested_uid: "wow_classic_era" } });
      // By the runner's stop (the helper's stop ends the Agent first) the Agent was gone and every partial file still there.
      expect(atStop[0]).toEqual({ agentRunning: false, folder: [".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe", "_classic_era_"] });
      expect(wowFolder()).toEqual([]);
      // The only /uninstall the Agent saw was the test's own.
      expect(e.agent.requests.filter((request) => request.path === "/uninstall")).toHaveLength(1);
    });

    test("another client in the same WoW folder stays, with the shared files it needs, and nothing outside the WoW folder is touched", async () => {
      mkdirSync(join(FOLDER, "_retail_"), { recursive: true });
      writeFileSync(join(FOLDER, "_retail_", "Wow.exe"), "MZ");
      const beside = join(ROOT, "home/deck/Games/notes.txt");
      writeFileSync(beside, "the player's");
      const e = engine({ writesClient: true, progress: unexpected });

      await e.install("wow_classic_era");
      await e.until(ended);

      expect(wowFolder()).toEqual([".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe", "_retail_"]);
      expect(readdirSync(join(FOLDER, "_retail_"))).toEqual(["Wow.exe"]);
      expect(existsSync(beside)).toBe(true);
    });

    test("a client folder that was there before the download is the player's: the handoff keeps it", async () => {
      mkdirSync(join(FOLDER, "_classic_era_"), { recursive: true });
      writeFileSync(join(FOLDER, "_classic_era_", "WoWClassic.exe"), "MZ");
      const e = engine({ writesClient: true, progress: unexpected });

      await e.install("wow_classic_era");
      const last = await e.until(ended);

      expect(last.phase).toBe("handoff");
      expect(readdirSync(join(FOLDER, "_classic_era_")).sort()).toEqual([".flavor.info", "WoWClassic.exe"]);
      expect(existsSync(join(FOLDER, "Data"))).toBe(true);
    });

    test("Battle.net's shared root entries that were there before the download are kept, even with no client left; the ones it made go", async () => {
      // The player chose a folder that holds their own `Data` (e.g. ~/Games).
      mkdirSync(join(FOLDER, "Data"), { recursive: true });
      writeFileSync(join(FOLDER, "Data", "save.dat"), "the player's");
      const e = engine({ writesClient: true, progress: unexpected });

      await e.install("wow_classic_era");
      await e.until(ended);

      expect(wowFolder()).toEqual(["Data"]);
      expect(readdirSync(join(FOLDER, "Data")).sort()).toEqual(["data", "save.dat"]);
      expect(e.saved.writes[0]!.sharedExisted).toEqual(["Data"]);
    });

    test("the Agent's .battle.net and launcher in a folder that was empty go; ones a Battle.net install left there before stay", async () => {
      const e = engine({ writesClient: true, progress: unexpected });
      await e.install("wow_classic_era");
      await e.until(ended);
      // E-25 on kaptan: these two were all that was left after a handoff.
      expect(wowFolder()).toEqual([]);

      // A WoW folder whose client the player removed in Battle.net keeps its cache and launcher.
      mkdirSync(join(FOLDER, ".battle.net"), { recursive: true });
      writeFileSync(join(FOLDER, ".battle.net", "old"), "theirs");
      writeFileSync(join(FOLDER, "World of Warcraft Launcher.exe"), "theirs");
      const again = engine({ writesClient: true, progress: unexpected });
      await again.install("wow_classic_era");
      await again.until(ended);

      expect(wowFolder()).toEqual([".battle.net", "World of Warcraft Launcher.exe"]);
      expect(readdirSync(join(FOLDER, ".battle.net")).sort()).toEqual(["config", "old"]);
      expect(again.saved.writes[0]!.sharedExisted).toEqual([".battle.net", "World of Warcraft Launcher.exe"]);
    });

    test("a WoW folder swapped for a symlink during the download: the cleanup refuses it and keeps everything, in the folder it points to too", async () => {
      const real = join(ROOT, "home/deck/sd/World of Warcraft");
      const e = engine({ writesClient: true, progress: unexpected });
      e.holdAt((event) => event.phase === "preparing");

      await e.install("wow_classic_era");
      await e.until((event) => event.phase === "preparing");
      mkdirSync(join(real, ".."), { recursive: true });
      renameSync(FOLDER, real);
      symlinkSync(real, FOLDER);
      e.release();
      const last = await e.until(ended);

      expect(last.phase).toBe("handoff");
      expect(readdirSync(real).sort()).toEqual([".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe", "_classic_era_"]);
      expect(lstatSync(FOLDER).isSymbolicLink()).toBe(true);
      expect(logged.join("\n")).toContain('"cleanup":"kept","reason":"not_a_folder"');
    });

    test("while it stops, a new run is refused; after the handoff no Agent helper is left running", async () => {
      const e = engine({ writesClient: true, progress: unexpected });
      const refused: string[] = [];
      let checked: Promise<void> | null = null;

      await e.install("wow_classic_era");
      await e.until((event) => {
        if (event.phase === "stopping" && !checked) {
          checked = (async () => {
            refused.push((await e.install("wow_classic_era")).error!.code);
          })();
        }
        return event.phase === "stopping";
      });
      await checked;
      await e.until(ended);

      expect(refused).toEqual(["download_running"]);
      expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    });

    test("the engine log says what the cleanup removed, never the folder", async () => {
      const e = engine({ writesClient: true, progress: unexpected });

      await e.install("wow_classic_era");
      await e.until(ended);

      const log = logged.join("\n");
      expect(log).toContain('"download":"handoff"');
      expect(log).toContain('"cleanup":"removed"');
      expect(log).not.toContain(ROOT);
      // The launcher's own name is a removed entry; the folder's name never shows.
      expect(log.replaceAll("World of Warcraft Launcher.exe", "")).not.toContain("World of Warcraft");
    });
  });

  test("the state is null before any download", async () => {
    expect(await engine().state()).toBeNull();
  });
});

describe("pause and resume (install.pause, install.resume)", () => {
  const classicEra = progressRecording.sequences.wow_classic_era!;
  /** Retail's first answer to GET /update/wow after the Agent was started again: the old progress, a 0-byte stage. */
  const unsized = resumeRecording.sequences.wow![0]!;
  const installReads = (agent: FakeAgent, uid: string) => agent.requests.filter((r) => r.method === "GET" && r.path === `/install/${uid}`);
  const updateReads = (agent: FakeAgent, uid: string) => agent.requests.filter((r) => r.method === "GET" && r.path === `/update/${uid}`);
  const phasesOf = (events: InstallDownload[]) => events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);

  test("downloading → paused → resuming → downloading: the Agent stops, nothing is asked while paused, and the download finishes from where it stopped", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);

    const paused = await e.pause();

    expect(paused.error).toBeNull();
    expect(paused.result!.download).toMatchObject({ phase: "paused", bytesPerSecond: 0, secondsLeft: null, error: null });
    const at = paused.result!.download;
    expect(at.percent).toBeGreaterThan(20);
    // The Agent and its helper are stopped; the client's files stay.
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(true);
    const asked = e.agent.requests.length;
    await e.agent.advance(60_000);
    expect(e.agent.requests).toHaveLength(asked);
    expect(await e.state()).toEqual(at);

    // The rest of Classic Era's recording, after two of the resumed Agent's first answers.
    const read = installReads(e.agent, "wow_classic_era").length;
    options.update = { wow_classic_era: [unsized, unsized, ...classicEra.slice(read)] };
    const resumed = await e.resume();
    const last = await e.until(ended);

    expect(resumed.error).toBeNull();
    expect(resumed.result!.download).toMatchObject({ phase: "resuming", percent: at.percent, bytes: at.bytes });
    expect(last).toMatchObject({ phase: "finished", percent: 100, bytes: { done: 4_401_709_011, total: 4_401_709_011 }, installationId: "ea10c2ff0f95" });
    expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "paused", "resuming", "downloading", "checking", "registering", "finished"]);
    // Resuming holds the place the pause left while the Agent repeats its old progress.
    for (const event of e.events.filter((event) => event.phase === "resuming")) {
      expect(event).toMatchObject({ percent: at.percent, bytes: at.bytes });
    }
    // A fresh helper asked Blizzard's update to carry the client on, as the spike did; nothing was finalized again.
    expect(e.agent.started).toHaveLength(2);
    const update = e.agent.requests.filter((r) => r.method === "POST" && r.path === "/update");
    expect(update).toHaveLength(1);
    expect(JSON.parse(update[0]!.body)).toEqual({ uid: "wow_classic_era", priority: { insert_at_head: true, value: 900 } });
    expect(e.agent.requests.filter((r) => r.method === "POST" && r.path.startsWith("/install/"))).toHaveLength(1);
    // Read from the update operation up to its first done answer: 44 reads in all, as without a pause.
    expect(read + updateReads(e.agent, "wow_classic_era").length - 2).toBe(44);
  });

  test("Retail's recorded resume: five answers of the old progress keep the paused place, then 924 MB of 126 GB", async () => {
    const e = engine();
    await e.install("wow");
    await e.until((event) => event.bytes !== null);

    const at = (await e.pause()).result!.download;
    await e.resume();
    const sized = await e.until((event) => event.phase === "downloading" && event.bytes?.done === 924_317_885);
    await e.pause();

    const resuming = e.events.filter((event) => event.phase === "resuming");
    // The resume's own state, then one per answer of the old progress (14:34:12 to 14:34:52).
    expect(resuming).toHaveLength(6);
    for (const event of resuming) expect(event).toMatchObject({ percent: at.percent, bytes: at.bytes, bytesPerSecond: 0 });
    expect(sized).toMatchObject({ percent: 0.73, bytes: { done: 924_317_885, total: 126_475_650_452 } });
    expect(updateReads(e.agent, "wow")).toHaveLength(6);
  });

  test("a resume while the engine still clears a helper that ended by itself waits for it: that clearing can't take the new helper's mailbox", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    // The lost helper's stop looks at the prefix again later than the pause's own does.
    const { runner } = e.agent;
    const stop = runner.stop;
    let clearing = false;
    let cleared = () => {};
    const slow = new Promise<void>((resolve) => (cleared = resolve));
    runner.stop = async (compatData) => {
      await stop(compatData);
      if (clearing) return;
      clearing = true;
      await slow;
    };
    // Everything in the prefix ends, and not by the engine.
    await stop(PREFIX);
    while (!clearing) await new Promise((resolve) => setImmediate(resolve));

    expect((await e.pause()).error).toBeNull();
    const resumed = e.resume();
    // Time enough for the resume to start its helper, in file operations, which is what a start does.
    for (let turn = 0; turn < 300 && e.agent.runs.length < 2; turn++) await readdir(PREFIX);
    const startedMeanwhile = e.agent.runs.length > 1;
    cleared();

    expect((await resumed).error).toBeNull();
    expect(startedMeanwhile).toBe(false);
    expect(await e.until(endedOrKept)).toMatchObject({ phase: "finished" });
  });

  test("a helper's clearing that hangs, as on a card that stopped answering, holds up no install in another prefix", async () => {
    mkdirSync(join(OTHER_PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net"), { recursive: true });
    writeFileSync(join(OTHER_PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe"), "MZ");
    const other = new FakeAgent(OTHER_PREFIX, { writesClient: true });
    const e = engine({ writesClient: true, other });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    const { runner } = e.agent;
    const stop = runner.stop;
    let clearing = false;
    let answers = () => {};
    const hung = new Promise<void>((resolve) => (answers = resolve));
    runner.stop = async (compatData) => {
      await stop(compatData);
      if (clearing) return;
      clearing = true;
      await hung;
    };
    await stop(PREFIX);
    while (!clearing) await new Promise((resolve) => setImmediate(resolve));
    expect((await e.cancel()).error).toBeNull();

    const installed = e.install("wow_classic_era", join(HOME, "Games/Other WoW"), "enUS", "us", OTHER_APPID);
    for (let turn = 0; turn < 300 && other.runs.length < 1; turn++) await readdir(OTHER_PREFIX);
    const startedMeanwhile = other.runs.length > 0;
    answers();

    expect((await installed).error).toBeNull();
    expect(startedMeanwhile).toBe(true);
    await e.until((event) => event.appId === OTHER_APPID && endedOrKept(event));
  });

  test("with no download, or once it finished, pause and resume are refused", async () => {
    const e = engine();

    const before = [await e.pause(), await e.resume()];
    await e.install("wow_classic_era");
    await e.until(ended);
    const after = [await e.pause(), await e.resume()];

    expect([...before, ...after].map((answer) => answer.error?.code)).toEqual(["no_download", "no_download", "no_download", "no_download"]);
    expect(await e.state()).toMatchObject({ phase: "finished" });
  });

  test("while paused: a second pause and another download are refused; resume while downloading is refused", async () => {
    const e = engine();
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    const notPaused = await e.resume();
    await e.pause();
    const again = await e.pause();
    const other = await e.install("wow_anniversary");

    expect(notPaused.error?.code).toBe("not_paused");
    expect(again.error).toMatchObject({ code: "not_pausable" });
    expect(again.error!.message).toContain("paused");
    expect(other.error?.code).toBe("download_running");
    // No helper runs while paused.
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  describe("refused in the phases where the Agent isn't downloading", () => {
    const unplayable = gameRecording.game.wow_classic_era!;
    test.each([
      ["starting", {}],
      ["checking", {}],
      ["repairing", { game: { wow_classic_era: { answers: [unplayable.unplayable], afterUpdate: [unplayable.repaired] } } }],
      ["registering", {}],
      ["stopping", { progress: { wow_classic_era: [...classicEra.slice(0, 2), { status: 500, body: "{}" }] } }],
    ] as const)("%s", async (phase, options) => {
      const e = engine(options as FakeAgentOptions);
      e.holdAt((event) => event.phase === phase);

      const started = e.install("wow_classic_era");
      const held = await e.until((event) => event.phase === phase);
      const pause = await e.pause();
      const resume = await e.resume();
      e.release();
      await started;
      const last = await e.until(ended);

      expect(pause.error).toMatchObject({ code: "not_pausable" });
      // Each call answers the refusal the download published while it was held there.
      expect(pause.error).toEqual(held.actions.pause.reason);
      expect(resume.error?.code).toBe("not_paused");
      expect(resume.error).toEqual(held.actions.resume.reason);
      expect(last.phase).toBe(phase === "stopping" ? "handoff" : "finished");
      expect(e.events.some((event) => event.phase === "paused")).toBe(false);
    });

    test("resuming", async () => {
      const e = engine();
      await e.install("wow_classic_era");
      await e.until((event) => event.phase === "downloading");
      await e.pause();
      e.holdAt((event) => event.phase === "resuming");

      const resumed = e.resume();
      await e.until((event) => event.phase === "resuming");
      const pause = await e.pause();
      const resume = await e.resume();
      e.release();
      await resumed;
      await e.until(ended);

      expect(pause.error).toMatchObject({ code: "not_pausable" });
      expect(resume.error?.code).toBe("not_paused");
    });
  });

  test("a helper that can't start leaves it paused with its files, and a later resume goes on", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    const at = (await e.pause()).result!.download;
    const agentDat = join(PREFIX, "pfx/drive_c/ProgramData/Battle.net/Agent/Agent.dat");
    renameSync(agentDat, `${agentDat}.away`);

    const failed = await e.resume();

    expect(failed.error?.code).toBe("agent_dat_missing");
    expect(await e.state()).toEqual(at);
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(true);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);

    renameSync(`${agentDat}.away`, agentDat);
    expect((await e.resume()).error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("an Agent that refuses POST /update ends the resume in the handoff: the partial client is removed", async () => {
    const e = engine({
      writesClient: true,
      answer: (request) => (request.method === "POST" && request.path === "/update" ? { status: 404, text: "{}" } : undefined),
    });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.pause();

    const resumed = await e.resume();

    expect(resumed.error?.code).toBe("agent_unexpected");
    expect(await e.state()).toMatchObject({ phase: "handoff", appId: APPID, error: { code: "agent_unexpected" } });
    expect(phasesOf(e.events).slice(-4)).toEqual(["paused", "resuming", "stopping", "handoff"]);
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(false);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });
});

describe("a download that can't go on keeps what it downloaded (area 2, kaptan 2027-01-01)", () => {
  const classicEra = progressRecording.sequences.wow_classic_era!;
  const UNREACHABLE = { code: "patch_unreachable", message: "Blizzard's servers didn't answer. Check your connection and try again." };
  /** The Agent's progress without a connection (kaptan: state 1200), and of an operation that never begins (packets dropped). */
  const failed = { status: 200, text: leftoversRecording.tactInstanceFailed.body.replace("5016", "0") };
  const neverBegins = { status: 200, text: JSON.stringify({ state: 1008 }) };
  const refused = { status: 500, text: "{}" };
  const files = () => readdirSync(FOLDER).sort();

  /** A machine whose connection is `up` or not: without it the Agent answers `answer` to `at`, and the patch service nothing. */
  function network(at: "POST /update" | "GET /update/wow_classic_era" | "GET /install/wow_classic_era" | "GET /game/wow_classic_era", answer: { status: number; text: string }, patch?: () => Promise<PatchStatus>) {
    const line = { up: true, asked: 0 };
    const options: EngineOptions = {
      writesClient: true,
      answer: (request) => (!line.up && `${request.method} ${request.path}` === at ? answer : undefined),
      patchStatus: async (product) => {
        line.asked++;
        if (patch) return patch();
        if (!line.up) throw new PatchServiceUnreachable(product, "no connection");
        return "live";
      },
    };
    return { line, options };
  }

  /** A download past its start, and what the Agent left on disk. */
  async function downloading(options: EngineOptions) {
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    return e;
  }

  test.each([
    ["the update answers state 1200", "GET /update/wow_classic_era", failed],
    ["the update never begins", "GET /update/wow_classic_era", neverBegins],
    ["the Agent refuses the update", "POST /update", refused],
    ["the Agent keeps losing the update", "GET /update/wow_classic_era", { status: 404, text: "{}" }],
  ] as const)("Resume without a connection (%s): paused again with its files, naming the connection, and Resume goes on once it is back", async (_, at, answer) => {
    const { line, options } = network(at, answer);
    const e = await downloading(options);
    const stopped = (await e.pause()).result!.download;
    const before = files();
    line.up = false;
    e.events.length = 0;

    await e.resume();
    const last = await e.over();

    expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", percent: stopped.percent, bytes: stopped.bytes, error: UNREACHABLE, running: true });
    expect(last.actions).toMatchObject({ resume: { accepted: true }, cancel: { accepted: true } });
    expect(line.asked).toBe(1);
    expect(files()).toEqual(before);
    expect(files()).toContain("_classic_era_");
    expect(e.saved.record).toMatchObject({ phase: "paused", pausedBy: "agent" });
    expect(logged.join("\n")).toContain('"connection":"unreachable"');
    expect(logged.join("\n")).not.toContain("http");

    line.up = true;
    expect((await e.resume()).error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished", error: null });
  });

  test("an engine restart without a connection during a running download: the same", async () => {
    const { line, options } = network("GET /update/wow_classic_era", failed);
    const before = await downloading(options);
    before.exit();
    line.up = false;
    const e = engine({ ...options, agent: before.agent, saved: before.saved });

    await e.restore();

    expect(await e.over()).toMatchObject({ phase: "paused", error: UNREACHABLE });
    expect(files()).toContain("_classic_era_");
    line.up = true;
    expect((await e.resume()).error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("a download never paused, whose connection goes: the same", async () => {
    const { line, options } = network("GET /install/wow_classic_era", failed);
    const e = await downloading(options);
    line.up = false;

    expect(await e.over()).toMatchObject({ phase: "paused", error: UNREACHABLE });
    expect(files()).toContain("_classic_era_");
  });

  test.each([
    ["GET /install/wow_classic_era", "downloading"],
    ["GET /game/wow_classic_era", "checking"],
  ] as const)("with Blizzard answering by then, an unexpected answer to %s keeps the files too, and Resume goes on", async (at, phase) => {
    const { line, options } = network(at, refused, async () => "live");
    const e = await downloading(options);
    line.up = false;

    const last = await e.over();

    expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" } });
    expect(e.events[e.events.indexOf(last) - 1]!.phase).toBe(phase);
    expect(files()).toContain("_classic_era_");
    line.up = true;
    expect((await e.resume()).error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("Cancel while the connection is checked doesn't wait for the answer, and removes the files", async () => {
    let asked = () => {};
    const checking = new Promise<void>((resolve) => (asked = resolve));
    const { line, options } = network("GET /update/wow_classic_era", failed, () => (asked(), new Promise<never>(() => {})));
    const e = await downloading(options);
    await e.pause();
    line.up = false;
    await e.resume();
    await checking;
    expect(await e.state()).toMatchObject({ phase: "resuming", actions: { cancel: { accepted: true } } });

    expect((await e.cancel()).result!.download).toMatchObject({ phase: "cancelled", error: null });
    expect(files()).toEqual([]);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("so does one while a resume whose call failed checks it", async () => {
    let asked = () => {};
    const checking = new Promise<void>((resolve) => (asked = resolve));
    const { line, options } = network("POST /update", refused, () => (asked(), new Promise<never>(() => {})));
    const e = await downloading(options);
    await e.pause();
    line.up = false;
    const resumed = e.resume();
    await checking;

    expect((await e.cancel()).result!.download).toMatchObject({ phase: "cancelled", error: null });
    expect((await resumed).error?.code).toBe("cancelled");
    expect(files()).toEqual([]);
  });

  test("resumed with nothing downloaded yet: paused without a connection, handed off with one", async () => {
    const { line, options } = network("GET /update/wow_classic_era", failed);
    const e = engine({ ...options, progress: { wow_classic_era: [classicEra[0]!] } });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "preparing");
    await e.pause();
    line.up = false;
    await e.resume();
    expect(await e.over()).toMatchObject({ phase: "paused", bytes: null, error: UNREACHABLE });

    // The connection is back by the time it is asked about.
    options.patchStatus = undefined;
    const r = engine({ ...options, agent: e.agent, saved: e.saved });
    e.exit();
    await r.restore();
    await r.resume();

    expect(await r.until(ended)).toMatchObject({ phase: "handoff", error: { code: "agent_unexpected" } });
    expect(files()).toEqual([]);
  });

  test("once its WoW folder was away, a resume without a connection waits for the connection rather than giving the download up", async () => {
    const { line, options } = network("GET /update/wow_classic_era", failed);
    const before = await downloading(options);
    await before.pause();
    before.exit();
    before.saved.record!.folderLost = true;
    line.up = false;
    const e = engine({ ...options, agent: before.agent, saved: before.saved });
    await e.restore();

    await e.resume();

    expect(await e.over()).toMatchObject({ phase: "paused", error: UNREACHABLE });
  });
});

describe("recovery: an Agent lost while it downloads is started again and asked to carry on", () => {
  const classicEra = progressRecording.sequences.wow_classic_era!;
  const unsized = resumeRecording.sequences.wow![0]!;
  const wowFolder = () => (existsSync(FOLDER) ? readdirSync(FOLDER).sort() : []);
  const phasesOf = (events: InstallDownload[]) => events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);
  const installReads = (agent: FakeAgent, uid: string) => agent.requests.filter((r) => r.method === "GET" && r.path === `/install/${uid}`);
  const finalizes = (agent: FakeAgent) => agent.requests.filter((r) => r.method === "POST" && r.path.startsWith("/install/"));
  const updates = (agent: FakeAgent) => agent.requests.filter((r) => r.method === "POST" && r.path === "/update");

  test("a killed Agent (spike #366's kill -9): a fresh helper, POST /update, and the download finishes from where it got to; the install call is never repeated", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    const at = await e.until((event) => event.phase === "downloading" && event.percent > 20);

    // The rest of Classic Era's recording, after two of the resumed Agent's first answers.
    options.update = { wow_classic_era: [unsized, unsized, ...classicEra.slice(installReads(e.agent, "wow_classic_era").length)] };
    e.agent.killAgent();
    // Held at the playable check, while the resumed Agent still runs (it stops at "finished").
    e.holdAt((event) => event.phase === "checking");
    await e.until((event) => event.phase === "checking");
    const engineFinalizes = finalizes(e.agent).length;
    // What a second install call would have met: the Agent refuses a finalize after the kill (recorded 405).
    const secondFinalize = e.agent.ask("POST", "/install/wow_classic_era", finalizes(e.agent)[0]!.body).status;
    e.release();
    const last = await e.until(ended);

    expect(secondFinalize).toBe(405);
    expect(last).toMatchObject({ phase: "finished", percent: 100, playable: true, error: null, installationId: "ea10c2ff0f95" });
    expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "resuming", "downloading", "checking", "registering", "finished"]);
    // Resuming keeps the place the kill left, with no rate, while the Agent repeats its old progress.
    for (const event of e.events.filter((event) => event.phase === "resuming")) {
      expect(event).toMatchObject({ bytesPerSecond: 0, error: null });
      expect(event.percent).toBeGreaterThanOrEqual(at.percent);
    }
    expect(e.agent.started).toHaveLength(2);
    expect(updates(e.agent)).toHaveLength(1);
    expect(JSON.parse(updates(e.agent)[0]!.body)).toEqual({ uid: "wow_classic_era", priority: { insert_at_head: true, value: 900 } });
    expect(engineFinalizes).toBe(1);
    expect(wowFolder()).toEqual([".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe", "_classic_era_"]);
    expect(logged.join("\n")).toContain('"recover":"resumed"');
  });

  describe("an update still starting (state 1008) or queued (1000) is not yet an answer", () => {
    // E-30 on kaptan (2026-12-03): GET /update 2 s after a recovery's POST /update answered state 1008, and the engine handed off.
    const starting = (() => {
      const body = JSON.parse(unsized.body);
      body.state = 1008;
      return { status: 200, body: JSON.stringify(body) };
    })();
    const bare = { status: 200, body: JSON.stringify({ state: 1008 }) };

    // E-33 on kaptan: on the USB stick, GET /update 2 s after POST /update answered state 1000 ("installed": false, no stage) while the Agent's own update ran first.
    const queued = (() => {
      const body = JSON.parse(unsized.body);
      body.state = 1000;
      body.installed = false;
      body.progress = 0;
      body.extended_status = { current: 0, state: 0, total: 0, unit_type: "bytes" };
      return { status: 200, body: JSON.stringify(body) };
    })();

    test.each([
      ["the recorded answer's shape", starting],
      ["a body with nothing but the state", bare],
      ["state 1000, the update queued behind the Agent's own (E-33)", queued],
    ])("after a kill: it stays resuming through %s and finishes", async (_, answer) => {
      const options: FakeAgentOptions = { writesClient: true };
      const e = engine(options);
      await e.install("wow_classic_era");
      await e.until((event) => event.phase === "downloading" && event.percent > 20);

      options.update = { wow_classic_era: [answer, answer, unsized, ...classicEra.slice(installReads(e.agent, "wow_classic_era").length)] };
      e.agent.killAgent();
      const last = await e.until(ended);

      expect(last).toMatchObject({ phase: "finished", error: null });
      expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "resuming", "downloading", "checking", "registering", "finished"]);
    });

    test("an update that never gets past 1008: after a minute the download is paused (agent_unexpected)", async () => {
      const options: FakeAgentOptions = { writesClient: true };
      const e = engine(options);
      await e.install("wow_classic_era");
      await e.until((event) => event.phase === "downloading" && event.percent > 20);

      options.update = { wow_classic_era: [starting] };
      e.agent.killAgent();
      const last = await e.over();

      expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" } });
      const reads = e.agent.requests.filter((r) => r.method === "GET" && r.path === "/update/wow_classic_era");
      expect(reads).toHaveLength(31);
    });

    // E-49 on kaptan (2026-12-05): a Battle.net just set up on the USB stick answered GET /install with 1008, then 1000 on a second try, before any progress.
    test.each([
      ["1008", starting],
      ["1000", queued],
    ])("a fresh install whose operation answers %s before its first progress waits and finishes", async (_, answer) => {
      const e = engine({
        writesClient: true,
        progress: { wow_classic_era: [answer, answer, ...classicEra] },
      });
      await e.install("wow_classic_era");

      expect(await e.until(ended)).toMatchObject({ phase: "finished", error: null });
    });

    test("an install operation that never begins: after a minute the download hands off (agent_unexpected)", async () => {
      const e = engine({ progress: { wow_classic_era: [starting] } });
      await e.install("wow_classic_era");

      expect(await e.until(ended)).toMatchObject({ phase: "handoff", error: { code: "agent_unexpected" } });
      expect(installReads(e.agent, "wow_classic_era")).toHaveLength(31);
    });

    test("1008 from the install operation after its first progress is still unexpected", async () => {
      const e = engine({
        progress: { wow_classic_era: [...classicEra.slice(0, 3), { status: 200, body: starting.body }, ...classicEra.slice(3)] },
      });
      await e.install("wow_classic_era");

      expect(await e.until(ended)).toMatchObject({ phase: "handoff", error: { code: "agent_unexpected" } });
    });
  });

  test("Retail's recorded 404 after the kill: the engine sends POST /update, never the install call, and follows the recorded resume to 924 MB of 126 GB", async () => {
    const e = engine();
    await e.install("wow");

    const sized = await e.until((event) => event.phase === "downloading" && event.bytes?.done === 924_317_885);
    await e.pause();

    // 12 working answers, then the 404, asked once.
    expect(installReads(e.agent, "wow")).toHaveLength(13);
    expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "resuming", "downloading", "paused"]);
    expect(sized).toMatchObject({ percent: 0.73, bytes: { done: 924_317_885, total: 126_475_650_452 } });
    expect(finalizes(e.agent)).toHaveLength(1);
    expect(updates(e.agent)).toHaveLength(1);
    expect(e.events.some((event) => event.phase === "stopping" || event.phase === "handoff")).toBe(false);
  });

  test("an Agent helper that ends mid-download (Steam ended everything in the prefix): started again, and the download finishes with its files", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.percent > 20);

    await e.agent.runner.stop("");
    const last = await e.until(ended);

    expect(last).toMatchObject({ phase: "finished", playable: true });
    expect(phasesOf(e.events)).toContain("resuming");
    expect(e.agent.started).toHaveLength(2);
    expect(finalizes(e.agent)).toHaveLength(1);
    expect(wowFolder()).toContain("_classic_era_");
    // The fresh helper ran it to the end, then stopped with it.
    expect(e.agent.agentRunning).toBe(false);
  });

  test("bounded: three recoveries in a row that the Agent loses again pause the download (agent_lost), with its files", async () => {
    const e = engine({
      writesClient: true,
      progress: { wow_classic_era: [...classicEra.slice(0, 8), { status: 404, body: "{}" }] },
      update: { wow_classic_era: [{ status: 404, body: "{}" }] },
    });
    await e.install("wow_classic_era");

    const last = await e.over();

    expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", appId: APPID, error: { code: "agent_lost" } });
    expect(AGENT_HANDOFF_CODES).toContain("agent_lost");
    // The first helper, then one per recovery.
    expect(e.agent.started).toHaveLength(4);
    expect(updates(e.agent)).toHaveLength(3);
    expect(finalizes(e.agent)).toHaveLength(1);
    expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "resuming", "paused"]);
    expect(wowFolder()).toContain("_classic_era_");
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("the count is of recoveries in a row: one that reads the Agent's progress again starts it over, so four kills apart still finish", async () => {
    const options: FakeAgentOptions = { writesClient: true, update: { wow_classic_era: classicEra.slice(10) } };
    const e = engine(options);
    let kills = 0;
    let downloads = 0;
    e.events.length = 0;
    const killed = new Promise<void>((resolve) => {
      // Kill on the third downloading answer after each start, four times over.
      void (async () => {
        while (kills < 4) {
          await e.until((event) => event.phase === "downloading" && ++downloads % 3 === 0 && kills < 4);
          kills++;
          e.agent.killAgent();
          await e.until((event) => event.phase === "resuming");
          e.events.length = 0;
        }
        resolve();
      })();
    });
    await e.install("wow_classic_era");

    await killed;
    const last = await e.until(ended);

    expect(kills).toBe(4);
    expect(last).toMatchObject({ phase: "finished", playable: true });
    expect(e.agent.started).toHaveLength(5);
    expect(finalizes(e.agent)).toHaveLength(1);
  });

  test("a helper that can't start again for a reason of WoWDeck's side (Agent.dat gone) leaves it paused with its files; install.resume goes on", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    const agentDat = join(PREFIX, "pfx/drive_c/ProgramData/Battle.net/Agent/Agent.dat");
    renameSync(agentDat, `${agentDat}.away`);

    e.agent.killAgent();
    const paused = await e.until((event) => event.phase === "paused");

    // Paused by the engine itself, with why, so a surface can explain it and offer Resume.
    expect(paused).toMatchObject({ phase: "paused", bytesPerSecond: 0, pausedBy: "agent", error: { code: "agent_dat_missing" } });
    expect(phasesOf(e.events).slice(-3)).toEqual(["downloading", "resuming", "paused"]);
    expect(wowFolder()).toContain("_classic_era_");
    expect(logged.join("\n")).toContain('"recover":"paused"');

    // A gameplay report with no game running doesn't retry it: it isn't a gameplay pause.
    const started = e.agent.started.length;
    await e.gameplay(false, false);
    await e.agent.advance(60_000);
    expect(e.agent.started).toHaveLength(started);
    expect(await e.state()).toMatchObject({ phase: "paused", pausedBy: "agent" });

    renameSync(`${agentDat}.away`, agentDat);
    expect((await e.resume()).result!.download).toMatchObject({ pausedBy: null, error: null });
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("a cancel while it recovers: the recovery stops, what it started is stopped, and it ends cancelled with the files gone", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);

    e.agent.killAgent();
    await e.until((event) => event.phase === "resuming");
    const cancelled = await e.cancel();
    const asked = e.agent.requests.length;
    await e.agent.advance(60_000);

    expect(cancelled.result!.download).toMatchObject({ phase: "cancelled", error: null });
    expect(phasesOf(e.events).slice(-3)).toEqual(["resuming", "stopping", "cancelled"]);
    expect(e.events.some((event) => event.phase === "handoff")).toBe(false);
    expect(e.agent.requests).toHaveLength(asked);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(wowFolder()).toEqual([]);
  });

  test("a paused download is left alone: the Agent the pause stopped is not started again", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    await e.pause();
    await e.agent.advance(60_000);

    expect((await e.state())!.phase).toBe("paused");
    expect(e.agent.started).toHaveLength(1);
    expect(updates(e.agent)).toHaveLength(0);
    await e.cancel();
  });
});

describe("cancel (install.cancel): the partial client goes, Battle.net stays, and a new download can start", () => {
  const wowFolder = () => (existsSync(FOLDER) ? readdirSync(FOLDER).sort() : []);
  const battleNetKept = () => existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"));
  const phasesOf = (events: InstallDownload[]) => events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);

  test("while downloading: the Agent is stopped before a file goes, the WoW folder is emptied, and it ends cancelled with no error", async () => {
    const atStop: { agentRunning: boolean; folder: string[] }[] = [];
    const e = engine({ writesClient: true, onStop: () => atStop.push({ agentRunning: e.agent.agentRunning, folder: wowFolder() }) });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);

    const cancelled = await e.cancel();

    expect(cancelled.error).toBeNull();
    expect(cancelled.result!.download).toMatchObject({ phase: "cancelled", appId: APPID, versionUid: "wow_classic_era", error: null, bytesPerSecond: 0 });
    expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "stopping", "cancelled"]);
    expect(e.events.find((event) => event.phase === "stopping")!.error).toBeNull();
    expect(atStop[0]).toEqual({ agentRunning: false, folder: [".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe", "_classic_era_"] });
    expect(wowFolder()).toEqual([]);
    expect(battleNetKept()).toBe(true);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(e.agent.requests.filter((request) => request.path === "/uninstall")).toHaveLength(0);
    expect(await e.state()).toEqual(cancelled.result!.download);
    // Nothing reads the Agent once it ended, and the state stays cancelled.
    const asked = e.agent.requests.length;
    await e.agent.advance(60_000);
    expect(e.agent.requests).toHaveLength(asked);
    expect((await e.state())!.phase).toBe("cancelled");
  });

  test("while paused: the Agent is already stopped, so nothing is stopped again; the partial client goes", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    const at = (await e.pause()).result!.download;
    const stops = e.agent.stops;
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(true);

    const cancelled = await e.cancel();

    expect(cancelled.error).toBeNull();
    expect(cancelled.result!.download).toMatchObject({ phase: "cancelled", percent: at.percent, error: null });
    expect(phasesOf(e.events).slice(-3)).toEqual(["paused", "stopping", "cancelled"]);
    expect(e.agent.stops).toBe(stops);
    expect(e.agent.started).toHaveLength(1);
    expect(wowFolder()).toEqual([]);
    expect(battleNetKept()).toBe(true);
    expect((await e.resume()).error?.code).toBe("no_download");
  });

  test("while a pause still stops the Agent: the pause answers without an error, the Agent is stopped, and the files go", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    const pausing = e.pause();
    await e.until((event) => event.phase === "paused");
    const cancelled = await e.cancel();

    expect((await pausing).error).toBeNull();
    expect(cancelled).toMatchObject({ result: { download: { phase: "cancelled", error: null } }, error: null });
    expect(phasesOf(e.events).slice(-4)).toEqual(["downloading", "paused", "stopping", "cancelled"]);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(wowFolder()).toEqual([]);
  });

  test("while resuming, before the Agent answered: the resume answers cancelled, what it started is stopped, and the files go", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.pause();

    const resumed = e.resume();
    await e.until((event) => event.phase === "resuming");
    const cancelled = await e.cancel();
    const resume = await resumed;

    expect(cancelled.error).toBeNull();
    expect(cancelled.result!.download).toMatchObject({ phase: "cancelled", error: null });
    expect(resume.error?.code).toBe("cancelled");
    expect(phasesOf(e.events).slice(-4)).toEqual(["paused", "resuming", "stopping", "cancelled"]);
    expect(e.events.some((event) => event.phase === "handoff")).toBe(false);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(wowFolder()).toEqual([]);
    expect(battleNetKept()).toBe(true);
  });

  test("while resuming, once the Agent reads the update: its progress reads stop, and it ends cancelled", async () => {
    const e = engine();
    await e.install("wow");
    await e.until((event) => event.bytes !== null);
    await e.pause();
    await e.resume();
    await e.until((event) => event.phase === "resuming" && e.agent.requests.some((r) => r.path === "/update/wow" && r.method === "GET"));

    const cancelled = await e.cancel();
    const asked = e.agent.requests.length;
    await e.agent.advance(60_000);

    expect(cancelled.result!.download.phase).toBe("cancelled");
    expect(e.agent.requests).toHaveLength(asked);
    expect((await e.state())!.phase).toBe("cancelled");
  });

  test("while preparing: the Agent is stopped and it ends cancelled", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");

    const cancelled = await e.cancel();

    expect(cancelled.result!.download).toMatchObject({ phase: "cancelled", bytes: null, error: null });
    expect(phasesOf(e.events)).toEqual(["starting", "preparing", "stopping", "cancelled"]);
    expect(wowFolder()).toEqual([]);
  });

  test("afterwards a new run downloads, of the same client or another, through an Agent helper started again", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.cancel();

    const again = await e.install("wow_classic_era");
    expect(again.error).toBeNull();
    expect(again.result!.download).toMatchObject({ phase: "preparing", versionUid: "wow_classic_era", percent: 0, error: null });
    expect(await e.until((event) => event.phase === "finished")).toMatchObject({ versionUid: "wow_classic_era", playable: true });

    // And another client after a cancel of this one.
    const other = engine({ writesClient: true });
    await other.install("wow_classic_era");
    await other.cancel();
    const retail = await other.install("wow");
    expect(retail.error).toBeNull();
    expect(retail.result!.download).toMatchObject({ versionUid: "wow", phase: "preparing" });
    // Retail's recording never ends: cancel it, so nothing reads on after the test.
    expect((await other.cancel()).result!.download.phase).toBe("cancelled");
  });

  test("with no download, or once it finished or was cancelled, cancel answers no_download", async () => {
    const e = engine();

    const before = await e.cancel();
    await e.install("wow_classic_era");
    await e.until(ended);
    const finished = await e.cancel();
    await e.install("wow");
    expect((await e.cancel()).error).toBeNull();
    const again = await e.cancel();

    expect([before, finished, again].map((answer) => answer.error?.code)).toEqual(["no_download", "no_download", "no_download"]);
    expect((await e.state())!.phase).toBe("cancelled");
  });

  describe("refused where it isn't safe: the install call in flight, past the download, or already stopping", () => {
    const classicEra = progressRecording.sequences.wow_classic_era!;
    const unplayable = gameRecording.game.wow_classic_era!;
    test.each([
      ["starting", {}],
      ["checking", {}],
      ["repairing", { game: { wow_classic_era: { answers: [unplayable.unplayable], afterUpdate: [unplayable.repaired] } } }],
      ["registering", {}],
      ["stopping", { progress: { wow_classic_era: [...classicEra.slice(0, 2), { status: 500, body: "{}" }] } }],
    ] as const)("%s", async (phase, options) => {
      const e = engine({ writesClient: true, ...(options as FakeAgentOptions) });
      e.holdAt((event) => event.phase === phase);

      const started = e.install("wow_classic_era");
      const held = await e.until((event) => event.phase === phase);
      const cancel = await e.cancel();
      e.release();
      await started;
      const last = await e.until(ended);

      expect(cancel.error).toMatchObject({ code: "not_cancellable" });
      expect(cancel.error).toEqual(held.actions.cancel.reason);
      expect(last.phase).toBe(phase === "stopping" ? "handoff" : "finished");
      expect(e.events.some((event) => event.phase === "cancelled")).toBe(false);
      if (last.phase === "finished") expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(true);
    });
  });

  test("the engine log says the download was cancelled and what the cleanup removed, never the folder", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.cancel();

    const log = logged.join("\n");
    expect(log).toContain('"download":"cancelled"');
    expect(log).toContain('"cancel":"cancelled"');
    expect(log).toContain('"cleanup":"removed"');
    expect(log).not.toContain(ROOT);
    // The launcher's own name is a removed entry; the folder's name never shows.
    expect(log.replaceAll("World of Warcraft Launcher.exe", "")).not.toContain("World of Warcraft");
  });
});

describe("an engine restart or a reboot: the download is saved and carried on (#393)", () => {
  const classicEra = progressRecording.sequences.wow_classic_era!;
  const unsized = resumeRecording.sequences.wow![0]!;
  const wowFolder = () => (existsSync(FOLDER) ? readdirSync(FOLDER).sort() : []);
  const phasesOf = (events: InstallDownload[]) => events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);
  const installReads = (agent: FakeAgent, uid: string) => agent.requests.filter((r) => r.method === "GET" && r.path === `/install/${uid}`);
  const finalizes = (agent: FakeAgent) => agent.requests.filter((r) => r.method === "POST" && r.path.startsWith("/install/"));
  const updates = (agent: FakeAgent) => agent.requests.filter((r) => r.method === "POST" && r.path === "/update");

  /** The engine process ends and a new one starts over the same state file and prefix. */
  async function restarted(before: ReturnType<typeof engine>) {
    before.exit();
    const after = engine({ agent: before.agent, saved: before.saved });
    await after.restore();
    return after;
  }

  test("saved on every phase change and every 5 points of progress, not on every read, and cleared once it ended", async () => {
    const e = engine();

    await e.install("wow_classic_era");
    await e.until(ended);

    const phases = e.saved.writes.map((record) => record?.phase ?? null);
    expect(phases.filter((phase, i) => phase !== phases[i - 1])).toEqual(["starting", "preparing", "downloading", "checking", "registering", null]);
    // Of the recording's 41 downloading reads, the first and one per 5 points since the last save.
    expect(e.saved.writes.filter((record) => record?.phase === "downloading").map((record) => record!.percent)).toEqual([
      0, 7.58, 12.89, 18.27, 25.51, 30.67, 35.88, 40.99, 46.34, 51.56, 59.02, 64.9, 70.78, 76.85, 82.25, 87.33, 93.32, 98.36,
    ]);
    expect(e.saved.writes[2]).toEqual({
      appId: APPID,
      versionUid: "wow_classic_era",
      folder: FOLDER,
      existed: false,
      sharedExisted: [],
      phase: "downloading",
      // The Agent's first answer with the download's size: 0 bytes yet.
      percent: 0,
      bytes: { done: 0, total: 4_401_709_011 },
      playable: false,
      error: null,
      pausedBy: null,
      folderLost: false,
    });
    expect(e.saved.record).toBeNull();
  });

  test("an Agent that sizes the download after its first answer (kaptan): the size is saved, and a restored update that sizes only what is left keeps the place (E-31)", async () => {
    // E-31 on kaptan: the first downloading answer had no size, the record kept none, and after a reboot the update's 3.9 GB of what was left read as the whole, from 0 %.
    const unsizedFirst = JSON.parse(classicEra[2]!.body);
    unsizedFirst.extended_status.total = 0;
    unsizedFirst.extended_status.current = 0;
    const options: FakeAgentOptions = {
      writesClient: true,
      progress: { wow_classic_era: [classicEra[0]!, classicEra[1]!, { status: 200, body: JSON.stringify(unsizedFirst) }, ...classicEra.slice(2)] },
    };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    const saved = e.saved.record!;
    expect(saved.bytes?.total).toBe(4_401_709_011);
    expect(saved.percent).toBeGreaterThanOrEqual(15);

    // What is left, sized by the restored Agent's update: 3,934,516,530 of the 4,401,709,011.
    const left = (current: number, progress: number) => {
      const body = JSON.parse(classicEra[10]!.body);
      body.progress = progress;
      body.extended_status.current = current;
      body.extended_status.total = 3_934_516_530;
      return { status: 200, body: JSON.stringify(body) };
    };
    options.update = { wow_classic_era: [unsized, left(9_108_382, 0.0023), left(1_967_258_265, 0.5), ...classicEra.slice(-3)] };
    const r = await restarted(e);

    expect(await r.state()).toMatchObject({ phase: "resuming", percent: saved.percent, bytes: saved.bytes });
    const again = await r.until((event) => event.phase === "downloading");
    expect(again).toMatchObject({ percent: 10.82, bytes: { done: 476_300_863, total: 4_401_709_011 } });
    expect(await r.until(ended)).toMatchObject({ phase: "finished", percent: 100 });
  });

  test("a resume whose Agent first reports a small complete stage (#432): no 100 % is shown or saved, and a restart restores the live percent", async () => {
    // kaptan, 2026-12-05: the saved download held 100 % while the live one was at 12.7 %. Right after the resume the Agent
    // reported a small update stage that was already complete. No answer was recorded; this replays that sequence.
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 12);
    const at = (await e.pause()).result!.download;
    const total = 4_401_709_011;
    const answer = (progress: number, current: number, stageTotal: number, rate: number) => {
      const body = JSON.parse(classicEra[6]!.body);
      Object.assign(body, { progress, download_rate: rate });
      Object.assign(body.extended_status, { current, total: stageTotal });
      return { status: 200, body: JSON.stringify(body) };
    };
    const small = answer(1, 23_068_672, 23_068_672, 0);
    const left = (current: number) => answer(current / (total - at.bytes!.done), current, total - at.bytes!.done, 11_000_000);
    options.update = { wow_classic_era: [unsized, small, small, left(10_000_000), left(200_000_000), ...classicEra.slice(-3)] };
    const live = at.bytes!.done + 10_000_000;
    e.holdAt((event) => event.bytes?.done === live);

    await e.resume();
    const before = await e.until((event) => event.bytes?.done === live);

    expect(before.phase).toBe("downloading");
    expect(before.percent).toBeLessThan(at.percent + 1);
    expect(e.events.map((event) => event.percent).filter((percent) => percent > at.percent + 1)).toEqual([]);
    expect(e.saved.record).toMatchObject({ phase: "downloading", percent: before.percent, bytes: before.bytes });

    const r = await restarted(e);

    expect(await r.state()).toMatchObject({ phase: "resuming", percent: before.percent, bytes: before.bytes });
    expect(await r.until(ended)).toMatchObject({ phase: "finished", percent: 100 });
  });

  test("a restart early in a fast download (#545): the update's smaller rest is taken once its bytes rise, Pause works again, and it finishes", async () => {
    // kaptan, 2026-12-31: the old Agent downloaded on while WoWDeck reloaded, so the new one sized 4021 of the 4,401,709,011 bytes.
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.bytes !== null);
    const rest = (current: number) => {
      const body = JSON.parse(classicEra[6]!.body);
      Object.assign(body, { progress: current / 4_021_000_000, download_rate: 30_000_000 });
      Object.assign(body.extended_status, { current, total: 4_021_000_000 });
      return { status: 200, body: JSON.stringify(body) };
    };
    options.update = { wow_classic_era: [unsized, rest(5_000_000), rest(65_000_000), rest(125_000_000), ...classicEra.slice(-3)] };

    const r = await restarted(e);
    const again = await r.until((event) => event.phase === "downloading");

    expect(again).toMatchObject({ percent: 10.13, bytes: { done: 445_709_011, total: 4_401_709_011 }, actions: { pause: { accepted: true } } });
    expect(r.saved.record).toMatchObject({ phase: "downloading", percent: 10.13 });
    expect(r.events.some((event) => "smallerRest" in event)).toBe(false);
    expect(await r.until(ended)).toMatchObject({ phase: "finished", percent: 100 });
  });

  test("a percent that drops is saved, as one that rises is: a restart restores the live percent", async () => {
    // The Agent's read goes back 12 points (an older answer again): a save only on a 5-point rise kept the higher one.
    const goneBack = classicEra[8]!;
    const options: FakeAgentOptions = { writesClient: true, progress: { wow_classic_era: [...classicEra.slice(0, 14), goneBack, ...classicEra.slice(14)] } };
    const e = engine(options);
    let peaked = false;
    const dropped = (event: InstallDownload) => {
      if (event.percent >= 30) peaked = true;
      return peaked && event.percent < 30;
    };
    e.holdAt(dropped);

    await e.install("wow_classic_era");
    const live = await e.until(dropped);

    expect(live).toMatchObject({ phase: "downloading", percent: 18.27 });
    expect(e.saved.record).toMatchObject({ phase: "downloading", percent: 18.27, bytes: live.bytes });

    options.update = { wow_classic_era: [unsized, ...classicEra.slice(-3)] };
    const r = await restarted(e);

    expect(await r.state()).toMatchObject({ phase: "resuming", percent: 18.27, bytes: live.bytes });
    expect(await r.until(ended)).toMatchObject({ phase: "finished", percent: 100 });
  });

  test("a running download: the helper left from before is stopped, a fresh one sends POST /update, and it finishes; the install call is never repeated", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    const saved = e.saved.record!;
    options.update = { wow_classic_era: [unsized, unsized, ...classicEra.slice(installReads(e.agent, "wow_classic_era").length)] };

    e.exit();
    // The old engine's helper outlived it: the prefix is busy.
    expect(await e.agent.runner.processes(PREFIX)).not.toEqual([]);
    const r = engine({ agent: e.agent, saved: e.saved });
    await r.restore();

    expect(await r.state()).toMatchObject({ phase: "resuming", percent: saved.percent, bytes: saved.bytes, bytesPerSecond: 0, error: null });
    const last = await r.until(ended);
    expect(last).toMatchObject({ phase: "finished", percent: 100, playable: true, error: null, installationId: "ea10c2ff0f95" });
    expect(phasesOf(r.events)).toEqual(["resuming", "downloading", "checking", "registering", "finished"]);
    expect(e.agent.started).toHaveLength(2);
    expect(e.agent.stops).toBeGreaterThan(0);
    expect(updates(e.agent)).toHaveLength(1);
    expect(finalizes(e.agent)).toHaveLength(1);
    expect(wowFolder()).toContain("_classic_era_");
    expect(r.saved.record).toBeNull();
    expect(logged.join("\n")).toContain('"restore":"resuming"');
  });

  test("keeps the recovery's bound: an Agent lost again three times in a row ends in the handoff (agent_lost)", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    options.update = { wow_classic_era: [{ status: 404, body: "{}" }] };

    const r = await restarted(e);
    const last = await r.until(ended);

    expect(last).toMatchObject({ phase: "handoff", appId: APPID, error: { code: "agent_lost" } });
    expect(e.agent.started).toHaveLength(4);
    expect(finalizes(e.agent)).toHaveLength(1);
    expect(wowFolder()).toEqual([]);
    expect(r.saved.record).toBeNull();
  });

  test("a paused download stays paused: no Agent is started and nothing is asked, and install.resume carries it on", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    const paused = (await e.pause()).result!.download;

    const r = await restarted(e);
    const asked = e.agent.requests.length;
    await e.agent.advance(60_000);

    expect(await r.state()).toEqual(paused);
    expect(e.agent.started).toHaveLength(1);
    expect(e.agent.requests).toHaveLength(asked);
    expect((await r.install("wow_classic_era")).error?.code).toBe("download_running");

    options.update = { wow_classic_era: [unsized, ...classicEra.slice(installReads(e.agent, "wow_classic_era").length)] };
    expect((await r.resume()).error).toBeNull();
    expect(await r.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("paused, with the helper left running (the engine ended while its pause stopped the Agent): the helper is stopped, and it stays paused", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    e.exit();
    e.saved.record = { ...e.saved.record!, phase: "paused" };

    const r = await restarted(e);
    expect(await r.state()).toMatchObject({ phase: "paused" });
    // The stop runs behind the engine's start; its log line says when it is done.
    while (!logged.some((line) => line.includes('"restore":"stopped_left_helper"'))) await new Promise((resolve) => setImmediate(resolve));

    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(await r.state()).toMatchObject({ phase: "paused" });
    expect(e.agent.started).toHaveLength(1);
    await r.cancel();
  });

  test("a WoW folder that is missing (an SD card out) waits paused for it, with no Agent started and nothing removed; it carries on once the folder is back", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    e.exit();
    renameSync(FOLDER, `${FOLDER}.out`);

    const r = await restarted(e);

    expect(await r.state()).toMatchObject({
      phase: "paused",
      pausedBy: "wow_folder",
      error: { code: "wow_folder_unavailable", message: "Waiting for the WoW folder. Is the SD card inserted?" },
    });
    expect(AGENT_HANDOFF_CODES).not.toContain("wow_folder_gone");
    // The helper left from before is stopped, as for any restored pause.
    while (!logged.some((line) => line.includes('"restore":"stopped_left_helper"'))) await new Promise((resolve) => setImmediate(resolve));
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(e.agent.started).toHaveLength(1);
    expect(r.saved.record).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    expect(readdirSync(`${FOLDER}.out`)).toContain("_classic_era_");

    // A drive mounted while the folder is still missing starts nothing.
    r.mounted();
    await e.agent.advance(60_000);
    expect(await r.state()).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    expect(e.agent.started).toHaveLength(1);

    renameSync(`${FOLDER}.out`, FOLDER);
    options.update = { wow_classic_era: [unsized, ...classicEra.slice(installReads(e.agent, "wow_classic_era").length)] };
    r.mounted();
    const last = await r.until(ended);

    expect(last).toMatchObject({ phase: "finished", playable: true, error: null });
    expect(e.agent.started).toHaveLength(2);
    expect(updates(e.agent)).toHaveLength(1);
    expect(finalizes(e.agent)).toHaveLength(1);
  });

  test("a Battle.net that is gone ends in the handoff (battle_net_gone): the partial client goes, another client and what it needs stay", async () => {
    const e = engine({ writesClient: true });
    mkdirSync(join(FOLDER, "_retail_"), { recursive: true });
    writeFileSync(join(FOLDER, "_retail_", "Wow.exe"), "MZ");
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    e.exit();
    rmSync(BATTLE_NET, { recursive: true, force: true });

    const r = await restarted(e);
    const last = await r.until(ended);

    expect(last).toMatchObject({ phase: "handoff", appId: APPID, error: { code: "battle_net_gone" } });
    expect(AGENT_HANDOFF_CODES).toContain("battle_net_gone");
    expect(e.agent.started).toHaveLength(1);
    expect(wowFolder()).toEqual([".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe", "_retail_"]);
    expect(existsSync(join(FOLDER, "_retail_", "Wow.exe"))).toBe(true);
  });

  // E-49 on kaptan (2026-12-05): the Agent made an empty `_classic_era_` while it read the form, and the handoff kept it as the player's.
  test("an empty client folder before the download is not the player's: the download counts it as new", async () => {
    mkdirSync(join(FOLDER, "_classic_era_"), { recursive: true });
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    expect(e.saved.record!.existed).toBe(false);
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("a client folder that was there before the download is kept by that handoff", async () => {
    mkdirSync(join(FOLDER, "_classic_era_"), { recursive: true });
    writeFileSync(join(FOLDER, "_classic_era_", "WowClassic.exe"), "MZ");
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    expect(e.saved.record!.existed).toBe(true);
    e.exit();
    rmSync(BATTLE_NET, { recursive: true, force: true });

    const r = await restarted(e);
    await r.until(ended);

    expect(wowFolder()).toContain("_classic_era_");
  });

  test("a record saved before the engine knew which shared root entries were there keeps them all: only the client folder goes", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    e.exit();
    const { sharedExisted: _, ...older } = e.saved.record!;
    e.saved.record = older as SavedDownload;
    rmSync(BATTLE_NET, { recursive: true, force: true });

    const r = await restarted(e);
    await r.until(ended);

    expect(wowFolder()).toEqual([".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe"]);
  });

  test("registering carries on: the client is registered and finished, with no Agent started", async () => {
    const e = engine({ writesClient: true });
    e.holdAt((event) => event.phase === "registering");
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "registering");
    expect(e.saved.record!.phase).toBe("registering");

    const r = await restarted(e);
    const last = await r.until(ended);

    expect(last).toMatchObject({ phase: "finished", playable: true, installationId: "ea10c2ff0f95" });
    expect(r.registered).toEqual([{ appId: APPID, folder: FOLDER, clientFolder: "_classic_era_" }]);
    expect(e.agent.started).toHaveLength(1);
    expect(r.saved.record).toBeNull();
  });

  test("a not_playable handoff the engine ended in the middle of keeps the client's files: only the Agent is stopped", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    e.exit();
    e.saved.record = { ...e.saved.record!, phase: "stopping", error: { code: "not_playable", message: "unplayable" } };

    const r = await restarted(e);
    const last = await r.until(ended);

    expect(last).toMatchObject({ phase: "handoff", error: { code: "not_playable" } });
    expect(wowFolder()).toContain("_classic_era_");
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("a cancel the engine ended in the middle of finishes: the partial client goes, and it ends cancelled", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    e.exit();
    e.saved.record = { ...e.saved.record!, phase: "stopping", error: null };

    const r = await restarted(e);
    const last = await r.until((event) => event.phase === "cancelled");

    expect(last.error).toBeNull();
    expect(wowFolder()).toEqual([]);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("an ended download saved by an older engine is cleared, and the state is null", async () => {
    const e = engine();
    e.saved.record = { appId: APPID, versionUid: "wow_classic_era", folder: FOLDER, existed: false, sharedExisted: [], phase: "finished", percent: 100, bytes: null, playable: true, error: null, pausedBy: null, folderLost: false };

    await e.restore();

    expect(await e.state()).toBeNull();
    expect(e.saved.record).toBeNull();
    expect(e.events).toEqual([]);
  });

  test("with nothing saved, the start does nothing", async () => {
    const e = engine();
    await e.restore();
    expect(await e.state()).toBeNull();
    expect(e.saved.writes).toEqual([]);
  });
});

describe("Allow downloads during gameplay (install.gameplay, #394)", () => {
  const classicEra = progressRecording.sequences.wow_classic_era!;
  const unsized = resumeRecording.sequences.wow![0]!;
  const phasesOf = (events: InstallDownload[]) => events.map((event) => event.phase).filter((phase, i, all) => phase !== all[i - 1]);
  const installReads = (agent: FakeAgent, uid: string) => agent.requests.filter((r) => r.method === "GET" && r.path === `/install/${uid}`);
  /** Classic Era's recording on from where the first Agent stopped reading, after one answer of the old progress. */
  const carryOn = (options: FakeAgentOptions, agent: FakeAgent) => {
    options.update = { wow_classic_era: [unsized, ...classicEra.slice(installReads(agent, "wow_classic_era").length)] };
  };
  const pausedFor = (by: "player" | "gameplay") => (event: InstallDownload) => event.phase === "paused" && event.pausedBy === by;

  test("setting off: a game that starts pauses the download for gameplay; when it stops, the download resumes and finishes", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);

    const answer = await e.gameplay(true, false);
    const paused = await e.until(pausedFor("gameplay"));

    expect(answer.download).not.toBeNull();
    expect(paused).toMatchObject({ phase: "paused", pausedBy: "gameplay", bytesPerSecond: 0, error: null });
    // The Agent is stopped as for a player's pause; the files stay.
    await agentStopped();
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(true);
    expect(e.saved.record).toMatchObject({ phase: "paused", pausedBy: "gameplay" });
    // Reports that change nothing leave it paused, asking the Agent nothing.
    const asked = e.agent.requests.length;
    await e.gameplay(true, false);
    await e.agent.advance(60_000);
    expect(e.agent.requests).toHaveLength(asked);
    expect(await e.state()).toMatchObject({ phase: "paused", pausedBy: "gameplay" });

    carryOn(options, e.agent);
    await e.gameplay(false, false);
    const last = await e.until(ended);

    expect(last).toMatchObject({ phase: "finished", percent: 100, pausedBy: null, installationId: "ea10c2ff0f95" });
    expect(phasesOf(e.events)).toEqual(["starting", "preparing", "downloading", "paused", "resuming", "downloading", "checking", "registering", "finished"]);
    expect(e.agent.requests.filter((r) => r.method === "POST" && r.path === "/update")).toHaveLength(1);
    expect(logged.join("\n")).toContain('"gameplay":"paused"');
  });

  test("setting on: a running game changes nothing, and the download finishes", async () => {
    const e = engine();
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    await e.gameplay(true, true);
    const last = await e.until(ended);

    expect(last).toMatchObject({ phase: "finished" });
    expect(e.events.some((event) => event.phase === "paused")).toBe(false);
    expect(e.agent.started).toHaveLength(1);
  });

  test("setting unreadable: the download pauses while a game runs, and resumes when it stops", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    await e.gameplay(true, null);
    await e.until(pausedFor("gameplay"));
    carryOn(options, e.agent);
    await e.gameplay(false, null);

    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
    expect(phasesOf(e.events)).toContain("paused");
  });

  test("no game known to run: an unreadable running state pauses nothing, and neither does an engine that heard no report", async () => {
    const e = engine();
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    await e.gameplay(null, false);

    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
    expect(e.events.some((event) => event.phase === "paused")).toBe(false);
  });

  test("a download started while a game runs pauses for gameplay once the Agent took it, and goes on when the game stops", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.gameplay(true, false);

    const started = await e.install("wow_classic_era");
    await e.until(pausedFor("gameplay"));
    carryOn(options, e.agent);
    await e.gameplay(false, false);

    expect(started.error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
    expect(phasesOf(e.events).slice(0, 4)).toEqual(["starting", "preparing", "paused", "resuming"]);
  });

  test("a player's pause outlives a game: it stays paused when the game stops, until the player resumes", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.pause();

    await e.gameplay(true, false);
    await e.gameplay(false, false);
    await e.agent.advance(60_000);

    expect(await e.state()).toMatchObject({ phase: "paused", pausedBy: "player" });
    expect(e.agent.started).toHaveLength(1);

    carryOn(options, e.agent);
    expect((await e.resume()).error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("the player's pause during a gameplay pause turns it into the player's: it doesn't resume when the game stops", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.gameplay(true, false);
    const gameplay = await e.until(pausedFor("gameplay"));

    const paused = await e.pause();
    await e.gameplay(false, false);
    await e.agent.advance(60_000);

    // Paused for the game, the player could pause it, resume it through the game, or cancel it.
    expect(gameplay.actions).toEqual({
      pause: { accepted: true, reason: null },
      resume: { accepted: true, reason: null },
      cancel: { accepted: true, reason: null },
    });
    expect(paused.error).toBeNull();
    expect(paused.result!.download).toEqual({
      ...gameplay,
      pausedBy: "player",
      actions: { ...gameplay.actions, pause: { accepted: false, reason: { code: "not_pausable", message: "It's paused already" } } },
    });
    expect(await e.state()).toMatchObject({ phase: "paused", pausedBy: "player" });
    expect(e.saved.record).toMatchObject({ phase: "paused", pausedBy: "player" });
    expect(e.agent.started).toHaveLength(1);
    // A second pause is still refused.
    expect((await e.pause()).error).toMatchObject({ code: "not_pausable" });
    await e.cancel();
  });

  test("the player resumes during a game: it downloads through that game, and pauses again for the next one", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.gameplay(true, false);
    await e.until(pausedFor("gameplay"));
    carryOn(options, e.agent);

    expect((await e.resume()).error).toBeNull();
    await e.until((event) => event.phase === "downloading" && e.events.indexOf(event) > e.events.findIndex(pausedFor("gameplay")));
    await e.gameplay(true, false);
    await e.agent.advance(10_000);
    expect((await e.state())!.phase).toBe("downloading");

    await e.gameplay(false, false);
    await e.gameplay(true, false);
    expect(await e.until((event) => e.events.filter(pausedFor("gameplay")).length === 2 && event.phase === "paused")).toMatchObject({ pausedBy: "gameplay" });
    await e.cancel();
  });

  test("a gameplay pause saved across an engine restart resumes at the first report with no game running", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");
    await e.gameplay(true, false);
    await e.until(pausedFor("gameplay"));
    await agentStopped();

    e.exit();
    const r = engine({ agent: e.agent, saved: e.saved });
    await r.restore();
    await e.agent.advance(60_000);
    expect(await r.state()).toMatchObject({ phase: "paused", pausedBy: "gameplay" });
    expect(e.agent.started).toHaveLength(1);

    carryOn(options, e.agent);
    await r.gameplay(false, false);
    expect(await r.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("a running download restored at engine start waits for the first report before it starts the Agent: a game running then pauses it for gameplay", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);

    e.exit();
    const r = engine({ agent: e.agent, saved: e.saved });
    // The engine's waits hold from the restored state on: no report's bound runs out meanwhile.
    r.holdAt((event) => event.phase === "resuming");
    await r.restore();
    await r.gameplay(true, false);
    await r.until(pausedFor("gameplay"));
    r.release();
    await e.agent.advance(60_000);

    expect(await r.state()).toMatchObject({ phase: "paused", pausedBy: "gameplay" });
    expect(e.agent.started).toHaveLength(1);
    expect(e.agent.requests.filter((request) => request.method === "POST" && request.path === "/update")).toEqual([]);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);

    carryOn(options, e.agent);
    await r.gameplay(false, false);
    expect(await r.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("a cancel while the restored download waits for the first report ends it cancelled; the report then starts nothing", async () => {
    const e = engine({ writesClient: true });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading");

    e.exit();
    const r = engine({ agent: e.agent, saved: e.saved });
    r.holdAt((event) => event.phase === "resuming");
    await r.restore();
    expect((await r.cancel()).result!.download).toMatchObject({ phase: "cancelled" });
    await r.gameplay(true, false);
    r.release();
    await e.agent.advance(60_000);

    expect(phasesOf(r.events)).toEqual(["resuming", "stopping", "cancelled"]);
    expect(e.agent.started).toHaveLength(1);
  });

  test("restored with no game running in the first report, it carries on at once", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    carryOn(options, e.agent);

    e.exit();
    const r = engine({ agent: e.agent, saved: e.saved });
    r.holdAt((event) => event.phase === "resuming");
    await r.restore();
    await r.gameplay(false, false);
    r.release();

    expect(await r.until(ended)).toMatchObject({ phase: "finished" });
    expect(phasesOf(r.events)).not.toContain("paused");
  });

  test("a report with anything but true, false or null is refused", async () => {
    const e = engine();
    const answer = await e.call<{ download: unknown } | undefined>("install.gameplay", { gameRunning: "yes", downloadsAllowed: false });
    expect(answer).toBeUndefined();
  });
});

describe("waiting for the WoW folder (#393): an SD card out pauses the download rather than handing it off", () => {
  const classicEra = progressRecording.sequences.wow_classic_era!;
  const unsized = resumeRecording.sequences.wow![0]!;
  const AWAY = `${FOLDER}.out`;
  const installReads = (agent: FakeAgent) => agent.requests.filter((r) => r.method === "GET" && r.path === "/install/wow_classic_era");
  const finalizes = (agent: FakeAgent) => agent.requests.filter((r) => r.method === "POST" && r.path.startsWith("/install/"));
  const carryOn = (options: FakeAgentOptions, agent: FakeAgent) => {
    options.update = { wow_classic_era: [unsized, ...classicEra.slice(installReads(agent).length)] };
  };
  const waiting = (event: InstallDownload) => event.phase === "paused" && event.pausedBy === "wow_folder";
  /** The Agent answers its progress reads unexpectedly once the WoW folder is gone, as it would with the card pulled. */
  const failsWithoutFolder = (): FakeAgentOptions => ({
    writesClient: true,
    answer: (request) =>
      request.method === "GET" && request.path === "/install/wow_classic_era" && !existsSync(FOLDER) ? { status: 500, text: "{}" } : undefined,
  });

  /** A download past 20 %, whose WoW folder then goes away, so the Agent's next read fails: it waits paused for the folder. */
  async function cardPulled(options: EngineOptions) {
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    renameSync(FOLDER, AWAY);
    const paused = await e.until(waiting);
    await agentStopped();
    return { e, paused };
  }

  test("the Agent failing with the folder gone: the Agent is stopped, nothing is removed, and it waits paused, saved", async () => {
    const { e, paused } = await cardPulled(failsWithoutFolder());

    expect(paused).toMatchObject({ pausedBy: "wow_folder", bytesPerSecond: 0, error: { code: "wow_folder_unavailable" } });
    expect(e.events.some((event) => event.phase === "stopping" || event.phase === "handoff")).toBe(false);
    expect(e.agent.agentRunning).toBe(false);
    expect(readdirSync(AWAY)).toContain("_classic_era_");
    expect(existsSync(FOLDER)).toBe(false);
    expect(e.saved.record).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    await e.cancel();
  });

  test("an Agent lost with the folder gone waits for the folder too, rather than recovering", async () => {
    const options: FakeAgentOptions = { writesClient: true };
    const e = engine(options);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 20);
    renameSync(FOLDER, AWAY);
    await e.agent.runner.stop("");

    expect(await e.until(waiting)).toMatchObject({ error: { code: "wow_folder_unavailable" } });
    expect(e.agent.started).toHaveLength(1);
    await e.cancel();
  });

  test("a drive mounted once the folder is back resumes it through POST /update, and it finishes; the install call is never repeated", async () => {
    const options = failsWithoutFolder();
    const { e } = await cardPulled(options);

    e.mounted();
    await e.agent.advance(60_000);
    expect(await e.state()).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    expect(e.agent.started).toHaveLength(1);

    renameSync(AWAY, FOLDER);
    carryOn(options, e.agent);
    e.mounted();
    const last = await e.until(ended);

    expect(last).toMatchObject({ phase: "finished", playable: true, error: null });
    expect(e.agent.started).toHaveLength(2);
    expect(finalizes(e.agent)).toHaveLength(1);
  });

  test("the folder back while a game holds downloads: it waits for the game instead, and goes on when the game stops", async () => {
    const options = failsWithoutFolder();
    const { e } = await cardPulled(options);
    await e.gameplay(true, false);
    renameSync(AWAY, FOLDER);

    e.mounted();
    expect(await e.until((event) => event.phase === "paused" && event.pausedBy === "gameplay")).toMatchObject({ error: null });
    expect(e.agent.started).toHaveLength(1);

    carryOn(options, e.agent);
    await e.gameplay(false, false);
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("the player's resume with the folder still missing is refused, and it stays waiting; once the folder is back it resumes", async () => {
    const options = failsWithoutFolder();
    const { e, paused } = await cardPulled(options);

    const refused = await e.resume();

    // The wait published the refusal it answers, and that the player could pause or cancel it.
    const waitForFolder = { code: "wow_folder_unavailable", message: "Waiting for the WoW folder. Is the SD card inserted?" };
    expect(paused.actions).toEqual({
      pause: { accepted: true, reason: null },
      resume: { accepted: false, reason: waitForFolder },
      cancel: { accepted: true, reason: null },
    });
    expect(refused.error).toEqual(waitForFolder);
    expect(await e.state()).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    expect(e.agent.started).toHaveLength(1);

    renameSync(AWAY, FOLDER);
    carryOn(options, e.agent);
    expect((await e.resume()).error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished" });
  });

  test("the player's pause takes a wait for the folder over: the folder coming back doesn't resume it", async () => {
    const { e } = await cardPulled(failsWithoutFolder());

    expect((await e.pause()).result!.download).toMatchObject({ phase: "paused", pausedBy: "player", error: null });
    renameSync(AWAY, FOLDER);
    e.mounted();
    await e.agent.advance(60_000);

    expect(await e.state()).toMatchObject({ phase: "paused", pausedBy: "player" });
    expect(e.agent.started).toHaveLength(1);
    await e.cancel();
  });

  test("a cancel while it waits ends it cancelled, and touches nothing of the missing folder", async () => {
    const { e } = await cardPulled(failsWithoutFolder());

    const answer = await e.cancel();

    expect(answer.error).toBeNull();
    expect(await e.state()).toMatchObject({ phase: "cancelled", error: null });
    expect(readdirSync(AWAY)).toContain("_classic_era_");
    expect(existsSync(FOLDER)).toBe(false);
  });

  describe("the partial client a cancel with the card out couldn't reach goes once the card is back (#450)", () => {
    /** Let what a fact started in the background settle, its file removals too: until `done`, 2 s at most. */
    const settled = async (done: () => boolean) => {
      for (let turn = 0; turn < 2000 && !done(); turn++) await Bun.sleep(1);
    };
    const partial = () => existsSync(join(FOLDER, "_classic_era_"));
    const emptied = () => existsSync(FOLDER) && readdirSync(FOLDER).length === 0;

    test("a drive mounted once the folder is back removes it, with the shared files the download made", async () => {
      const { e } = await cardPulled(failsWithoutFolder());
      await e.cancel();
      e.mounted();

      renameSync(AWAY, FOLDER);
      e.mounted();
      // The removal logs once the files are gone: wait for both.
      await settled(() => emptied() && logged.join("\n").includes('"cleanup":"removed_later"'));

      expect(readdirSync(FOLDER)).toEqual([]);
      expect(logged.join("\n")).toContain('"cleanup":"removed_later"');
    });

    test("an engine restart with the folder back removes it", async () => {
      const store: LeftClient[][] = [[]];
      const leftClients = { load: () => structuredClone(store[0]!), save: (clients: LeftClient[]) => void (store[0] = structuredClone(clients)) };
      const options = { ...failsWithoutFolder(), leftClients };
      const { e } = await cardPulled(options);
      await e.cancel();
      expect(store[0]).toMatchObject([{ versionUid: "wow_classic_era", filesLeft: true }]);
      e.exit();

      renameSync(AWAY, FOLDER);
      const after = engine({ agent: e.agent, saved: e.saved, leftClients });
      await after.restore();
      // The record drops filesLeft only after the files are gone: wait for both.
      await settled(() => emptied() && !store[0]!.some((client) => client.filesLeft));

      expect(readdirSync(FOLDER)).toEqual([]);
      expect(store[0]).toEqual([{ appId: APPID, versionUid: "wow_classic_era", wowFolder: FOLDER, clientFolder: "_classic_era_", sharedExisted: [], agent: "left" }]);
    });

    test("something running in Battle.net's prefix as the folder comes back keeps the files for good, as the cleanup does: the next start reads them as the player's", async () => {
      const store: LeftClient[][] = [[]];
      const leftClients = { load: () => structuredClone(store[0]!), save: (clients: LeftClient[]) => void (store[0] = structuredClone(clients)) };
      const { e } = await cardPulled({ ...failsWithoutFolder(), leftovers: {}, leftClients });
      await e.cancel();
      // The player opened the card's Battle.net, which may carry the client on.
      e.agent.stuck = "C:\\Program Files (x86)\\Battle.net\\Battle.net.exe";
      renameSync(AWAY, FOLDER);

      e.mounted();
      // The record drops filesLeft after the log: until it does, a start would remove the files.
      await settled(() => logged.join("\n").includes('"reason":"agent_running"') && !store[0]!.some((client) => client.filesLeft));
      e.agent.stuck = null;
      const atStart = e.agentStarted(() => ({ kept: e.agent.records.has("wow_classic_era") }));
      await e.install("wow_anniversary");

      expect(await atStart).toEqual({ kept: true });
      expect(partial()).toBe(true);
      expect(logged.join("\n")).toContain('"reason":"client_there"');
    });

    test("the next Agent start with the folder back removes it first, and has the Agent forget the client rather than keep it as the player's", async () => {
      const { e } = await cardPulled({ ...failsWithoutFolder(), leftovers: {} });
      await e.cancel();
      renameSync(AWAY, FOLDER);

      const atStart = e.agentStarted(() => ({ kept: e.agent.records.has("wow_classic_era") }));
      await e.install("wow_anniversary");

      expect(await atStart).toEqual({ kept: false });
      expect(partial()).toBe(false);
      expect(logged.join("\n")).not.toContain('"reason":"client_there"');
    });

    describe("only while that Battle.net's product.db still lists it as unfinished (#531)", () => {
      const DB = join(PREFIX, "pfx", PRODUCT_DB);
      const WTF = join(FOLDER, "_classic_era_/WTF/Config.wtf");
      const ADDON = join(FOLDER, "_classic_era_/Interface/AddOns/Questie/Questie.toc");
      const memory = () => {
        const kept: { clients: LeftClient[] } = { clients: [] };
        const store: LeftClientStore = { load: () => structuredClone(kept.clients), save: (clients) => void (kept.clients = structuredClone(clients)) };
        return { kept, store };
      };
      const cleanup = (outcome: string) => () => logged.some((line) => line.includes(`"cleanup":"${outcome}"`));
      const keptFor = (reason: string) => () => logged.some((line) => line.includes(`"cleanup":"kept","reason":"${reason}"`));

      /** A download cancelled with the card out, and the card back, the client played on it, with what `meanwhile` changed; no drive event told yet. */
      async function cardBack(meanwhile: (agent: FakeAgent) => void = () => {}, options: EngineOptions = {}, played = true) {
        const { kept, store } = memory();
        const own: EngineOptions = { ...failsWithoutFolder(), leftovers: {}, leftClients: store, ...options };
        const { e } = await cardPulled(own);
        await e.cancel();
        expect(kept.clients).toMatchObject([{ versionUid: "wow_classic_era", filesLeft: true }]);
        renameSync(AWAY, FOLDER);
        for (const file of played ? [WTF, ADDON] : []) {
          mkdirSync(join(file, ".."), { recursive: true });
          writeFileSync(file, "the player's");
        }
        meanwhile(e.agent);
        return { e, kept, options: own, before: readdirSync(FOLDER).sort() };
      }
      const allStays = (before: string[]) => {
        expect(readdirSync(FOLDER).sort()).toEqual(before);
        expect(before).toEqual(expect.arrayContaining([".build.info", ".product.db", "Data", "Launcher.db", "_classic_era_"]));
        expect(existsSync(WTF)).toBe(true);
        expect(existsSync(ADDON)).toBe(true);
      };

      test("a client finished on another machine stays whole, and no later pass or Agent start takes it", async () => {
        const { e, kept, before } = await cardBack((agent) => agent.lists("wow_classic_era", true));

        e.mounted();
        await settled(() => kept.clients.length === 0);

        allStays(before);
        expect(keptFor("client_installed")()).toBe(true);
        expect(logged.join("\n")).not.toContain(FOLDER);

        // Whatever product.db reads later, the client is the player's now.
        e.agent.lists("wow_classic_era", false);
        logged = [];
        e.mounted();
        await e.install("wow_anniversary");
        expect(logged.join("\n")).not.toContain('"client":"wow_classic_era"');
        expect(e.agent.requests.some((request) => request.path.startsWith("/uninstall"))).toBe(false);
        expect(existsSync(WTF)).toBe(true);
        expect(existsSync(ADDON)).toBe(true);
      });

      test("a client still listed as not installed goes, with the shared files the download made", async () => {
        const { e, kept } = await cardBack((agent) => agent.lists("wow_classic_era", false), {}, false);

        e.mounted();
        await settled(() => emptied() && !kept.clients.some((client) => client.filesLeft));

        expect(readdirSync(FOLDER)).toEqual([]);
        expect(kept.clients).toMatchObject([{ versionUid: "wow_classic_era", agent: "left" }]);
      });

      const own = { uid: "wow_classic_era", installPath: `Z:${FOLDER}`, subfolder: "_classic_era_", installed: false };
      const unfinished = productDb([own]);
      test.each<[string, string, () => void]>([
        ["is missing", "product_db_unreadable", () => rmSync(DB)],
        ["is damaged", "product_db_unreadable", () => writeFileSync(DB, unfinished.subarray(0, unfinished.length - 3))],
        ["is a folder", "product_db_unreadable", () => (rmSync(DB), mkdirSync(DB))],
        ["has a product.db.new beside it", "product_db_unreadable", () => writeFileSync(`${DB}.new`, productDb([{ ...own, installed: true }]))],
        ["is empty", "client_not_listed", () => writeFileSync(DB, "")],
        ["lists the client in another folder", "client_not_listed", () => writeFileSync(DB, productDb([{ ...own, installPath: `Z:${HOME}` }]))],
        ["lists only another client in the folder", "client_not_listed", () => writeFileSync(DB, productDb([{ ...own, uid: "wow_classic_era_ptr", subfolder: "_classic_era_ptr_" }]))],
      ])("a product.db that %s deletes nothing, for good", async (_, reason, change) => {
        const { e, kept, before } = await cardBack(change);

        e.mounted();
        await settled(() => kept.clients.length === 0);

        allStays(before);
        expect(keptFor(reason)()).toBe(true);
        expect(kept.clients).toEqual([]);
        expect(logged.join("\n")).not.toContain(ROOT);
      });

      test("a client Battle.net finished and closed on just before the look at what runs there stays: product.db is read after that look", async () => {
        const { e, kept, options, before } = await cardBack();
        options.onProcesses = () => e.agent.lists("wow_classic_era", true);

        e.mounted();
        await settled(() => kept.clients.length === 0);

        allStays(before);
        expect(keptFor("client_installed")()).toBe(true);
      });

      test("Battle.net started while product.db was read keeps the files", async () => {
        const { e, kept, options, before } = await cardBack();
        let looks = 0;
        options.onProcesses = () => (looks++ === 0 ? undefined : ["C:\\Program Files (x86)\\Battle.net\\Battle.net.exe"]);

        e.mounted();
        await settled(() => !kept.clients.some((client) => client.filesLeft));

        allStays(before);
        expect(keptFor("agent_running")()).toBe(true);
      });

      test("a client still listed as not installed, with the player's settings and addons in it, stays whole", async () => {
        const { e, kept, before } = await cardBack();

        e.mounted();
        await settled(() => kept.clients.length === 0);

        allStays(before);
        expect(keptFor("player_data")()).toBe(true);
      });

      test("an Agent start that can't settle its files yet doesn't have the Agent uninstall the client, which would remove them", async () => {
        const { e, kept, options } = await cardBack(undefined, {}, false);
        // The look the cancel itself left running ends first.
        options.onProcesses = () => {
          throw new Error("no answer");
        };
        await Bun.sleep(20);
        let looks = 0;
        // What runs in the prefix can't be told at the start's own look, as with a slow card that reads as out.
        options.onProcesses = () => {
          if (looks++ === 0) throw new Error("no answer");
          return undefined;
        };

        await e.install("wow_anniversary");

        expect(e.agent.requests.some((request) => request.path.startsWith("/uninstall"))).toBe(false);
        expect(partial()).toBe(true);
        expect(kept.clients[0]).toMatchObject({ versionUid: "wow_classic_era", agent: "left", filesLeft: true });
      });

      test("the card pulled again before product.db is read decides nothing: the partial client goes once the card is back", async () => {
        const { e, kept, options } = await cardBack(undefined, {}, false);
        const db = `${DB}.away`;
        options.onProcesses = () => {
          if (existsSync(DB)) renameSync(DB, db);
          if (existsSync(FOLDER)) renameSync(FOLDER, AWAY);
        };
        e.mounted();
        await settled(() => existsSync(db));
        await Bun.sleep(20);
        expect(cleanup("kept")()).toBe(false);
        expect(kept.clients).toMatchObject([{ filesLeft: true }]);

        options.onProcesses = undefined;
        renameSync(db, DB);
        renameSync(AWAY, FOLDER);
        e.mounted();
        await settled(() => emptied() && cleanup("removed_later")());

        expect(readdirSync(FOLDER)).toEqual([]);
      });

      test("files kept because Battle.net runs are never uninstalled through an ask an earlier Agent start left open", async () => {
        const { e, kept, options } = await cardBack();
        // The Agent took the uninstall with the card out, and the player carries the client on since.
        kept.clients = kept.clients.map((client) => ({ ...client, agent: "asked" }));
        options.onProcesses = () => ["C:\\Program Files (x86)\\Battle.net\\Battle.net.exe"];
        e.mounted();
        await settled(() => !kept.clients.some((client) => client.filesLeft));
        options.onProcesses = undefined;

        await e.install("wow_anniversary");

        expect(e.agent.requests.some((request) => request.path.startsWith("/uninstall"))).toBe(false);
        expect(existsSync(WTF)).toBe(true);
      });
    });
  });

  test("with the folder there, the same failure is the Agent's: paused with why, and no wait for the folder", async () => {
    const e = engine({
      writesClient: true,
      progress: { wow_classic_era: [...classicEra.slice(0, 8), { status: 500, body: "{}" }] },
    });

    await e.install("wow_classic_era");

    expect(await e.over()).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" } });
  });

  describe("the Agent refusing to carry on once the folder is back (E-33: error 2421 after a forced eject): the handoff keeps the files", () => {
    /** As failsWithoutFolder, and the Agent answers every `POST /update` with E-33's refusal. */
    const refusesAfterEject = (): FakeAgentOptions => {
      const options = failsWithoutFolder();
      const fails = options.answer!;
      options.answer = (request) =>
        request.method === "POST" && request.path === "/update" ? { status: 200, text: '{"error": 2421}' } : fails(request);
      return options;
    };
    const keptFiles = (last: InstallDownload) => {
      expect(last).toMatchObject({ phase: "handoff", appId: APPID, error: { code: "wow_folder_lost" } });
      expect(AGENT_HANDOFF_CODES).toContain("wow_folder_lost");
      expect(last.error!.message).toContain("Battle.net");
      expect(readdirSync(FOLDER)).toContain("_classic_era_");
      expect(existsSync(join(BATTLE_NET, "Battle.net Launcher.exe"))).toBe(true);
      expect(logged.join("\n")).toContain('"cleanup":"kept","reason":"wow_folder_lost"');
      expect(logged.join("\n")).toContain('"lost":"agent_unexpected"');
    };

    test("resumed by the folder coming back: Agent stopped, the partial client stays for Battle.net to carry on", async () => {
      const { e } = await cardPulled(refusesAfterEject());
      renameSync(AWAY, FOLDER);

      e.mounted();
      const last = await e.until(ended);

      keptFiles(last);
      expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
      expect(e.agent.started).toHaveLength(2);
    });

    test("resumed by the player after taking the wait over: kept too", async () => {
      const { e } = await cardPulled(refusesAfterEject());
      await e.pause();
      renameSync(AWAY, FOLDER);

      await e.resume();

      keptFiles(await e.until(ended));
    });

    test("across an engine restart while it waits for the folder: kept too", async () => {
      const options = refusesAfterEject();
      const { e } = await cardPulled(options);
      await e.pause();
      e.exit();
      const r = engine({ agent: e.agent, saved: e.saved });
      await r.restore();
      renameSync(AWAY, FOLDER);

      await r.resume();

      keptFiles(await r.until(ended));
    });

    test("once the Agent carried on after the folder came back, a later unexpected answer pauses the download rather than giving it up", async () => {
      const options = failsWithoutFolder();
      const { e } = await cardPulled(options);
      renameSync(AWAY, FOLDER);
      options.update = { wow_classic_era: [unsized, classicEra.at(-4)!, { status: 500, body: "{}" }] };

      e.mounted();
      const last = await e.over();

      expect(last).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" } });
      expect(readdirSync(FOLDER)).toContain("_classic_era_");
    });

    test("a plain pause and resume the Agent refuses is paused again: only a folder that went away ends it", async () => {
      const e = engine({
        writesClient: true,
        answer: (request) => (request.method === "POST" && request.path === "/update" ? { status: 200, text: '{"error": 2421}' } : undefined),
      });
      await e.install("wow_classic_era");
      await e.until((event) => event.phase === "downloading" && event.percent > 20);
      await e.pause();

      await e.resume();

      expect(await e.over()).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "agent_unexpected" } });
      expect(readdirSync(FOLDER)).toContain("_classic_era_");
    });
  });
});

describe("after a cancel or a handoff, nothing the Agent kept stops the next download through that Battle.net (#436)", () => {
  /** The Agent as #435 found it on kaptan: it keeps a cancelled client, and blocks a new install of it beside another client. */
  const keepsLeftovers: EngineOptions = { writesClient: true, leftovers: {} };
  const wowFolder = () => (existsSync(FOLDER) ? readdirSync(FOLDER).sort() : []);
  const uninstalls = (agent: FakeAgent) => agent.requests.filter((request) => request.method === "POST" && request.path === "/uninstall");
  /** The distinct uninstall requests the Agent saw. */
  const asked = (agent: FakeAgent) => [...new Set(uninstalls(agent).map((request) => request.body))].map((body) => JSON.parse(body));
  /** Retail, which the player installed in the WoW folder before. */
  const anotherClient = () => {
    mkdirSync(join(FOLDER, "_retail_"), { recursive: true });
    writeFileSync(join(FOLDER, "_retail_", "Wow.exe"), "MZ");
  };

  test("a cancel beside another client: the next Agent start has the Agent forget the client, and the new download of it goes on to the end", async () => {
    anotherClient();
    const e = engine(keepsLeftovers);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    // The cancel itself asks the Agent nothing more.
    expect(uninstalls(e.agent)).toHaveLength(0);

    const forgotten = e.agentStarted(() => ({ asked: asked(e.agent), kept: e.agent.records.has("wow_classic_era") }));
    const again = await e.install("wow_classic_era");

    // Asked again while the Agent clears the operation it took up again, until it takes it.
    expect(await forgotten).toEqual({ asked: [{ uid: "wow_classic_era", run_compaction: true }], kept: false });
    expect(again.error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished", versionUid: "wow_classic_era", error: null });
    expect(readdirSync(join(FOLDER, "_retail_"))).toEqual(["Wow.exe"]);
  });

  test("a handoff that removed the partial client beside another client: the same, the new download goes on to the end", async () => {
    anotherClient();
    let handOff = true;
    const e = engine({
      ...keepsLeftovers,
      // An unexpected answer before anything is downloaded, in the first download only.
      answer: (request) => {
        if (!handOff || request.method !== "GET" || request.path !== "/install/wow_classic_era") return undefined;
        return e.agent.requests.filter((r) => r.path === request.path && r.method === "GET").length > 2 ? { status: 500, text: "{}" } : undefined;
      },
    });
    await e.install("wow_classic_era");
    expect(await e.until(ended)).toMatchObject({ phase: "handoff", error: { code: "agent_unexpected" } });
    expect(existsSync(join(FOLDER, "_classic_era_"))).toBe(false);
    handOff = false;
    const handoffs = e.events.length;

    const forgotten = e.agentStarted(() => asked(e.agent));
    expect((await e.install("wow_classic_era")).error).toBeNull();
    expect(await forgotten).toEqual([{ uid: "wow_classic_era", run_compaction: true }]);

    const last = await e.until((event) => e.events.indexOf(event) >= handoffs && ended(event));
    expect(last).toMatchObject({ phase: "finished", versionUid: "wow_classic_era", error: null });
  });

  test.each([
    ["not playable once downloaded (the player repairs it in Battle.net)", "not_playable"],
  ] as const)("a handoff that keeps the files, %s: the Agent keeps the client too, and is never asked to forget it", async (_, code) => {
    anotherClient();
    const unplayable = gameRecording.game.wow_classic_era!.unplayable;
    const e = engine({ ...keepsLeftovers, game: { wow_classic_era: { answers: [unplayable] } } });
    await e.install("wow_classic_era");
    expect(await e.until(ended)).toMatchObject({ phase: "handoff", error: { code } });

    // The next run is for another client: the Agent still holds this one.
    const kept = e.agentStarted(() => ({ uninstalls: uninstalls(e.agent).length, kept: e.agent.records.has("wow_classic_era") }));
    await e.install("wow_anniversary");

    expect(await kept).toEqual({ uninstalls: 0, kept: true });
    expect(readdirSync(join(FOLDER, "_classic_era_"))).toContain(".flavor.info");
  });

  test("no empty client folder is left: the Agent recreates it at its next start, and forgetting the client takes it away with the files the uninstall left", async () => {
    const e = engine(keepsLeftovers);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    expect(wowFolder()).toEqual([]);

    const atStart = e.agentStarted(() => ({ kept: e.agent.records.has("wow_classic_era"), folder: wowFolder() }));
    await e.install("wow_classic_era");

    expect(await atStart).toEqual({ kept: false, folder: [] });
    await e.cancel();
  });

  test("beside another client too: the client folder goes, and the other client and the shared files stay", async () => {
    anotherClient();
    const e = engine(keepsLeftovers);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();

    const atStart = e.agentStarted(() => wowFolder());
    await e.install("wow_classic_era");

    expect(await atStart).toEqual([".battle.net", ".build.info", ".product.db", "Data", "Launcher.db", "World of Warcraft Launcher.exe", "_retail_"]);
    await e.cancel();
  });

  test("an Agent still clearing the operation it took up again (state 1202 in its first seconds): the download waits it out instead of handing off, and goes on", async () => {
    // An engine from before this fix cancelled it, so nothing has the Agent forget the client.
    const before = engine(keepsLeftovers);
    await before.install("wow_classic_era");
    await before.until((event) => event.phase === "downloading" && event.percent > 5);
    await before.cancel();
    const e = engine({ agent: before.agent });

    expect((await e.install("wow_classic_era")).error).toBeNull();

    expect(await e.until(ended)).toMatchObject({ phase: "finished", versionUid: "wow_classic_era", error: null });
    // The progress the 1202 answers carried (the cancelled download's) was never shown.
    expect(e.events.slice(0, 3).map((event) => event.percent)).toEqual([0, 0, 0]);
  });

  test("an Agent that holds the uninstall behind its own update: the run starts it once more, which completes it, and a download of another client goes on (#447)", async () => {
    const store: LeftClient[][] = [[]];
    const leftClients = { load: () => structuredClone(store[0]!), save: (clients: LeftClient[]) => void (store[0] = structuredClone(clients)) };
    const e = engine({ writesClient: true, leftovers: { uninstallDeferred: true }, leftClients });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    const starts = e.agent.started.length;

    // A run of another client: the held uninstall blocks every install in that Battle.net (state 0), so the run starts the Agent again first.
    const forgot = e.agentStarted(() => ({
      starts: e.agent.started.length - starts,
      kept: e.agent.records.has("wow_classic_era"),
      folder: existsSync(join(FOLDER, "_classic_era_")),
      record: store[0]!.map((client) => client.agent),
    }));
    expect((await e.install("wow")).error).toBeNull();

    expect(await forgot).toEqual({ starts: 2, kept: false, folder: false, record: ["forgot"] });
    const log = logged.join("\n");
    expect(log).toContain('"forget":"restart","client":"wow_classic_era"');
    expect(log).toContain('"forget":"forgot","client":"wow_classic_era"');
    // Retail's recording never ends: downloading, not the handoff, is what the state 0 answers stopped.
    await e.until((event) => event.versionUid === "wow" && event.phase === "downloading");
    expect(e.events.filter((event) => event.versionUid === "wow" && event.phase === "handoff")).toEqual([]);
    await e.cancel();
  });

  // DEVICE (#451, kaptan's WoWCard stick, 2026-12-11): the update ran 14–133 s into a start, and the held uninstall completed 17–61 s after it, past the forget step's wait.
  test("an Agent stopped after its own update while it held the uninstall: the next start fails the first finalize with 5016, and the run reads the form and finalizes once more in that start, and the download goes on (#451)", async () => {
    const e = engine({ writesClient: true, leftovers: { behindUpdate: { updateMs: 20_000, completesMs: 61_000 } } });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    const starts = e.agent.started.length;
    const events = e.events.length;

    expect((await e.install("wow_classic_era")).error).toBeNull();

    // until() also answers from events already seen: only this run's count.
    const fresh = (event: InstallDownload) => e.events.indexOf(event) >= events;
    const reached = await e.until((event) => fresh(event) && ((event.phase === "downloading" && event.percent > 5) || ended(event)));
    expect(reached).toMatchObject({ phase: "downloading", error: null });
    // The forget step's restart, and no other: the retry stays in that start.
    expect(e.agent.started.length - starts).toBe(2);
    const log = logged.join("\n");
    expect(log).toContain('"forget":"restart","client":"wow_classic_era"');
    expect(log).toContain('"download":"finalize_again","client":"wow_classic_era"');
    const finalizes = e.agent.requests.filter((request) => request.method === "POST" && request.path === "/install/wow_classic_era");
    expect(finalizes.length).toBe(3);
    await e.cancel();
  });

  // DEVICE (kaptan's WoWCard stick, 2026-12-28 and -29): the 1003 came in the install's first seconds, 3 to 11 s before the 5016.
  test("an Agent that answers 1003 with 0 of 0 before the 5016: the install hasn't begun, so the run still finalizes once more, and the download goes on", async () => {
    const e = engine({ writesClient: true, leftovers: { behindUpdate: { updateMs: 20_000, completesMs: 61_000, worksFirst: true } } });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    const events = e.events.length;

    expect((await e.install("wow_classic_era")).error).toBeNull();

    // until() also answers from events already seen: only this run's count.
    const fresh = (event: InstallDownload) => e.events.indexOf(event) >= events;
    const reached = await e.until((event) => fresh(event) && ((event.phase === "downloading" && event.percent > 5) || ended(event)));
    expect(reached).toMatchObject({ phase: "downloading", error: null });
    expect(logged.join("\n")).toContain('"download":"finalize_again","client":"wow_classic_era"');
    await e.cancel();
  });

  test("an Agent that still holds the uninstall after its second start: the run starts no download and ends unstarted, and the record stays for the next run to ask again (#447)", async () => {
    const store: LeftClient[][] = [[]];
    const leftClients = { load: () => structuredClone(store[0]!), save: (clients: LeftClient[]) => void (store[0] = structuredClone(clients)) };
    const e = engine({ writesClient: true, leftovers: { uninstallDeferred: "every start" }, leftClients });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    const starts = e.agent.started.length;
    const requests = e.agent.requests.length;
    const events = e.events.length;

    const again = await e.install("wow");

    expect(again).toMatchObject({ result: null, error: { code: "forget_held" } });
    expect(e.agent.started.length - starts).toBe(2);
    // No form read, no install call: nothing for the Agent to answer state 0 to.
    expect(e.agent.requests.slice(requests).filter((request) => request.method === "POST" && request.path.startsWith("/install"))).toEqual([]);
    expect(e.events.slice(events)).toEqual([]);
    expect(await e.state()).toMatchObject({ versionUid: "wow_classic_era", phase: "cancelled" });
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(store[0]).toMatchObject([{ versionUid: "wow_classic_era", agent: "asked" }]);
    const log = logged.join("\n");
    expect(log).toContain('"forget":"restart","client":"wow_classic_era"');
    expect(log).toContain('"forget":"held","client":"wow_classic_era"');
    expect(log).toContain('"run":"unstarted"');
  });

  test("an Agent that forgets at its first start: the run starts it once, and nothing is restarted (#447)", async () => {
    const e = engine({ writesClient: true, leftovers: {} });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    const starts = e.agent.started.length;

    expect((await e.install("wow_classic_era")).error).toBeNull();

    expect(e.agent.started.length - starts).toBe(1);
    expect(logged.join("\n")).not.toContain('"forget":"restart"');
    await e.cancel();
  });

  test("an Agent whose answer to the forget is unexpected: nothing says it holds the client, so the run doesn't start it again (#447)", async () => {
    let odd = false;
    const e = engine({
      writesClient: true,
      leftovers: {},
      answer: (request) => (odd && request.method === "POST" && request.path === "/uninstall" ? { status: 500, text: "{}" } : undefined),
    });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    odd = true;
    const starts = e.agent.started.length;

    await e.install("wow");

    expect(e.agent.started.length - starts).toBe(1);
    const log = logged.join("\n");
    expect(log).toContain('"forget":"unexpected","client":"wow_classic_era"');
    expect(log).not.toContain('"forget":"restart"');
    await e.cancel();
  });

  test("what the Agent put back before the next download (its operation taken up again) counts as that download's own: a cancel removes it", async () => {
    const e = engine({ writesClient: true, leftovers: { refills: true } });
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    expect(wowFolder()).toEqual([]);
    const refilled = e.agentStarted(() => wowFolder());
    await e.install("wow_classic_era");
    // The Agent refilled the client folder and three shared files as it started (T4a, q4); forgetting the client took the folder away, not the shared files.
    expect(await refilled).toEqual([".patch.result", "Data", "Launcher.db"]);

    expect((await e.cancel()).error).toBeNull();

    expect(logged.join("\n")).not.toContain('"reason":"client_existed"');
    expect(wowFolder()).toEqual([]);
  });

  test("after a cancel, install.battleNets no longer lists the client the Agent still holds, and a run for it through that Battle.net starts", async () => {
    anotherClient();
    const e = engine(keepsLeftovers);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    const listed = () =>
      e.call<Answer<{ battleNets: { clients: string[] }[] }>>("install.battleNets").then((answer) => answer.result!.battleNets[0]?.clients);
    writeProductDb(join(PREFIX, "pfx"), [{ uid: "wow_classic_era", installPath: `Z:${FOLDER}`, subfolder: "_classic_era_" }]);
    expect(await listed()).toEqual(["wow_classic_era"]);
    await e.cancel();
    // The Agent still lists the client (product.db) until its next start makes it forget.
    expect(await listed()).toEqual([]);

    const forgotten = e.agentStarted(() => asked(e.agent));
    const again = await e.install("wow_classic_era");

    expect(await forgotten).toEqual([{ uid: "wow_classic_era", run_compaction: true }]);
    expect(again.error).toBeNull();
    expect(await e.until(ended)).toMatchObject({ phase: "finished", versionUid: "wow_classic_era", error: null });
  });

  test("an engine restart between the cancel and the next start: the record is kept, and the next start has the Agent forget the client", async () => {
    anotherClient();
    const store: LeftClient[][] = [[]];
    const leftClients = { load: () => structuredClone(store[0]!), save: (clients: LeftClient[]) => void (store[0] = structuredClone(clients)) };
    const before = engine({ ...keepsLeftovers, leftClients });
    await before.install("wow_classic_era");
    await before.until((event) => event.phase === "downloading" && event.percent > 5);
    await before.cancel();
    expect(store[0]).toEqual([
      { appId: APPID, versionUid: "wow_classic_era", wowFolder: FOLDER, clientFolder: "_classic_era_", sharedExisted: [], agent: "left" },
    ]);

    const after = engine({ agent: before.agent, saved: before.saved, leftClients });
    await after.restore();
    const forgot = after.agentStarted(() => ({ kept: after.agent.records.has("wow_classic_era"), store: structuredClone(store[0]) }));
    expect((await after.install("wow_classic_era")).error).toBeNull();

    expect(await forgot).toMatchObject({ kept: false, store: [{ versionUid: "wow_classic_era", agent: "forgot" }] });
    expect(store[0]).toEqual([]);
    expect(await after.until(ended)).toMatchObject({ phase: "finished", error: null });
  });

  test("a client the player installed in Battle.net after the handoff stays: the Agent isn't asked to forget it", async () => {
    anotherClient();
    const e = engine(keepsLeftovers);
    await e.install("wow_classic_era");
    await e.until((event) => event.phase === "downloading" && event.percent > 5);
    await e.cancel();
    mkdirSync(join(FOLDER, "_classic_era_"));
    writeFileSync(join(FOLDER, "_classic_era_", "WowClassic.exe"), "MZ");

    const asks = e.agentStarted(() => uninstalls(e.agent).length);
    await e.install("wow_anniversary");

    expect(await asks).toBe(0);
    expect(readdirSync(join(FOLDER, "_classic_era_"))).toEqual(["WowClassic.exe"]);
    expect(logged.join("\n")).toContain('"reason":"client_there"');
  });
});
