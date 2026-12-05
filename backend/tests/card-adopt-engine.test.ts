/**
 * Adopt, engine side (GLOSSARY: Adopt; ADR 0021, 0025): the cards with
 * WoWDeck's marker this machine hasn't adopted (install.adoptable), the
 * record and the link once the frontend created the card's shortcut
 * (install.adopt), and the `install.adoptable` event after a mount. The
 * real engine over a temporary home, Steam folder and media folder: the
 * card is a folder there, with Battle.net's prefix, the marker and a WoW
 * client as Install WoW leaves them on another machine.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { AdoptableCard, RpcEvent } from "../src/api/contracts";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const CARD_ID = "5f0c1d2e-8a4b-4c6d-9e7f-0a1b2c3d4e5f";
const APP_ID = 3434826859;
/** Another machine's card name falls back to its device kind: the fixture's mount isn't in the mount table. */
const NAME = "USB drive";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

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

interface CardSetup {
  /** The marker as written, or extra fields over a valid one; null: no marker. */
  marker?: Record<string, unknown> | null;
  /** This machine's record of the card (installWowCards), as Install WoW or an earlier adopt left it. */
  record?: { appId: number; mount: string; cardId: string; name: string };
  droidDeck?: boolean;
  /** Start with no card in; `insert` mounts it. */
  out?: boolean;
}

/**
 * A card set up by Install WoW on another machine, at
 * `<media>/deck/WoWCard`: Battle.net in `WoWDeck/prefix`, Retail in
 * `World of Warcraft` and the marker beside it. The engine serving, its
 * media folder watched by a fake the test drives.
 */
async function cardFixture(setup: CardSetup = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-adopt-"));
  roots.push(root);
  const home = join(root, "home/deck");
  const steam = join(home, ".local/share/Steam");
  const data = join(root, "data");
  const media = join(root, "run/media");
  const userMedia = join(media, "deck");
  const card = join(userMedia, "WoWCard");
  const wowFolder = join(card, "World of Warcraft");
  const prefix = join(card, "WoWDeck/prefix");
  const write = (at: string) => {
    const battleNet = join(at, "WoWDeck/prefix/pfx/drive_c/Program Files (x86)/Battle.net");
    mkdirSync(battleNet, { recursive: true });
    writeFileSync(join(battleNet, "Battle.net Launcher.exe"), "MZ");
    const retail = join(at, "World of Warcraft/_retail_");
    mkdirSync(join(retail, "Interface/AddOns/RetailOnly"), { recursive: true });
    writeFileSync(join(retail, "Interface/AddOns/RetailOnly/RetailOnly.toc"), "## Title: RetailOnly\n## Interface: 110002\n");
    writeFileSync(join(retail, ".flavor.info"), "Product Flavor!STRING:0\nwow\n");
    writeFileSync(join(at, "World of Warcraft/.build.info"), "Product!STRING:0|Version!STRING:0\nwow|11.0.2\n");
    if (setup.marker !== null) {
      writeFileSync(
        join(at, "World of Warcraft/wowdeck.json"),
        JSON.stringify({ branding: "world-of-warcraft-classic", artworkSet: "horde", prefix: "../WoWDeck/prefix", cardId: CARD_ID, ...setup.marker }),
      );
    }
  };
  const away = join(root, "away");
  write(setup.out ? away : card);
  mkdirSync(userMedia, { recursive: true });
  mkdirSync(steam, { recursive: true });
  mkdirSync(data, { recursive: true });
  if (setup.record) {
    writeFileSync(join(data, "state.json"), JSON.stringify({ installations: [], addons: [], settings: {}, installWowCards: [setup.record] }));
  }
  const system = join(root, "system");
  mkdirSync(join(system, "usr/local/bin"), { recursive: true });
  if (setup.droidDeck) {
    writeFileSync(join(system, "usr/local/bin/droiddeck-store-launch"), "#!/bin/sh\n");
    chmodSync(join(system, "usr/local/bin/droiddeck-store-launch"), 0o755);
  }
  const timers = manualTimers();
  const watched = new Map<string, (name: string | null) => void>();
  const events: RpcEvent[] = [];
  const config: EngineConfig = {
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    systemRoot: system,
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 5),
    out: (line) => {
      const message = JSON.parse(line) as RpcEvent;
      if ("event" in message) events.push(message);
    },
    removableMedia: {
      root: media,
      clock: timers.clock,
      watchDirectory: (path, onChange) => {
        watched.set(path, onChange);
        return { close: () => watched.delete(path) };
      },
    },
  };
  const engine = assembleEngine(config);
  await engine.start();
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const serving = engine.serve((async function* () { await ended; })());
  for (let i = 0; i < 200 && !watched.has(userMedia); i++) await new Promise((r) => setImmediate(r));
  return {
    engine,
    root,
    steam,
    data,
    card,
    wowFolder,
    prefix,
    events,
    launchOptions: `STEAM_COMPAT_DATA_PATH="${prefix}" %command%`,
    /** Steam saved the shortcut the frontend created for the card. */
    saveShortcut(launchOptions = `STEAM_COMPAT_DATA_PATH="${prefix}" %command%`) {
      const battleNet = join(prefix, "pfx/drive_c/Program Files (x86)/Battle.net");
      writeShortcuts(steam, [{ appId: APP_ID, name: "World of Warcraft", exe: join(battleNet, "Battle.net Launcher.exe"), startDir: battleNet, launchOptions }]);
    },
    /** Mount the card, as udisks does, and let the watch's checks run. */
    async insert() {
      mkdirSync(dirname(card), { recursive: true });
      write(card);
      watched.get(dirname(card))?.(basename(card));
      await timers.advance(10_000);
    },
    state: () => JSON.parse(readFileSync(join(data, "state.json"), "utf8")),
    async stop() {
      end();
      await serving;
    },
  };
}

