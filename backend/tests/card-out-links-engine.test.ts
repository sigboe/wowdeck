/**
 * A card's shortcut stays linked while its card is out (#431; GLOSSARY:
 * Linked game, Unavailable installation; ADR 0025). The real engine over a
 * temporary home and media folder, with a card Install WoW set up on this
 * machine: its Battle.net in `WoWDeck/prefix`, Retail in its WoW folder,
 * the card's record and its WoW folder's shortcut in the state file. The
 * shortcut is linked only because detection found the card's installation
 * for it, never through the player's added games. The card is the shared
 * card fixture. A restart is a new engine over the same home and data
 * folder; the mount watcher and its clock are fakes the test drives
 * (AGENTS.md rule 7).
 */

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import type { LaunchWorld } from "../src/wow/launch/LaunchService";
import { card, mediaWatch } from "./helpers/card";
import { writeProductDb } from "./helpers/productDb";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const APP_ID = 3434826859;

const consoleError = console.error;
const roots: string[] = [];
afterEach(() => {
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Nothing runs: the launch reads only need an observation. */
const idleWorld: LaunchWorld = {
  now: () => 0,
  wait: () => new Promise(() => {}),
  observe: async () => ({ entryRunning: false, renderer: null, gameRunning: "not_running", targetRunning: null }),
  ask: async () => null,
};

/**
 * A card at `<media>/deck/WoWCard` with Retail in its WoW folder, which its
 * Battle.net lists, and a first engine that found it with the card in.
 * `takeOut` and `putBack` move the card's folder the way an unmount and a
 * mount do; `restart` starts a new engine, serving, over the same folders.
 */
async function cardFixture() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-out-links-"));
  roots.push(root);
  // The engine's structured log goes to stderr; these tests read answers, not log lines.
  console.error = () => {};
  const home = join(root, "home/deck");
  const data = join(root, "data");
  const watch = mediaWatch(root);
  const c = card({ root, watch });
  const wowFolder = c.wowFolder;
  // Retail as its Battle.net lists it, found by Wow.exe alone.
  const retail = join(wowFolder, "_retail_");
  mkdirSync(join(retail, "Interface/AddOns"), { recursive: true });
  writeFileSync(join(retail, "Wow.exe"), "");
  writeProductDb(join(c.prefix, "pfx"), [{ uid: "wow", installPath: `Z:${wowFolder}`, subfolder: "_retail_" }]);
  writeShortcuts(join(home, ".local/share/Steam"), [{
    appId: APP_ID,
    name: "World of Warcraft (WoWCard)",
    exe: c.launcher,
    launchOptions: c.launchOptions,
  }]);
  mkdirSync(data, { recursive: true });
  writeFileSync(
    join(data, "state.json"),
    JSON.stringify({
      installations: [],
      addons: [],
      settings: {},
      installWowCards: [c.record(APP_ID, "WoWCard")],
      installWowFolders: [{ appId: APP_ID, folder: wowFolder }],
    }),
  );
  const config: EngineConfig = {
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 6),
    out: () => {},
    launchWorld: idleWorld,
    removableMedia: watch.removableMedia,
  };
  let engine = assembleEngine(config);
  await engine.start();
  let end = () => {};
  let serving: Promise<void> = Promise.resolve();
  const f = {
    get engine() {
      return engine;
    },
    retail,
    state: () => engine.call("launch.state", { appId: APP_ID }),
    takeOut() {
      c.unmount();
    },
    async putBack() {
      c.mountAt();
      await watch.advance(5_000);
    },
    /** A new engine over the same home and data folder, serving: a plugin reload or a reboot. */
    async restart() {
      await f.close();
      engine = assembleEngine(config);
      await engine.start();
      let ended!: () => void;
      const done = new Promise<void>((resolve) => (ended = resolve));
      end = ended;
      serving = engine.serve((async function* () { await done; })());
      // The watch looks at the media folder before it watches it.
      await watch.ready(c.userMedia);
    },
    async close() {
      end();
      await serving;
    },
  };
  return f;
}

test("with the card in, detection links the card's shortcut and Play has its launch state", async () => {
  const f = await cardFixture();

  expect((await f.state()).state?.target).toMatchObject({ kind: "battlenet" });
});

test("after a restart with the card out, the card's shortcut names the card to insert", async () => {
  const f = await cardFixture();
  try {
    f.takeOut();
    await f.restart();

    expect(await f.state()).toEqual({ state: null, cardOut: { name: "WoWCard" } });
  } finally {
    await f.close();
  }
});

test("after a restart with the card out, mounting the card gives Play its launch state again, with no scan", async () => {
  const f = await cardFixture();
  try {
    f.takeOut();
    await f.restart();
    await f.putBack();

    expect(await f.state()).toMatchObject({ state: { target: { kind: "battlenet" } } });
  } finally {
    await f.close();
  }
});

test("an installation unavailable at a scan keeps its linked games", async () => {
  const f = await cardFixture();
  f.takeOut();

  const { installations } = await f.engine.call("installations.detect", {});

  expect(installations.map((i) => [i.path, i.availability, i.steamGames])).toEqual([
    [f.retail, "notInserted", [{ appId: APP_ID, name: "World of Warcraft (WoWCard)" }]],
  ]);
  expect(await f.state()).toEqual({ state: null, cardOut: { name: "WoWCard" } });
});

test("an installation that can be reached but is no longer found loses its linked games", async () => {
  const f = await cardFixture();
  // Only addon data is left: detection doesn't register the folder, which is still there.
  rmSync(join(f.retail, "Wow.exe"));

  const { installations } = await f.engine.call("installations.detect", {});

  expect(installations.map((i) => [i.path, i.availability, i.steamGames])).toEqual([[f.retail, "available", []]]);
  expect(await f.state()).toEqual({ state: null });
});
