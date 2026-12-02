/**
 * Unavailable installation (GLOSSARY, #376) through the engine's RPC: with
 * Classic Era's folder taken away mid-session, every method that would
 * change it, scan it or back it up answers "installation_unavailable",
 * background work leaves it as it was, and putting the folder back lets
 * the work resume. The real engine, assembled in-process with Retail and
 * Classic Era.
 */

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MethodName } from "../src/api/contracts";
import { configFromEnv, startEngine } from "../src/engine";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const PRODUCT: Record<string, string> = { _retail_: "wow", _classic_era_: "wow_classic_era" };

/** Retail and Classic Era with one addon folder and a WTF folder each; Classic Era's "card" can come out. */
async function twoInstallations() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-unavailable-rpc-"));
  roots.push(root);
  const homeDir = join(root, "home");
  const dataDir = join(root, "data");
  const wowRoot = join(homeDir, "Applications", "World of Warcraft");
  for (const [flavor, folder] of [["_retail_", "RetailOnly"], ["_classic_era_", "EraOnly"]] as const) {
    const addon = join(wowRoot, flavor, "Interface", "AddOns", folder);
    mkdirSync(addon, { recursive: true });
    mkdirSync(join(wowRoot, flavor, "WTF"), { recursive: true });
    writeFileSync(join(wowRoot, flavor, "WTF", "Config.wtf"), 'SET portal "EU"\n');
    writeFileSync(join(addon, `${folder}.toc`), `## Title: ${folder}\n## Interface: 110002\n`);
    writeFileSync(join(wowRoot, flavor, ".flavor.info"), `Product Flavor!STRING:0\n${PRODUCT[flavor]}\n`);
  }
  writeFileSync(join(wowRoot, ".build.info"), "Product!STRING:0|Version!STRING:0\nwow|11.0.2\nwow_classic_era|1.15.7\n");
  const base = configFromEnv({ HOME: homeDir, WOWDECK_DATA_DIR: dataDir }, "9.9.9");
  const start = async () =>
    startEngine({ ...base, network: new ReplayNetwork(await loadCassette("wowup-hub")), now: () => Date.UTC(2026, 10, 1) });
  const first = await start();
  const { installations } = await first.call("installations.list", {});
  const retail = installations.find((i) => i.gameType === "retail")!.id;
  const era = installations.find((i) => i.gameType === "classic_era")!.id;
  // Classic Era's EraOnly managed from WoWUp Hub, as an install would have
  // left it: the engine started again on the state with its record.
  const stateFile = join(dataDir, "state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf-8"));
  state.addons.push({
    id: MANAGED,
    name: "EraOnly",
    installationId: era,
    providerName: "WowUpHub",
    externalId: "1",
    installedVersion: "1.0.0",
    installedFolders: "EraOnly",
    installedFolderList: ["EraOnly"],
    rollbackVersion: "0.9.0",
    channelType: 0,
    isIgnored: false,
    isLoadOnDemand: false,
  });
  writeFileSync(stateFile, JSON.stringify(state));
  const engine = await start();
  const eraFolder = join(wowRoot, "_classic_era_");
  return {
    engine,
    retail,
    era,
    eraFolder,
    stateFile: () => readFileSync(join(dataDir, "state.json"), "utf-8"),
    takeOut: () => renameSync(eraFolder, `${eraFolder}.out`),
    putBack: () => renameSync(`${eraFolder}.out`, eraFolder),
  };
}

/** Each installation-scoped method that needs the folder, with every other param it needs. */
const GUARDED: Array<[MethodName, Record<string, unknown>]> = [
  ["addons.refresh", {}],
  ["addons.install", { providerId: "WowUpHub", externalId: "1" }],
  ["addons.removeUnmanaged", { folderName: "EraOnly" }],
  ["addons.adopt", { folderName: "EraOnly", providerId: "WowUpHub", externalId: "1" }],
  ["addons.updateAll", {}],
  ["addons.importAddonList", { importString: "x" }],
  ["tradeskillmaster.removeAddons", {}],
  // The Ledger and the auction data are read from the folder: nothing stored answers for them.
  ["tradeskillmaster.ledger", {}],
  ["tradeskillmaster.ledgerItems", {}],
  ["tradeskillmaster.itemIcons", { textures: [1], size: 32 }],
  ["tradeskillmaster.ledgerExport", { account: "TEST", folder: "/nowhere" }],
  ["tradeskillmaster.refresh", {}],
  ["tradeskillmaster.setFollow", { realmId: 1, auctionHouseType: "Horde", followed: true }],
  ["tradeskillmaster.destination", {}],
  ["wtf.create", {}],
  ["wtf.restore", { fileName: "x.zip" }],
  ["wtf.copy", { sourceFlavor: "_retail_", fileName: "x.zip" }],
];

