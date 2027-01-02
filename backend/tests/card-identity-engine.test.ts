/**
 * Two cards at one mount path (ADR 0025; GLOSSARY: Card, Unavailable
 * installation): SD cards with the same label mount at the same place, each
 * with the same WoW client. The real engine takes each for itself: its own
 * installation, its own Steam shortcut, its own Play. Both cards are the
 * shared card fixture, set up on this machine.
 */

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import type { LaunchWorld } from "../src/wow/launch/LaunchService";
import { installationIdFor } from "../src/wow/installation/InstallationDetector";
import { BATTLE_NET_CONFIG, card, mediaWatch } from "./helpers/card";
import { writeProductDb } from "./helpers/productDb";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const APP_A = 3434826859;
const APP_B = 3971243381;
const CARD_B = "0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b";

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
 * Cards A and B, both labelled WoWCard with the client in `flavor`, A in
 * and B out, and an engine over them. `state` adds to the state file it
 * starts from.
 */
async function twoCards(
  state: (cards: { a: ReturnType<typeof card>; b: ReturnType<typeof card> }) => Record<string, unknown> = () => ({}),
  flavor: "_classic_era_" | "_retail_" = "_classic_era_",
  options: Pick<Parameters<typeof card>[0], "marker" | "wowAt"> = {},
) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-identity-"));
  roots.push(root);
  console.error = () => {};
  const home = join(root, "home/deck");
  const data = join(root, "data");
  const watch = mediaWatch(root);
  const setUp = (c: ReturnType<typeof card>) => {
    writeProductDb(join(c.prefix, "pfx"), [{ uid: flavor === "_retail_" ? "wow" : "wow_classic_era", installPath: `Z:${c.wowFolder}`, subfolder: flavor }]);
    return c;
  };
  const b = card({ root, label: "B", cardId: CARD_B, clients: [flavor], out: true, watch });
  b.mountAt("WoWCard");
  setUp(b).unmount();
  const a = setUp(card({ root, clients: [flavor], watch, ...options }));
  writeShortcuts(join(home, ".local/share/Steam"), [
    { appId: APP_A, name: "WoW A", exe: a.launcher, launchOptions: a.launchOptions },
    { appId: APP_B, name: "WoW B", exe: a.launcher, launchOptions: a.launchOptions },
  ]);
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "state.json"), JSON.stringify({
    installations: [],
    addons: [],
    settings: { steamAddedGames: [{ appId: APP_A, name: "WoW A" }, { appId: APP_B, name: "WoW B" }] },
    installWowCards: [a.record(APP_A, "WoWCard"), b.record(APP_B, "WoWCard")],
    installWowFolders: [{ appId: APP_A, folder: a.wowFolder }, { appId: APP_B, folder: a.wowFolder }],
    ...state({ a, b }),
  }));
  const start = async () => startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 28),
    out: () => {},
    launchWorld: idleWorld,
    removableMedia: watch.removableMedia,
  });
  let engine = await start();
  const swap = (out: ReturnType<typeof card>, into: ReturnType<typeof card>) => {
    out.unmount();
    into.mountAt("WoWCard");
  };
  return {
    get engine() {
      return engine;
    },
    /** A new engine over the same folders: its startup scan leaves removed installations out. */
    restart: async () => void (engine = await start()),
    a,
    b,
    swap,
    era: join(a.wowFolder, "_classic_era_"),
    list: async (method: "installations.list" | "installations.detect" = "installations.list") => (await engine.call(method, {})).installations,
    stored: () => JSON.parse(readFileSync(join(data, "state.json"), "utf8")),
  };
}

test("another card with the same client at the path is another installation; each is there only with its own card", async () => {
  const f = await twoCards();
  const [first] = await f.list();
  expect(first).toMatchObject({ path: f.era, availability: "available", steamGames: [{ appId: APP_A }] });

  f.swap(f.a, f.b);
  // Before any scan: the card that is in isn't this installation's.
  expect((await f.list()).map((i) => [i.id, i.availability])).toEqual([[first!.id, "notInserted"]]);

  const both = await f.list("installations.detect");
  expect(both).toHaveLength(2);
  const second = both.find((i) => i.id !== first!.id)!;
  expect(both.find((i) => i.id === first!.id)).toMatchObject({ availability: "notInserted", steamGames: [{ appId: APP_A }] });
  expect(second).toMatchObject({ path: f.era, availability: "available", steamGames: [{ appId: APP_B }] });

  f.swap(f.b, f.a);
  const back = await f.list("installations.detect");
  expect(new Map(back.map((i) => [i.id, i.availability]))).toEqual(new Map([[first!.id, "available"], [second.id, "notInserted"]]));
});

