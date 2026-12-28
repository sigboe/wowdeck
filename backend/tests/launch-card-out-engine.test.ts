/**
 * Play while a card is out (#420, ADR 0025): `launch.state` on the real
 * engine names the card a card Battle.net's shortcut belongs to while that
 * card isn't in (Cards.out), so Play can read "Insert card". A
 * shortcut on internal storage never gets a card. The card is the shared
 * card fixture, which the test unmounts and mounts again.
 */

import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import { card } from "./helpers/card";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const CARD_APP = 3434826859;
const HOME_APP = 3434826860;
const LAUNCHER = "pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * A card Battle.net's shortcut (its prefix on the card, ADR 0025) and a
 * Battle.net shortcut on internal storage, both linked, and the machine's
 * record of the card. `record` changes the record as stored.
 */
async function fixture({ record = {} as Record<string, unknown>, linked = true, droidDeck = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-out-"));
  roots.push(root);
  const home = join(root, "home/deck");
  const steam = join(home, ".local/share/Steam");
  const data = join(root, "data");
  // Out when the engine starts.
  const c = card({ root, out: true });
  const homePrefix = join(steam, "steamapps/compatdata", String(HOME_APP));
  writeShortcuts(steam, [
    {
      appId: CARD_APP,
      name: "World of Warcraft (WoWCard)",
      exe: c.launcher,
      launchOptions: c.launchOptions,
    },
    { appId: HOME_APP, name: "World of Warcraft", exe: join(homePrefix, LAUNCHER), launchOptions: "" },
  ]);
  mkdirSync(data, { recursive: true });
  writeFileSync(
    join(data, "state.json"),
    JSON.stringify({
      installations: [],
      addons: [],
      settings: {
        steamAddedGames: [
          ...(linked ? [{ appId: CARD_APP, name: "World of Warcraft (WoWCard)" }] : []),
          { appId: HOME_APP, name: "World of Warcraft" },
        ],
      },
      installWowCards: [{ ...c.record(CARD_APP, "WoWCard"), ...record }],
    }),
  );
  const system = join(root, "system");
  if (droidDeck) {
    // DroidDeck's store launcher owns Play (PlayOwner).
    mkdirSync(join(system, "usr/local/bin"), { recursive: true });
    writeFileSync(join(system, "usr/local/bin/droiddeck-store-launch"), "#!/bin/sh\n");
    chmodSync(join(system, "usr/local/bin/droiddeck-store-launch"), 0o755);
  }
  const engine = await startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    systemRoot: system,
    removableMedia: { root: c.media },
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 5),
    out: () => {},
  });
  return {
    root,
    engine,
    insert: () => c.mountAt(),
    takeOut: () => c.unmount(),
    state: (appId = CARD_APP) => engine.call("launch.state", { appId }),
  };
}

test("with the card out, the card's shortcut has no launch state and names the card to insert", async () => {
  const f = await fixture();

  expect(await f.state()).toEqual({ state: null, cardOut: { name: "WoWCard" } });
});

test("with the card back in, it names no card, and out again it does, with no restart", async () => {
  const f = await fixture();

  f.insert();
  expect(await f.state()).toEqual({ state: null });
  f.takeOut();
  expect(await f.state()).toEqual({ state: null, cardOut: { name: "WoWCard" } });
});

test("a shortcut on internal storage never names a card, also with its prefix missing", async () => {
  const f = await fixture();

  expect(await f.state(HOME_APP)).toEqual({ state: null });
});

test("a card recorded before names were kept is named by the card rule", async () => {
  const f = await fixture({ record: { name: undefined } });

  // Out, its mount names no device: an unlabelled drive.
  expect(await f.state()).toEqual({ state: null, cardOut: { name: "USB drive" } });
});

test("a card shortcut that isn't a linked game names no card: WoWDeck's Play isn't on its page", async () => {
  const f = await fixture({ linked: false });

  expect(await f.state()).toEqual({ state: null });
});

test("on DroidDeck, which owns Play, no card is named", async () => {
  const f = await fixture({ droidDeck: true });

  expect(await f.state()).toEqual({ state: null });
});
