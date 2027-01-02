/**
 * A card at a new mount path takes its client download along (#430), and a
 * card mounted resumes a download waiting for it (#438; GLOSSARY: Card,
 * Client download, Folder wait; ADR 0022, 0025). The real engine over a temporary home
 * and media folder, with the shared card fixture as Install WoW set it up
 * on this machine: its Battle.net in `WoWDeck/prefix`, the marker in its
 * WoW folder and its record in the state file. The fake Agent runs the real helper script in
 * the card's prefix against the Agent's answers recorded on kaptan; the
 * mount watcher and its clock are fakes the test drives (AGENTS.md rule 7).
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InstallDownload, Installation, InstallRunState, RpcEvent } from "../src/api/contracts";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import type { SavedDownload } from "../src/wow/install/ClientDownload";
import { FILESYSTEM } from "../src/wow/install/WowFolders";
import type { WowInstallation } from "../src/wow/models";
import { WowClientType } from "../src/wow/types";
import { card, mediaWatch } from "./helpers/card";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { waitUntil } from "./helpers/wait-until";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const APP_ID = 3434826859;
/** A Battle.net on internal storage, in Steam's own compatdata. */
const INTERNAL_APP_ID = 3434826860;
/** The shortcut Find WoW gives the card in place of the removed one: Steam hands out a new app id. */
const NEW_APP_ID = 3611428857;
/** The fixture's mount isn't in the mount table: the card's name falls back to its device kind. */
const NAME = "USB drive";
/** Another card Install WoW set up, with a card id of its own. */
const OTHER_CARD_ID = "0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b";
const BATTLE_NET_DIR = "pfx/drive_c/Program Files (x86)/Battle.net";

