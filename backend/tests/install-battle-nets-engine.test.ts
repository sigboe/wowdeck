/**
 * Install WoW's existing Battle.nets on the real engine: Steam shortcuts
 * whose prefix already holds Battle.net, offered before a new one
 * (install.battleNets) with the WoW clients each already has, the
 * player's choice registered (install.useBattleNet), and Install WoW
 * unavailable on DroidDeck (install.available). Steam's folder is a
 * fixture under a temporary home.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import { writeProductDb } from "./helpers/productDb";
import { writeShortcuts, type ShortcutFixture } from "./helpers/steamShortcuts";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const SPIKE = 3434826859;
const SECOND = 2596113170;
const EBONHOLD = 2552495226;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function shortcut(appId: number, name: string): ShortcutFixture {
  return { appId, name, exe: `/home/deck/.local/share/Steam/steamapps/compatdata/${appId}/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe` };
}

async function engineOverHome({ droidDeck = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-install-battle-nets-"));
  roots.push(root);
  const home = join(root, "home");
  const steam = join(home, ".local/share/Steam");
  mkdirSync(steam, { recursive: true });
  const system = join(root, "system");
  mkdirSync(join(system, "usr/local/bin"), { recursive: true });
  if (droidDeck) {
    const launcher = join(system, "usr/local/bin/droiddeck-store-launch");
    writeFileSync(launcher, "#!/bin/sh\n");
    chmodSync(launcher, 0o755);
  }
  const engine = await startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9"),
    systemRoot: system,
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 2),
    out: () => {},
  });
  const prefix = (appId: number) => join(steam, "steamapps/compatdata", String(appId), "pfx/drive_c");
  return {
    engine,
    home,
    steam,
    pfx: (appId: number) => join(steam, "steamapps/compatdata", String(appId), "pfx"),
    /** Give the shortcut `appId` a prefix, with Battle.net in it or without. */
    prefix(appId: number, battleNet: boolean) {
      mkdirSync(join(prefix(appId), "windows"), { recursive: true });
      if (battleNet) {
        const folder = join(prefix(appId), "Program Files (x86)/Battle.net");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "Battle.net Launcher.exe"), "MZ");
      }
    },
  };
}

