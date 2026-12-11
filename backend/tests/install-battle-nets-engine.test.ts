/**
 * Install WoW's existing Battle.nets on the real engine: Steam shortcuts
 * whose prefix already holds Battle.net, offered before a new one
 * (install.battleNets) with the WoW clients each already has, a card's own
 * Battle.net offered only for its card's WoW folders (install.checkWowFolder),
 * and Install WoW unavailable on DroidDeck (install.available). Steam's
 * folder is a fixture under a temporary home.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import { FILESYSTEM } from "../src/wow/install/WowFolders";
import { card } from "./helpers/card";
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

describe("a card's own Battle.net (ADR 0025)", () => {
  /**
   * A card Install WoW set up on this machine (the shared card fixture),
   * mounted in the fixture's media folder: Battle.net in `<card>/WoWDeck/prefix`, the marker in its
   * WoW folder, its shortcut in Steam, and the machine's record of it in
   * the engine's state file, as Install WoW leaves them.
   */
  async function cardOverHome({ marker = {} as Record<string, unknown> | string, record = {} as Record<string, unknown> } = {}) {
    const root = mkdtempSync(join(tmpdir(), "wowdeck-card-battle-net-"));
    roots.push(root);
    // The user deck, whose cards udisks mounts in the media folder's `deck`.
    const home = join(root, "home/deck");
    const steam = join(home, ".local/share/Steam");
    const data = join(root, "data");
    const c = card({ root, marker: typeof marker === "string" ? marker : { branding: "world-of-warcraft", artworkSet: "main", ...marker } });
    const { wowFolder, prefix } = c;
    writeShortcuts(steam, [{ appId: SPIKE, name: "World of Warcraft", exe: c.launcher, launchOptions: c.launchOptions }]);
    mkdirSync(data, { recursive: true });
    const installWowCards = [{ ...c.record(SPIKE), ...record }];
    writeFileSync(join(data, "state.json"), JSON.stringify({ installations: [], addons: [], settings: {}, installWowCards }));
    const start = async () =>
      startEngine({
        ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
        systemRoot: join(root, "system"),
        network: new ReplayNetwork(await loadCassette("wowup-hub")),
        now: () => Date.UTC(2026, 11, 5),
        out: () => {},
        // The card is formatted for Linux, whatever the test's temporary folder is on.
        driveStats: async () => ({ type: FILESYSTEM.ext4, bavail: 1_000_000, bsize: 4096 }),
        removableMedia: { root: join(root, "run/media") },
      });
    /** The card's Battle.net as the location page offers it for the card's WoW folder. */
    const onCard = async (engine: Awaited<ReturnType<typeof start>>) =>
      ((await engine.call("install.checkWowFolder", { folder: wowFolder })).result?.choice.battleNet ?? null);
    return { root, steam, card: c.mount, wowFolder, prefix, engine: await start(), start, onCard };
  }

  test("is never offered on the Battle.net page, which is for WoW folders elsewhere, yet is the card's own for its WoW folder, also after an engine restart", async () => {
    const f = await cardOverHome();

    expect(await f.engine.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
    expect(await f.onCard(f.engine)).toMatchObject({ kind: "own", appId: SPIKE });
    const restarted = await f.start();
    expect(await restarted.call("install.battleNets", {})).toEqual({ result: { battleNets: [] }, error: null });
    expect(await f.onCard(restarted)).toMatchObject({ kind: "own", appId: SPIKE });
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
    test(`${what} isn't the card's own`, async () => {
      const f = await cardOverHome(options);

      expect((await f.onCard(f.engine))?.kind).not.toBe("own");
    });
  }

  test("a prefix that leaves the card through a link isn't the card's own", async () => {
    const f = await cardOverHome();
    const elsewhere = join(f.root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    rmSync(join(f.card, "WoWDeck"), { recursive: true });
    mkdirSync(join(elsewhere, "prefix/pfx/drive_c/Program Files (x86)/Battle.net"), { recursive: true });
    writeFileSync(join(elsewhere, "prefix/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe"), "MZ");
    symlinkSync(elsewhere, join(f.card, "WoWDeck"));

    expect((await f.onCard(f.engine))?.kind).not.toBe("own");
  });

  test("once its shortcut is gone from Steam it isn't the card's own", async () => {
    const f = await cardOverHome();
    writeShortcuts(f.steam, []);

    expect((await f.onCard(f.engine))?.kind).not.toBe("own");
  });
});
