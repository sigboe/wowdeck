/**
 * The card module (GLOSSARY: Card, WoWDeck's marker, Adopt; ADR 0025) at
 * its interface: whether a shortcut's card is in, where its Battle.net
 * lives, getting an adopted card ready, and following a card to a new
 * mount path. Over the shared card fixture in a temporary media folder,
 * the machine's records in a real state file, Proton a fake the test ends
 * (AGENTS.md rule 7). The engine-level behaviour (adopt, Play's "Insert
 * card", the download following its card) is in the card engine tests.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { CardGettingReady, SavedShortcut } from "../src/api/contracts";
import { mountIdAt } from "../src/wow/cards/CardName";
import { CardBattleNet } from "../src/wow/cards/CardBattleNet";
import { findCardMarker } from "../src/wow/cards/CardMarker";
import { Cards } from "../src/wow/cards/Cards";
import { Presence, type PresenceOptions } from "../src/wow/cards/Presence";
import type { FolderMove } from "../src/wow/cards/FolderMove";
import type { ProtonRun, RunOutcome } from "../src/wow/install/PrefixRunner";
import { StateStore } from "../src/wow/storage/StateStore";
import { BATTLE_NET_CONFIG, card, CARD_ID, type CardOptions } from "./helpers/card";

const APP_ID = 3434826859;
const OTHER_APP_ID = 3971243381;
const OTHER_CARD_ID = "0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b";
/** The fixture's mount isn't in the mount table: an unlabelled drive's name. */
const NO_LABEL = "USB drive";

const logs: string[] = [];
const consoleError = console.error;
const roots: string[] = [];

/** Presence over the fixture's media folder, where every drive shares one real mount. */
function presenceOf(root: string, options: Partial<PresenceOptions> = {}): Presence {
  return new Presence({ homeDir: "/home/deck", removableMedia: join(root, "run/media"), mountId: async () => null, ...options });
}

