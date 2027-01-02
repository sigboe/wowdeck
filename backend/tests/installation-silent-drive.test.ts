/**
 * A scan and a drive that doesn't answer (GLOSSARY: Unavailable
 * installation): what is on it stays as it was, and once it answers, the
 * next look scans again and does what the missed scan would have. The
 * installation service over the shared card fixture; the drive answers when
 * the test says so.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Presence } from "../src/wow/cards/Presence";
import { InstallationService } from "../src/wow/installation/InstallationService";
import { StateStore } from "../src/wow/storage/StateStore";
import { card } from "./helpers/card";
import { writeShortcuts } from "./helpers/steamShortcuts";

const APP_ID = 3434826859;
const roots: string[] = [];
const consoleError = console.error;
beforeEach(() => void (console.error = () => {}));
afterEach(() => {
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A card with Classic Era, linked to its Battle.net shortcut, and the service over it. `silent` keeps the scan from reading it. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-silent-drive-"));
  roots.push(root);
  const home = join(root, "home/deck");
  const c = card({ root, clients: ["_classic_era_"] });
  writeShortcuts(join(home, ".local/share/Steam"), [{ appId: APP_ID, name: "WoW", exe: c.launcher, launchOptions: c.launchOptions }]);
  const store = new StateStore(join(root, "state.json"));
  store.addInstallWowCard(APP_ID, c.mount, c.cardId, "WoWCard");
  const real = new Presence({ homeDir: "/home/deck", removableMedia: c.media, mountId: async () => null });
  const drive = { silent: false, scans: 0 };
  const service = new InstallationService(store, async (_id, remove) => remove(), () => {}, {
    folder: (folder, owns) => real.folder(folder, owns),
    cardOn: (path) => real.cardOn(path),
    driveOf: (path) => real.driveOf(path),
    realPath: (path) => real.realPath(path),
    drives: async () => (drive.silent ? { answering: [], silent: [c.mount], readable: (path) => real.driveOf(path) === null } : real.drives()),
  });
  service.foundListeners.add(() => void drive.scans++);
  const register = () => service.register(home, { appId: APP_ID, folder: c.wowFolder, clientFolder: "_classic_era_" });
  return { home, card: c, store, service, drive, register, era: join(c.wowFolder, "_classic_era_") };
}

test("a download's folder on a drive that doesn't answer registers nothing yet, and says so; a folder with no client in it registers none", async () => {
  const f = fixture();
  f.drive.silent = true;
  expect(await f.register()).toBeUndefined();
  f.drive.silent = false;
  expect(await f.register()).toMatchObject({ path: f.era, steamGames: [{ appId: APP_ID }] });
  expect(await f.service.register(f.home, { appId: APP_ID, folder: f.card.wowFolder, clientFolder: "_retail_" })).toBeNull();
});

test("a drive left out keeps its installations' Steam links, also when it answers before the scan ends", async () => {
  const f = fixture();
  await f.register();

  f.drive.silent = true;
  expect(await f.service.scan(f.home)).toMatchObject([{ availability: "available", steamGames: [{ appId: APP_ID }] }]);
});

test("once the drive answers, the next look scans again, once; while it doesn't, none does", async () => {
  const f = fixture();
  f.drive.silent = true;
  await f.service.scan(f.home);
  expect(f.drive.scans).toBe(1);

  expect(await f.service.recheck()).toBe(false);
  expect(f.drive.scans).toBe(1);
  f.drive.silent = false;
  expect(await f.service.recheck()).toBe(true);
  expect(f.service.list().map((i) => i.location)).toEqual([f.era]);
  expect(await f.service.recheck()).toBe(false);
  expect(f.drive.scans).toBe(2);
});

test("Find WoW brings back a removed installation on a drive that answers later; one removed after it stays removed", async () => {
  const f = fixture();
  await f.service.scan(f.home);
  const { id } = f.service.list()[0]!;

  // Removed after Find WoW missed its drive.
  f.drive.silent = true;
  await f.service.find(f.home);
  await f.service.remove(id);
  f.drive.silent = false;
  await f.service.recheck();
  expect(f.service.list()).toEqual([]);

  f.drive.silent = true;
  expect((await f.service.find(f.home)).restored).toBe(0);
  // A scan that brings nothing back doesn't make Find WoW's wish forgotten.
  await f.service.scan(f.home);
  f.drive.silent = false;
  await f.service.recheck();
  expect(f.service.list().map((i) => i.id)).toEqual([id]);
});

test("a shortcut that names SteamOS's link to the card finds its client, and keeps it linked scan after scan", async () => {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-link-"));
  roots.push(root);
  const home = join(root, "home/deck");
  // Deeper than the look at a card's top reaches, so only the shortcut leads to it.
  const c = card({ root, clients: ["_classic_era_"], wowAt: "Games/Blizzard/World of Warcraft", marker: null, battleNet: false });
  const link = join(c.media, "mmcblk0p1");
  symlinkSync(c.mount, link);
  const era = join(link, "Games/Blizzard/World of Warcraft/_classic_era_");
  writeShortcuts(join(home, ".local/share/Steam"), [{ appId: APP_ID, name: "WoW Classic", exe: join(era, "WowClassic.exe") }]);
  const presence = new Presence({ homeDir: home, removableMedia: c.media, mountId: async () => null });
  const service = new InstallationService(new StateStore(join(root, "state.json")), async (_id, remove) => remove(), () => {}, presence);

  for (let scan = 0; scan < 2; scan++) {
    expect(await service.scan(home)).toMatchObject([{ path: era, version: "1.15.7", availability: "available", steamGames: [{ appId: APP_ID }] }]);
  }
});
