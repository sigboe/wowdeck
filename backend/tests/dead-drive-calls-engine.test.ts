/**
 * Many calls at once for a drive that never answers (#556): each asks
 * Presence before it reads an installation's or a shortcut's files, so it
 * answers as it does for an installation that is out, and the list and the
 * other drives go on answering. The real engine over the card fixture.
 *
 * The dead card's folder check never ends, and the files the calls would
 * read are pipes nobody writes to: a read of one holds a file thread, as a
 * read on a dead mount does, and there is only one thread per CPU.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MethodMap, MethodName } from "../src/api/contracts";
import { configFromEnv, startEngine } from "../src/engine";
import { isDirectory } from "../src/wow/fs/safe-fs";
import { rollbackDir } from "../src/wow/addons/RollbackCache";
import { installationIdFor } from "../src/wow/installation/InstallationDetector";
import type { WowInstallation } from "../src/wow/models";
import { card } from "./helpers/card";
import { PRODUCT_DB, writeProductDb } from "./helpers/productDb";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { BMP, syntheticPe } from "./helpers/syntheticPe";
import { waitUntil } from "./helpers/wait-until";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

/** Battle.net on the card, and one on internal storage whose WoW is on the card. */
const CARD_APP = 3434826859;
const HOME_APP = 3434826860;
/** More than the file threads of any machine the tests run on. */
const CALLS = 20;

const cleanups: (() => void)[] = [];
const consoleError = console.error;
beforeEach(() => void (console.error = () => {}));
afterEach(() => {
  console.error = consoleError;
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-dead-drive-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home/deck");
  const steam = join(home, ".local/share/Steam");
  const data = join(root, "data");
  const dead = card({ root, clients: ["_retail_"], marker: null });
  const good = card({ root, label: "Good", clients: ["_classic_era_"], marker: null, battleNet: false });
  const retail = join(dead.wowFolder, "_retail_");
  const forever = join(dead.wowFolder, "_forever_");
  mkdirSync(join(forever, "Interface/AddOns/ForeverCraftScanner"), { recursive: true });
  writeFileSync(join(forever, "Wow.exe"), "MZ");
  writeFileSync(join(forever, "Interface/AddOns/ForeverCraftScanner/ForeverCraftScanner.toc"), "## Title: Old\n## Version: 1.2\n");
  mkdirSync(join(retail, "Interface/AddOns/WowUp"), { recursive: true });
  writeFileSync(join(retail, "Interface/AddOns/WowUp/WowUp.toc"), "## Title: WowUp\n");
  const kept = join(rollbackDir({ location: retail } as WowInstallation, "managed"), "WowUp");
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, "WowUp.lua"), "12345");
  const homePrefix = join(steam, "steamapps/compatdata", String(HOME_APP), "pfx");
  const listed = [{ uid: "wow", installPath: `Z:${dead.wowFolder}`, subfolder: "_retail_" }];
  writeProductDb(join(dead.prefix, "pfx"), listed);
  writeProductDb(homePrefix, listed);
  writeShortcuts(steam, [
    { appId: CARD_APP, name: "WoW card", exe: dead.launcher, launchOptions: dead.launchOptions },
    { appId: HOME_APP, name: "WoW home", exe: join(homePrefix, "drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe") },
  ]);

  writeFileSync(dead.launcher, syntheticPe([{ id: 1, width: 16, height: 16, payload: BMP }]));
  const managed = { id: "managed", installationId: installationIdFor(retail), name: "WowUp", providerName: "WowUpHub", externalId: "1", installedFolderList: ["WowUp"], installedFolders: "WowUp" };
  const steamAddedGames = [{ appId: CARD_APP, name: "WoW card" }, { appId: HOME_APP, name: "WoW home" }];
  mkdirSync(data);
  writeFileSync(join(data, "state.json"), JSON.stringify({ installations: [], addons: [managed], settings: { steamAddedGames } }));

  /** The checks of the dead card under way, each ended when the card answers again. */
  const hung: (() => void)[] = [];
  let silent = false;
  let limit = () => {};
  const engine = await startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    systemRoot: join(root, "system"),
    removableMedia: { root: dead.media },
    availability: {
      // A read's time limit is set right before it starts: the dead card's runs out at once, no other's ever does.
      clock: { setTimeout: (callback) => void (limit = callback as () => void), clearTimeout: () => {} },
      isDirectory: (path) => {
        if (!silent || !path.startsWith(`${dead.mount}/`)) return isDirectory(path);
        setImmediate(limit);
        return new Promise((resolve) => hung.push(() => resolve(true)));
      },
    },
    launchWorld: {
      now: () => 0,
      wait: () => new Promise(() => {}),
      observe: async () => ({ entryRunning: false, renderer: null, gameRunning: "not_running", targetRunning: null }),
      ask: async () => null,
    },
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 5),
    out: () => {},
  });
  const list = async () => (await engine.call("installations.list", {})).installations;
  await waitUntil(async () => (await list()).length === 3);
  const installations = await list();
  const at = (path: string) => installations.find((i) => i.path === path)!.id;

  const read = [
    join(dead.prefix, "pfx", PRODUCT_DB),
    join(retail, "Interface/AddOns/RetailOnly/RetailOnly.toc"),
    join(retail, "Interface/AddOns/WowUp/WowUp.toc"),
    join(forever, "Interface/AddOns/ForeverCraftScanner/ForeverCraftScanner.toc"),
  ];
  const contents = read.map((path) => readFileSync(path));
  /** The card stops answering. */
  const die = () => {
    silent = true;
    for (const path of read) {
      unlinkSync(path);
      if (Bun.spawnSync(["mkfifo", path]).exitCode !== 0) throw new Error("mkfifo failed");
    }
  };
  /** The card answers again: every read still blocked ends, and the files read as before. */
  const answer = () => {
    if (!silent) return;
    silent = false;
    read.forEach((path, n) => {
      const pipe = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
      unlinkSync(path);
      writeFileSync(path, contents[n]!);
      closeSync(pipe);
    });
    for (const end of hung.splice(0)) end();
  };
  cleanups.push(answer);
  return { engine, retail: at(retail), forever: at(forever), era: at(join(good.wowFolder, "_classic_era_")), die, answer, list };
}

