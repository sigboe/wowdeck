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