test("no Steam shortcut means no existing Battle.net", async () => {
  const { engine } = await engineOverHome();
  expect(await engine.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
});

test("a shortcut whose prefix holds Battle.net is an existing Battle.net", async () => {
  const { engine, steam, prefix } = await engineOverHome();
  writeShortcuts(steam, [shortcut(SPIKE, "Battle.net")]);
  prefix(SPIKE, true);

  expect(await engine.call("install.battleNets", {})).toEqual({
    result: { battleNets: [{ appId: SPIKE, name: "Battle.net", clients: [] }] },
    error: null,
  });
});

test("several existing Battle.nets come in Steam's shortcut order, skipping prefixes without one", async () => {
  const { engine, steam, prefix } = await engineOverHome();
  writeShortcuts(steam, [
    shortcut(SECOND, "World of Warcraft"),
    { appId: EBONHOLD, name: "Project Ebonhold", exe: "/opt/ebonhold/Wow.exe" },
    shortcut(7777, "Old launcher"),
    shortcut(SPIKE, "Battle.net"),
  ]);
  prefix(SECOND, true);
  prefix(EBONHOLD, false);
  // 7777 has no prefix at all.
  prefix(SPIKE, true);

  expect(await engine.call("install.battleNets", {})).toEqual({
    result: {
      battleNets: [
        { appId: SECOND, name: "World of Warcraft", clients: [] },
        { appId: SPIKE, name: "Battle.net", clients: [] },
      ],
    },
    error: null,
  });
});

test("a shortcut whose prefix lacks Battle.net is not offered", async () => {
  const { engine, steam, prefix } = await engineOverHome();
  writeShortcuts(steam, [shortcut(SPIKE, "Battle.net")]);
  prefix(SPIKE, false);

  expect(await engine.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
});

test("a Steam folder reached twice (~/.steam/steam links to it) lists each Battle.net once", async () => {
  const { engine, home, steam, prefix } = await engineOverHome();
  writeShortcuts(steam, [shortcut(SPIKE, "Battle.net")]);
  prefix(SPIKE, true);
  mkdirSync(join(home, ".steam"), { recursive: true });
  symlinkSync(steam, join(home, ".steam/steam"));

  expect(await engine.call("install.battleNets", {})).toEqual({
    result: { battleNets: [{ appId: SPIKE, name: "Battle.net", clients: [] }] },
    error: null,
  });
});

test("Install WoW is available outside DroidDeck", async () => {
  const { engine } = await engineOverHome();
  expect(await engine.call("install.available", {})).toEqual({ available: true });
});

test("on DroidDeck Install WoW reports itself unavailable and lists no Battle.net", async () => {
  const { engine, steam, prefix } = await engineOverHome({ droidDeck: true });
  writeShortcuts(steam, [shortcut(SPIKE, "Battle.net")]);
  prefix(SPIKE, true);

  expect(await engine.call("install.available", {})).toEqual({ available: false });
  expect(await engine.call("install.battleNets", {})).toMatchObject({
    result: null,
    error: { code: "not_on_droiddeck" },
  });
});

test("an existing Battle.net lists the WoW clients it has installed, from its product.db", async () => {
  const { engine, steam, prefix, pfx } = await engineOverHome();
  writeShortcuts(steam, [shortcut(SPIKE, "Battle.net")]);
  prefix(SPIKE, true);
  // Classic Era and Anniversary, plus a game that isn't WoW; the folder needn't exist.
  // Classic's download was cancelled: Battle.net keeps it listed, not installed, and takes it again (DEVICE kaptan 2026-12-03).
  writeProductDb(pfx(SPIKE), [
    { uid: "wow_classic_era", installPath: "Z:/home/deck/Games/World of Warcraft", subfolder: "_classic_era_" },
    { uid: "pro", installPath: "C:/Program Files (x86)/Overwatch", subfolder: "" },
    { uid: "wow_classic", installPath: "Z:/home/deck/Games/World of Warcraft", subfolder: "_classic_", installed: false },
    { uid: "wow_anniversary", installPath: "Z:/gone/World of Warcraft", subfolder: "_anniversary_" },
  ]);

  expect(await engine.call("install.battleNets", {})).toEqual({
    result: { battleNets: [{ appId: SPIKE, name: "Battle.net", clients: ["wow_classic_era", "wow_anniversary"] }] },
    error: null,
  });
});

describe("the player's existing Battle.net (install.useBattleNet)", () => {
  test("registers the prefix of a shortcut that holds Battle.net", async () => {
    const { engine, steam, prefix } = await engineOverHome();
    writeShortcuts(steam, [shortcut(SPIKE, "Battle.net")]);
    prefix(SPIKE, true);

    expect(await engine.call("install.useBattleNet", { appId: SPIKE })).toEqual({
      result: { appId: SPIKE },
      error: null,
    });
    // Past the registration: the Agent helper's start fails further on, with no Proton in this home.
    const started = await engine.call("install.agentStart", { appId: SPIKE });
    expect(started.error?.code).not.toBe("unknown_prefix");
  });

  test("refuses a shortcut whose prefix holds no Battle.net, and registers nothing", async () => {
    const { engine, steam, prefix } = await engineOverHome();
    writeShortcuts(steam, [shortcut(SPIKE, "Battle.net"), { appId: EBONHOLD, name: "Project Ebonhold", exe: "/opt/ebonhold/Wow.exe" }]);
    prefix(EBONHOLD, false);

    for (const appId of [EBONHOLD, SPIKE, SECOND]) {
      expect(await engine.call("install.useBattleNet", { appId })).toMatchObject({
        result: null,
        error: { code: "no_battle_net" },
      });
      expect((await engine.call("install.agentStart", { appId })).error?.code).toBe("unknown_prefix");
    }
  });

  test("refuses what isn't a shortcut appid, and DroidDeck", async () => {
    const { engine } = await engineOverHome();
    expect(await engine.call("install.useBattleNet", { appId: -1 })).toMatchObject({ error: { code: "invalid_request" } });

    const droid = await engineOverHome({ droidDeck: true });
    writeShortcuts(droid.steam, [shortcut(SPIKE, "Battle.net")]);
    droid.prefix(SPIKE, true);
    expect(await droid.engine.call("install.useBattleNet", { appId: SPIKE })).toMatchObject({
      error: { code: "not_on_droiddeck" },
    });
  });
});

describe("a card's own Battle.net (ADR 0025)", () => {
  const CARD_ID = "5f0c1d2e-8a4b-4c6d-9e7f-0a1b2c3d4e5f";

  /**
   * A card Install WoW set up on this machine, mounted in the fixture's
   * media folder: Battle.net in `<card>/WoWDeck/prefix`, the marker in its
   * WoW folder, its shortcut in Steam, and the machine's record of it in
   * the engine's state file, as Install WoW leaves them.
   */
  async function cardOverHome({ marker = {} as Record<string, unknown> | string, record = {} as Record<string, unknown> } = {}) {
    const root = mkdtempSync(join(tmpdir(), "wowdeck-card-battle-net-"));
    roots.push(root);
    const home = join(root, "home");
    const steam = join(home, ".local/share/Steam");
    const data = join(root, "data");
    const card = join(root, "run/media/deck/WoWCard");
    const wowFolder = join(card, "World of Warcraft");
    const prefix = join(card, "WoWDeck/prefix");
    mkdirSync(join(prefix, "pfx/drive_c/Program Files (x86)/Battle.net"), { recursive: true });
    writeFileSync(join(prefix, "pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe"), "MZ");
    mkdirSync(wowFolder, { recursive: true });
    const written = typeof marker === "string"
      ? marker
      : JSON.stringify({ branding: "world-of-warcraft", artworkSet: "main", prefix: "../WoWDeck/prefix", cardId: CARD_ID, ...marker });
    writeFileSync(join(wowFolder, "wowdeck.json"), written);
    writeShortcuts(steam, [{ appId: SPIKE, name: "World of Warcraft", exe: join(prefix, "pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe"), launchOptions: `STEAM_COMPAT_DATA_PATH="${prefix}" %command%` }]);
    mkdirSync(data, { recursive: true });
    const installWowCards = [{ appId: SPIKE, mount: card, cardId: CARD_ID, ...record }];
    writeFileSync(join(data, "state.json"), JSON.stringify({ installations: [], addons: [], settings: {}, installWowCards }));
    const start = async () =>
      startEngine({
        ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
        systemRoot: join(root, "system"),
        network: new ReplayNetwork(await loadCassette("wowup-hub")),
        now: () => Date.UTC(2026, 11, 5),
        out: () => {},
      });
    return { root, steam, card, wowFolder, prefix, engine: await start(), start };
  }

  test("is offered with its card's WoW folder and the clients its product.db has, and still after an engine restart", async () => {
    const f = await cardOverHome();
    writeProductDb(join(f.prefix, "pfx"), [
      { uid: "wow_classic_era", installPath: "W:/World of Warcraft", subfolder: "_classic_era_" },
    ]);
    const offered = {
      result: { battleNets: [{ appId: SPIKE, name: "World of Warcraft", clients: ["wow_classic_era"], cardFolder: f.wowFolder }] },
      error: null,
    };

    expect(await f.engine.call("install.battleNets", {})).toEqual(offered);
    const restarted = await f.start();
    expect(await restarted.call("install.battleNets", {})).toEqual(offered);
  });

  test("the player's pick registers its prefix on the card", async () => {
    const f = await cardOverHome();

    expect(await f.engine.call("install.useBattleNet", { appId: SPIKE })).toEqual({ result: { appId: SPIKE }, error: null });
    expect((await f.engine.call("install.agentStart", { appId: SPIKE })).error?.code).not.toBe("unknown_prefix");
  });

  const ignored: [string, Parameters<typeof cardOverHome>[0]][] = [
    ["a marker that isn't JSON", { marker: "{ not json" }],
    ["a marker with no card id", { marker: { cardId: undefined } }],
    ["a marker with a branding WoWDeck doesn't know", { marker: { branding: "diablo" } }],
    ["a marker whose prefix lies outside the card", { marker: { prefix: "../../../../../home/WoWDeck/prefix" } }],
    ["a marker whose prefix is an absolute path", { marker: { prefix: "/tmp/WoWDeck/prefix" } }],
    ["a marker carrying another card's id", { marker: { cardId: "00000000-0000-4000-8000-000000000000" } }],
    ["a record from before card ids", { record: { cardId: undefined } }],
  ];
  for (const [what, options] of ignored) {
    test(`${what} isn't offered, nor registered`, async () => {
      const f = await cardOverHome(options);

      expect(await f.engine.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
      expect((await f.engine.call("install.useBattleNet", { appId: SPIKE })).error?.code).toBe("no_battle_net");
    });
  }

  test("a prefix that leaves the card through a link isn't offered", async () => {
    const f = await cardOverHome();
    const elsewhere = join(f.root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    rmSync(join(f.card, "WoWDeck"), { recursive: true });
    mkdirSync(join(elsewhere, "prefix/pfx/drive_c/Program Files (x86)/Battle.net"), { recursive: true });
    writeFileSync(join(elsewhere, "prefix/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe"), "MZ");
    symlinkSync(elsewhere, join(f.card, "WoWDeck"));

    expect(await f.engine.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
  });

  test("with the card out it isn't offered", async () => {
    const f = await cardOverHome();
    rmSync(f.card, { recursive: true });

    expect(await f.engine.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
  });

  test("once its shortcut is gone from Steam it isn't offered", async () => {
    const f = await cardOverHome();
    writeShortcuts(f.steam, []);

    expect(await f.engine.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
  });
});