const consoleError = console.error;
const roots: string[] = [];
afterEach(() => {
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Setup {
  /** The fake Agent's options; `wowFolder` is the card's WoW folder at its first mount. */
  agent?: (wowFolder: string) => FakeAgentOptions;
  /** A download an earlier engine saved (installWowDownload); `wowFolder` is where the record says the card's is. */
  saved?: (paths: { home: string; wowFolder: string }) => SavedDownload;
  /** The installation list an earlier engine saved; `cardId` is this card's. */
  installations?: (paths: { wowFolder: string; cardId: string }) => WowInstallation[];
  /** The card's label now; the record names WoWCard. Another label: relabelled while no engine ran. */
  label?: string;
  /** Out while the engine starts (it lies at `<root>/WoWCard.out`), and mounted again before the mount watch begins. */
  mountedAfterStart?: boolean;
  /** WoW clients already in the card's WoW folder. */
  clients?: ("_retail_" | "_classic_era_")[];
  /** Another card is mounted at the card's path, and this one is out, while the engine starts. */
  otherCardIn?: boolean;
  /** How long a card or a folder gets to answer, and its timers; the real ones when absent. */
  availability?: EngineConfig["availability"];
}

/**
 * The engine serving, with a card Install WoW set up here mounted at
 * `<media>/deck/WoWCard`: its record, and its Battle.net's shortcut in Steam.
 */
async function cardFixture(setup: Setup = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-move-download-"));
  roots.push(root);
  // The engine's structured log goes to stderr; these tests read state, not log lines.
  console.error = process.env.SHOW_LOG ? consoleError : () => {};
  const home = join(root, "home/deck");
  const data = join(root, "data");
  const watch = mediaWatch(root);
  const c = card({ root, label: setup.label ?? "WoWCard", watch, ...(setup.clients ? { clients: setup.clients } : {}) });
  const recorded = join(c.userMedia, "WoWCard");
  const wowFolder = c.wowFolder;
  const prefixOf = (mount: string) => join(mount, "WoWDeck/prefix");
  // Steam's own compatdata, with a Battle.net on internal storage.
  const internalPrefix = join(home, ".local/share/Steam/steamapps/compatdata", String(INTERNAL_APP_ID));
  mkdirSync(join(internalPrefix, BATTLE_NET_DIR), { recursive: true });
  // The card Battle.net's shortcut, as Install WoW made it in Steam.
  writeShortcuts(join(home, ".local/share/Steam"), [{ appId: APP_ID, name: NAME, exe: c.launcher, startDir: dirname(c.launcher), launchOptions: c.launchOptions }]);
  mkdirSync(data, { recursive: true });
  const saved = setup.saved?.({ home, wowFolder: join(recorded, "World of Warcraft") });
  writeFileSync(
    join(data, "state.json"),
    JSON.stringify({
      installations: setup.installations?.({ wowFolder: join(recorded, "World of Warcraft"), cardId: c.cardId }) ?? [],
      addons: [],
      settings: {},
      installWowCards: [{ ...c.record(APP_ID, NAME), mount: recorded }],
      installWowPrefixes: [APP_ID, INTERNAL_APP_ID],
      ...(saved ? { installWowDownload: saved } : {}),
    }),
  );
  const agent = new FakeAgent(c.prefix, { writesClient: true, ...setup.agent?.(wowFolder) });
  const events: RpcEvent[] = [];
  const listeners: (() => void)[] = [];
  const config: EngineConfig = {
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 5),
    prefixRunner: agent.runner,
    installWait: (ms) => agent.advance(ms),
    // The card is formatted for Linux, whatever the test's temporary folder is on.
    driveStats: async () => ({ type: FILESYSTEM.ext4, bavail: 1_000_000, bsize: 4096 }),
    out: (line) => {
      const message = JSON.parse(line) as RpcEvent;
      if (!("event" in message)) return;
      events.push(message);
      for (const listener of listeners) listener();
    },
    removableMedia: watch.removableMedia,
    ...(setup.availability ? { availability: setup.availability } : {}),
  };
  // A card with its own Battle.net, marker and Classic Era, which mounts at the same path.
  const other = card({ root: join(root, "other"), label: "WoWCard", cardId: OTHER_CARD_ID, clients: ["_classic_era_"] });
  const otherAway = other.mount;
  const swapIn = () => renameSync(otherAway, c.mount);
  if (setup.otherCardIn) {
    c.unmount({ tell: false });
    swapIn();
  }
  const engine = assembleEngine(config);
  if (setup.mountedAfterStart) c.unmount({ tell: false });
  await engine.start();
  if (setup.mountedAfterStart) c.mountAt(undefined, { tell: false });
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const serving = engine.serve((async function* () { await ended; })());
  await watch.ready(c.userMedia);
  const downloads = () => events.filter((event) => event.event === "install.download").map((event) => event.params as InstallDownload);
  const call = (method: string, params: unknown = {}) =>
    engine.call(method as never, params as never) as unknown as Promise<Record<string, unknown>>;
  /** What the RPC answers, as the frontend reads it: a result, or an error (thrown, or an install.* refusal answered as `error`). */
  const answer = async (method: string, params: unknown = {}) => {
    try {
      const result = await call(method, params);
      const refusal = (result as { error?: { code?: string; message: string } | null } | null)?.error ?? null;
      return refusal ? { result: null, error: refusal } : { result, error: null };
    } catch (err) {
      return { result: null, error: { code: (err as { code?: string }).code, message: (err as Error).message } };
    }
  };
  return {
    agent,
    card: c.mount,
    wowFolder,
    /** Where the card's folder lies while it is out. */
    away: c.away,
    prefixOf,
    events,
    downloads,
    call,
    answer,
    state: () => JSON.parse(readFileSync(join(data, "state.json"), "utf8")),
    downloadState: async () => (await call("install.downloadState")).download as InstallDownload | null,
    /** The first download event that matches; at once when one already came. */
    until: (match: (event: InstallDownload) => boolean) =>
      new Promise<InstallDownload>((resolve) => {
        const check = () => {
          const seen = downloads().find(match);
          if (seen) resolve(seen);
          return seen !== undefined;
        };
        if (!check()) listeners.push(check);
      }),
    /** Install WoW's Start (install.run): `versionUid` into the WoW folder `folder` through the card's own Battle.net, until the run ends. */
    async download(versionUid: string, folder = wowFolder, battleNet = APP_ID) {
      const runs = () => events.filter((event) => event.event === "install.run").map((event) => event.params as InstallRunState);
      const before = runs().length;
      expect((await answer("install.run", { versionUid, folder, lang: "enUS", region: "us", battleNet })).error).toBeNull();
      const end = await new Promise<InstallRunState>((resolve) => {
        const check = () => {
          const ended = runs().slice(before).find((run) => run.ended !== null);
          if (ended) resolve(ended);
          return ended !== undefined;
        };
        if (!check()) listeners.push(check);
      });
      expect(end.ended).toBe("started");
    },
    /** The player removes the card's shortcut in Steam, and Find WoW installations gives the card, which is in, a new one. */
    async replaceShortcut() {
      writeShortcuts(join(home, ".local/share/Steam"), [{ appId: NEW_APP_ID, name: NAME, exe: c.launcher, startDir: dirname(c.launcher), launchOptions: c.launchOptions }]);
      expect((await answer("install.adopt", { appId: NEW_APP_ID, card: c.wowFolder, findWow: true })).error).toBeNull();
    },
    /** Unmount the card and mount it again at `<media>/deck/<label>`, as a relabel does. */
    async relabel(label: string) {
      const to = c.relabel(label);
      await watch.settle();
      return to;
    },
    /** Take the card out, as an unmount does: it lies outside the media folder meanwhile. */
    async pull() {
      c.unmount();
      await watch.settle();
    },
    /** Mount the card again at `<media>/deck/<label>`. */
    async insert(label: string) {
      const to = c.mountAt(label);
      await watch.settle();
      return to;
    },
    watch,
    /** The card's file system lands on its mount point: no folder event, only the kernel's mount table changes. */
    mountLate(label: string) {
      watch.mountTable(c.mountAt(label, { tell: false }));
    },
    /** Mount a drive that isn't the card at `<media>/deck/<label>`. */
    async mountOther(label: string) {
      mkdirSync(join(c.userMedia, label, "Music"), { recursive: true });
      watch.notify(join(c.userMedia, label));
      await watch.settle();
    },
    /** Mount another card at this card's path, which is out: the same mount path, another card id. */
    async insertOther() {
      swapIn();
      watch.notify(c.mount);
      await watch.settle();
    },
    /** Take the other card out again. */
    async pullOther() {
      renameSync(c.mount, otherAway);
      watch.notify(c.mount);
      await watch.settle();
    },
    /** Classic Era on the other card, mounted at this card's path: its own, complete client. */
    otherClient: () => existsSync(join(c.mount, "World of Warcraft/_classic_era_/.flavor.info")),
    async stop() {
      end();
      await serving;
    },
  };
}

const ended = (event: InstallDownload) => event.phase === "finished" || event.phase === "handoff";

describe("a card relabelled under a paused download", () => {
  test("the download names the card's new WoW folder, saved too, and Resume starts the Agent in the card's own Battle.net there", async () => {
    const f = await cardFixture();
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    expect((await f.answer("install.pause")).error).toBeNull();

    const moved = await f.relabel("WoWCardB");

    const newFolder = join(moved, "World of Warcraft");
    expect(await f.downloadState()).toMatchObject({ phase: "paused", pausedBy: "player", folder: newFolder });
    expect(f.state().installWowDownload).toMatchObject({ phase: "paused", folder: newFolder });
    expect(f.downloads().at(-1)).toMatchObject({ folder: newFolder });
    // The card's prefix moved with it: the fake Agent is there now.
    f.agent.compatData = f.prefixOf(moved);
    const runs = f.agent.runs.length;

    const resumed = await f.answer("install.resume");

    expect(resumed.error).toBeNull();
    expect(f.agent.runs.slice(runs).map((run) => run.compatData)).toEqual([f.prefixOf(moved)]);
    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: newFolder });
    expect(existsSync(join(newFolder, "_classic_era_"))).toBe(true);
    await f.stop();
  });
});

