/**
 * Install WoW's registration (InstallDownload "registering"): once the
 * downloaded client is playable, Find WoW's detection registers it from the
 * WoW folder, linked to the Battle.net shortcut the download ran in, before
 * the download reads "finished". The real engine, assembled in-process over
 * a temp home with Steam's shortcuts.vdf and the fake Agent replaying
 * Classic Era's download recorded on kaptan (spike #366): no Wine, no
 * network, no wall clock (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { EngineEvent, InstallDownload, Installation, InstallRunState, LinkedGames } from "../src/api/contracts";
import { configFromEnv, startEngine, type Engine } from "../src/engine";
import type { LaunchWorld } from "../src/wow/launch/LaunchService";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { WowClientType } from "../src/wow/types";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const APPID = 3434826859;
const NAME = "World of Warcraft Classic";
const roots: string[] = [];
const consoleError = console.error;
/** The engine's structured log: the update check after a scan finds no TukUI recording, which is fine here. */
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = (line: string) => logged.push(String(line));
});
afterEach(() => {
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Nothing runs: no launch is asked for here. */
const idleWorld: LaunchWorld = {
  now: () => 0,
  wait: () => new Promise(() => {}),
  observe: async () => ({ entryRunning: false, renderer: null, gameRunning: "not_running", targetRunning: null }),
  ask: async () => null,
};

/**
 * A home with Steam and the player's Battle.net shortcut, Battle.net in its
 * prefix, and a WoW folder no other detection source names (only
 * the download knows it belongs to the shortcut).
 */
async function fixture(options: FakeAgentOptions & { inGames?: boolean } = { writesClient: true }) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-install-register-"));
  roots.push(root);
  const home = join(root, "home");
  const data = join(root, "data");
  const steam = join(home, ".local/share/Steam");
  const prefix = join(steam, "steamapps/compatdata", String(APPID));
  const battleNet = join(prefix, "pfx/drive_c/Program Files (x86)/Battle.net");
  mkdirSync(battleNet, { recursive: true });
  writeFileSync(join(battleNet, "Battle.net Launcher.exe"), "MZ");
  writeShortcuts(steam, [{ appId: APPID, name: NAME, exe: join(battleNet, "Battle.net Launcher.exe"), startDir: battleNet }]);
  // `inGames`: ~/Games, where Find WoW looks anyway (Lutris' folder), as on kaptan; it links nothing there.
  const folder = options.inGames ? join(home, "Games/World of Warcraft") : join(root, "library/World of Warcraft");
  // Outside the home, as on a drive: the engine makes the WoW folder, never the drive it sits on.
  if (!options.inGames) mkdirSync(join(root, "library"));
  const agent = new FakeAgent(prefix, options);

  const events: EngineEvent[] = [];
  const listeners: (() => void)[] = [];
  const out = (line: string) => {
    const message = JSON.parse(line) as Partial<EngineEvent>;
    if (!message.event) return;
    events.push(message as EngineEvent);
    for (const listener of listeners) listener();
  };
  /** While set, the engine's waits hold: the download stays in the phase it reached. */
  let held: ReturnType<typeof Promise.withResolvers<void>> | null = null;
  const start = async () =>
    startEngine({
      ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
      network: new ReplayNetwork(await loadCassette("wowup-hub")),
      now: () => Date.UTC(2026, 11, 2),
      out,
      launchWorld: idleWorld,
      removableMedia: { root: join(root, "media") },
      prefixRunner: agent.runner,
      installWait: async (ms) => {
        while (held) await held.promise;
        return agent.advance(ms);
      },
    });
  const stateFile = join(data, "state.json");
  const f = {
    engine: (await start()) as Engine,
    agent,
    home,
    data,
    folder,
    clientFolder: join(folder, "_classic_era_"),
    events,
    downloads: () => events.filter((e) => e.event === "install.download").map((e) => e.params as InstallDownload),
    /** The first download event that matches; at once when one already came. */
    until: (match: (download: InstallDownload) => boolean) =>
      new Promise<InstallDownload>((resolve) => {
        const check = () => {
          const seen = f.downloads().find(match);
          if (seen) resolve(seen);
        };
        listeners.push(check);
        check();
      }),
    /** Install WoW's Start (install.run): Classic Era into the WoW folder through the shortcut's Battle.net, waited out until the run ends. */
    install: async () => {
      const runs = () => events.filter((e) => e.event === "install.run").map((e) => e.params as InstallRunState);
      const before = runs().length;
      const asked = await f.engine.call("install.run", { versionUid: "wow_classic_era", folder, lang: "enUS", region: "us", battleNet: APPID });
      expect(asked.error).toBeNull();
      return new Promise<InstallRunState>((resolve) => {
        const check = () => {
          const end = runs().slice(before).find((run) => run.ended !== null);
          if (end) resolve(end);
        };
        listeners.push(check);
        check();
      });
    },
    list: async () => (await f.engine.call("installations.list", {})).installations,
    linked: async () => (await f.engine.call("linkedGames.get", {})) as LinkedGames,
    restart: async (change: (state: StateFile) => void = () => {}) => {
      const state = f.state();
      change(state);
      writeFileSync(stateFile, JSON.stringify(state));
      f.engine = await start();
    },
    state: () => JSON.parse(readFileSync(stateFile, "utf8")) as StateFile,
    hold: () => void (held ??= Promise.withResolvers<void>()),
    release: () => {
      held?.resolve();
      held = null;
    },
    find: async () => (await f.engine.call("installations.detect", {})).installations,
    /** A download that stays in "downloading" until release. */
    downloading: async () => {
      await f.install();
      await f.until((d) => d.phase === "downloading");
      f.hold();
    },
    paused: async () => {
      await f.install();
      await f.until((d) => d.phase === "downloading");
      expect((await f.engine.call("install.pause", {})).error).toBeNull();
    },
    cancel: async () => {
      expect(await f.engine.call("install.cancel", {})).toMatchObject({ result: { download: { phase: "cancelled" } }, error: null });
    },
  };
  return f;
}

interface StateFile {
  installations: Record<string, unknown>[];
  removedInstallations?: Record<string, unknown>[];
  installWowDownload?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

/** A client the player has, not from the download. */
function writeClient(folder: string, executable: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, executable), "MZ");
}

