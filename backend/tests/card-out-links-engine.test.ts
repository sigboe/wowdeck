/**
 * A card's shortcut stays linked while its card is out (#431; GLOSSARY:
 * Linked game, Unavailable installation; ADR 0025). The real engine over a
 * temporary home and media folder, with a card Install WoW set up on this
 * machine: its Battle.net in `WoWDeck/prefix`, Retail in its WoW folder,
 * the card's record and its WoW folder's shortcut in the state file. The
 * shortcut is linked only because detection found the card's installation
 * for it, never through the player's added games. A restart is a new engine
 * over the same home and data folder; the mount watcher and its clock are
 * fakes the test drives (AGENTS.md rule 7).
 */

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import type { LaunchWorld } from "../src/wow/launch/LaunchService";
import { writeProductDb } from "./helpers/productDb";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const APP_ID = 3434826859;
const CARD_ID = "4f3c2a10-8b7e-4d5f-9a21-6c0e1d2b3a4f";
const LAUNCHER = "pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe";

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

type Task = () => void | Promise<void>;

/** Timers that run only when the test advances them. */
function manualTimers() {
  let now = 0;
  const tasks = new Map<Task, number>();
  return {
    clock: {
      setTimeout(task: Task, ms: number) {
        tasks.set(task, now + ms);
        return task;
      },
      clearTimeout(task: unknown) {
        tasks.delete(task as Task);
      },
    },
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...tasks].sort(([, a], [, b]) => a - b)[0];
        if (!next || next[1] > until) break;
        tasks.delete(next[0]);
        now = next[1];
        await next[0]();
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      }
      now = until;
    },
  };
}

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
  const media = join(root, "run/media");
  const userMedia = join(media, "deck");
  const card = join(userMedia, "WoWCard");
  const out = join(root, "WoWCard.out");
  const wowFolder = join(card, "World of Warcraft");
  const prefix = join(card, "WoWDeck/prefix");
  const retail = join(wowFolder, "_retail_");
  mkdirSync(join(retail, "Interface/AddOns"), { recursive: true });
  writeFileSync(join(retail, "Wow.exe"), "");
  mkdirSync(dirname(join(prefix, LAUNCHER)), { recursive: true });
  writeFileSync(join(prefix, LAUNCHER), "MZ");
  writeProductDb(join(prefix, "pfx"), [{ uid: "wow", installPath: `Z:${wowFolder}`, subfolder: "_retail_" }]);
  writeShortcuts(join(home, ".local/share/Steam"), [{
    appId: APP_ID,
    name: "World of Warcraft (WoWCard)",
    exe: join(prefix, LAUNCHER),
    launchOptions: `STEAM_COMPAT_DATA_PATH="${prefix}" %command%`,
  }]);
  mkdirSync(data, { recursive: true });
  writeFileSync(
    join(data, "state.json"),
    JSON.stringify({
      installations: [],
      addons: [],
      settings: {},
      installWowCards: [{ appId: APP_ID, mount: card, cardId: CARD_ID, name: "WoWCard" }],
      installWowFolders: [{ appId: APP_ID, folder: wowFolder }],
    }),
  );
  const timers = manualTimers();
  const watched = new Map<string, (name: string | null) => void>();
  const config: EngineConfig = {
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 6),
    out: () => {},
    launchWorld: idleWorld,
    removableMedia: {
      root: media,
      clock: timers.clock,
      watchDirectory: (path, onChange) => {
        watched.set(path, onChange);
        return { close: () => watched.delete(path) };
      },
    },
  };
  let engine = assembleEngine(config);
  await engine.start();
  let end = () => {};
  let serving: Promise<void> = Promise.resolve();
  const notify = (path: string) => watched.get(dirname(path))?.(basename(path));
  const f = {
    get engine() {
      return engine;
    },
    retail,
    state: () => engine.call("launch.state", { appId: APP_ID }),
    takeOut() {
      renameSync(card, out);
      notify(card);
    },
    async putBack() {
      renameSync(out, card);
      notify(card);
      await timers.advance(5_000);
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
      for (let i = 0; i < 200 && !watched.has(userMedia); i++) await new Promise((r) => setImmediate(r));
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