test("an addon of the card that is out can't be removed from the card in its place", async () => {
  const f = await twoCards();
  const [first] = await f.list();
  f.swap(f.a, f.b);

  await expect(f.engine.call("addons.removeUnmanaged", { installationId: first!.id, folderName: "EraOnly" })).rejects.toThrow();

  expect(existsSync(join(f.era, "Interface/AddOns/EraOnly/EraOnly.toc"))).toBe(true);
});

test("Play of the card that is out says to insert it, though the card in its place has the same game", async () => {
  const f = await twoCards();
  expect((await f.engine.call("launch.state", { appId: APP_A })).state?.clients.map((client) => client.kind)).toEqual(["battlenet", "wow"]);
  expect(await f.engine.call("launch.state", { appId: APP_B })).toEqual({ state: null, cardOut: { name: "WoWCard" } });
  expect(await f.engine.call("launch.start", { appId: APP_B, canStartSteam: true, steamEntryRunning: false })).toEqual({ state: null });

  f.swap(f.a, f.b);
  await f.list("installations.detect");

  expect(await f.engine.call("launch.state", { appId: APP_A })).toEqual({ state: null, cardOut: { name: "WoWCard" } });
  expect((await f.engine.call("launch.state", { appId: APP_B })).state?.clients.map((client) => client.kind)).toEqual(["battlenet", "wow"]);
});

test("of two installations at one path, Play starts the one of the card that is in", async () => {
  const f = await twoCards(undefined, "_retail_");
  const [first] = await f.list();
  f.swap(f.a, f.b);
  const second = (await f.list("installations.detect")).find((i) => i.id !== first!.id)!;

  const { state } = await f.engine.call("launch.state", { appId: APP_B });

  expect(state?.clients.map((client) => client.id)).toEqual(["battlenet", second.id]);
});

test("a card at a new mount path takes only its own installations along", async () => {
  const f = await twoCards();
  const [first] = await f.list();
  f.swap(f.a, f.b);
  const second = (await f.list("installations.detect")).find((i) => i.id !== first!.id)!;

  f.b.relabel("Renamed");
  await f.restart();

  expect(new Map((await f.list()).map((i) => [i.id, [i.path, i.availability]]))).toEqual(new Map([
    [first!.id, [f.era, "notInserted"]],
    [second.id, [join(f.b.wowFolder, "_classic_era_"), "available"]],
  ]));
});

/** Classic Era as WoWDeck stored it before installations had a card id. */
const before = (location: string, more: Record<string, unknown> = {}) => ({
  id: installationIdFor(location), clientType: 4, location, label: "_classic_era_", displayName: "My Era", selected: false, defaultAddonChannelType: 0, source: "detected", ...more,
});

test("an installation from before card ids keeps its id and name on the card found at its path", async () => {
  const f = await twoCards(({ a }) => ({ installations: [before(join(a.wowFolder, "_classic_era_"))] }));

  expect(await f.list()).toMatchObject([{ id: installationIdFor(f.era), displayName: "My Era", availability: "available" }]);
  expect(f.stored().installations).toMatchObject([{ cardId: f.a.cardId }]);
});

test("one whose shortcut is another card's stays that card's, though it is out", async () => {
  const f = await twoCards(({ a }) => ({
    installations: [before(join(a.wowFolder, "_classic_era_"), { steamGames: [{ appId: APP_B, name: "WoW B" }] })],
  }));

  const list = await f.list();
  expect(list).toHaveLength(2);
  expect(list.find((i) => i.displayName === "My Era")).toMatchObject({ id: installationIdFor(f.era), availability: "notInserted" });
  expect(list.find((i) => i.displayName !== "My Era")).toMatchObject({ availability: "available", steamGames: [{ appId: APP_A }] });
});

