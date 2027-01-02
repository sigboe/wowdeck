/**
 * A client download onto a drive without WoWDeck's marker (exFAT, NTFS),
 * through a Battle.net on internal storage, and another such drive mounted
 * at the same path (#532; GLOSSARY: Cancel; ADR 0025). Every cleanup stays on
 * the filesystem the download went to. The real engine over a temporary home
 * and media folder, with a mount table and udev's UUID links of the test's
 * own; the fake Agent runs the real helper script (AGENTS.md rule 7).
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InstallDownload, Installation, InstallRunState, RpcEvent } from "../src/api/contracts";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import { writeCardMarker } from "../src/wow/cards/CardMarker";
import { FILESYSTEM } from "../src/wow/install/WowFolders";
import { WowClientType } from "../src/wow/types";
import { CARD_ID, mediaWatch } from "./helpers/card";
import { FakeAgent, type FakeAgentOptions, resumeRecording } from "./helpers/fakeAgent";
import { PRODUCT_DB } from "./helpers/productDb";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { waitUntil } from "./helpers/wait-until";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const APP_ID = 3434826860;
const BATTLE_NET_DIR = "pfx/drive_c/Program Files (x86)/Battle.net";
const CLIENT = "_classic_era_";

/** The two drives: the one the download goes to, and another one. */
const DRIVES = { own: { device: "sda1", number: "8:1", uuid: "1A2B-3C4D" }, other: { device: "sdb1", number: "8:17", uuid: "5E6F-7A8B" } } as const;
type Drive = keyof typeof DRIVES;

/** The refusal of every Agent start while it would carry a cancelled download on, on another drive. */
const ANOTHER_DRIVE = {
  code: "another_drive",
  message:
    "Battle.net would carry on an unfinished Classic Era download on the wrong drive. Put back the drive it was going to, or take out the one in its place, then try again.",
};

const consoleError = console.error;
const roots: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * A resumed download that goes on until the test ends it. The recording's
 * third answer is the done one, so on a busy machine the download was over
 * before a test saw it run.
 */
const STAYS_RESUMED: FakeAgentOptions = { update: { wow_classic_era: resumeRecording.sequences.wow_classic_era!.slice(0, 2) } };

interface Setup {
  agent?: FakeAgentOptions;
  /** udev links no UUID to either drive. */
  noUuids?: boolean;
  /** The WoW folder is on internal storage, and the kernel's tables are missing, as in a container. */
  internal?: { noTables: boolean };
  /** The drives mount in the home folder, as one /etc/fstab names would, not in the removable media folder. */
  fixedMount?: true;
  /** How long a folder gets to answer, and how it is read. */
  availability?: EngineConfig["availability"];
}