/** What `promise` answers, or "no answer" after 3 s. */
const soon = <T>(promise: Promise<T>) => Promise.race([promise, Bun.sleep(3_000).then(() => "no answer" as const)]);

type F = Awaited<ReturnType<typeof fixture>>;
/** A call for the dead card's files, its answer while the card is silent, and part of it while it answers. */
interface Case<K extends MethodName = MethodName> {
  name: string;
  method: K;
  params: (f: F) => MethodMap[K]["params"];
  silent: unknown;
  live: unknown;
}
const kind = <K extends MethodName>(c: Case<K>) => c as unknown as Case;

const cases = [
  kind({
    name: "launch.state for a Battle.net on the drive",
    method: "launch.state",
    params: () => ({ appId: CARD_APP }),
    silent: { state: null },
    live: { state: { clients: [{ kind: "battlenet" }, { kind: "wow" }] } },
  }),
  kind({
    name: "launch.state for a Battle.net elsewhere whose WoW is on the drive",
    method: "launch.state",
    params: () => ({ appId: HOME_APP }),
    silent: { state: null },
    live: { state: { clients: [{ kind: "battlenet" }, { kind: "wow" }] } },
  }),
  kind({
    name: "launch.icon",
    method: "launch.icon",
    params: () => ({ appId: CARD_APP, targetId: "battlenet" }),
    silent: { icon: null },
    live: { icon: expect.stringMatching(/^data:image/) },
  }),
  kind({
    name: "addons.folders for a managed addon",
    method: "addons.folders",
    params: (f) => ({ installationId: f.retail, addonId: "managed" }),
    silent: expect.objectContaining({ folders: [expect.objectContaining({ name: "WowUp", present: false })] }),
    live: { folders: [{ name: "WowUp", present: true }] },
  }),
  kind({
    name: "addons.folders for an unmanaged addon",
    method: "addons.folders",
    params: (f) => ({ installationId: f.retail, addonId: "unmanaged:RetailOnly" }),
    silent: { refused: "not_found" },
    live: { folders: [{ name: "RetailOnly", present: true }] },
  }),
  kind({
    name: "addons.findSources for an unmanaged addon",
    method: "addons.findSources",
    params: (f) => ({ installationId: f.retail, folderName: "RetailOnly" }),
    silent: { refused: "invalid_request" },
    live: { results: [] },
  }),
  kind({
    name: "foreverwowcraft.state",
    method: "foreverwowcraft.state",
    params: (f) => ({ installationId: f.forever }),
    silent: expect.objectContaining({ client: "forever", oldScanner: null }),
    live: { oldScanner: { version: "1.2" } },
  }),
  kind({
    name: "rollback.status",
    method: "rollback.status",
    params: () => ({}),
    silent: { bytes: 0, count: 0 },
    live: { bytes: 5, count: 1 },
  }),
  kind({
    name: "system.diagnostics",
    method: "system.diagnostics",
    params: () => ({}),
    silent: expect.objectContaining({ installations: expect.not.arrayContaining([expect.objectContaining({ companionAddonDetected: true })]) }),
    live: { installations: expect.arrayContaining([expect.objectContaining({ companionAddonDetected: true })]) },
  }),
];

test.each(cases.map((c) => [c.name, c] as const))("20 calls at once, %s: they, the list and the other drive answer", async (_name, { method, params, silent, live }) => {
  const f = await fixture();
  const ask = () => f.engine.call(method, params(f) as never).catch((error: { code?: string }) => ({ refused: error.code }));
  expect(await ask()).toMatchObject(live as object);

  f.die();
  const calls = Array.from({ length: CALLS }, ask);
  const list = await soon(f.list());
  expect(list === "no answer" ? list : list.map((i) => [i.id, i.availability]).sort()).toEqual(
    [[f.retail, "notInserted"], [f.forever, "notInserted"], [f.era, "available"]].sort(),
  );
  expect(await soon(f.engine.call("addons.list", { installationId: f.era }))).toMatchObject({ addons: [{ folderName: "EraOnly" }] });
  expect(await soon(Promise.all(calls))).toEqual(Array(CALLS).fill(silent));

  f.answer();
  await waitUntil(async () => (await f.list()).every((i) => i.availability === "available"));
  expect(await ask()).toMatchObject(live as object);
});