describe("a card relabelled while no engine ran, under a saved paused download", () => {
  test("the next engine restores the download at the card's new WoW folder, saved there too", async () => {
    const f = await cardFixture({
      label: "WoWCardB",
      saved: ({ wowFolder }) => ({
        appId: APP_ID,
        versionUid: "wow_classic_era",
        folder: wowFolder,
        existed: false,
        sharedExisted: [],
        phase: "paused",
        percent: 30,
        bytes: { done: 1_320_512_703, total: 4_401_709_011 },
        playable: false,
        error: null,
        pausedBy: "player",
        folderLost: false,
      }),
    });

    expect(await f.downloadState()).toMatchObject({ phase: "paused", pausedBy: "player", folder: f.wowFolder });
    expect(f.state().installWowDownload).toMatchObject({ phase: "paused", folder: f.wowFolder });
    await f.stop();
  });
});

describe("a card relabelled while its download waits for the WoW folder", () => {
  test("the download names the card's new WoW folder, and the mount resumes it there in the card's own Battle.net", async () => {
    // The Agent answers its progress reads unexpectedly once the WoW folder is gone, as it did with the card pulled on kaptan.
    const f = await cardFixture({
      agent: (wowFolder) => ({
        answer: (request) =>
          request.method === "GET" && request.path === "/install/wow_classic_era" && !existsSync(wowFolder) ? { status: 500, text: "{}" } : undefined,
      }),
    });
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    await f.pull();
    await f.until((event) => event.phase === "paused" && event.pausedBy === "wow_folder");
    // The pause stops what ran in the card's prefix, although the helper's mailbox went with the card (#434).
    await waitUntil(async () => (await f.agent.runner.processes(f.agent.compatData)).length === 0);
    expect(await f.agent.runner.processes(f.agent.compatData)).toEqual([]);

    // The card's prefix moves with it: the fake Agent is there once it is in.
    f.agent.compatData = f.prefixOf(join(dirname(f.card), "WoWCardB"));
    const runs = f.agent.runs.length;

    const moved = await f.insert("WoWCardB");

    const newFolder = join(moved, "World of Warcraft");
    expect(f.downloads().find((event) => event.phase === "resuming")).toMatchObject({ folder: newFolder });
    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: newFolder });
    expect(f.state().installWowDownload).toBeUndefined();
    expect(f.agent.runs.slice(runs).map((run) => run.compatData)).toEqual([f.prefixOf(moved)]);
    expect(f.downloads().some((event) => event.phase === "handoff")).toBe(false);
    await f.stop();
  });
});

