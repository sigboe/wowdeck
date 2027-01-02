/**
 * What changes while a scan runs: another scan, or the player removing an
 * installation (GLOSSARY: Removed installation). The older look at the disk
 * never undoes the newer change. The installation service over the shared
 * card fixture; a scan stops where the test holds it.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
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

/** A card with Retail and Classic Era, linked to its Battle.net shortcut, and the service over it after a first scan. */
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-overlapping-scans-"));
  roots.push(root);
  const home = join(root, "home/deck");
  const c = card({ root, clients: ["_retail_", "_classic_era_"] });
  writeShortcuts(join(home, ".local/share/Steam"), [{ appId: APP_ID, name: "WoW", exe: c.launcher, launchOptions: c.launchOptions }]);
  const store = new StateStore(join(root, "state.json"));
  store.addInstallWowCard(APP_ID, c.mount, c.cardId, "WoWCard");
  const real = new Presence({ homeDir: "/home/deck", removableMedia: c.media, mountId: async () => null });
  let held: { read: "folder" | "cardOn"; reached: () => void; released: Promise<void> } | null = null;
  const pass = async (read: "folder" | "cardOn") => {
    if (held?.read !== read) return;
    const { reached, released } = held;
    held = null;
    reached();
    await released;
  };
  const service = new InstallationService(store, async (_id, remove) => remove(), () => {}, {
    folder: async (folder, owns) => (await pass("folder"), real.folder(folder, owns)),
    cardOn: async (path) => (await pass("cardOn"), real.cardOn(path)),
    driveOf: (path) => real.driveOf(path),
    realPath: (path) => real.realPath(path),
    drives: () => real.drives(),
  });
  await service.scan(home);
  const at = (flavor: string) => join(c.wowFolder, flavor);
  return {
    home,
    service,
    store,
    wowFolder: c.wowFolder,
    at,
    installed: (flavor: string) => service.list().find((i) => i.location === at(flavor)),
    /** Hold the next `read`: `reached` once it is asked for, which goes on at `release`. */
    hold(read: "folder" | "cardOn") {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      held = { read, reached: reached.resolve, released: released.promise };
      return { reached: reached.promise, release: released.resolve };
    },
  };
}

test("a client registered while an older scan runs keeps its Steam link", async () => {
  const f = await fixture();
  const away = join(f.home, "_classic_era_");
  await f.service.remove(f.installed("_classic_era_")!.id);
  cpSync(f.at("_classic_era_"), away, { recursive: true });
  rmSync(f.at("_classic_era_"), { recursive: true });

  // The scan has looked at the disk, and asks which card Retail is on.
  const hold = f.hold("cardOn");
  const older = f.service.scan(f.home);
  await hold.reached;
  cpSync(away, f.at("_classic_era_"), { recursive: true });
  await f.service.register(f.home, { appId: APP_ID, folder: f.wowFolder, clientFolder: "_classic_era_" });
  expect(f.installed("_classic_era_")?.steamGames).toMatchObject([{ appId: APP_ID }]);

  hold.release();
  await older;
  expect(f.installed("_classic_era_")?.steamGames).toMatchObject([{ appId: APP_ID }]);
  expect(f.installed("_retail_")?.steamGames).toMatchObject([{ appId: APP_ID }]);
});

for (const [name, look] of [["the automatic scan", "scan"], ["Find WoW installations", "find"]] as const) {
  test(`an installation the player removes while ${name} runs stays removed`, async () => {
    const f = await fixture();
    const { id } = f.installed("_retail_")!;
    rmSync(f.at("_classic_era_"), { recursive: true });

    // The scan found Retail, and asks whether Classic Era's folder is there.
    const hold = f.hold("folder");
    const scan = f.service[look](f.home);
    await hold.reached;
    await f.service.remove(id);
    hold.release();
    await scan;
    expect(f.installed("_retail_")).toBeUndefined();
    expect(f.store.removedInstallations.map((r) => r.id)).toEqual([id]);
  });
}

test("Find WoW installations still brings back what was removed before it, when a newer scan ends first", async () => {
  const f = await fixture();
  const { id } = f.installed("_classic_era_")!;
  await f.service.remove(id);
  const hold = f.hold("cardOn");
  const find = f.service.find(f.home);
  await hold.reached;
  await f.service.scan(f.home);
  hold.release();
  expect((await find).restored).toBe(1);
  expect(f.installed("_classic_era_")?.id).toBe(id);
});
