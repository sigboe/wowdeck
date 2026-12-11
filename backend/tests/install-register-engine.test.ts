/**
 * Install WoW's registration (InstallDownload "registering"): once the
 * downloaded client is playable, Find WoW's detection registers it from the
 * WoW folder, linked to the Battle.net shortcut the download ran in, before
 * the download reads "finished". The real engine, assembled in-process over
 * a temp home with Steam's shortcuts.vdf and the fake Agent replaying
 * Classic Era's download recorded on kaptan (spike #366): no Wine, no
 * network, no wall clock (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineEvent, InstallDownload, Installation, InstallRunState, LinkedGames } from "../src/api/contracts";
import { configFromEnv, startEngine, type Engine } from "../src/engine";
import type { LaunchWorld } from "../src/wow/launch/LaunchService";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { writeShortcuts } from "./helpers/steamShortcuts";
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
  const start = async () =>
    startEngine({
      ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
      network: new ReplayNetwork(await loadCassette("wowup-hub")),
      now: () => Date.UTC(2026, 11, 2),
      out,
      launchWorld: idleWorld,
      removableMedia: { root: join(root, "media") },
      prefixRunner: agent.runner,
      installWait: (ms) => agent.advance(ms),
    });
  const f = {
    engine: (await start()) as Engine,
    agent,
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
    restart: async () => {
      f.engine = await start();
    },
  };
  return f;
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

test("an installation Find WoW already registered during the download is linked, never registered twice", async () => {
  const f = await fixture({ writesClient: true, inGames: true });
  await f.install();
  await f.until((d) => d.phase === "downloading");
  // Spike #366 step 9: Find WoW mid-download finds the client folder, linked to nothing here.
  const found = (await f.engine.call("installations.detect", {})).installations;
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ path: f.clientFolder, steamGames: [] });

  const last = await f.until(ended);

  const installations = await f.list();
  expect(installations).toHaveLength(1);
  expect(installations[0]).toMatchObject({ id: found[0]!.id, steamGames: [{ appId: APPID, name: NAME }] });
  expect(last.installationId).toBe(found[0]!.id);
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
  await f.install();
  await f.until((d) => d.phase === "downloading");
  const [found] = (await f.engine.call("installations.detect", {})).installations;
  await f.engine.call("installations.remove", { installationId: found!.id });
  expect(await f.list()).toEqual([]);

  const last = await f.until(ended);

  expect(last.installationId).toBe(found!.id);
  expect((await f.list()).map((i) => i.id)).toEqual([found!.id]);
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