describe("a card pulled under a player's pause (#437)", () => {
  test("Resume is refused, naming the card to insert, until the card is back; the pause stays the player's", async () => {
    const f = await cardFixture();
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    expect((await f.call("install.pause")).error).toBeNull();

    // The unmount alone tells it: no gameplay report (#438).
    await f.pull();

    const insertCard = { code: "wow_folder_unavailable", message: `Insert ${NAME} to resume` };
    const out = await f.until((event) => event.actions.resume.reason?.code === "wow_folder_unavailable");
    expect(out).toMatchObject({ phase: "paused", pausedBy: "player", running: true });
    expect(out.actions).toEqual({
      pause: { accepted: false, reason: { code: "not_pausable", message: "It's paused already" } },
      resume: { accepted: false, reason: insertCard },
      cancel: { accepted: true, reason: null },
    });
    // The call answers the refusal the state published.
    expect((await f.call("install.resume")).error).toEqual(insertCard);
    const runs = f.agent.runs.length;

    const before = f.downloads().length;
    await f.insert("WoWCard");

    // Announced, so every view drops the card it asked for.
    const back = await f.until((event) => f.downloads().indexOf(event) >= before && event.actions.resume.accepted);
    expect(back).toMatchObject({ phase: "paused", pausedBy: "player" });
    expect((await f.downloadState())!.actions.resume).toEqual({ accepted: true, reason: null });
    // Nothing resumed it: the pause is the player's.
    expect(f.agent.runs.length).toBe(runs);
    await f.stop();
  });

  test("a mount that lands long after its mount point appeared still makes Resume accepted (#448)", async () => {
    const f = await cardFixture();
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    expect((await f.call("install.pause")).error).toBeNull();
    await f.pull();
    expect((await f.downloadState())!.actions.resume.reason?.code).toBe("wow_folder_unavailable");

    // udisks makes the mount point first; on kaptan the mount itself landed 70 s later,
    // behind the earlier unmount's writeback. Only the mount table tells of it.
    const mountPoint = join(f.card, "..", "WoWCard");
    mkdirSync(mountPoint);
    f.watch.notify(mountPoint);
    await f.watch.settle();
    f.mountLate("WoWCard");
    await f.watch.advance(120_000);

    expect((await f.downloadState())!.actions.resume).toEqual({ accepted: true, reason: null });
    await f.stop();
  });
});