const adoptable = (f: { wowFolder: string }, extra: Partial<AdoptableCard> = {}): AdoptableCard => ({
  cardId: CARD_ID,
  folder: f.wowFolder,
  name: NAME,
  branding: { branding: "world-of-warcraft-classic", set: "horde" },
  writable: true,
  ...extra,
});

describe("install.adoptable", () => {
  test("lists a card with WoWDeck's marker and no record on this machine, with the marker's branding", async () => {
    const f = await cardFixture();

    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [adoptable(f)] });
    await f.stop();
  });

  test("leaves out a card without WoWDeck's marker: one set up by hand or by another tool", async () => {
    const f = await cardFixture({ marker: null });

    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
    await f.stop();
  });

  test("leaves out a card whose marker isn't one, or names a prefix off the card", async () => {
    for (const marker of [{ cardId: "not-a-card-id" }, { branding: "diablo" }, { prefix: "../../../../../elsewhere" }]) {
      const f = await cardFixture({ marker });
      expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
      await f.stop();
    }
  });

  test("leaves out a card this machine already recorded, through Install WoW or an earlier adopt, at any mount path", async () => {
    for (const mount of ["/run/media/deck/WoWCard", "/run/media/deck/OldLabel"]) {
      const f = await cardFixture({ record: { appId: 2596113170, mount, cardId: CARD_ID, name: "WoWCard" } });
      expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
      await f.stop();
    }
  });

  test("says when the user can't write to the card's prefix", async () => {
    const f = await cardFixture();
    chmodSync(join(f.prefix, "pfx"), 0o555);

    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [adoptable(f, { writable: false })] });
    chmodSync(join(f.prefix, "pfx"), 0o755);
    await f.stop();
  });

  test("is empty on DroidDeck, which never adopts", async () => {
    const f = await cardFixture({ droidDeck: true });

    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
    await f.stop();
  });
});

