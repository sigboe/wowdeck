/**
 * A client download onto a drive without WoWDeck's marker (exFAT, NTFS),
 * through a Battle.net on internal storage, and another such drive mounted
 * at the same path (#532; GLOSSARY: Cancel; ADR 0025). Every cleanup stays on
 * the filesystem the download went to. The real engine over a temporary home
 * and media folder, with a mount table and udev's UUID links of the test's
 * own; the fake Agent runs the real helper script (AGENTS.md rule 7).
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InstallDownload, Installation, InstallRunState, RpcEvent } from "../src/api/contracts";
import { assembleEngine, configFromEnv } from "../src/engine";
import { FILESYSTEM } from "../src/wow/install/WowFolders";
import { mediaWatch } from "./helpers/card";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { waitUntil } from "./helpers/wait-until";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const APP_ID = 3434826860;
const BATTLE_NET_DIR = "pfx/drive_c/Program Files (x86)/Battle.net";
const CLIENT = "_classic_era_";

/** The two drives: the one the download goes to, and another one. */
const DRIVES = { own: { device: "sda1", number: "8:1", uuid: "1A2B-3C4D" }, other: { device: "sdb1", number: "8:17", uuid: "5E6F-7A8B" } } as const;
type Drive = keyof typeof DRIVES;

const consoleError = console.error;
const roots: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Setup {
  agent?: FakeAgentOptions;
  /** udev links no UUID to either drive. */
  noUuids?: boolean;
  /** The WoW folder is on internal storage, and the kernel's tables are missing, as in a container. */
  internal?: { noTables: boolean };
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
  const mount = join(media, "Games");
  const folder = setup.internal ? join(home, "Games/World of Warcraft") : join(mount, "World of Warcraft");
  const client = (at = folder) => join(at, CLIENT);
  /** Where a drive lies while it is out. */
  const away = (drive: Drive) => join(root, "drives", drive);

  const mountinfo = join(root, "mountinfo");
  const byUuid = join(root, "by-uuid");
  const writeTable = (drive: Drive | null) =>
    writeFileSync(mountinfo, [
      "22 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
      ...(drive ? [`41 22 ${DRIVES[drive].number} / ${mount} rw - exfat /dev/${DRIVES[drive].device} rw`] : []),
      "",
    ].join("\n"));
  if (!setup.internal?.noTables) {
    mkdirSync(byUuid);
    symlinkSync("../../nvme0n1p2", join(byUuid, "0f6d1b52-7a55-4d0c-9f53-1a0c2b7f2f10"));
    for (const { device, uuid } of setup.noUuids ? [] : Object.values(DRIVES)) symlinkSync(`../../${device}`, join(byUuid, uuid));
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
      availability: { devices: { mountinfo, byUuid } },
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
  return {
    home,
    watch,
    agent,
    logged,
    state,
    call,
    insert,
    run,
    eject: async () => {
      unmount();
      watch.notify(mount);
      await watch.settle();
    },
    /** A download of Classic Era, paused past its start. */
    async paused() {
      await run("wow_classic_era");
      await seen<InstallDownload>("install.download", (event) => event.phase === "downloading" && event.percent > 5);
      expect((await call("install.pause")).error ?? null).toBeNull();
      expect(existsSync(client())).toBe(true);
    },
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
    downloadState: async () => (await call("install.downloadState")).download as InstallDownload | null,
    partialClient: () => existsSync(client()),
    /** Everything the other drive came with is still on it, whether it is in or out. */
    othersKept: () => {
      const at = join(mounted === "other" ? mount : away("other"), "World of Warcraft");
      return readdirSync(at).includes(".build.info") && existsSync(join(at, CLIENT, "WowClassic.exe"));
    },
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

  test("the Agent isn't asked to uninstall the cancelled client until the right drive is back", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();
    await f.insert("other");

    // Any start of that Battle.net's Agent has it forget the client, which removes the client folder at its path.
    const elsewhere = join(f.home, "Games/World of Warcraft");
    await f.run("wow", elsewhere);
    await f.cancel();

    expect(f.uninstalls()).toBe(0);
    expect(f.othersKept()).toBe(true);
    expect(f.left()).toMatchObject([{ versionUid: "wow_classic_era", agent: "left", filesLeft: true }, { versionUid: "wow" }]);

    await f.insert("own");
    await f.cleaned();
    await f.run("wow", elsewhere);
    expect(f.uninstalls()).toBeGreaterThan(0);
    expect(f.agent.records.has("wow_classic_era")).toBe(false);
  });

  test("a new download of the same client onto that drive counts what is there as the player's: its cancel leaves it alone", async () => {
    const f = await fixture();
    await f.paused();
    await f.eject();
    await f.cancel();
    await f.insert("other");

    await f.run("wow_classic_era");
    await f.cancel();

    expect(f.othersKept()).toBe(true);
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