describe("a card relabelled with no download onto it", () => {
  test("with no download, none appears: nothing is announced or saved", async () => {
    const f = await cardFixture();

    await f.relabel("WoWCardB");

    expect(await f.downloadState()).toBeNull();
    expect(f.downloads()).toEqual([]);
    expect(f.state().installWowDownload).toBeUndefined();
    await f.stop();
  });

  test("a download on internal storage stays as it was: its folder, its state and its saved record", async () => {
    const f = await cardFixture({
      saved: ({ home }) => {
        const folder = join(home, "Games/World of Warcraft");
        mkdirSync(folder, { recursive: true });
        return {
          appId: INTERNAL_APP_ID,
          versionUid: "wow_classic_era",
          folder,
          existed: false,
          sharedExisted: [],
          phase: "paused",
          percent: 30,
          bytes: { done: 1_320_512_703, total: 4_401_709_011 },
          playable: false,
          error: null,
          pausedBy: "player",
          folderLost: false,
        };
      },
    });
    const before = await f.downloadState();
    const saved = f.state().installWowDownload;
    const announced = f.downloads().length;
    expect(before).toMatchObject({ phase: "paused", appId: INTERNAL_APP_ID });

    await f.relabel("WoWCardB");

    expect(await f.downloadState()).toEqual(before);
    expect(f.state().installWowDownload).toEqual(saved);
    expect(f.downloads()).toHaveLength(announced);
    await f.stop();
  });
});

describe("a card mounted while its download waits for the WoW folder (#438)", () => {
  /** A download into the card, paused for its WoW folder once the card is pulled. */
  async function waitingForCard() {
    // The Agent answers its progress reads unexpectedly once the WoW folder is gone, as it did with the card pulled on kaptan.
    const f = await cardFixture({
      agent: (wowFolder) => ({
        answer: (request) =>
          request.method === "GET" && request.path === "/install/wow_classic_era" && !existsSync(wowFolder) ? { status: 500, text: "{}" } : undefined,
      }),
    });
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    await f.pull();
    await f.until((event) => event.phase === "paused" && event.pausedBy === "wow_folder");
    return { f };
  }

  test("the mount resumes it, with no gameplay report, and it finishes in the card's WoW folder", async () => {
    const { f } = await waitingForCard();
    const runs = f.agent.runs.length;

    await f.insert("WoWCard");

    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: f.wowFolder });
    expect(f.agent.runs.length).toBeGreaterThan(runs);
    expect(f.downloads().some((event) => event.phase === "handoff")).toBe(false);
    await f.stop();
  });

  test("with a game holding downloads, the mount makes it a gameplay pause, and it goes on once the game stops", async () => {
    const { f } = await waitingForCard();
    await f.call("install.gameplay", { gameRunning: true, downloadsAllowed: false });
    const runs = f.agent.runs.length;

    await f.insert("WoWCard");

    expect(await f.downloadState()).toMatchObject({ phase: "paused", pausedBy: "gameplay", error: null });
    expect(f.agent.runs.length).toBe(runs);

    await f.call("install.gameplay", { gameRunning: false, downloadsAllowed: false });

    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: f.wowFolder });
    await f.stop();
  });

  test("a mount of another drive does nothing: it still waits, nothing is announced, and no Agent starts", async () => {
    const { f } = await waitingForCard();
    const before = await f.downloadState();
    const announced = f.downloads().length;
    const runs = f.agent.runs.length;

    await f.mountOther("MUSIC");

    expect(await f.downloadState()).toEqual(before);
    expect(before).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    expect(f.downloads()).toHaveLength(announced);
    expect(f.agent.runs.length).toBe(runs);
    await f.stop();
  });
});

describe("a card mounted after the engine started, before its mount watch began (#438)", () => {
  test("the download restored waiting for the card resumes once the watch begins, with no gameplay report", async () => {
    const f = await cardFixture({
      mountedAfterStart: true,
      saved: ({ wowFolder }) => ({
        appId: APP_ID,
        versionUid: "wow_classic_era",
        folder: wowFolder,
        existed: false,
        sharedExisted: [],
        phase: "downloading",
        percent: 30,
        bytes: { done: 1_320_512_703, total: 4_401_709_011 },
        playable: false,
        error: null,
        pausedBy: null,
        folderLost: false,
      }),
    });

    expect(f.downloads().find((event) => event.phase === "paused")).toMatchObject({ pausedBy: "wow_folder" });
    // This fake Agent never installed the client, so only the resume itself is looked at: it can't go on, and is paused.
    expect(await f.until((event) => event.phase === "resuming")).toMatchObject({ folder: f.wowFolder });
    await f.until((event) => event.phase === "paused" && event.pausedBy === "agent");
    expect(f.agent.runs.map((run) => run.compatData)).toContain(f.prefixOf(f.card));
    await f.stop();
  });
});