async function fixture(setup: Setup = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-unmarked-drive-"));
  roots.push(root);
  const logged: string[] = [];
  console.error = (line: unknown) => void logged.push(String(line));
  const home = join(root, "home/deck");
  const data = join(root, "data");
  const watch = mediaWatch(root);
  const media = join(root, "run/media/deck");
  const mount = setup.fixedMount ? join(home, "drive") : join(media, "Games");
  const folder = setup.internal ? join(home, "Games/World of Warcraft") : join(mount, "World of Warcraft");
  const client = (at = folder) => join(at, CLIENT);
  /** Where a drive lies while it is out. */
  const away = (drive: Drive) => join(root, "drives", drive);

  const mountinfo = join(root, "mountinfo");
  const byUuid = join(root, "by-uuid");
  const writeTable = (drive: Drive | null) =>
    writeFileSync(mountinfo, [
      "22 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
      `30 22 0:25 / ${join(root, "run")} rw - tmpfs tmpfs rw`,
      ...(drive ? [`41 22 ${DRIVES[drive].number} / ${mount} rw - exfat /dev/${DRIVES[drive].device} rw`] : []),
      "",
    ].join("\n"));
  const linkUuids = () => {
    for (const { device, uuid } of Object.values(DRIVES)) symlinkSync(`../../${device}`, join(byUuid, uuid));
  };
  if (!setup.internal?.noTables) {
    mkdirSync(byUuid);
    symlinkSync("../../nvme0n1p2", join(byUuid, "0f6d1b52-7a55-4d0c-9f53-1a0c2b7f2f10"));
    if (!setup.noUuids) linkUuids();
    writeTable(null);
  }

  mkdirSync(media, { recursive: true });
  mkdirSync(join(away("own"), "World of Warcraft"), { recursive: true });
  // The other drive's own, complete client.
  const others = join(away("other"), "World of Warcraft", CLIENT);
  mkdirSync(others, { recursive: true });
  writeFileSync(join(others, "WowClassic.exe"), "the other drive's");
  writeFileSync(join(away("other"), "World of Warcraft/.build.info"), "the other drive's");

  let mounted: Drive | null = null;
  const unmount = () => {
    if (!mounted) return;
    renameSync(mount, away(mounted));
    mounted = null;
    writeTable(null);
  };
  /** Mount `drive` at the one path both use, and let the engine look at it. */
  const insert = async (drive: Drive) => {
    unmount();
    renameSync(away(drive), mount);
    mounted = drive;
    writeTable(drive);
    watch.notify(mount);
    await watch.settle();
  };

  const steam = join(home, ".local/share/Steam");
  const prefix = join(steam, "steamapps/compatdata", String(APP_ID));
  const launcher = join(prefix, BATTLE_NET_DIR, "Battle.net Launcher.exe");
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(launcher, "MZ");
  writeShortcuts(steam, [{ appId: APP_ID, name: "Battle.net", exe: launcher, startDir: dirname(launcher) }]);
  mkdirSync(data, { recursive: true });
  const stateFile = join(data, "state.json");
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  writeFileSync(stateFile, JSON.stringify({ installations: [], addons: [], settings: {}, installWowPrefixes: [APP_ID] }));
  const agent = new FakeAgent(prefix, { writesClient: true, leftovers: {}, ...setup.agent });

  let events: RpcEvent[] = [];
  let engine!: ReturnType<typeof assembleEngine>;
  let stop: () => Promise<void> = async () => {};
  const start = async () => {
    events = [];
    engine = assembleEngine({
      ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
      network: new ReplayNetwork(await loadCassette("wowup-hub")),
      now: () => Date.UTC(2027, 0, 1),
      prefixRunner: agent.runner,
      installWait: (ms) => agent.advance(ms),
      driveStats: async (path) => ({ type: path.startsWith(mount) ? FILESYSTEM.exfat : FILESYSTEM.ext4, bavail: 1_000_000, bsize: 4096 }),
      out: (line) => {
        const message = JSON.parse(line) as RpcEvent;
        if ("event" in message) events.push(message);
      },
      removableMedia: watch.removableMedia,
      availability: { devices: { mountinfo, byUuid }, ...setup.availability },
    });
    await engine.start();
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    const serving = engine.serve((async function* () { await ended; })());
    await watch.ready(media);
    stop = async () => {
      stop = async () => {};
      end();
      await serving;
    };
  };
  stops.push(() => stop());
  const call = (method: string, params: unknown = {}) =>
    engine.call(method as never, params as never) as unknown as Promise<Record<string, unknown>>;
  const seen = async <T>(name: string, match: (params: T) => boolean) => {
    const find = () => events.filter((event) => event.event === name).map((event) => event.params as T).find(match);
    await waitUntil(() => find() !== undefined);
    return find()!;
  };
  if (setup.internal) mkdirSync(folder, { recursive: true });
  else renameSync(away("own"), mount), (mounted = "own"), writeTable("own");
  await start();

  const run = async (versionUid: string, into = folder) => {
    events = events.filter((event) => event.event !== "install.run" && event.event !== "install.download");
    const answer = await call("install.run", { versionUid, folder: into, lang: "enUS", region: "us", battleNet: APP_ID });
    expect(answer.error ?? null).toBeNull();
    expect(await seen<InstallRunState>("install.run", (run) => run.ended !== null)).toMatchObject({ ended: "started" });
  };
  /** A run that starts nothing: why, as install.run tells it. The Agent wasn't started for it. */
  const refused = async (versionUid: string, into = folder) => {
    events = events.filter((event) => event.event !== "install.run");
    const starts = agent.started.length;
    expect((await call("install.run", { versionUid, folder: into, lang: "enUS", region: "us", battleNet: APP_ID })).error ?? null).toBeNull();
    const end = await seen<InstallRunState>("install.run", (run) => run.ended !== null);
    expect(end.ended).toBe("unstarted");
    expect(agent.started.length).toBe(starts);
    return end.error!;
  };
  /** A download of Classic Era past its start. */
  const downloading = async () => {
    await run("wow_classic_era");
    await seen<InstallDownload>("install.download", (event) => event.phase === "downloading" && event.percent > 5);
  };
  const othersFolder = () => join(mounted === "other" ? mount : away("other"), "World of Warcraft");
  /** The engine read what the Agent left in the WoW folder, as it does behind a pause. */
  const filesKnown = () => waitUntil(() => state().installWowDownload?.files !== undefined);
  return {
    home,
    watch,
    agent,
    logged,
    state,
    call,
    insert,
    run,
    refused,
    eject: async () => {
      unmount();
      watch.notify(mount);
      await watch.settle();
    },
    /** A download of Classic Era, paused past its start. */
    async paused() {
      await downloading();
      expect((await call("install.pause")).error ?? null).toBeNull();
      expect(existsSync(client())).toBe(true);
      await filesKnown();
    },
    filesKnown,
    downloading,
    async cancel() {
      const answer = await call("install.cancel");
      expect(answer).toMatchObject({ result: { download: { phase: "cancelled" } }, error: null });
    },
    /** Stop the engine, change its state file, and start the next one. */
    async restart(change: (state: Record<string, unknown>) => void = () => {}) {
      await stop();
      const saved = state();
      change(saved);
      writeFileSync(stateFile, JSON.stringify(saved));
      await start();
    },
    /** Find WoW installations, and the folders of what is in the list then. */
    find: async () => ((await call("installations.detect")).installations as Installation[]).map((i) => i.path),
    client: client(),
    listed: async () => ((await call("installations.list")).installations as Installation[]).map((i) => i.path),
    linkUuids,
    /** The Agent's own list of clients. */
    productDb: join(prefix, "pfx", PRODUCT_DB),
    /** The WoW folder on the drive the download went to, wherever that drive is now. */
    ownFolder: () => join(mounted === "own" ? mount : away("own"), "World of Warcraft"),
    downloadState: async () => (await call("install.downloadState")).download as InstallDownload | null,
    partialClient: () => existsSync(client()),
    /** Everything the other drive came with is still on it, whether it is in or out. */
    othersKept: () => {
      const at = join(mounted === "other" ? mount : away("other"), "World of Warcraft");
      return readdirSync(at).includes(".build.info") && existsSync(join(at, CLIENT, "WowClassic.exe"));
    },
    /** The other drive's WoW folder, whether it is in or out. */
    othersFolder,
    /** What is in it. */
    othersFiles: () => filesIn(othersFolder()).map((file) => file.slice(file.indexOf("World of Warcraft"))).sort(),
    left: () => (state().installWowLeftClients ?? []) as Record<string, unknown>[],
    uninstalls: () => agent.requests.filter(({ method, path }) => method === "POST" && path === "/uninstall").length,
    /** Until the partial client is gone and its record says so. */
    cleaned: () => waitUntil(() => !existsSync(client()) && !(state().installWowLeftClients ?? []).some((left: { filesLeft?: true }) => left.filesLeft)),
  };
}