/** The download's client in the list, as 1.7.0's scan put it there, and the download as 1.7.0 saved it. */
function listedBy170(clientFolder: string) {
  return (state: StateFile) => {
    state.installations.push({
      id: "0123456789ab", clientType: WowClientType.ClassicEra, location: clientFolder, label: "_classic_era_", displayName: "Classic Era",
      selected: false, defaultAddonChannelType: 0, source: "detected", autoUpdateEnabled: true, hidden: false, steamGames: [],
    });
    delete state.installWowDownload?.listed;
    delete state.installWowDownload?.filesystem;
  };
}

const ended = (download: InstallDownload) => download.phase === "finished" || download.phase === "handoff";

test("a finished, playable download registers the installation, linked to the Battle.net shortcut, before it reads finished", async () => {
  const f = await fixture();
  expect(await f.list()).toEqual([]);

  expect(await f.install()).toMatchObject({ ended: "started" });
  const last = await f.until(ended);

  const installations = await f.list();
  expect(installations).toHaveLength(1);
  const [installation] = installations as [Installation];
  expect(installation).toMatchObject({
    gameType: "classic_era",
    path: f.clientFolder,
    source: "detected",
    selected: true,
    steamGames: [{ appId: APPID, name: NAME }],
  });
  expect(last).toMatchObject({ phase: "finished", playable: true, error: null, installationId: installation.id });
  const phases = f.downloads().map((d) => d.phase).filter((phase, i, all) => phase !== all[i - 1]);
  expect(phases).toEqual(["starting", "preparing", "downloading", "checking", "registering", "finished"]);
  expect((await f.linked()).games).toEqual([{ appId: APPID, name: NAME, source: "found" }]);

  // The existing events, before "finished": My Addons' list and Steam's linked games follow without a scan.
  const names = f.events.map((e) => e.event);
  const finishedAt = f.events.findIndex((e) => e.event === "install.download" && (e.params as InstallDownload).phase === "finished");
  const changedAt = names.indexOf("installations.changed");
  expect(changedAt).toBeGreaterThan(-1);
  expect(changedAt).toBeLessThan(finishedAt);
  expect((f.events[changedAt]!.params as { installations: Installation[] }).installations).toEqual(installations);
  const linkedAt = names.lastIndexOf("linkedGames.changed");
  expect(linkedAt).toBeLessThan(finishedAt);
  expect((f.events[linkedAt]!.params as LinkedGames).games).toEqual([{ appId: APPID, name: NAME, source: "found" }]);
});