describe("a card relabelled after a cancel beside another client on it (#436)", () => {
  test("the record of what the Agent holds follows the card, and the next Start has the card's Agent forget the client: the new download goes on to the end", async () => {
    const f = await cardFixture({ clients: ["_retail_"], agent: () => ({ leftovers: {} }) });
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 5);
    expect((await f.answer("install.cancel")).error).toBeNull();
    expect(f.agent.records.has("wow_classic_era")).toBe(true);

    const moved = await f.relabel("WoWCardB");
    const newFolder = join(moved, "World of Warcraft");
    f.agent.compatData = f.prefixOf(moved);
    expect(f.state().installWowLeftClients).toEqual([
      { appId: APP_ID, versionUid: "wow_classic_era", wowFolder: newFolder, clientFolder: "_classic_era_", sharedExisted: expect.any(Array), agent: "left" },
    ]);

    await f.download("wow_classic_era", newFolder);
    const forget = f.agent.requests.filter((request) => request.method === "POST" && request.path === "/uninstall");
    expect(forget.map((request) => JSON.parse(request.body).uid)).toContain("wow_classic_era");

    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: newFolder, error: null });
    expect(f.state().installWowLeftClients).toBeUndefined();
    expect(existsSync(join(newFolder, "_retail_"))).toBe(true);
    await f.stop();
  });
});

describe("a card whose shortcut the player removed, back through Find WoW with a new one", () => {
  const clientThere = (f: Awaited<ReturnType<typeof cardFixture>>) => existsSync(join(f.wowFolder, "_classic_era_"));

  test("a download paused before goes on in the card's Battle.net, through the new shortcut", async () => {
    const f = await cardFixture();
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    await f.call("install.pause");

    await f.replaceShortcut();

    expect(await f.downloadState()).toMatchObject({ appId: NEW_APP_ID, phase: "paused", pausedBy: "player", actions: { resume: { accepted: true } } });
    expect(f.state().installWowDownload).toMatchObject({ appId: NEW_APP_ID });
    expect((await f.answer("install.resume")).error).toBeNull();
    expect(await f.until(ended)).toMatchObject({ phase: "finished", appId: NEW_APP_ID, error: null });
    await f.stop();
  });

  test("a cancel of a download paused before removes its partial client", async () => {
    const f = await cardFixture();
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    await f.call("install.pause");
    await f.replaceShortcut();
    expect(clientThere(f)).toBe(true);

    expect((await f.answer("install.cancel")).error).toBeNull();

    expect(clientThere(f)).toBe(false);
    await f.stop();
  });

  test("a cancel of a download that runs meanwhile stops the Agent and removes the partial client", async () => {
    const f = await cardFixture();
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 5);
    await f.replaceShortcut();

    expect((await f.answer("install.cancel")).error).toBeNull();

    expect(clientThere(f)).toBe(false);
    // The Agent is free: the next download starts through the new shortcut.
    await f.download("wow_classic_era", f.wowFolder, NEW_APP_ID);
    await f.stop();
  });

  test("a client cancelled before is forgotten by the card's Agent at the next Start, which goes on to the end", async () => {
    const f = await cardFixture({ agent: () => ({ leftovers: {} }) });
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 5);
    expect((await f.answer("install.cancel")).error).toBeNull();
    expect(f.agent.records.has("wow_classic_era")).toBe(true);

    await f.replaceShortcut();
    await f.download("wow_classic_era", f.wowFolder, NEW_APP_ID);

    expect(await f.until(ended)).toMatchObject({ phase: "finished", appId: NEW_APP_ID, error: null });
    expect(f.state().installWowLeftClients).toBeUndefined();
    await f.stop();
  });
});