test("one whose shortcuts are two cards' is there while either is in, and no third card's", async () => {
  const third = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
  const f = await twoCards(({ a, b }) => ({
    installations: [before(join(a.wowFolder, "_classic_era_"), { steamGames: [{ appId: APP_A, name: "WoW A" }, { appId: APP_B, name: "WoW B" }] })],
    // The card in is neither shortcut's.
    installWowCards: [{ ...a.record(APP_A, "WoWCard"), cardId: third }, b.record(APP_B, "WoWCard")],
  }));
  const mine = async () => (await f.list()).find((i) => i.displayName === "My Era")!.availability;

  expect(await mine()).toBe("notInserted");
  f.swap(f.a, f.b);
  expect(await mine()).toBe("available");
});

/** Only addons left in Classic Era on A: a scan doesn't recognise it, so it is on the list because the player added it. */
const addonsOnly = ({ a }: { a: ReturnType<typeof card> }) => {
  rmSync(join(a.wowFolder, ".build.info"));
  rmSync(join(a.wowFolder, "_classic_era_/.flavor.info"));
  return { installations: [before(join(a.wowFolder, "_classic_era_"), { source: "manual" })] };
};

test("one the player added, which no scan finds, gets its card at the engine's start", async () => {
  const f = await twoCards(addonsOnly);
  expect(await f.list()).toMatchObject([{ displayName: "My Era", availability: "available" }]);

  f.swap(f.a, f.b);

  expect(await f.list()).toMatchObject([{ displayName: "My Era", availability: "notInserted" }]);
});

test("one whose card was out at the engine's start gets it when the card is mounted", async () => {
  const f = await twoCards((cards) => {
    const state = addonsOnly(cards);
    cards.a.unmount();
    return state;
  });
  f.a.mountAt("WoWCard");
  // What the engine does when a drive is mounted.
  await f.engine.deps.installationService.recheck();
  f.swap(f.a, f.b);

  expect(await f.list()).toMatchObject([{ displayName: "My Era", availability: "notInserted" }]);
});

test("a removed installation stays removed for its own card only", async () => {
  const f = await twoCards();
  const [first] = await f.list();
  await f.engine.call("installations.remove", { installationId: first!.id });
  await f.restart();
  expect(await f.list()).toEqual([]);

  f.swap(f.a, f.b);
  await f.restart();
  const [second] = await f.list();
  expect(second).toMatchObject({ path: f.era, availability: "available" });
  expect(second!.id).not.toBe(first!.id);
  f.swap(f.b, f.a);
  // Find WoW brings it back.
  expect((await f.list("installations.detect")).find((i) => i.id === first!.id)).toMatchObject({ availability: "available" });
});

/** Card A set up by hand: no marker, no Battle.net shortcut of its own. */
const byHand = (state: Parameters<typeof twoCards>[0] = () => ({})) =>
  twoCards((cards) => ({
    installWowCards: [cards.b.record(APP_B, "WoWCard")],
    installWowFolders: [{ appId: APP_B, folder: cards.b.wowFolder }],
    ...state(cards),
  }), "_classic_era_", { marker: null });

test("a card with no marker and one with it, taking turns at one path, stay two installations, each there only with its own card", async () => {
  const f = await byHand();
  const [mine] = await f.list();
  expect(mine).toMatchObject({ availability: "available" });

  f.swap(f.a, f.b);
  await f.engine.deps.installationService.recheck();
  expect((await f.list()).map((i) => [i.id, i.availability])).toEqual([[mine!.id, "notInserted"]]);
  const second = (await f.list("installations.detect")).find((i) => i.id !== mine!.id)!;
  expect(second).toMatchObject({ path: f.era, availability: "available" });

  for (const [out, into, there, gone] of [[f.b, f.a, mine!.id, second.id], [f.a, f.b, second.id, mine!.id], [f.b, f.a, mine!.id, second.id]] as const) {
    f.swap(out, into);
    await f.engine.deps.installationService.recheck();
    const list = await f.list("installations.detect");
    expect(new Map(list.map((i) => [i.id, i.availability]))).toEqual(new Map([[there, "available"], [gone, "notInserted"]]));
  }
});

test("one from before card ids on a card with no marker is that card's from the first look, not the next marked card's", async () => {
  const f = await byHand(({ a }) => ({ installations: [before(join(a.wowFolder, "_classic_era_"))] }));
  expect(f.stored().installations).toMatchObject([{ displayName: "My Era", cardId: null }]);

  f.swap(f.a, f.b);

  expect(await f.list()).toMatchObject([{ displayName: "My Era", availability: "notInserted" }]);
});