describe("a client whose download isn't finished", () => {
  test("a scan while it runs leaves it out, and the finished download adds it once", async () => {
    const f = await fixture({ writesClient: true, inGames: true });
    await f.downloading();

    expect(await f.find()).toEqual([]);

    f.release();
    const last = await f.until(ended);
    const installations = await f.list();
    expect(installations).toMatchObject([{ id: last.installationId, path: f.clientFolder, steamGames: [{ appId: APPID, name: NAME }] }]);
  });

  test("a scan while it is paused, and the one at engine start, leave it out", async () => {
    const f = await fixture({ writesClient: true, inGames: true });
    await f.paused();

    expect(await f.find()).toEqual([]);
    await f.restart();

    expect(await f.list()).toEqual([]);
    expect(f.state().installWowDownload).toMatchObject({ phase: "paused" });
  });

  test("a scan that finds it through a link leaves it out", async () => {
    const f = await fixture();
    await f.paused();
    const linked = join(f.home, "linked");
    symlinkSync(dirname(f.folder), linked);
    writeClient(join(f.folder, "_retail_"), "Wow.exe");
    await f.restart((state) => void (state.settings = { ...state.settings, customWowPaths: [linked] }));

    expect(await f.find()).toMatchObject([{ path: join(linked, "World of Warcraft/_retail_") }]);
  });

  test("another client in the same WoW folder is added", async () => {
    const f = await fixture({ writesClient: true, inGames: true });
    writeClient(join(f.folder, "_retail_"), "Wow.exe");
    await f.paused();

    expect(await f.find()).toMatchObject([{ gameType: "retail" }]);
  });

  test("an installation in the list before the download stays, also after a cancel removed its files", async () => {
    const f = await fixture({ writesClient: true, inGames: true });
    writeClient(f.clientFolder, "WowClassic.exe");
    const [known] = await f.find();
    // Uninstalled since, outside WoWDeck: the entry waits in the list.
    rmSync(f.clientFolder, { recursive: true });

    await f.paused();
    expect(await f.find()).toMatchObject([{ id: known!.id, availability: "available" }]);
    await f.restart();
    await f.cancel();

    expect(existsSync(f.clientFolder)).toBe(false);
    expect(await f.list()).toMatchObject([{ id: known!.id, availability: "unavailable" }]);
  });

  test("the player's own client that was there before the download stays in the list after a cancel", async () => {
    const f = await fixture({ writesClient: true, inGames: true });
    writeClient(f.clientFolder, "WowClassic.exe");
    const [own] = await f.find();
    await f.paused();

    await f.cancel();

    expect(await f.find()).toMatchObject([{ id: own!.id, availability: "available" }]);
  });
});

describe("after a cancel", () => {
  test("the client isn't in the list, nor added by a scan", async () => {
    const f = await fixture({ writesClient: true, inGames: true });
    await f.downloading();
    await f.find();
    f.release();

    await f.cancel();

    expect(await f.list()).toEqual([]);
    expect(await f.find()).toEqual([]);
  });

  test("an entry 1.7.0's scan added during the download is gone, and isn't a removed installation", async () => {
    const f = await fixture({ writesClient: true, inGames: true });
    await f.paused();
    await f.restart(listedBy170(f.clientFolder));
    expect(await f.list()).toMatchObject([{ id: "0123456789ab", selected: true }]);

    await f.cancel();

    expect(await f.list()).toEqual([]);
    expect(f.state().removedInstallations ?? []).toEqual([]);
    expect(f.events.filter((e) => e.event === "installations.changed").at(-1)!.params).toEqual({ installations: [] });
    // The client the player installs there later is added as any other.
    writeClient(f.clientFolder, "WowClassic.exe");
    expect(await f.find()).toMatchObject([{ path: f.clientFolder }]);
  });
});

describe("adding a folder by hand", () => {
  const unfinished = "WoWDeck is still downloading this WoW client. It's added when the download finishes";

  test("the client a download isn't finished with is refused with a reason, by its own folder, the WoW folder and a link", async () => {
    const f = await fixture();
    await f.paused();
    const link = join(f.home, "classic");
    symlinkSync(f.clientFolder, link);

    await expect(f.engine.call("installations.add", { path: f.clientFolder })).rejects.toThrow(unfinished);
    await expect(f.engine.call("installations.add", { path: f.folder })).rejects.toThrow(unfinished);
    await expect(f.engine.call("installations.add", { path: link, clientType: "classic_era" })).rejects.toThrow(unfinished);
    expect(await f.list()).toEqual([]);
  });

  test("a WoW folder that holds another client too adds that one alone, then is refused", async () => {
    const f = await fixture();
    writeClient(join(f.folder, "_retail_"), "Wow.exe");
    await f.paused();

    expect((await f.engine.call("installations.inspect", { path: f.folder })).found).toMatchObject([{ gameType: "retail" }]);
    const { installations } = await f.engine.call("installations.add", { path: f.folder, displayName: "Main" });
    expect(installations).toMatchObject([{ gameType: "retail", displayName: "Main" }]);
    expect(await f.list()).toHaveLength(1);

    await expect(f.engine.call("installations.add", { path: f.folder })).rejects.toThrow(unfinished);
  });

  test("once the download is cancelled, the client the player has there is added", async () => {
    const f = await fixture();
    await f.paused();
    await f.cancel();
    writeClient(f.clientFolder, "WowClassic.exe");

    expect((await f.engine.call("installations.add", { path: f.clientFolder })).installations).toHaveLength(1);
  });
});

