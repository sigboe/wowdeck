/**
 * Unavailable installation (GLOSSARY): an installation whose folder can't be
 * reached right now. The engine works availability out on every list from
 * the version folder, never storing it, and keeps the installation as it
 * was. The real engine, assembled in-process with Retail and Classic Era.
 */

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import { Presence, type PresenceOptions } from "../src/wow/cards/Presence";
import { waitUntil } from "./helpers/wait-until";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const PRODUCT: Record<string, string> = { _retail_: "wow", _classic_era_: "wow_classic_era" };

/** Retail and Classic Era with one addon folder each, under ~/Applications/World of Warcraft. */
async function twoInstallations(availability?: Pick<PresenceOptions, "clock" | "isDirectory">) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-availability-"));
  roots.push(root);
  const homeDir = join(root, "home");
  const wowRoot = join(homeDir, "Applications", "World of Warcraft");
  for (const [flavor, folder] of [["_retail_", "RetailOnly"], ["_classic_era_", "EraOnly"]] as const) {
    const addon = join(wowRoot, flavor, "Interface", "AddOns", folder);
    mkdirSync(addon, { recursive: true });
    writeFileSync(join(addon, `${folder}.toc`), `## Title: ${folder}\n## Interface: 110002\n`);
    writeFileSync(join(wowRoot, flavor, ".flavor.info"), `Product Flavor!STRING:0\n${PRODUCT[flavor]}\n`);
  }
  writeFileSync(join(wowRoot, ".build.info"), "Product!STRING:0|Version!STRING:0\nwow|11.0.2\nwow_classic_era|1.15.7\n");
  const base = configFromEnv({ HOME: homeDir, WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9");
  const network = new ReplayNetwork(await loadCassette("wowup-hub"));
  const engine = await startEngine({ ...base, network, now: () => Date.UTC(2026, 10, 1), availability });
  const { installations } = await engine.call("installations.list", {});
  const era = installations.find((i) => i.gameType === "classic_era")!;
  return { engine, era, eraFolder: join(wowRoot, "_classic_era_") };
}

test("an installation whose folder goes away lists as unavailable, and as available once it returns", async () => {
  const { engine, era, eraFolder } = await twoInstallations();
  const availability = async () =>
    Object.fromEntries((await engine.call("installations.list", {})).installations.map((i) => [i.gameType, i.availability]));
  expect(await availability()).toEqual({ retail: "available", classic_era: "available" });

  await engine.call("installations.update", { installationId: era.id, autoUpdateEnabled: false });
  const before = await engine.call("addons.list", { installationId: era.id });
  renameSync(eraFolder, `${eraFolder}.out`);

  expect(await availability()).toEqual({ retail: "available", classic_era: "unavailable" });
  // Kept as it was: its preferences and identity are untouched.
  const { installations } = await engine.call("installations.list", {});
  expect(installations.find((i) => i.id === era.id)).toMatchObject({
    path: era.path,
    displayName: era.displayName,
    autoUpdateEnabled: false,
    hidden: false,
  });

  renameSync(`${eraFolder}.out`, eraFolder);
  expect(await availability()).toEqual({ retail: "available", classic_era: "available" });
  expect(await engine.call("addons.list", { installationId: era.id })).toEqual(before);
});

test("an AddOns folder that's missing under a present version folder is no reason to be unavailable", async () => {
  const { engine, era, eraFolder } = await twoInstallations();
  rmSync(join(eraFolder, "Interface"), { recursive: true });
  const { installations } = await engine.call("installations.list", {});
  expect(installations.find((i) => i.id === era.id)!.availability).toBe("available");
});

/** Timers that run only when a test fires them, with the delay each was set for. */
function manualClock() {
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 0;
  return {
    setTimeout: (callback: () => void, ms: number) => (pending.set(++next, { callback, ms }), next),
    clearTimeout: (handle: unknown) => void pending.delete(handle as number),
    delays: () => [...pending.values()].map((t) => t.ms),
    fireAll() {
      const due = [...pending.values()];
      pending.clear();
      for (const t of due) t.callback();
    },
  };
}

/** A folder read that never answers, like a stat on a dead mount. */
const hangs = () => new Promise<boolean>(() => {});

test("a folder that doesn't answer in time counts as unreachable", async () => {
  const clock = manualClock();
  const presence = new Presence({ homeDir: "/home/deck", isDirectory: hangs, clock, timeoutMs: 1500 });

  let answer: string | undefined;
  const pending = presence.folder("/run/media/deck/card/World of Warcraft/_retail_").then((a) => (answer = a));
  // The limit starts with the read, once the kernel said which mount it is on.
  await waitUntil(() => clock.delays().length > 0);
  expect(answer).toBeUndefined();
  expect(clock.delays()).toEqual([1500]);

  clock.fireAll();
  await pending;
  expect(answer).toBe("notInserted");
  expect(await new Presence({ homeDir: "/home/deck", isDirectory: async () => true, clock }).folder("/anywhere")).toBe("available");
  // An answer in time leaves no timer behind.
  expect(clock.delays()).toEqual([]);
});

test("a dead mount can't hold up the installation list", async () => {
  const clock = manualClock();
  let dead = false;
  const { engine, era } = await twoInstallations({
    clock,
    // Classic Era's folder stops answering once its mount dies.
    isDirectory: async (path: string) => !(dead && path.endsWith("_classic_era_")) || hangs(),
  });
  dead = true;

  const listed = engine.call("installations.list", {});
  await waitUntil(() => clock.delays().length > 0);
  clock.fireAll();
  const { installations } = await listed;

  expect(installations.find((i) => i.id === era.id)!.availability).toBe("unavailable");
  expect(installations.find((i) => i.id !== era.id)!.availability).toBe("available");
});

test("an unreachable folder under /run/media reads as not inserted; anywhere else, as unavailable", async () => {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-availability-"));
  roots.push(root);
  writeFileSync(join(root, "file"), "");
  const availabilityOf = (folder: string) => new Presence({ homeDir: "/home/deck" }).folder(folder);
  expect(await availabilityOf(root)).toBe("available");
  expect(await availabilityOf("/run/media/deck/wowdeck-test-no-such-card/World of Warcraft/_retail_")).toBe("notInserted");
  expect(await availabilityOf("/run/media/wowdeck-test-no-such-card/_retail_")).toBe("notInserted");
  expect(await availabilityOf(join(root, "gone", "_retail_"))).toBe("unavailable");
  // A file where the folder should be can't be reached as a folder.
  expect(await availabilityOf(join(root, "file"))).toBe("unavailable");
  // Only the /run/media folder itself and what's under it, not a name that starts the same.
  expect(await availabilityOf("/run/media-wowdeck-test/_retail_")).toBe("unavailable");
});
