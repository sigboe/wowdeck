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
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import type { AdoptableCard, RpcEvent } from "../src/api/contracts";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import type { ProtonRun, RunOutcome } from "../src/wow/install/PrefixRunner";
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
  /**
   * Where on the card the WoW folder is, when the player picked it through
   * Custom: the card's Battle.net names it as its DefaultInstallPath.
   */
  wowAt?: string;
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
  const wowAt = setup.wowAt ?? "World of Warcraft";
  const wowFolder = join(card, wowAt);
  const prefix = join(card, "WoWDeck/prefix");
  const write = (at: string) => {
    const battleNet = join(at, "WoWDeck/prefix/pfx/drive_c/Program Files (x86)/Battle.net");
    mkdirSync(battleNet, { recursive: true });
    writeFileSync(join(battleNet, "Battle.net Launcher.exe"), "MZ");
    if (setup.wowAt) {
      const config = join(at, "WoWDeck/prefix/pfx/drive_c/users/steamuser/AppData/Roaming/Battle.net/Battle.net.config");
      mkdirSync(dirname(config), { recursive: true });
      writeFileSync(config, JSON.stringify({ Client: { Install: { DefaultInstallPath: `W:/${setup.wowAt}` } } }));
    }
    const retail = join(at, wowAt, "_retail_");
    mkdirSync(join(retail, "Interface/AddOns/RetailOnly"), { recursive: true });
    writeFileSync(join(retail, "Interface/AddOns/RetailOnly/RetailOnly.toc"), "## Title: RetailOnly\n## Interface: 110002\n");
    writeFileSync(join(retail, ".flavor.info"), "Product Flavor!STRING:0\nwow\n");
    writeFileSync(join(at, wowAt, ".build.info"), "Product!STRING:0|Version!STRING:0\nwow|11.0.2\n");
    if (setup.marker !== null) {
      writeFileSync(
        join(at, wowAt, "wowdeck.json"),
        JSON.stringify({ branding: "world-of-warcraft-classic", artworkSet: "horde", prefix: relative(join(at, wowAt), join(at, "WoWDeck/prefix")), cardId: CARD_ID, ...setup.marker }),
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
  // Proton stands in: each run waits until the test ends it (`finishRun`).
  const runs: ProtonRun[] = [];
  const ends: ((outcome: RunOutcome) => void)[] = [];
  const config: EngineConfig = {
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    systemRoot: system,
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 5),
    prefixRunner: {
      run: (run) => {
        runs.push(run);
        return new Promise((resolve) => ends.push(resolve));
      },
      processes: async () => [],
      stop: async () => {},
    },
    installWait: async () => {},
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
  /** One engine over the fixture's folders, serving until `stop`. */
  async function boot() {
    const engine = assembleEngine(config);
    await engine.start();
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    const serving = engine.serve((async function* () { await ended; })());
    for (let i = 0; i < 200 && !watched.has(userMedia); i++) await new Promise((r) => setImmediate(r));
    return { engine, stop: async () => { end(); await serving; } };
  }
  let running = await boot();
  return {
    get engine() {
      return running.engine;
    },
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
    /** Every Proton run the engine started, oldest first. */
    runs,
    /** End the oldest Proton run still going, and let the engine take it. */
    async finishRun(outcome: RunOutcome = { status: "exited", code: 0 }) {
      const end = ends.shift();
      if (!end) throw new Error("no Proton run is going");
      end(outcome);
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    },
    /**
     * Unmount the card and mount it again at `<media>/deck/<label>`, as a
     * relabel does: the watch sees the old folder go and the new one come.
     * `tell: false` moves it with no event, as while the engine was stopped.
     */
    async relabel(label: string, { tell = true } = {}) {
      const to = join(dirname(card), label);
      renameSync(card, to);
      if (tell) {
        watched.get(dirname(card))?.(basename(card));
        watched.get(dirname(card))?.(label);
        await timers.advance(10_000);
      }
      return to;
    },
    /** Take the card out, as an unmount does, without a mount watch firing. */
    pull() {
      rmSync(card, { recursive: true, force: true });
    },
    /**
     * Stop the engine, as a plugin reload does, and start a new one over the
     * same folders; `edit` changes the state file in between.
     */
    async restart(edit?: (state: Record<string, unknown>) => void) {
      await running.stop();
      if (edit) {
        const state = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
        edit(state);
        writeFileSync(join(data, "state.json"), JSON.stringify(state));
      }
      running = await boot();
    },
    async stop() {
      await running.stop();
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

describe("the adopted card's Battle.net getting ready", () => {
  type Fixture = Awaited<ReturnType<typeof cardFixture>>;
  const gettingReadyEvents = (f: Fixture) =>
    f.events.filter((event) => event.event === "install.cardsGettingReady").map((event) => event.params);
  /** Proton's prefix setup in the card's prefix: on a new machine, Proton and Wine re-sync it. */
  const prefixSetup = (f: Fixture): ProtonRun => ({ compatData: f.prefix, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] });
  async function adopted(setup: CardSetup = {}) {
    const f = await cardFixture(setup);
    f.saveShortcut();
    expect((await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder })).error).toBeNull();
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    return f;
  }

  test("starts Proton's prefix setup in the card's prefix right after adopt, and says so until it ends", async () => {
    const f = await adopted();

    expect(f.runs).toEqual([prefixSetup(f)]);
    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [{ appId: APP_ID, name: NAME }] });
    expect(gettingReadyEvents(f)).toEqual([{ cards: [{ appId: APP_ID, name: NAME }] }]);
    // Play starts nothing meanwhile: it names the card being made ready.
    expect(await f.engine.call("launch.state", { appId: APP_ID })).toEqual({ state: null, gettingReady: { name: NAME } });
    expect(await f.engine.call("launch.start", { appId: APP_ID, canStartSteam: true })).toEqual({ state: null });

    await f.finishRun();

    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [] });
    expect(gettingReadyEvents(f).at(-1)).toEqual({ cards: [] });
    expect((await f.engine.call("launch.state", { appId: APP_ID })).gettingReady).toBeUndefined();
    await f.stop();
  });

  test("a setup that fails leaves the shortcut in place: the card stays recorded and linked, and Play is no longer held", async () => {
    for (const outcome of [{ status: "exited", code: 1 }, { status: "runtime_missing" }] as RunOutcome[]) {
      const f = await adopted();

      await f.finishRun(outcome);

      expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [] });
      expect(gettingReadyEvents(f).at(-1)).toEqual({ cards: [] });
      expect(f.state().installWowCards).toEqual([{ appId: APP_ID, mount: f.card, cardId: CARD_ID, name: NAME }]);
      expect((await f.engine.call("linkedGames.get", {})).games).toEqual([{ appId: APP_ID, name: "World of Warcraft", source: "found" }]);
      expect((await f.engine.call("launch.state", { appId: APP_ID })).gettingReady).toBeUndefined();
      await f.stop();
    }
  });

  test("an engine restart mid-setup runs the setup again and still says the card is getting ready", async () => {
    const f = await adopted();

    await f.restart();

    expect(f.runs).toEqual([prefixSetup(f), prefixSetup(f)]);
    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [{ appId: APP_ID, name: NAME }] });
    // The first engine's run ended with it; the second's is the one that counts.
    await f.finishRun({ status: "exited", code: 143 });
    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [{ appId: APP_ID, name: NAME }] });
    await f.finishRun();
    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [] });

    // Done is done: the next engine starts nothing.
    await f.restart();
    expect(f.runs.length).toBe(2);
    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [] });
    await f.stop();
  });

  test("an engine that restarts with the card out drops the setup: the first Play re-syncs as Steam would", async () => {
    const f = await adopted();
    f.pull();

    await f.restart();

    expect(f.runs).toEqual([prefixSetup(f)]);
    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [] });
    await f.stop();
  });

  test("registers the card's prefix for the Agent helper, as Install WoW does for a prefix it made", async () => {
    const f = await cardFixture();
    f.saveShortcut();
    expect((await f.engine.call("install.agentStart", { appId: APP_ID })).error?.code).toBe("unknown_prefix");

    await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder });

    expect((await f.engine.call("install.agentStart", { appId: APP_ID })).error?.code).not.toBe("unknown_prefix");
    await f.stop();
  });
});

