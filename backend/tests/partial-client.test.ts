/**
 * Removing a partial WoW client from its WoW folder (PartialClient), the
 * cleanup half of the ADR 0022 handoff: only the client's own folder, and
 * Battle.net's shared files at the folder's root only when no other client
 * is left there. Real files in a temporary folder; symlinks are never
 * followed out of it.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { existingSharedEntries, removePartialClient, SHARED_ROOT_ENTRIES } from "../src/wow/install/PartialClient";

const ROOT = "/tmp/opencode/wowdeck-tests/partial-client";
const WOW = join(ROOT, "World of Warcraft");
const OUTSIDE = join(ROOT, "outside");

/** What Classic Era's download had put in the WoW folder at once on kaptan (spike #366), plus `.build.info`. */
function partialClassicEra(): void {
  mkdirSync(join(WOW, "_classic_era_", "Interface"), { recursive: true });
  writeFileSync(join(WOW, "_classic_era_", "WoWClassic.exe"), "MZ");
  mkdirSync(join(WOW, "Data", "data"), { recursive: true });
  writeFileSync(join(WOW, "Data", "data", "data.000"), "casc");
  writeFileSync(join(WOW, ".product.db"), "db");
  writeFileSync(join(WOW, "Launcher.db"), "enUS");
  writeFileSync(join(WOW, ".build.info"), "Branch!STRING:0|Product!STRING:0\nus|wow_classic_era\n");
}

const entries = (folder: string) => readdirSync(folder).sort();

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(OUTSIDE, { recursive: true });
  writeFileSync(join(OUTSIDE, "keep.txt"), "the player's");
});

afterEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("removing a partial client", () => {
  test("alone in its WoW folder: the client folder and Battle.net's shared root files go, the WoW folder and the player's own files stay", async () => {
    partialClassicEra();
    writeFileSync(join(WOW, ".patch.result"), "0");
    writeFileSync(join(WOW, "notes.txt"), "the player's");

    const result = await removePartialClient(WOW, "_classic_era_", []);

    expect(entries(WOW)).toEqual(["notes.txt"]);
    expect(result.removed.sort()).toEqual([".build.info", ".patch.result", ".product.db", "Data", "Launcher.db", "_classic_era_"]);
  });

  test("beside another client: only the client's own folder goes; the shared files serve the other one", async () => {
    partialClassicEra();
    mkdirSync(join(WOW, "_retail_"));
    writeFileSync(join(WOW, "_retail_", "Wow.exe"), "MZ");

    const result = await removePartialClient(WOW, "_classic_era_", []);

    expect(entries(WOW)).toEqual([".build.info", ".product.db", "Data", "Launcher.db", "_retail_"]);
    expect(entries(join(WOW, "_retail_"))).toEqual(["Wow.exe"]);
    expect(result.removed).toEqual(["_classic_era_"]);
  });

  test("a client folder Blizzard names that isn't in WoWDeck's table counts as another client too", async () => {
    partialClassicEra();
    mkdirSync(join(WOW, "_event1_"));

    await removePartialClient(WOW, "_classic_era_", []);

    expect(entries(WOW)).toEqual([".build.info", ".product.db", "Data", "Launcher.db", "_event1_"]);
  });

  test("symlinks inside are removed as links; what they point to outside the WoW folder stays", async () => {
    partialClassicEra();
    symlinkSync(OUTSIDE, join(WOW, "_classic_era_", "Interface", "AddOns"));
    symlinkSync(join(OUTSIDE, "keep.txt"), join(WOW, "_classic_era_", "Config.wtf"));

    await removePartialClient(WOW, "_classic_era_", []);

    expect(existsSync(join(WOW, "_classic_era_"))).toBe(false);
    expect(entries(OUTSIDE)).toEqual(["keep.txt"]);
  });

  test("a client folder or shared Data that is itself a symlink: the link goes, its target stays", async () => {
    mkdirSync(WOW, { recursive: true });
    mkdirSync(join(OUTSIDE, "client"));
    writeFileSync(join(OUTSIDE, "client", "WoWClassic.exe"), "MZ");
    symlinkSync(join(OUTSIDE, "client"), join(WOW, "_classic_era_"));
    symlinkSync(OUTSIDE, join(WOW, "Data"));

    await removePartialClient(WOW, "_classic_era_", []);

    expect(entries(WOW)).toEqual([]);
    expect(entries(OUTSIDE)).toEqual(["client", "keep.txt"]);
    expect(entries(join(OUTSIDE, "client"))).toEqual(["WoWClassic.exe"]);
  });

  test("nothing to remove: no client folder, or no WoW folder at all", async () => {
    mkdirSync(WOW);
    writeFileSync(join(WOW, "notes.txt"), "the player's");

    expect(await removePartialClient(WOW, "_classic_era_", [])).toEqual({ removed: [] });
    expect(entries(WOW)).toEqual(["notes.txt"]);
    expect(await removePartialClient(join(ROOT, "missing"), "_classic_era_", [])).toEqual({ removed: [] });
  });

  test("shared root entries that were there before the download stay, even with no client left; the ones the download made go", async () => {
    // A player's own `Data` beside the WoW folder's other files (e.g. ~/Games/Data), there before the download.
    mkdirSync(join(WOW, "Data"), { recursive: true });
    writeFileSync(join(WOW, "Data", "save.dat"), "the player's");
    writeFileSync(join(WOW, ".patch.result"), "0");
    const before = await existingSharedEntries(WOW);
    expect(before.sort()).toEqual([".patch.result", "Data"]);
    partialClassicEra();

    const result = await removePartialClient(WOW, "_classic_era_", before);

    expect(entries(WOW)).toEqual([".patch.result", "Data"]);
    expect(entries(join(WOW, "Data")).sort()).toEqual(["data", "save.dat"]);
    expect(result.removed.sort()).toEqual([".build.info", ".product.db", "Launcher.db", "_classic_era_"]);
  });

  test("an old Retail's shared files beside its renamed folder (_retail_.old) stay when they were there before", async () => {
    mkdirSync(join(WOW, "_retail_.old"), { recursive: true });
    mkdirSync(join(WOW, "Data"));
    writeFileSync(join(WOW, ".build.info"), "retail");
    const before = await existingSharedEntries(WOW);
    partialClassicEra();

    await removePartialClient(WOW, "_classic_era_", before);

    expect(entries(WOW)).toEqual([".build.info", "Data", "_retail_.old"]);
  });

  test("with every shared entry counted as there before (an old saved download), only the client folder goes", async () => {
    partialClassicEra();

    const result = await removePartialClient(WOW, "_classic_era_", SHARED_ROOT_ENTRIES);

    expect(result.removed).toEqual(["_classic_era_"]);
    expect(entries(WOW)).toEqual([".build.info", ".product.db", "Data", "Launcher.db"]);
  });

  test("a WoW folder that is itself a symlink is refused: nothing is removed, in the folder it points to or anywhere", async () => {
    const real = join(ROOT, "real WoW");
    mkdirSync(join(real, "_classic_era_"), { recursive: true });
    mkdirSync(join(real, "Data"));
    symlinkSync(real, WOW);

    await expect(removePartialClient(WOW, "_classic_era_", [])).rejects.toMatchObject({ code: "not_a_folder" });


    expect(entries(real)).toEqual(["Data", "_classic_era_"]);
    expect(lstatSync(WOW).isSymbolicLink()).toBe(true);
  });

  test("a WoW folder that is a file is refused too", async () => {
    mkdirSync(ROOT, { recursive: true });
    writeFileSync(WOW, "not a folder");

    await expect(removePartialClient(WOW, "_classic_era_", [])).rejects.toMatchObject({ code: "not_a_folder" });
    expect(lstatSync(WOW).isFile()).toBe(true);
  });

  test("a client folder name that isn't one plain Blizzard name is refused before anything is touched", async () => {
    partialClassicEra();

    for (const name of ["..", "_classic_era_/..", "../outside", "", "Data", "_retail_/_x_"]) {
      await expect(removePartialClient(WOW, name, [])).rejects.toThrow();
    }
    expect(lstatSync(join(WOW, "_classic_era_")).isDirectory()).toBe(true);
    expect(entries(OUTSIDE)).toEqual(["keep.txt"]);
  });
});