test("an installation 1.7.0's scan added during the download is linked when it finishes, never registered twice", async () => {
  const f = await fixture({ writesClient: true, inGames: true });
  await f.paused();
  await f.restart(listedBy170(f.clientFolder));
  expect((await f.list()).map((i) => i.id)).toEqual(["0123456789ab"]);

  await f.engine.call("install.resume", {});
  const last = await f.until(ended);

  expect(await f.list()).toMatchObject([{ id: "0123456789ab", steamGames: [{ appId: APPID, name: NAME }] }]);
  expect(last.installationId).toBe("0123456789ab");
});

test("a client another Battle.net's cancelled download left there, which WoWDeck may never remove, is added once this download finishes it", async () => {
  const f = await fixture({ writesClient: true, inGames: true });
  await f.restart((state) =>
    Object.assign(state, {
      installWowLeftClients: [
        { appId: APPID + 1, versionUid: "wow_classic_era", wowFolder: f.folder, clientFolder: "_classic_era_", sharedExisted: [], agent: "left", filesLeft: true, filesystem: "unknown" },
      ],
    }),
  );

  await f.install();
  const last = await f.until(ended);

  expect(last.installationId).not.toBeNull();
  expect((await f.find()).map((i) => i.id)).toEqual([last.installationId!]);
});

test("the link outlasts later scans and a restart: detection keeps the download's WoW folder for its shortcut", async () => {
  const f = await fixture();
  await f.install();
  await f.until(ended);

  const detected = (await f.engine.call("installations.detect", {})).installations;
  expect(detected).toHaveLength(1);
  expect(detected[0]!.steamGames).toEqual([{ appId: APPID, name: NAME }]);

  await f.restart();
  const listed = await f.list();
  expect(listed).toHaveLength(1);
  expect(listed[0]!.steamGames).toEqual([{ appId: APPID, name: NAME }]);
  expect((await f.linked()).games).toEqual([{ appId: APPID, name: NAME, source: "found" }]);
});

test("a removed installation in the folder the player just downloaded into comes back", async () => {
  const f = await fixture({ writesClient: true, inGames: true });
  await f.paused();
  await f.restart(listedBy170(f.clientFolder));
  await f.engine.call("installations.remove", { installationId: "0123456789ab" });
  // Find WoW installations brings a removed one back, but not while its client isn't finished.
  expect(await f.find()).toEqual([]);

  await f.engine.call("install.resume", {});
  const last = await f.until(ended);

  expect(last.installationId).toBe("0123456789ab");
  expect((await f.list()).map((i) => i.id)).toEqual(["0123456789ab"]);
});

test("a client detection doesn't recognise is still finished and playable, with no installation", async () => {
  // The Agent writes nothing here, so the WoW folder holds no client to find.
  const f = await fixture({ writesClient: false });
  await f.install();

  const last = await f.until(ended);

  expect(last).toMatchObject({ phase: "finished", playable: true, error: null, installationId: null });
  expect(await f.list()).toEqual([]);
  expect(logged.map((line) => line.startsWith("{") ? JSON.parse(line) : null)).toContainEqual({
    component: "install",
    register: "not_found",
    client: "_classic_era_",
  });
});

test("the engine saves the running download in its state file and reads it back at its next start (#393)", async () => {
  const f = await fixture();
  const stateFile = () => JSON.parse(readFileSync(join(f.data, "state.json"), "utf8")) as { installWowDownload?: unknown };

  await f.install();
  await f.until((d) => d.phase === "downloading");
  expect(stateFile().installWowDownload).toMatchObject({ appId: APPID, versionUid: "wow_classic_era", folder: f.folder, phase: "downloading" });
  await f.engine.call("install.pause", {});
  const paused = await f.until((d) => d.phase === "paused");
  expect(stateFile().installWowDownload).toMatchObject({ phase: "paused", percent: paused.percent });

  await f.restart();
  expect((await f.engine.call("install.downloadState", {})).download).toEqual(paused);

  await f.engine.call("install.cancel", {});
  await f.until((d) => d.phase === "cancelled");
  expect(stateFile()).not.toHaveProperty("installWowDownload");
});