/** Classic Era's managed addon. */
const MANAGED = "managed-era-only";

/** Each method on one addon that would change it, with every other param it needs. */
const GUARDED_ADDON: Array<[MethodName, Record<string, unknown>]> = [
  ["addons.update", {}],
  ["addons.reinstall", {}],
  ["addons.rollback", {}],
  ["addons.remove", { removeLibraries: false }],
  ["addons.setChannel", { channel: "beta" }],
  ["addons.changeSource", { providerId: "WowUpHub", externalId: "2" }],
  ["addons.setIgnored", { ignored: true }],
  ["addons.setAutoUpdatePaused", { paused: true }],
];

test.each(GUARDED_ADDON)("%s on an unavailable installation's addon answers installation_unavailable, changing nothing", async (method, params) => {
  const f = await twoInstallations();
  f.takeOut();
  const state = f.stateFile();

  await expect(f.engine.call(method, { ...params, addonId: MANAGED } as never)).rejects.toMatchObject({
    code: "installation_unavailable",
  });

  expect(f.stateFile()).toBe(state);
  expect(existsSync(f.eraFolder)).toBe(false);
});

test.each(GUARDED)("%s on an unavailable installation answers installation_unavailable, changing nothing", async (method, params) => {
  const f = await twoInstallations();
  f.takeOut();
  const state = f.stateFile();

  await expect(f.engine.call(method, { ...params, installationId: f.era } as never)).rejects.toMatchObject({
    code: "installation_unavailable",
    // Not under /run/media: the refusal names the folder.
    message: expect.stringContaining(` at ${f.eraFolder}`),
  });

  expect(f.stateFile()).toBe(state);
  expect(existsSync(f.eraFolder)).toBe(false);
});

test.each(["installations.retryRecovery", "installations.verifyRecovery"] as const)(
  "%s on an unavailable installation is refused before its folder is read",
  async (method) => {
    const f = await twoInstallations();
    f.takeOut();
    const state = f.stateFile();

    expect(await f.engine.call(method, { installationId: f.era })).toMatchObject({
      installationId: f.era,
      status: "refused",
      reason: expect.stringContaining("game folder isn't available"),
    });

    expect(f.stateFile()).toBe(state);
    expect(existsSync(f.eraFolder)).toBe(false);
  },
);

test("an addon list import is refused as a whole, not entry by entry", async () => {
  const f = await twoInstallations();
  const { payload } = await f.engine.call("addons.export", { installationId: f.retail });
  f.takeOut();
  await expect(f.engine.call("addons.importAddonList", { installationId: f.era, importString: payload })).rejects.toMatchObject({
    code: "installation_unavailable",
  });
});

test("read-only answers still come from what is stored", async () => {
  const f = await twoInstallations();
  f.takeOut();

  expect(await f.engine.call("addons.list", { installationId: f.era })).toMatchObject({ unverified: true });
  expect(await f.engine.call("installations.recoveryStatus", {})).toMatchObject({
    installations: [
      { installationId: f.retail, status: "ready" },
      { installationId: f.era, status: "ready" },
    ],
  });
  expect((await f.engine.call("wtf.list", { installationId: f.era })).wtfExists).toBe(false);
});

test("background checks leave it as it was, and putting the folder back lets the work resume", async () => {
  const f = await twoInstallations();
  f.takeOut();
  const state = f.stateFile();

  await f.engine.call("addons.updateSummary", { refresh: true });
  await f.engine.call("addons.updateAll", { allInstallations: true });

  expect(f.stateFile()).toBe(state);
  expect(existsSync(f.eraFolder)).toBe(false);

  f.putBack();
  const { addons } = await f.engine.call("addons.refresh", { installationId: f.era });
  expect(addons.map((a) => a.name)).toEqual(["EraOnly"]);
});

test("removing it succeeds and touches only WoWDeck's records", async () => {
  const f = await twoInstallations();
  f.takeOut();

  await f.engine.call("installations.remove", { installationId: f.era });

  const { installations } = await f.engine.call("installations.list", {});
  expect(installations.map((i) => i.id)).toEqual([f.retail]);
  expect(existsSync(f.eraFolder)).toBe(false);
  expect(existsSync(`${f.eraFolder}.out/Interface/AddOns/EraOnly/EraOnly.toc`)).toBe(true);
});