describe("an adopted card at a new mount path", () => {
  type Fixture = Awaited<ReturnType<typeof cardFixture>>;
  const ADDON_ID = "managed-retail-only";
  /** The card adopted here, its Battle.net ready, and its RetailOnly managed from WoWUp Hub, as an install leaves it. */
  async function adoptedHere(): Promise<Fixture & { retail: string }> {
    const f = await cardFixture();
    f.saveShortcut();
    expect((await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder })).error).toBeNull();
    await f.finishRun();
    const { installations } = await f.engine.call("installations.list", {});
    expect(installations.map((i) => i.path)).toEqual([join(f.wowFolder, "_retail_")]);
    const retail = installations[0]!.id;
    await f.restart((state) => {
      (state.addons as unknown[]).push({
        id: ADDON_ID,
        name: "RetailOnly",
        installationId: retail,
        providerName: "WowUpHub",
        externalId: "1",
        installedVersion: "1.0.0",
        installedFolders: "RetailOnly",
        installedFolderList: ["RetailOnly"],
        channelType: 0,
        isIgnored: false,
        isLoadOnDemand: false,
      });
    });
    return Object.assign(f, { retail });
  }

  test("keeps its installations, their ids, addon records and link, at the new path, with nothing left behind", async () => {
    const f = await adoptedHere();

    const moved = await f.relabel("Relabelled");

    const { installations } = await f.engine.call("installations.list", {});
    expect(installations.map((i) => [i.id, i.path, i.availability])).toEqual([
      [f.retail, join(moved, "World of Warcraft/_retail_"), "available"],
    ]);
    const { addons } = await f.engine.call("addons.list", { installationId: f.retail });
    expect(addons.map((addon) => [addon.id, addon.providerId, addon.version])).toEqual([[ADDON_ID, "WowUpHub", "1.0.0"]]);
    expect((await f.engine.call("linkedGames.get", {})).games).toEqual([{ appId: APP_ID, name: "World of Warcraft", source: "found" }]);
    // Find WoW installations finds the same installation, not a second one.
    const found = await f.engine.call("installations.detect", {});
    expect(found.installations.map((i) => [i.id, i.path])).toEqual([[f.retail, join(moved, "World of Warcraft/_retail_")]]);
    expect(f.state().installWowCards).toEqual([{ appId: APP_ID, mount: moved, cardId: CARD_ID, name: NAME }]);
    expect(f.state().installWowFolders).toEqual([{ appId: APP_ID, folder: join(moved, "World of Warcraft") }]);
    // Known here: never adopted a second time.
    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
    await f.stop();
  });

  const movedCard = (mount: string) => {
    const battleNet = join(mount, "WoWDeck/prefix/pfx/drive_c/Program Files (x86)/Battle.net");
    return {
      appId: APP_ID,
      name: NAME,
      exe: join(battleNet, "Battle.net Launcher.exe"),
      startDir: battleNet,
      launchOptions: `STEAM_COMPAT_DATA_PATH="${join(mount, "WoWDeck/prefix")}" %command%`,
    };
  };

  test("names its shortcut to point at the new path, after the mount and until Steam saved it; adds no shortcut", async () => {
    const f = await adoptedHere();
    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [] });

    const moved = await f.relabel("Relabelled");

    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [movedCard(moved)] });
    const named = f.events.filter((event) => event.event === "install.cardsMoved").map((event) => event.params);
    expect(named.length).toBeGreaterThan(0);
    for (const params of named) expect(params).toEqual({ cards: [movedCard(moved)] });
    expect(f.events.some((event) => event.event === "install.adoptable")).toBe(false);
    // The card is in: Play doesn't ask for it.
    expect((await f.engine.call("launch.state", { appId: APP_ID })).cardOut).toBeUndefined();

    // Steam saved the rewritten shortcut: nothing more to point.
    const { launchOptions, exe, startDir } = movedCard(moved);
    writeShortcuts(f.steam, [{ appId: APP_ID, name: "World of Warcraft", exe, startDir, launchOptions }]);
    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [] });
    await f.stop();
  });

  test("launch options the player added stay: only the card's prefix in them follows the card", async () => {
    const f = await adoptedHere();
    const own = (prefix: string) => `DXVK_HUD=1 STEAM_COMPAT_DATA_PATH="${prefix}" gamemoderun %command% -console`;
    const saveWith = (mount: string) => {
      const { exe, startDir } = movedCard(mount);
      writeShortcuts(f.steam, [{ appId: APP_ID, name: "World of Warcraft", exe, startDir, launchOptions: own(join(mount, "WoWDeck/prefix")) }]);
    };
    saveWith(f.card);
    // Still at its path: the player's own options aren't a move.
    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [] });

    const moved = await f.relabel("Relabelled");

    expect(await f.engine.call("install.cardsMoved", {})).toEqual({
      cards: [{ ...movedCard(moved), launchOptions: own(join(moved, "WoWDeck/prefix")) }],
    });
    saveWith(moved);
    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [] });
    await f.stop();
  });

  test("a shortcut the player removed isn't named: it stays removed", async () => {
    const f = await adoptedHere();
    writeShortcuts(f.steam, []);

    await f.relabel("Relabelled");

    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [] });
    await f.stop();
  });

  test("relabelled while no engine ran: the next engine moves it before its first scan", async () => {
    const f = await adoptedHere();
    await f.stop();
    const moved = await f.relabel("Relabelled", { tell: false });

    await f.restart();

    const { installations } = await f.engine.call("installations.list", {});
    expect(installations.map((i) => [i.id, i.path, i.availability])).toEqual([
      [f.retail, join(moved, "World of Warcraft/_retail_"), "available"],
    ]);
    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [movedCard(moved)] });
    await f.stop();
  });

  test("an installation the player removed moves too: it stays removed, and Find WoW brings it back with its id", async () => {
    const f = await adoptedHere();
    await f.engine.call("installations.remove", { installationId: f.retail });

    const moved = await f.relabel("Relabelled");
    // The startup scan leaves it out.
    await f.restart();
    expect((await f.engine.call("installations.list", {})).installations).toEqual([]);

    const found = await f.engine.call("installations.detect", {});
    expect(found.installations.map((i) => [i.id, i.path])).toEqual([[f.retail, join(moved, "World of Warcraft/_retail_")]]);
    await f.stop();
  });

  test("a card id in at two mount paths at once (a copied card) moves nothing", async () => {
    const f = await adoptedHere();
    cpSync(f.card, join(dirname(f.card), "Copy"), { recursive: true });

    await f.relabel("Relabelled");

    expect(f.state().installWowCards).toEqual([{ appId: APP_ID, mount: f.card, cardId: CARD_ID, name: NAME }]);
    expect((await f.engine.call("installations.list", {})).installations.map((i) => i.id)).toContain(f.retail);
    await f.stop();
  });
});