describe("another card at the path of a download's card", () => {
  const insertCard = { code: "wow_folder_unavailable", message: `Insert ${NAME}. The download goes on once it's in.` };

  /** A download into the card, waiting for it once it is pulled. */
  async function waitingForCard() {
    const f = await cardFixture({
      agent: (wowFolder) => ({
        answer: (request) =>
          request.method === "GET" && request.path === "/install/wow_classic_era" && !existsSync(wowFolder) ? { status: 500, text: "{}" } : undefined,
      }),
    });
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    await f.pull();
    await f.until((event) => event.phase === "paused" && event.pausedBy === "wow_folder");
    return f;
  }

  test("the download keeps waiting for its own card, with no Agent started, and goes on once that card is back", async () => {
    const f = await waitingForCard();
    const runs = f.agent.runs.length;

    await f.insertOther();

    expect(await f.downloadState()).toMatchObject({ phase: "paused", pausedBy: "wow_folder", actions: { resume: { accepted: false, reason: insertCard } } });
    expect((await f.call("install.resume")).error).toEqual(insertCard);
    expect(f.agent.runs.length).toBe(runs);

    await f.pullOther();
    await f.insert("WoWCard");

    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: f.wowFolder });
    await f.stop();
  });

  test("a cancel with the other card in never touches that card's client; the partial one goes once its own card is back", async () => {
    const f = await waitingForCard();
    await f.insertOther();

    expect((await f.answer("install.cancel")).error).toBeNull();

    expect(f.otherClient()).toBe(true);
    await f.pullOther();
    await f.insert("WoWCard");
    expect(existsSync(join(f.wowFolder, "_classic_era_"))).toBe(false);
    await f.stop();
  });

  test("Find WoW installations adds the other card's client, and a cancel takes only the download's own off the list", async () => {
    // The download's client, as a scan of 1.7.0 listed it while it downloaded.
    const entry = (wowFolder: string, id: string, cardId: string): WowInstallation => ({
      id, cardId, clientType: WowClientType.ClassicEra, location: join(wowFolder, "_classic_era_"), label: "_classic_era_", displayName: id,
      selected: false, defaultAddonChannelType: 0, source: "detected", autoUpdateEnabled: true, hidden: false, steamGames: [],
    });
    const f = await cardFixture({
      otherCardIn: true,
      saved: ({ wowFolder }) => ({
        appId: APP_ID, versionUid: "wow_classic_era", folder: wowFolder, existed: false, sharedExisted: [], phase: "paused", percent: 30,
        bytes: { done: 1_320_512_703, total: 4_401_709_011 }, playable: false, error: null, pausedBy: "player", folderLost: false,
      }),
      installations: ({ wowFolder, cardId }) => [entry(wowFolder, "downloading", cardId)],
    });
    const list = async () => ((await f.call("installations.detect")).installations as Installation[]).map((i) => [i.id, i.availability]);
    const before = await list();
    expect(before).toEqual([["downloading", "notInserted"], [expect.any(String), "available"]]);

    expect((await f.answer("install.cancel")).error).toBeNull();

    expect((await f.call("installations.list")).installations).toMatchObject([{ id: before[1]![0], availability: "available" }]);
    expect(f.otherClient()).toBe(true);
    await f.stop();
  });

  test("after a cancel with the card out, inserting the other card leaves that card's client alone", async () => {
    const f = await waitingForCard();
    expect((await f.answer("install.cancel")).error).toBeNull();

    await f.insertOther();

    expect(f.otherClient()).toBe(true);
    await f.pullOther();
    await f.insert("WoWCard");
    expect(existsSync(join(f.wowFolder, "_classic_era_"))).toBe(false);
    await f.stop();
  });

  test("a running download the engine restores with the other card in waits for its own card, with no Agent started", async () => {
    const f = await cardFixture({
      otherCardIn: true,
      saved: ({ wowFolder }) => ({
        appId: APP_ID,
        versionUid: "wow_classic_era",
        folder: wowFolder,
        existed: false,
        sharedExisted: [],
        phase: "downloading",
        percent: 30,
        bytes: { done: 1_320_512_703, total: 4_401_709_011 },
        playable: false,
        error: null,
        pausedBy: null,
        folderLost: false,
      }),
    });
    await f.watch.settle();

    expect(await f.downloadState()).toMatchObject({ phase: "paused", pausedBy: "wow_folder", actions: { resume: { accepted: false, reason: insertCard } } });
    expect(f.agent.runs).toEqual([]);
    expect(f.otherClient()).toBe(true);
    await f.stop();
  });
});