beforeEach(() => {
  logs.length = 0;
  console.error = (...args: unknown[]) => void logs.push(args.join(" "));
});
afterEach(() => {
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

interface Setup extends Omit<CardOptions, "root"> {
  /** The machine's records (installWowCards) as stored, by the card fixture's mount. */
  records?: (c: ReturnType<typeof card>) => Record<string, unknown>[];
  /** The shortcuts getting ready an earlier engine left (installWowCardsGettingReady). */
  gettingReady?: number[];
  /** The name a mounted card shows; "USB drive" (no label) unless the test hands one out. */
  cardName?: (mount: string) => Promise<string>;
  /** Steam's saved shortcuts by app id; none when absent. */
  shortcuts?: (c: ReturnType<typeof card>) => SavedShortcut[];
}

/** The card module over a fixture card and a state file in a fresh folder. */
function cardsOver(setup: Setup = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-cards-"));
  roots.push(root);
  const c = card({ root, ...setup });
  const store = new StateStore(join(root, "state.json"));
  for (const record of setup.records?.(c) ?? []) {
    store.addInstallWowCard(record.appId as number, record.mount as string, record.cardId as string, record.name as string);
  }
  for (const appId of setup.gettingReady ?? []) store.setInstallWowCardGettingReady(appId, true);
  const runs: ProtonRun[] = [];
  const ends: ((outcome: RunOutcome) => void)[] = [];
  const announced: CardGettingReady[][] = [];
  const moves: FolderMove[][] = [];
  const cards = new Cards({
    heldClients: () => [],
    store,
    presence: presenceOf(root),
    cardName: (mount) => setup.cardName?.(mount) ?? Promise.resolve(NO_LABEL),
    runner: {
      run: (run) => {
        runs.push(run);
        return new Promise((resolve) => ends.push(resolve));
      },
    },
    shortcuts: { find: async (appId) => setup.shortcuts?.(c).find((s) => s.appId === appId) ?? null },
    gettingReadyChanged: (list) => void announced.push(list),
  });
  cards.moveListeners.add((list) => void moves.push([...list]));
  return {
    card: c,
    cards,
    store,
    /** The records as the state store holds them. */
    stored: () => ({ installWowCards: store.installWowCards(), installWowCardsGettingReady: store.installWowCardsGettingReady() }),
    runs,
    announced,
    moves,
    async finishRun(outcome: RunOutcome = { status: "exited", code: 0 }) {
      ends.shift()!(outcome);
      await settle();
    },
  };
}

const recorded = (name?: string) => (c: ReturnType<typeof card>) => [c.record(APP_ID, name)];

test("a recorded card is in while its marker carries its card id; out, it is named for Play's Insert card", async () => {
  const f = cardsOver({ records: recorded("WoWCard") });

  expect(await f.cards.out(APP_ID)).toBeNull();
  f.card.unmount();
  expect(await f.cards.out(APP_ID)).toEqual({ name: "WoWCard" });
  f.card.mountAt();
  expect(await f.cards.out(APP_ID)).toBeNull();
});

test("a shortcut this machine recorded no card for has none: never out, no Battle.net on a card", async () => {
  const f = cardsOver({ records: recorded("WoWCard") });

  expect(f.cards.of(OTHER_APP_ID)).toBeNull();
  expect(await f.cards.out(OTHER_APP_ID)).toBeNull();
  expect(await f.cards.inserted(OTHER_APP_ID)).toBeNull();
});

test("another card at the recorded mount, with another card id, isn't the shortcut's card: it is out", async () => {
  const f = cardsOver({ records: (c) => [{ ...c.record(APP_ID, "WoWCard"), cardId: OTHER_CARD_ID }] });

  expect(await f.cards.out(APP_ID)).toEqual({ name: "WoWCard" });
});

test("a WoW folder on a card is there only while the shortcut's own card is in; any other shortcut's, on no card with the marker", async () => {
  const f = cardsOver({ records: recorded("WoWCard") });
  const onOther = cardsOver({ records: (c) => [{ ...c.record(APP_ID, "WoWCard"), cardId: OTHER_CARD_ID }] });
  const unmarked = cardsOver({ marker: null });

  expect(await f.cards.folderThere(APP_ID, f.card.wowFolder)).toBe(true);
  expect(await f.cards.folderThere(APP_ID, join(f.card.mount, "Games"))).toBe(false);
  expect(await onOther.cards.folderThere(APP_ID, onOther.card.wowFolder)).toBe(false);
  // A shortcut with no card record installs into no card with WoWDeck's marker.
  expect(await f.cards.folderThere(OTHER_APP_ID, f.card.wowFolder)).toBe(false);
  expect(await unmarked.cards.folderThere(OTHER_APP_ID, unmarked.card.wowFolder)).toBe(true);
  f.card.unmount();
  expect(await f.cards.folderThere(APP_ID, f.card.wowFolder)).toBe(false);
});

test("a card recorded before names were kept is named by the card rule while out", async () => {
  const f = cardsOver({ records: recorded(), out: true });

  expect(await f.cards.out(APP_ID)).toEqual({ name: NO_LABEL });
});

test("a card whose read doesn't answer in time counts as out, as a dead mount does", async () => {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-cards-dead-"));
  roots.push(root);
  const c = card({ root });
  const store = new StateStore(join(root, "state.json"));
  store.addInstallWowCard(APP_ID, c.mount, CARD_ID, "WoWCard");
  const cards = new Cards({
    heldClients: () => [],
    store,
    // The time runs out before any read answers.
    presence: presenceOf(root, { clock: { setTimeout: (task) => void task(), clearTimeout: () => {} } }),
    cardName: async () => NO_LABEL,
    runner: { run: () => new Promise(() => {}) },
    shortcuts: { find: async () => null },
    gettingReadyChanged: () => {},
  });

  expect(await cards.out(APP_ID)).toEqual({ name: "WoWCard" });
});

test("a card set up again keeps its card id, also when it is too slow to answer in time", async () => {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-cards-slow-"));
  roots.push(root);
  const c = card({ root });
  const store = new StateStore(join(root, "state.json"));
  const cards = new Cards({
    heldClients: () => [],
    store,
    presence: presenceOf(root, { clock: { setTimeout: (task) => void task(), clearTimeout: () => {} } }),
    cardName: async () => NO_LABEL,
    runner: { run: () => new Promise(() => {}) },
    shortcuts: { find: async () => null },
    gettingReadyChanged: () => {},
  });

  await cards.mark(APP_ID, { name: "WoWCard", battleNet: new CardBattleNet(c.mount) }, c.wowFolder, { branding: "world-of-warcraft-classic", set: "horde" });

  expect(store.installWowCard(APP_ID)?.cardId).toBe(CARD_ID);
  expect(JSON.parse(readFileSync(join(c.wowFolder, "wowdeck.json"), "utf8")).cardId).toBe(CARD_ID);
});

test("a path's mount id is its deepest mount's, the last one's when several are at one place; null without a table", async () => {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-cards-mountinfo-"));
  roots.push(root);
  const table = join(root, "mountinfo");
  writeFileSync(table, [
    "22 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
    "30 22 0:26 / /run rw - tmpfs tmpfs rw",
    "41 30 8:1 / /run/media/deck/My\\040Card rw - ext4 /dev/sda1 rw",
    "57 30 8:17 / /run/media/deck/My\\040Card rw - ext4 /dev/sdb1 rw",
    "",
  ].join("\n"));

  expect(await mountIdAt("/run/media/deck/My Card", table)).toBe("57");
  expect(await mountIdAt("/run/media/deck/My Card/World of Warcraft", table)).toBe("57");
  expect(await mountIdAt("/run/media/deck/My Card 2", table)).toBe("30");
  expect(await mountIdAt("/home/deck", table)).toBe("22");
  expect(await mountIdAt("/home/deck", join(root, "none"))).toBeNull();
});

describe("the card's Battle.net", () => {
  test("lives in the card's own prefix at the recorded mount; its shortcut starts the launcher there with the launch option", () => {
    const f = cardsOver({ records: recorded("WoWCard") });
    const battleNet = f.cards.of(APP_ID)!.battleNet;

    expect(f.cards.of(APP_ID)!.name).toBe("WoWCard");
    expect(battleNet.prefix).toBe(f.card.prefix);
    expect(battleNet.launcher).toEqual({ exe: f.card.launcher, startDir: join(f.card.prefix, "pfx/drive_c/Program Files (x86)/Battle.net"), launchOptions: f.card.launchOptions });
  });

  test("sees a folder on the card on its W: drive, and one off the card not", () => {
    const f = cardsOver({ records: recorded("WoWCard") });
    const battleNet = f.cards.of(APP_ID)!.battleNet;

    expect(battleNet.onWDrive(f.card.wowFolder)).toBe("W:/World of Warcraft");
    expect(battleNet.onWDrive(join(f.card.mount, "Games/WoW"))).toBe("W:/Games/WoW");
    expect(battleNet.onWDrive("/home/deck/Games/World of Warcraft")).toBeNull();
  });

  test("keeps what the player added to the launch option, with only its prefix part set to the card's", () => {
    const f = cardsOver({ records: recorded("WoWCard") });
    const battleNet = f.cards.of(APP_ID)!.battleNet;

    expect(battleNet.launchOptionsOver('STEAM_COMPAT_DATA_PATH="/run/media/deck/Old/WoWDeck/prefix" gamemoderun %command% -x')).toBe(
      `STEAM_COMPAT_DATA_PATH="${f.card.prefix}" gamemoderun %command% -x`,
    );
    expect(battleNet.launchOptionsOver("gamemoderun %command%")).toBe(`STEAM_COMPAT_DATA_PATH="${f.card.prefix}" gamemoderun %command%`);
    expect(battleNet.launchOptionsOver("")).toBe(f.card.launchOptions);
  });

  test("a WoW folder the player picked elsewhere on the card is found through Battle.net's DefaultInstallPath", async () => {
    const f = cardsOver({ records: recorded("WoWCard"), wowAt: "Games/WoW" });

    expect(await f.cards.inserted(APP_ID)).toEqual({ wowFolder: join(f.card.mount, "Games/WoW") });
  });

  describe("when the marker is looked for through Battle.net.config", () => {
    /** The card with its config replaced by what `write` makes. */
    const withConfig = (options: Pick<CardOptions, "wowAt">, write: (config: string) => void) => {
      const f = cardsOver(options);
      const config = join(f.card.prefix, BATTLE_NET_CONFIG);
      rmSync(config, { force: true });
      mkdirSync(dirname(config), { recursive: true });
      write(config);
      return f.card;
    };
    // Reading a process's memory at 0 fails with EIO, as a failing card does.
    const failing = (config: string) => symlinkSync("/proc/self/mem", config);

    test("a drive that fails gives no answer, never \"no marker\"", async () => {
      const c = withConfig({ wowAt: "Games/WoW" }, failing);

      await expect(findCardMarker(c.mount)).rejects.toMatchObject({ code: "EIO" });
    });

    test("a marker at the top of the card is found without it", async () => {
      const c = withConfig({}, failing);

      expect(await findCardMarker(c.mount)).toMatchObject({ wowFolder: c.wowFolder, marker: { cardId: CARD_ID } });
    });

    test.each([
      ["a missing one", () => {}],
      ["one that isn't JSON", (config: string) => writeFileSync(config, "{\"Client\": {")],
      ["one that names no folder on the card", (config: string) => writeFileSync(config, "{\"Client\": {}}")],
    ])("%s leads to no marker", async (_, write) => {
      const c = withConfig({ wowAt: "Games/WoW" }, write);

      expect(await findCardMarker(c.mount)).toBeNull();
    });
  });
});

describe("Install WoW's marker", () => {
  test("a new card Battle.net marks the card's WoW folder and records the card, whose branding the player then settles", async () => {
    const f = cardsOver({ marker: null });
    const [mounted] = await f.cards.mounts();

    await f.cards.mark(APP_ID, mounted!, f.card.wowFolder, { branding: "world-of-warcraft", set: "main" });
    await f.cards.brand(APP_ID, { branding: "world-of-warcraft-classic", set: "alliance" });

    const marker = JSON.parse(readFileSync(join(f.card.wowFolder, "wowdeck.json"), "utf8"));
    expect(marker).toEqual({ branding: "world-of-warcraft-classic", artworkSet: "alliance", prefix: "../WoWDeck/prefix", cardId: marker.cardId });
    expect(f.stored().installWowCards).toEqual([{ appId: APP_ID, mount: f.card.mount, cardId: marker.cardId, name: NO_LABEL }]);
    expect(await f.cards.out(APP_ID)).toBeNull();
  });

  test("the branding isn't written while the card is out, nor for a shortcut with no card", async () => {
    const f = cardsOver({ records: recorded("WoWCard") });
    f.card.unmount();

    expect(f.cards.brand(APP_ID, { branding: "world-of-warcraft", set: "main" })).rejects.toMatchObject({ code: "card_unavailable" });
    expect(f.cards.brand(OTHER_APP_ID, { branding: "world-of-warcraft", set: "main" })).rejects.toMatchObject({ code: "not_a_card" });
  });
});

describe("adopt", () => {
  const savedFor = (appId: number) => (c: ReturnType<typeof card>): SavedShortcut[] => [
    { appId, name: "World of Warcraft", exe: c.launcher, startDir: "", launchOptions: c.launchOptions, icon: "" },
  ];

  test("a card with the marker and no record here is adoptable, with its name, branding and Battle.net", async () => {
    const f = cardsOver();

    const [found] = await f.cards.adoptable();
    expect(found).toMatchObject({ cardId: CARD_ID, folder: f.card.wowFolder, name: NO_LABEL, branding: { branding: "world-of-warcraft-classic", set: "horde" }, writable: true });
    expect(found!.battleNet.prefix).toBe(f.card.prefix);
  });

  test("a recorded card isn't adoptable, until Find WoW asks and its shortcut is gone from Steam", async () => {
    const f = cardsOver({ records: recorded("WoWCard") });

    expect(await f.cards.adoptable()).toEqual([]);
    expect((await f.cards.adoptable(true)).map((found) => found.cardId)).toEqual([CARD_ID]);
  });

  test("records the card and gets its Battle.net ready: Proton's setup in the card's prefix, announced, until it ends", async () => {
    const f = cardsOver({ shortcuts: savedFor(APP_ID) });

    await f.cards.adopt(APP_ID, f.card.wowFolder);
    expect(f.stored().installWowCards).toEqual([f.card.record(APP_ID, NO_LABEL)]);
    expect(f.runs.map((run) => run.compatData)).toEqual([f.card.prefix]);
    expect(f.cards.gettingReady()).toEqual([{ appId: APP_ID, name: NO_LABEL }]);
    expect(f.stored().installWowCardsGettingReady).toEqual([APP_ID]);

    await f.finishRun({ status: "exited", code: 1 });
    expect(f.cards.gettingReady()).toEqual([]);
    expect(f.stored().installWowCardsGettingReady).toEqual([]);
    expect(f.announced).toEqual([[{ appId: APP_ID, name: NO_LABEL }], []]);
  });

  test("refuses a shortcut Steam saved without the card's launch option, and a folder no adoptable card holds", async () => {
    const f = cardsOver({ shortcuts: (c) => [{ ...savedFor(APP_ID)(c)[0]!, launchOptions: "%command%" }] });

    expect(f.cards.adopt(APP_ID, f.card.wowFolder)).rejects.toMatchObject({ code: "shortcut_missing" });
    expect(f.cards.adopt(APP_ID, join(f.card.mount, "Elsewhere"))).rejects.toMatchObject({ code: "not_adoptable" });
    await settle();
    expect(f.stored().installWowCards).toEqual([]);
  });

  test("Find WoW's new shortcut for a card whose shortcut the player removed replaces its record; it was made ready here already", async () => {
    const f = cardsOver({ records: recorded("WoWCard"), shortcuts: savedFor(OTHER_APP_ID) });

    await f.cards.adopt(OTHER_APP_ID, f.card.wowFolder, true);
    expect(f.stored().installWowCards).toEqual([f.card.record(OTHER_APP_ID, NO_LABEL)]);
    expect(f.runs).toEqual([]);
  });
});

describe("getting ready across an engine restart", () => {
  test("a setup an earlier engine left going runs again while the card is in", async () => {
    const f = cardsOver({ records: recorded("WoWCard"), gettingReady: [APP_ID] });

    await f.cards.start();
    expect(f.cards.gettingReady()).toEqual([{ appId: APP_ID, name: "WoWCard" }]);
    expect(f.runs.map((run) => run.compatData)).toEqual([f.card.prefix]);
  });

  test("and is dropped while the card is out: the first Play re-syncs as Steam would", async () => {
    const f = cardsOver({ records: recorded("WoWCard"), gettingReady: [APP_ID], out: true });

    await f.cards.start();
    expect(f.cards.gettingReady()).toEqual([]);
    expect(f.runs).toEqual([]);
    expect(f.stored().installWowCardsGettingReady).toEqual([]);
  });

  test("a setup whose end can't be saved still ends: the card leaves the list, Play is no longer held, and the failure is logged", async () => {
    const root = mkdtempSync(join(tmpdir(), "wowdeck-cards-unsaved-"));
    roots.push(root);
    const c = card({ root });
    const real = new StateStore(join(root, "state.json"));
    let end!: (outcome: RunOutcome) => void;
    const cards = new Cards({
      heldClients: () => [],
      store: {
        installWowCards: () => real.installWowCards(),
        installWowCard: (appId) => real.installWowCard(appId),
        addInstallWowCard: (...args) => real.addInstallWowCard(...args),
        removeInstallWowCard: (appId) => real.removeInstallWowCard(appId),
        installWowCardsGettingReady: () => real.installWowCardsGettingReady(),
        setInstallWowCardGettingReady: (appId, pending) => {
          if (!pending) throw new Error("disk full");
          real.setInstallWowCardGettingReady(appId, pending);
        },
      },
      presence: presenceOf(root),
      cardName: async () => "WoWCard",
      runner: { run: () => new Promise((resolve) => (end = resolve)) },
      shortcuts: { find: async (appId) => ({ appId, name: "", exe: "", startDir: "", launchOptions: c.launchOptions, icon: "" }) },
      gettingReadyChanged: () => {},
    });
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => void rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      await cards.adopt(APP_ID, c.wowFolder);
      end({ status: "exited", code: 0 });
      await settle();

      expect(cards.gettingReady()).toEqual([]);
      expect(rejections).toEqual([]);
      expect(logs.some((line) => line.includes('"cardReady":"unsaved"'))).toBe(true);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });
});

test("a card set up again keeps its card id, which its installations are known by; one without a marker gets a new one", async () => {
  const f = cardsOver();
  const fresh = cardsOver({ marker: null });
  const branding = { branding: "world-of-warcraft-classic", set: "horde" } as const;

  await f.cards.mark(APP_ID, { name: "WoWCard", battleNet: new CardBattleNet(f.card.mount) }, f.card.wowFolder, branding);
  await fresh.cards.mark(APP_ID, { name: "WoWCard", battleNet: new CardBattleNet(fresh.card.mount) }, fresh.card.wowFolder, branding);

  expect(f.stored().installWowCards).toEqual([f.card.record(APP_ID, "WoWCard")]);
  expect(await f.cards.out(APP_ID)).toBeNull();
  expect(fresh.stored().installWowCards[0]!.cardId).not.toBe(CARD_ID);
  expect(await fresh.cards.out(APP_ID)).toBeNull();
});

describe("a card at a new mount path", () => {
  test("its record takes the new mount and name, and every record holder hears where its WoW folder went", async () => {
    const f = cardsOver({ records: recorded("WoWCard"), cardName: async (mount) => basename(mount) });
    const from = f.card.wowFolder;
    f.card.relabel("WoWCardB");

    expect(await f.cards.follow()).toBe(true);
    expect(f.stored().installWowCards).toEqual([f.card.record(APP_ID, "WoWCardB")]);
    expect(f.moves).toEqual([[{ cardId: CARD_ID, appIds: [APP_ID], from, to: f.card.wowFolder }]]);
    expect(await f.cards.out(APP_ID)).toBeNull();
  });

  test("two cards that had the same path each move on their own", async () => {
    const f = cardsOver({ records: (c) => [c.record(APP_ID, "WoWCard"), { ...c.record(OTHER_APP_ID, "WoWCard"), cardId: OTHER_CARD_ID }] });
    const from = f.card.wowFolder;
    const other = card({ root: join(f.card.media, "../.."), label: "OtherB", cardId: OTHER_CARD_ID });
    f.card.relabel("WoWCardB");

    expect(await f.cards.follow()).toBe(true);
    expect(f.moves).toEqual([[
      { cardId: CARD_ID, appIds: [APP_ID], from, to: f.card.wowFolder },
      { cardId: OTHER_CARD_ID, appIds: [OTHER_APP_ID], from, to: other.wowFolder },
    ]]);
  });

  test("nothing moves while the card is still where it was, or is out", async () => {
    const f = cardsOver({ records: recorded("WoWCard") });

    expect(await f.cards.follow()).toBe(false);
    f.card.unmount();
    expect(await f.cards.follow()).toBe(false);
    expect(f.moves).toEqual([]);
  });

  test("a card id in at two mounts at once, a copied card, moves neither", async () => {
    const f = cardsOver({ records: recorded("WoWCard") });
    const old = f.card.mount;
    f.card.relabel("WoWCardB");
    card({ root: join(f.card.media, "../.."), label: "Copy" });

    expect(await f.cards.follow()).toBe(false);
    expect(f.stored().installWowCards).toEqual([{ appId: APP_ID, mount: old, cardId: CARD_ID, name: "WoWCard" }]);
  });

  test("its shortcut is named to point at the new path, with what the player added kept, until Steam saved it so", async () => {
    let options = 'STEAM_COMPAT_DATA_PATH="/run/media/deck/WoWCard/WoWDeck/prefix" %command% -launch';
    const f = cardsOver({
      records: recorded("WoWCard"),
      cardName: async (mount) => basename(mount),
      shortcuts: () => [{ appId: APP_ID, name: "", exe: "/old/launcher.exe", startDir: "/old", launchOptions: options, icon: "" }],
    });
    f.card.relabel("WoWCardB");
    await f.cards.follow();

    const { cards: moved } = await f.cards.moved();
    expect(moved).toEqual([{
      appId: APP_ID,
      name: "WoWCardB",
      exe: f.card.launcher,
      startDir: join(f.card.prefix, "pfx/drive_c/Program Files (x86)/Battle.net"),
      launchOptions: `STEAM_COMPAT_DATA_PATH="${f.card.prefix}" %command% -launch`,
    }]);
  });

  test("a shortcut the player removed isn't named: it stays removed", async () => {
    const f = cardsOver({ records: recorded("WoWCard") });
    f.card.relabel("WoWCardB");
    await f.cards.follow();

    expect(await f.cards.moved()).toEqual({ cards: [] });
  });

  test("an adopt that replaces a removed shortcut while the card's move waits on its name isn't undone by the move", async () => {
    let named: ((name: string) => void) | undefined;
    let askedName!: () => void;
    const moveAsksName = new Promise<void>((resolve) => (askedName = resolve));
    const f = cardsOver({
      records: recorded("WoWCard"),
      // The move asks the new mount's name; the adopt's name answers at once.
      cardName: (mount) => {
        if (named !== undefined) return Promise.resolve(basename(mount));
        askedName();
        return new Promise((resolve) => (named = resolve));
      },
      shortcuts: (c) => [{ appId: OTHER_APP_ID, name: "", exe: "", startDir: "", launchOptions: c.launchOptions, icon: "" }],
    });
    f.card.relabel("Relabelled");

    const following = f.cards.follow();
    await moveAsksName;
    const adopting = f.cards.adopt(OTHER_APP_ID, f.card.wowFolder, true);
    // Before the move ends, the adopt either finished (records unguarded: it is done once the same read
    // of the adoptable cards is, its records written a few turns later) or waits its turn.
    await Promise.race([adopting, f.cards.adoptable(true).then(settle)]);
    named!("Relabelled");
    await following;
    await adopting;

    expect(f.stored().installWowCards).toEqual([f.card.record(OTHER_APP_ID, "Relabelled")]);
  });
});

test("a record from before card ids names no card to find: it is never taken for the card in", async () => {
  const f = cardsOver({ records: (c) => [{ appId: APP_ID, mount: c.mount, name: "WoWCard" }] });

  expect(await f.cards.inserted(APP_ID)).toBeNull();
  expect(await f.cards.out(APP_ID)).toEqual({ name: "WoWCard" });
});