describe("a card whose WoW folder the player picked elsewhere on it (Custom)", () => {
  const AT = "Games/WoW";

  test("is adopted from the folder its Battle.net installs into, and its installation is linked", async () => {
    const f = await cardFixture({ wowAt: AT });

    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [adoptable(f)] });
    f.saveShortcut();
    expect((await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder })).error).toBeNull();

    expect(f.state().installWowFolders).toEqual([{ appId: APP_ID, folder: join(f.card, AT) }]);
    const { installations } = await f.engine.call("installations.list", {});
    expect(installations.map((i) => i.path)).toEqual([join(f.card, AT, "_retail_")]);
    await f.stop();
  });

  test("moves with its card to a new mount path, keeping its installation's id", async () => {
    const f = await cardFixture({ wowAt: AT });
    f.saveShortcut();
    await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder });
    await f.finishRun();
    const [before] = (await f.engine.call("installations.list", {})).installations;

    const moved = await f.relabel("Relabelled");

    const { installations } = await f.engine.call("installations.list", {});
    expect(installations.map((i) => [i.id, i.path, i.availability])).toEqual([[before!.id, join(moved, AT, "_retail_"), "available"]]);
    expect(f.state().installWowFolders).toEqual([{ appId: APP_ID, folder: join(moved, AT) }]);
    expect(f.state().installWowCards).toEqual([{ appId: APP_ID, mount: moved, cardId: CARD_ID, name: NAME }]);
    await f.stop();
  });

  test("a DefaultInstallPath that leads off the card finds no WoW folder: the card isn't adopted", async () => {
    const f = await cardFixture({ wowAt: "../Elsewhere" });

    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
    await f.stop();
  });
});