describe("another drive without a marker at the path of the one a download went to", () => {
  test("a cancel leaves its client alone and waits; the partial one goes once the right drive is back", async () => {
    const f = await fixture();
    await f.paused();
    await f.insert("other");

    await f.cancel();

    expect(f.othersKept()).toBe(true);
    expect(f.left()).toMatchObject([{ versionUid: "wow_classic_era", filesLeft: true }]);

    await f.insert("own");
    await f.cleaned();
    expect(f.partialClient()).toBe(false);
    expect(f.left()).toMatchObject([{ versionUid: "wow_classic_era", agent: "left" }]);
    expect(f.othersKept()).toBe(true);
  });

  test("the late cleanup of a cancel with the drive out leaves its client alone too, also after an engine restart", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();

    await f.insert("other");
    expect(f.othersKept()).toBe(true);
    await f.restart();
    await f.watch.settle();
    expect(f.othersKept()).toBe(true);
    expect(f.left()).toMatchObject([{ filesLeft: true }]);

    await f.insert("own");
    await f.cleaned();
    expect(f.partialClient()).toBe(false);
  });

  test("a download the next engine restores and the player cancels leaves it alone", async () => {
    const f = await fixture();
    await f.paused();
    await f.insert("other");
    await f.restart();

    await f.cancel();

    expect(f.othersKept()).toBe(true);
    expect(f.left()).toMatchObject([{ filesLeft: true }]);
  });

  // DEVICE (kaptan, 2027-01-01, 3 of 3): the Agent took the cancelled download up again by itself as it started, and wrote into the other drive.
  test("no Agent starts in that Battle.net while the other drive is in; with the right one back, the next start has it forget the client", async () => {
    const f = await fixture({ agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.insert("other");
    const before = f.othersFiles();
    await f.cancel();

    const elsewhere = join(f.home, "Games/World of Warcraft");
    expect(await f.refused("wow", elsewhere)).toEqual(ANOTHER_DRIVE);
    expect(await f.refused("wow_classic_era")).toEqual(ANOTHER_DRIVE);
    await f.restart();
    expect(await f.refused("wow", elsewhere)).toEqual(ANOTHER_DRIVE);

    expect(f.uninstalls()).toBe(0);
    expect(f.othersFiles()).toEqual(before);
    expect(f.left()).toMatchObject([{ versionUid: "wow_classic_era", agent: "left", filesLeft: true }]);

    await f.insert("own");
    await f.cleaned();
    await f.run("wow", elsewhere);
    expect(f.uninstalls()).toBeGreaterThan(0);
    expect(f.agent.records.has("wow_classic_era")).toBe(false);
    await f.cancel();
    // Forgotten, it points nowhere any more.
    await f.insert("other");
    await f.run("wow", elsewhere);
    expect(f.othersFiles()).toEqual(before);
  });

  test.each([
    ["in the removable media folder", {}],
    ["at a fixed mount point", { fixedMount: true }],
  ] as const)("with the other drive taken out again, and none in its place (%s), a start goes ahead", async (_, where) => {
    const f = await fixture({ ...where, agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.insert("other");
    await f.cancel();
    expect(await f.refused("wow", join(f.home, "Games/World of Warcraft"))).toEqual(ANOTHER_DRIVE);
    await f.eject();

    await f.run("wow", join(f.home, "Games/World of Warcraft"));

    expect(f.uninstalls()).toBe(0);
  });

  // DEVICE (kaptan, 2027-01-01): the start was refused (3 of 3) though the Agent had dropped the client at its start with no drive in (4 of 4).
  test("once the Agent dropped the download, at a start with no drive in, the other drive refuses nothing any more", async () => {
    const f = await fixture({ agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.insert("other");
    const before = f.othersFiles();
    await f.cancel();
    const elsewhere = join(f.home, "Games/World of Warcraft");
    expect(await f.refused("wow", elsewhere)).toEqual(ANOTHER_DRIVE);
    await f.eject();
    await f.run("wow", elsewhere);
    await f.cancel();
    expect(f.state().installWowInterrupted).toMatchObject([{ versionUid: "wow_classic_era" }, { versionUid: "wow" }]);
    // Nothing says any more that the client left on the first drive is WoWDeck's: it stays.
    await f.insert("own");
    await waitUntil(() => f.logged.some((line) => line.includes('"client_not_listed"')));
    expect(f.partialClient()).toBe(true);

    await f.insert("other");
    await f.run("wow", elsewhere);

    expect(f.othersFiles()).toEqual(before);
    expect(f.state().installWowInterrupted ?? []).toEqual([]);
  });

  test("a product.db that can't be read says nothing: the start stays refused", async () => {
    const f = await fixture({ agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.insert("other");
    await f.cancel();
    writeFileSync(f.productDb, "not a database");

    expect(await f.refused("wow", join(f.home, "Games/World of Warcraft"))).toEqual(ANOTHER_DRIVE);
  });

  test("a cancelled client whose files stayed on the first drive holds the start too", async () => {
    const f = await fixture({ agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.eject();
    await f.cancel();
    writeFileSync(join(f.ownFolder(), CLIENT, "mine.txt"), "the player's");
    await f.insert("own");
    await waitUntil(() => f.left().length === 0);
    expect(f.partialClient()).toBe(true);

    await f.insert("other");
    const before = f.othersFiles();

    expect(await f.refused("wow", join(f.home, "Games/World of Warcraft"))).toEqual(ANOTHER_DRIVE);
    expect(f.othersFiles()).toEqual(before);
  });

  test("so does one a cancel removed from the first drive at once", async () => {
    const f = await fixture({ agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.cancel();
    await f.insert("other");
    const before = f.othersFiles();

    expect(await f.refused("wow", join(f.home, "Games/World of Warcraft"))).toEqual(ANOTHER_DRIVE);
    expect(f.othersFiles()).toEqual(before);
  });

  test("another client's download, paused meanwhile, isn't resumed either, and says why", async () => {
    const f = await fixture({ agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.eject();
    await f.cancel();
    // Kept as the player's, so the Agent goes on holding the client.
    writeFileSync(join(f.ownFolder(), CLIENT, "mine.txt"), "the player's");
    await f.insert("own");
    await waitUntil(() => f.left().length === 0);
    await f.run("wow", join(f.home, "Games/World of Warcraft"));
    expect((await f.call("install.pause")).error ?? null).toBeNull();
    await f.insert("other");
    const before = f.othersFiles();
    const starts = f.agent.started.length;

    expect((await f.call("install.resume")).error).toEqual(ANOTHER_DRIVE);

    expect(f.agent.started.length).toBe(starts);
    expect(await f.downloadState()).toMatchObject({ versionUid: "wow", phase: "paused", pausedBy: "player" });
    // The engine's own restart of it waits too, for the player.
    await f.restart((state) => void ((state.installWowDownload as Record<string, unknown>).phase = "resuming"));
    await f.call("install.gameplay", { gameRunning: false, downloadsAllowed: null });
    await waitUntil(async () => (await f.downloadState())?.phase === "paused");
    expect(await f.downloadState()).toMatchObject({ pausedBy: "agent", error: ANOTHER_DRIVE });
    expect(f.agent.started.length).toBe(starts);
    expect(f.othersFiles()).toEqual(before);

    await f.eject();
    expect((await f.call("install.resume")).error ?? null).toBeNull();
  });

  test("a paused download isn't resumed onto the other drive: it waits for its own", async () => {
    const f = await fixture({ agent: { ...STAYS_RESUMED, leftovers: { refills: true } } });
    await f.paused();
    await f.insert("other");
    const before = f.othersFiles();
    const starts = f.agent.started.length;

    expect((await f.call("install.resume")).error).toMatchObject({ code: "wow_folder_unavailable" });
    await f.restart((state) => void ((state.installWowDownload as Record<string, unknown>).phase = "downloading"));
    await f.call("install.gameplay", { gameRunning: false, downloadsAllowed: null });
    expect(await f.downloadState()).toMatchObject({ phase: "paused", pausedBy: "wow_folder" });
    expect(f.agent.started.length).toBe(starts);
    expect(f.othersFiles()).toEqual(before);

    await f.insert("own");
    await waitUntil(async () => (await f.downloadState())?.phase === "downloading");
    expect(f.othersFiles()).toEqual(before);
  });

  test("two drives with no UUID can't be told apart, so nothing is refused", async () => {
    const f = await fixture({ noUuids: true });
    await f.paused();
    await f.insert("other");
    await f.cancel();

    await f.run("wow", join(f.home, "Games/World of Warcraft"));

    expect(f.uninstalls()).toBe(0);
  });
});

/** Another PC's Battle.net finished the client in `folder`, and the player didn't start it yet. */
function finishElsewhere(folder: string): void {
  writeFileSync(join(folder, CLIENT, "WowClassic.exe"), "MZ");
  writeFileSync(join(folder, "Data/data/data.001"), "the rest");
}

/** Every file in `folder` and below. */
function filesIn(folder: string): string[] {
  return (readdirSync(folder, { recursive: true }) as string[]).map((name) => join(folder, name)).filter((path) => lstatSync(path).isFile());
}

describe("a client the player finished on another PC, whose drive comes back to this one", () => {
  const kept = (f: Awaited<ReturnType<typeof fixture>>, reason: string) =>
    waitUntil(() => f.logged.some((line) => line.includes(`"cleanup":"kept","reason":"${reason}"`)));

  test("cancelled with the drive out: it stays, though this PC's Battle.net still lists it as unfinished", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();
    finishElsewhere(f.ownFolder());

    await f.insert("own");
    await kept(f, "files_changed");

    expect(existsSync(join(f.client, "WowClassic.exe"))).toBe(true);
    expect(f.left()).toEqual([]);
    expect(await f.find()).toEqual([f.client]);
  });

  test("played there: its settings and addons keep it, whatever else says it is the unfinished one", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();
    const settings = join(f.ownFolder(), CLIENT, "wtf");
    mkdirSync(settings);
    writeFileSync(join(settings, "Config.wtf"), "the player's");

    await f.insert("own");
    await kept(f, "player_data");

    expect(existsSync(join(f.client, "wtf/Config.wtf"))).toBe(true);
    expect(f.left()).toEqual([]);
  });

  test("the drive went while the Agent still wrote, so nothing says what it left there: the files stay", async () => {
    const f = await fixture();
    await f.paused();
    await f.restart((state) => {
      const download = state.installWowDownload as Record<string, unknown>;
      delete download.files;
      download.folderLost = true;
    });
    await f.eject();
    await f.cancel();

    await f.insert("own");
    await kept(f, "files_unknown");

    expect(f.partialClient()).toBe(true);
    expect(f.left()).toEqual([]);
  });

  test.each([false, true])("paused, and cancelled once the drive is back: it stays (an engine restart between: %p)", async (restarts) => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    finishElsewhere(f.ownFolder());
    await f.insert("own");
    if (restarts) await f.restart();

    await f.cancel();

    expect(existsSync(join(f.client, "WowClassic.exe"))).toBe(true);
    expect(f.left()).toEqual([]);
  });

  test("the drive went while the Agent still wrote, and came back with the client played: a cancel after the resume leaves it alone", async () => {
    const f = await fixture({ agent: STAYS_RESUMED });
    await f.paused();
    await f.restart((state) => {
      const download = state.installWowDownload as Record<string, unknown>;
      delete download.files;
      download.folderLost = true;
    });
    mkdirSync(join(f.client, "WTF"));
    writeFileSync(join(f.client, "WTF/Config.wtf"), "the player's");

    expect((await f.call("install.resume")).error ?? null).toBeNull();
    await waitUntil(async () => (await f.downloadState())?.phase === "downloading");
    await f.cancel();

    expect(existsSync(join(f.client, "WTF/Config.wtf"))).toBe(true);
  });

  test("paused, and resumed once the drive is back: a cancel then leaves it alone too", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    finishElsewhere(f.ownFolder());
    await f.insert("own");

    expect((await f.call("install.resume")).error ?? null).toBeNull();
    await f.cancel();

    expect(existsSync(join(f.client, "WowClassic.exe"))).toBe(true);
  });
});

describe("a client the player installed after WoWDeck removed the partial one", () => {
  test("the Agent forgot the partial one: a new download of the client into the folder, and its cancel, leave the player's alone", async () => {
    const f = await fixture();
    await f.paused();
    await f.cancel();
    await f.run("wow", join(f.home, "Games/World of Warcraft"));
    await f.cancel();
    expect(f.left()).toMatchObject([{ versionUid: "wow_classic_era", agent: "forgot" }, { versionUid: "wow" }]);
    mkdirSync(join(f.ownFolder(), CLIENT), { recursive: true });
    mkdirSync(join(f.ownFolder(), "Data/data"), { recursive: true });
    finishElsewhere(f.ownFolder());

    await f.run("wow_classic_era");
    await f.cancel();

    expect(existsSync(join(f.client, "WowClassic.exe"))).toBe(true);
    expect(existsSync(join(f.ownFolder(), "Data/data/data.001"))).toBe(true);
  });

  test("the Agent was asked to forget the partial one and never said it did: the next start doesn't ask again for a client that was played", async () => {
    const f = await fixture();
    await f.paused();
    await f.cancel();
    await f.restart((state) => void Object.assign((state.installWowLeftClients as object[])[0]!, { agent: "asked" }));
    const settings = join(f.ownFolder(), CLIENT, "WTF");
    mkdirSync(settings, { recursive: true });
    writeFileSync(join(settings, "Config.wtf"), "the player's");

    await f.run("wow", join(f.home, "Games/World of Warcraft"));
    await f.cancel();

    expect(f.uninstalls()).toBe(0);
    expect(existsSync(join(settings, "Config.wtf"))).toBe(true);
  });
});

describe("the untouched partial client of a cancel with the drive out", () => {
  test("goes, though the drive's times read an hour later and without their fractions (FAT, after a clock change)", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();
    for (const file of filesIn(f.ownFolder())) {
      const shifted = Math.floor(lstatSync(file).mtimeMs / 2000) * 2 + 3600;
      utimesSync(file, shifted, shifted);
    }

    await f.insert("own");
    await f.cleaned();
  });

  test("goes, with the entry 1.7.1's scan put in the list; one that was there before the download stays", async () => {
    const f = await fixture();
    const entry = {
      id: "0123456789ab", clientType: WowClientType.ClassicEra, location: f.client, label: CLIENT, displayName: "Classic Era",
      selected: false, defaultAddonChannelType: 0, source: "detected", autoUpdateEnabled: true, hidden: false, steamGames: [],
    };
    for (const before of [false, true]) {
      await f.paused();
      await f.restart((state) => {
        state.installations = [entry];
        if (before) Object.assign(state.installWowDownload as object, { listed: true });
      });
      await f.eject();
      await f.cancel();

      await f.insert("own");
      await f.cleaned();
      // The list changes just after the files go.
      await waitUntil(async () => before || (await f.listed()).length === 0);
      expect(await f.listed()).toEqual(before ? [f.client] : []);
    }
  });

  test("goes when the drive couldn't tell its filesystem as the download started, and could while it ran", async () => {
    const f = await fixture({ noUuids: true, agent: STAYS_RESUMED });
    await f.paused();
    expect(f.state().installWowDownload).toMatchObject({ filesystem: "unknown" });
    f.linkUuids();
    expect((await f.call("install.resume")).error ?? null).toBeNull();
    await waitUntil(async () => (await f.downloadState())?.phase === "downloading" && f.state().installWowDownload.filesystem === DRIVES.own.uuid);
    expect((await f.call("install.pause")).error ?? null).toBeNull();
    await f.filesKnown();
    await f.eject();
    await f.cancel();

    await f.insert("own");
    await f.cleaned();
    expect(f.partialClient()).toBe(false);
  });

  test("stays when a file was written again at the same size", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();
    const file = join(f.ownFolder(), "Data/data/data.000");
    const at = lstatSync(file).mtimeMs / 1000 + 400;
    utimesSync(file, at, at);

    await f.insert("own");
    await waitUntil(() => f.left().length === 0);

    expect(f.partialClient()).toBe(true);
  });

  test("goes when the drive was there all along, only too busy to answer as the cancel stopped the Agent", async () => {
    const waiting = new Set<() => void>();
    let busy: ReturnType<typeof Promise.withResolvers<void>> | null = null;
    const f = await fixture({
      availability: {
        clock: { setTimeout: (task) => (waiting.add(task as () => void), task), clearTimeout: (task) => void waiting.delete(task as () => void) },
        isDirectory: async (path) => (await busy?.promise, existsSync(path)),
      },
    });
    await f.downloading();
    busy = Promise.withResolvers<void>();

    let cancelled = false;
    const cancel = f.cancel().then(() => void (cancelled = true));
    // Every read but the busy one answers between two looks.
    while (!cancelled) {
      const asked = [...waiting];
      await Promise.race([cancel, Bun.sleep(50)]);
      if (!cancelled) for (const task of asked) if (waiting.delete(task)) task();
    }
    expect(f.left()).toMatchObject([{ versionUid: "wow_classic_era", filesLeft: true }]);
    expect(f.partialClient()).toBe(true);

    busy.resolve();
    busy = null;
    // The late answer brings another look.
    await waitUntil(async () => {
      if (f.watch.pending() > 0) await f.watch.settle();
      return !f.partialClient();
    });
    expect(f.partialClient()).toBe(false);
  });

  test("goes after a resume that a pause ended again", async () => {
    const f = await fixture({ agent: STAYS_RESUMED });
    await f.paused();
    expect((await f.call("install.resume")).error ?? null).toBeNull();
    await waitUntil(async () => (await f.downloadState())?.phase === "downloading");
    expect((await f.call("install.pause")).error ?? null).toBeNull();
    await f.filesKnown();
    await f.eject();
    await f.cancel();

    await f.insert("own");
    await f.cleaned();
  });
});

describe("Find WoW installations, with a client on the drive that isn't finished", () => {
  /** A download that waits for its drive, which is out. */
  const waiting = async () => {
    const f = await fixture();
    await f.paused();
    await f.restart((state) => Object.assign(state.installWowDownload as object, { pausedBy: "gameplay" }));
    await f.eject();
    await f.call("install.gameplay", { gameRunning: false, downloadsAllowed: true });
    await waitUntil(async () => (await f.downloadState())?.pausedBy === "wow_folder");
    return f;
  };

  test("a download waiting for its drive: not added, with the drive out, at the next engine start, or once the drive is in", async () => {
    const f = await waiting();
    expect(await f.find()).toEqual([]);
    // A game holds downloads, so the download stays unfinished once the drive is back.
    await f.call("install.gameplay", { gameRunning: true, downloadsAllowed: false });
    await f.insert("own");
    expect(f.partialClient()).toBe(true);
    expect(await f.find()).toEqual([]);
    await f.restart();
    expect((await f.call("installations.list")).installations).toEqual([]);
  });

  test("another drive at its path: that drive's own client is added", async () => {
    const f = await fixture();
    await f.paused();
    await f.insert("other");

    expect(await f.find()).toEqual([f.client]);
  });

  test("a cancelled client whose files still wait: not added, and refused by hand with a reason", async () => {
    const f = await fixture();
    await f.paused();
    // Cancelled before; its files wait for a download of Retail into the same WoW folder to end.
    await f.restart((state) => {
      const { appId, folder, filesystem } = state.installWowDownload as Record<string, unknown>;
      Object.assign(state.installWowDownload as object, { versionUid: "wow" });
      state.installWowLeftClients = [
        { appId, versionUid: "wow_classic_era", wowFolder: folder, clientFolder: CLIENT, sharedExisted: [], agent: "left", filesLeft: true, filesystem },
      ];
    });
    expect(f.partialClient()).toBe(true);

    expect(await f.find()).toEqual([]);
    await expect(f.call("installations.add", { path: f.client })).rejects.toThrow(
      "This WoW client's download didn't finish, and WoWDeck still has to remove its files",
    );
  });

  test("a cancelled client WoWDeck may never remove, its drive not being told apart: not added, but the player may by hand", async () => {
    const f = await fixture({ noUuids: true });
    await f.paused();
    await f.cancel();
    expect(f.partialClient()).toBe(true);

    expect(await f.find()).toEqual([]);
    await f.restart();
    expect((await f.call("installations.list")).installations).toEqual([]);
    expect((await f.call("installations.add", { path: f.client })).installations).toMatchObject([{ path: f.client }]);
    expect(await f.find()).toEqual([f.client]);
  });

  test("a cancel with another drive in leaves that drive's client in the list", async () => {
    const f = await fixture();
    await f.paused();
    await f.insert("other");
    await f.find();
    // As 1.7.1 saved it: the list may hold the download's client or another drive's, and nothing tells which.
    await f.restart((state) => void delete (state.installWowDownload as Record<string, unknown>).listed);

    await f.cancel();

    expect((await f.call("installations.list")).installations).toMatchObject([{ path: f.client }]);
  });
});

describe("a drive whose filesystem has no UUID to read", () => {
  test("a cancel deletes nothing, also once the same drive is mounted again", async () => {
    const f = await fixture({ noUuids: true });
    await f.paused();

    await f.cancel();
    await f.eject();
    await f.insert("own");

    expect(f.partialClient()).toBe(true);
    expect(f.left()).toMatchObject([{ filesLeft: true }]);
    expect(f.logged.join("\n")).toContain('"cleanup":"later","reason":"drive_not_confirmed"');
  });
});

describe("state 1.7.1 or older saved, which names no filesystem", () => {
  type Saved = { installWowDownload?: Record<string, unknown>; installWowLeftClients?: Record<string, unknown>[] };
  const asOlder = (state: Saved) => {
    delete state.installWowDownload?.filesystem;
    for (const left of state.installWowLeftClients ?? []) delete left.filesystem;
  };

  test("a download onto a removable drive loads, and its cancel deletes nothing", async () => {
    const f = await fixture();
    await f.paused();
    await f.restart(asOlder);
    expect(await f.downloadState()).toMatchObject({ phase: "paused", pausedBy: "player", actions: { resume: { accepted: true } } });

    await f.cancel();

    expect(f.partialClient()).toBe(true);
  });

  test("a card with WoWDeck's marker in the drive's place is another drive all the same: no Agent starts", async () => {
    const f = await fixture({ agent: { leftovers: { refills: true } } });
    await f.paused();
    await f.eject();
    await f.cancel();
    await writeCardMarker(f.othersFolder(), { branding: { branding: "world-of-warcraft-classic", set: "horde" }, prefixPath: join(f.othersFolder(), "../WoWDeck/prefix"), cardId: CARD_ID });
    await f.restart((state: Saved & { installWowInterrupted?: unknown }) => {
      asOlder(state);
      delete state.installWowInterrupted;
    });
    await f.insert("other");

    expect(await f.refused("wow", join(f.home, "Games/World of Warcraft"))).toEqual(ANOTHER_DRIVE);
  });

  test("a late cleanup on a removable drive deletes nothing", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();
    await f.restart(asOlder);

    await f.insert("other");
    expect(f.othersKept()).toBe(true);
    await f.insert("own");

    expect(f.partialClient()).toBe(true);
    expect(f.left()).toMatchObject([{ filesLeft: true }]);
  });

  test("a download onto internal storage is cleaned up", async () => {
    const f = await fixture({ internal: { noTables: false } });
    await f.paused();
    await f.restart(asOlder);

    await f.cancel();

    expect(f.partialClient()).toBe(false);
  });
});

test.each([false, true])("a download onto internal storage is cleaned up by its cancel, and the Agent forgets it (no mount table or UUID links: %p)", async (noTables) => {
  const f = await fixture({ internal: { noTables } });
  await f.paused();

  await f.cancel();

  expect(f.partialClient()).toBe(false);
  await f.run("wow");
  expect(f.agent.records.has("wow_classic_era")).toBe(false);
});
