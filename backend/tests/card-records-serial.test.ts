/**
 * Card records written by CardMove and CardAdopt one at a time (ADR 0025):
 * a card's move that reads the records, then waits on the card's name,
 * must not write back a record an adopt removed meanwhile. The modules
 * over a temporary media folder, the records in memory, the name the test
 * hands out when it chooses.
 */

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CardAdopt } from "../src/wow/install/CardAdopt";
import { cardLaunchOptions } from "../src/wow/install/CardMarker";
import { CardMove } from "../src/wow/install/CardMove";
import { Serial } from "../src/wow/install/InstallCommon";

const CARD_ID = "5f0c1d2e-8a4b-4c6d-9e7f-0a1b2c3d4e5f";
const REMOVED = 3434826859;
const NEW = 3971243381;

/** Let the file reads run until `done`, or give up after a bounded number of turns. */
async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200 && !done(); turn++) await new Promise((r) => setTimeout(r, 1));
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("an adopt that replaces a removed shortcut while the card's move waits on its name isn't undone by the move", async () => {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-serial-"));
  roots.push(root);
  const home = join(root, "home/deck");
  const media = join(root, "run/media");
  const old = join(media, "deck/WoWCard");
  const mount = join(media, "deck/Relabelled");
  mkdirSync(join(mount, "WoWDeck/prefix/pfx"), { recursive: true });
  mkdirSync(join(mount, "World of Warcraft"), { recursive: true });
  writeFileSync(
    join(mount, "World of Warcraft/wowdeck.json"),
    JSON.stringify({ branding: "world-of-warcraft-classic", artworkSet: "horde", prefix: "../WoWDeck/prefix", cardId: CARD_ID }),
  );
  // Recorded at its old path; its shortcut the player removed.
  let records = [{ appId: REMOVED, mount: old, cardId: CARD_ID, name: "WoWCard" }];
  const cards = {
    list: () => records.map((record) => ({ ...record })),
    add(appId: number, at: string, cardId: string, name: string) {
      records = [...records.filter((record) => record.appId !== appId), { appId, mount: at, cardId, name }];
    },
    remove(appId: number) {
      records = records.filter((record) => record.appId !== appId);
    },
  };
  const shortcuts = {
    find: async (appId: number) =>
      appId === NEW
        ? { appId, name: "World of Warcraft", exe: "", startDir: "", launchOptions: cardLaunchOptions(mount), icon: "" }
        : null,
  };
  const serial = new Serial();
  let named!: (name: string) => void;
  const move = new CardMove({
    mediaRoot: media,
    homeDir: home,
    cardName: () => new Promise((resolve) => (named = resolve)),
    cards,
    folders: { move: () => {} },
    installations: { move: () => {} },
    download: { move: () => {} },
    shortcuts,
    serial,
  });
  const adopt = new CardAdopt({
    playOwner: "wowdeck",
    mediaRoot: media,
    homeDir: home,
    cardName: async () => "Relabelled",
    cards,
    shortcuts,
    link: async () => {},
    prefixes: { add: () => {} },
    ready: { start: () => {} },
    serial,
  });

  const following = move.follow();
  await until(() => named !== undefined);
  let adopted = false;
  const adopting = adopt.adopt(NEW, join(mount, "World of Warcraft"), true).finally(() => (adopted = true));
  // Before the move ends, the adopt either finished (records unguarded) or waits its turn.
  await until(() => adopted);
  named("Relabelled");
  await following;
  await adopting;

  expect(records).toEqual([{ appId: NEW, mount, cardId: CARD_ID, name: "Relabelled" }]);
});