describe("an adopted shortcut the player removed", () => {
  type Fixture = Awaited<ReturnType<typeof cardFixture>>;
  /** The shortcut Find WoW recreates: Steam hands out a new app id. */
  const NEW_APP_ID = 3971243381;
  /** The card adopted here, its Battle.net ready, then its shortcut removed in Steam. */
  async function removedHere(): Promise<Fixture> {
    const f = await cardFixture();
    f.saveShortcut();
    expect((await f.engine.call("install.adopt", { appId: APP_ID, card: f.wowFolder })).error).toBeNull();
    await f.finishRun();
    writeShortcuts(f.steam, []);
    return f;
  }
  /** Steam saved the shortcut the frontend created again for the card, under `appId`. */
  const saveAgain = (f: Fixture, appId = NEW_APP_ID) => {
    const battleNet = join(f.prefix, "pfx/drive_c/Program Files (x86)/Battle.net");
    writeShortcuts(f.steam, [{ appId, name: "World of Warcraft", exe: join(battleNet, "Battle.net Launcher.exe"), startDir: battleNet, launchOptions: f.launchOptions }]);
  };

  test("stays removed across reinserts and engine restarts: nothing adoptable is listed or announced", async () => {
    const f = await removedHere();

    f.pull();
    await f.insert();
    await f.restart();
    await f.insert();

    expect(await f.engine.call("install.adoptable", {})).toEqual({ cards: [] });
    expect(f.events.some((event) => event.event === "install.adoptable")).toBe(false);
    await f.stop();
  });

  test("Find WoW installations lists it, and only while its shortcut is gone", async () => {
    const f = await removedHere();
    await f.restart();

    expect(await f.engine.call("install.adoptable", { findWow: true })).toEqual({ cards: [adoptable(f)] });
    f.saveShortcut();
    expect(await f.engine.call("install.adoptable", { findWow: true })).toEqual({ cards: [] });
    await f.stop();
  });

  test("install.launcher points Find WoW's new shortcut into the card's prefix", async () => {
    const f = await removedHere();

    expect((await f.engine.call("install.launcher", { appId: NEW_APP_ID, card: f.wowFolder })).result?.launchOptions).toBe(f.launchOptions);
    await f.stop();
  });

  test("install.adopt takes it back only for Find WoW", async () => {
    const f = await removedHere();
    saveAgain(f);

    expect((await f.engine.call("install.adopt", { appId: NEW_APP_ID, card: f.wowFolder })).error?.code).toBe("not_adoptable");
    expect(f.state().installWowCards).toEqual([{ appId: APP_ID, mount: f.card, cardId: CARD_ID, name: NAME }]);
    await f.stop();
  });

  test("with Find WoW, the new shortcut replaces the removed one's record and link, with no second prefix setup", async () => {
    const f = await removedHere();
    saveAgain(f);

    expect(await f.engine.call("install.adopt", { appId: NEW_APP_ID, card: f.wowFolder, findWow: true })).toEqual({
      result: { appId: NEW_APP_ID },
      error: null,
    });

    expect(f.state().installWowCards).toEqual([{ appId: NEW_APP_ID, mount: f.card, cardId: CARD_ID, name: NAME }]);
    expect((await f.engine.call("linkedGames.get", {})).games).toEqual([{ appId: NEW_APP_ID, name: "World of Warcraft", source: "found" }]);
    // Made ready here when it was first adopted.
    expect(f.runs.length).toBe(1);
    expect(await f.engine.call("install.cardsGettingReady", {})).toEqual({ cards: [] });
    expect((await f.engine.call("install.agentStart", { appId: NEW_APP_ID })).error?.code).not.toBe("unknown_prefix");
    // Back in the library: not offered again, by Find WoW or an insert.
    expect(await f.engine.call("install.adoptable", { findWow: true })).toEqual({ cards: [] });
    await f.restart();
    expect(await f.engine.call("install.adoptable", { findWow: true })).toEqual({ cards: [] });
    expect(await f.engine.call("install.cardsMoved", {})).toEqual({ cards: [] });
    await f.stop();
  });
});