describe("install.launcher for an adoptable card", () => {
  test("points the shortcut at Battle.net in the card's prefix, with the launch option that names it", async () => {
    const f = await cardFixture();
    const battleNet = join(f.prefix, "pfx/drive_c/Program Files (x86)/Battle.net");

    expect(await f.engine.call("install.launcher", { appId: APP_ID, card: f.wowFolder })).toEqual({
      result: { exe: join(battleNet, "Battle.net Launcher.exe"), startDir: battleNet, launchOptions: f.launchOptions },
      error: null,
    });
    await f.stop();
  });

  test("refuses a card whose prefix the user can't write", async () => {
    const f = await cardFixture();
    chmodSync(join(f.prefix, "pfx"), 0o555);

    expect((await f.engine.call("install.launcher", { appId: APP_ID, card: f.wowFolder })).error?.code).toBe("not_a_card");
    chmodSync(join(f.prefix, "pfx"), 0o755);
    await f.stop();
  });
});

describe("install.adopt", () => {
  test("records the card with its shortcut and links the card's WoW folder to it; the card isn't adoptable after", async () => {
    const f = await cardFixture();
    f.saveShortcut();

    expect(await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder })).toEqual({
      result: { appId: APP_ID },
      error: null,
    });
    expect(f.state().installWowCards).toEqual([{ appId: APP_ID, mount: f.card, cardId: CARD_ID, name: NAME }]);
    // The card's Retail installation is linked to the shortcut: a linked game, found by detection.
    const linked = await f.engine.call("linkedGames.get", {});
    expect(linked.games).toEqual([{ appId: APP_ID, name: "World of Warcraft", source: "found" }]);
    expect(f.events.some((event) => event.event === "installations.changed")).toBe(true);
    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
    await f.stop();
  });

  const refused: [string, CardSetup, (f: Awaited<ReturnType<typeof cardFixture>>) => void, string][] = [
    ["a card this machine already recorded", { record: { appId: 2596113170, mount: "/run/media/deck/WoWCard", cardId: CARD_ID, name: "WoWCard" } }, (f) => f.saveShortcut(), "not_adoptable"],
    ["a card without the marker", { marker: null }, (f) => f.saveShortcut(), "not_adoptable"],
    ["a card whose prefix the user can't write", {}, (f) => { f.saveShortcut(); chmodSync(join(f.prefix, "pfx"), 0o555); }, "not_adoptable"],
    ["a shortcut Steam didn't save", {}, () => {}, "shortcut_missing"],
    ["a shortcut without the card's launch option", {}, (f) => f.saveShortcut(""), "shortcut_missing"],
    ["DroidDeck", { droidDeck: true }, (f) => f.saveShortcut(), "not_on_droiddeck"],
  ];
  for (const [what, setup, arrange, code] of refused) {
    test(`refuses ${what}, and records nothing`, async () => {
      const f = await cardFixture(setup);
      arrange(f);
      const before = JSON.stringify(f.state().installWowCards ?? null);

      expect((await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder })).error?.code).toBe(code);
      expect(JSON.stringify(f.state().installWowCards ?? null)).toBe(before);
      expect((await f.engine.call("linkedGames.get", {})).games).toEqual([]);
      chmodSync(join(f.prefix, "pfx"), 0o755);
      await f.stop();
    });
  }
});

describe("a card inserted", () => {
  const adoptableEvents = (f: { events: RpcEvent[] }) => f.events.filter((event) => event.event === "install.adoptable");

  test("with the marker and no record here: install.adoptable names it, once the mount settled", async () => {
    const f = await cardFixture({ out: true });
    expect(adoptableEvents(f)).toEqual([]);

    await f.insert();

    expect(adoptableEvents(f).map((event) => event.params)).toContainEqual({ cards: [adoptable(f)] });
    await f.stop();
  });

  const silent: [string, CardSetup][] = [
    ["a card this machine already recorded", { out: true, record: { appId: 2596113170, mount: "/run/media/deck/WoWCard", cardId: CARD_ID, name: "WoWCard" } }],
    ["a card without the marker", { out: true, marker: null }],
    ["any card on DroidDeck", { out: true, droidDeck: true }],
  ];
  for (const [what, setup] of silent) {
    test(`${what}: nothing to adopt is announced`, async () => {
      const f = await cardFixture(setup);

      await f.insert();

      expect(adoptableEvents(f)).toEqual([]);
      await f.stop();
    });
  }
});