test("one from before card ids never becomes the card of another installation at its path", async () => {
  // Card B has an installation here already, so the other one is on another card, not seen in since the update.
  const f = await twoCards(({ a, b }) => {
    a.unmount();
    return {
      installations: [
        before(join(a.wowFolder, "_classic_era_")),
        { ...before(join(a.wowFolder, "_classic_era_")), id: "0123456789ab", displayName: "On B", cardId: b.cardId },
      ],
      installWowCards: [b.record(APP_B, "WoWCard")],
    };
  });
  f.b.mountAt("WoWCard");
  await f.engine.deps.installationService.recheck();

  expect(new Map((await f.list()).map((i) => [i.displayName, i.availability]))).toEqual(new Map([["My Era", "notInserted"], ["On B", "available"]]));
  expect(f.stored().installations.find((i: { displayName: string }) => i.displayName === "My Era")).not.toHaveProperty("cardId");
});

test("Install WoW onto a card with no marker keeps the installations already on it", async () => {
  const f = await byHand();
  const [mine] = await f.list();
  const mounted = (await f.engine.deps.cards.mounts()).find((m) => m.battleNet.mount === f.a.mount)!;

  await f.engine.deps.cards.mark(APP_A, mounted, f.a.wowFolder, { branding: "world-of-warcraft-classic", set: "horde" });

  expect((await f.list("installations.detect")).map((i) => [i.id, i.availability])).toEqual([[mine!.id, "available"]]);
  f.swap(f.a, f.b);
  expect((await f.list()).map((i) => [i.id, i.availability])).toEqual([[mine!.id, "notInserted"]]);
});

test("Install WoW again onto a marked card leaves the installation of the unmarked card that had its path alone", async () => {
  const f = await byHand();
  const [mine] = await f.list();
  f.swap(f.a, f.b);
  const mounted = (await f.engine.deps.cards.mounts()).find((m) => m.battleNet.mount === f.b.mount)!;

  await f.engine.deps.cards.mark(APP_B, mounted, f.b.wowFolder, { branding: "world-of-warcraft-classic", set: "horde" });

  expect((await f.list()).map((i) => [i.id, i.availability])).toEqual([[mine!.id, "notInserted"]]);
});

test("a copy of an installation from before it learned its card asks as the installation does now", async () => {
  const f = await twoCards(addonsOnly);
  const service = f.engine.deps.installationService;
  const old = { ...service.list()[0]!, cardId: undefined };

  f.swap(f.a, f.b);

  expect(await service.availabilityOf(old)).toBe("notInserted");
});

test("a drive that fails while its marker is read says nothing about its card: nothing is remembered", async () => {
  const f = await byHand(({ a }) => {
    // Reading a process's memory at 0 fails with EIO, as a card just pulled does.
    symlinkSync("/proc/self/mem", join(a.wowFolder, "wowdeck.json"));
    return { installations: [before(join(a.wowFolder, "_classic_era_"))] };
  });

  expect(f.stored().installations).toMatchObject([{ displayName: "My Era" }]);
  expect(f.stored().installations[0]).not.toHaveProperty("cardId");
});

/** Card A, its WoW folder picked through Custom, so only its Battle.net.config tells where; that file fails to read after `failConfig`. */
const pickedFolder = { wowAt: "Games/WoW" };
const failConfig = (c: ReturnType<typeof card>) => {
  const config = join(c.prefix, BATTLE_NET_CONFIG);
  rmSync(config);
  symlinkSync("/proc/self/mem", config);
};

test("a scan while the card's Battle.net.config fails to read adds no second installation and keeps the card", async () => {
  const f = await twoCards(undefined, "_classic_era_", pickedFolder);
  const [first] = await f.list();
  expect(f.stored().installations).toMatchObject([{ id: first!.id, cardId: f.a.cardId }]);

  failConfig(f.a);
  await f.list("installations.detect");

  expect(f.stored().installations.map((i: { id: string; cardId?: string }) => [i.id, i.cardId])).toEqual([[first!.id, f.a.cardId]]);
});

test("an installation from before card ids gets no card from a Battle.net.config that fails to read", async () => {
  const f = await twoCards(({ a }) => {
    failConfig(a);
    return { installations: [before(join(a.wowFolder, "_classic_era_"))] };
  }, "_classic_era_", pickedFolder);

  expect(f.stored().installations).toMatchObject([{ displayName: "My Era" }]);
  expect(f.stored().installations[0]).not.toHaveProperty("cardId");
});