describe("a drive that doesn't answer in time", () => {
  /**
   * A download waiting for its card, pulled. `runOut` ends the
   * time a card or folder gets to answer.
   */
  async function waitingForCard() {
    const waiting = new Set<() => void>();
    const f = await cardFixture({
      availability: {
        clock: { setTimeout: (task) => (waiting.add(task as () => void), task), clearTimeout: (task) => void waiting.delete(task as () => void) },
      },
      agent: (wowFolder) => ({
        answer: (request) =>
          request.method === "GET" && request.path === "/install/wow_classic_era" && !existsSync(wowFolder) ? { status: 500, text: "{}" } : undefined,
      }),
    });
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    await f.pull();
    await f.until((event) => event.phase === "paused" && event.pausedBy === "wow_folder");
    /**
     * Let `work` go on, running out only the reads that block: a healthy one
     * answers long before the next look. Whether it ended.
     */
    const runOut = async (work: Promise<unknown>) => {
      let ended = false;
      const done = work.then(() => void (ended = true));
      for (let look = 0; look < 75 && !ended; look++) {
        const asked = [...waiting];
        await Promise.race([done, Bun.sleep(50)]);
        if (!ended) for (const task of asked) if (waiting.delete(task)) task();
      }
      return ended;
    };
    return { f, runOut };
  }

  /** Make `path` a named pipe: opening it blocks until something writes to it, as a read on a card pulled without unmounting does. */
  function block(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    rmSync(path, { force: true });
    expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
  }

  /** Answer every read blocked on `path` with `text`, and take the pipe away. */
  async function unblock(path: string, text = "") {
    const script = 'exec 3<>"$0"; rm "$0"; printf %s "$1" >&3; sleep 0.2';
    expect(await Bun.spawn(["sh", "-c", script, path, text]).exited).toBe(0);
  }

  test("a dead mount beside the card can't hold up the download waiting for it", async () => {
    const { f, runOut } = await waitingForCard();
    const dead = join(dirname(f.card), "DEAD/World of Warcraft/wowdeck.json");
    block(dead);

    const inserted = f.insert("WoWCard");
    const checked = await runOut(inserted);

    // Let the blocked reads go before anything is asserted, or they outlive the test.
    await unblock(dead);
    await inserted;
    expect(checked).toBe(true);
    // On a busy machine the card itself may have been late, which brings another look.
    await f.watch.settle();
    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: f.wowFolder });
    await f.stop();
  });

  test("a download that finishes while its drive is too busy to answer is registered once it does, and only then reads finished", async () => {
    const waiting = new Set<() => void>();
    const f = await cardFixture({
      availability: {
        clock: { setTimeout: (task) => (waiting.add(task as () => void), task), clearTimeout: (task) => void waiting.delete(task as () => void) },
      },
    });
    const marker = join(f.wowFolder, "wowdeck.json");
    const text = readFileSync(marker, "utf8");
    await f.download("wow_classic_era");
    await f.until((event) => event.phase === "downloading" && event.percent > 20);
    block(marker);
    await f.until((event) => event.phase === "registering");
    // The scan's read of the card blocks: its time runs out.
    for (let look = 0; look < 200 && waiting.size === 0; look++) await Bun.sleep(10);
    await Bun.sleep(50);
    for (const task of [...waiting]) if (waiting.delete(task)) task();
    await Bun.sleep(50);
    const waited = await f.downloadState();

    await unblock(marker, text);
    writeFileSync(marker, text);
    expect(waited).toMatchObject({ phase: "registering", installationId: null });
    for (let look = 0; look < 200 && f.watch.pending() === 0; look++) await Bun.sleep(10);
    await f.watch.settle();
    const last = await f.until(ended);
    const { installations } = (await f.call("installations.list")) as { installations: { id: string; path: string }[] };
    expect(installations.map(({ path }) => path)).toEqual([join(f.wowFolder, "_classic_era_")]);
    expect(last).toMatchObject({ phase: "finished", installationId: installations[0]!.id });
    await f.stop();
  });

  test("the download's own card, too slow at the mount, resumes it once it answers after all", async () => {
    const { f, runOut } = await waitingForCard();
    const marker = join(f.wowFolder, "wowdeck.json");
    const away = join(f.away, "World of Warcraft/wowdeck.json");
    const text = readFileSync(away, "utf8");
    block(away);

    const checked = await runOut(f.insert("WoWCard"));
    const waited = await f.downloadState();

    await unblock(marker, text);
    writeFileSync(marker, text);
    expect(checked).toBe(true);
    expect(waited).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    // No drive mounts now: only the late answer brings another look.
    for (let look = 0; look < 200 && f.watch.pending() === 0; look++) await Bun.sleep(10);
    expect(f.watch.pending()).toBeGreaterThan(0);
    await f.watch.settle();
    expect(await f.until(ended)).toMatchObject({ phase: "finished", folder: f.wowFolder });
    await f.stop();
  });
});
