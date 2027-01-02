import { describe, expect, test } from "bun:test";
import { curseForgeFileVersion } from "../src/wow/providers/curseforge/fileVersion";

// Real display names from a real install, 2026-10-17.
describe("curseForgeFileVersion", () => {
  const day = "2026-10-16T08:00:00Z";
  test("an author's own version text stays as it is", () => {
    expect(curseForgeFileVersion("12.1.15-3-gc539b0a", day, "DBM - Deadly Boss Mods (DBM-Core)")).toBe("12.1.15-3-gc539b0a");
    expect(curseForgeFileVersion("v4.11.23-127-g5966adf", day, "Some Addon")).toBe("v4.11.23-127-g5966adf");
    expect(curseForgeFileVersion("Details.20261015.15339.172", day, "Details! Damage Meter")).toBe("Details.20261015.15339.172");
    expect(curseForgeFileVersion("837", day, "Some Addon")).toBe("837");
  });
  test("a file name gives its trailing version", () => {
    expect(curseForgeFileVersion("AtlasLootClassic-Continued-12488.zip", day, "AtlasLoot Classic")).toBe("12488");
    expect(curseForgeFileVersion("Peggle+ (Flight Minigames) 2.3.1.zip", day, "Peggle+ (Flight Minigames)")).toBe("2.3.1");
    expect(curseForgeFileVersion("WoWTranslator_V2.09.zip", day, "WoW Translator")).toBe("2.09");
  });
  // #497: a version run into the name, and one after a name ending in a digit.
  test("a dot after a digit is inside the version", () => {
    expect(curseForgeFileVersion("DungeonJournal3.0.15.zip", day, "Dungeon Journal")).toBe("3.0.15");
    expect(curseForgeFileVersion("Bartender4-4.15.0.zip", day, "Bartender4")).toBe("4.15.0");
  });
  test("a file name without a version gives the release day", () => {
    expect(curseForgeFileVersion("Bartender4.zip", day, "Bartender4")).toBe("16 Oct release");
    expect(curseForgeFileVersion("ControllerForever.zip", day, "Controller Forever")).toBe("16 Oct release");
    expect(curseForgeFileVersion("KicoreControllerFishingFix.zip", day, "Kicore Controller Fishing Fix")).toBe("16 Oct release");
  });
  // #542: [display name, the addon's name, the version shown].
  test.each([
    ["ControllerForever-4.2.11", "Controller Forever", "4.2.11"],
    ["Improved Forever 1.0.1", "Improved Forever", "1.0.1"],
    ["Improved Forever: Chat 0.7.0", "Improved Forever: Chat", "0.7.0"],
    // Recorded from CurseForge.
    ["Lore Forever Ukrainian narration 1.43.0.2", "Lore Forever - Ukrainian Narration", "1.43.0.2"],
    ["ZBartender-2.7.1", "Zbartender", "2.7.1"],
    ["RareScanner_9.0.1rc1", "RareScanner", "9.0.1rc1"],
    ["XPBarNone-r77715-nolib", "XPBarNone", "r77715-nolib"],
    // Names with digits, hyphens and brackets.
    ["Bartender4 4.15.0", "Bartender4", "4.15.0"],
    ["LibSharedMedia-3.0-v12.1.3", "LibSharedMedia-3.0", "12.1.3"],
    ["DBM - Deadly Boss Mods (DBM-Core) 12.1.25-3-g9fea437", "DBM - Deadly Boss Mods (DBM-Core)", "12.1.25-3-g9fea437"],
    ["DungeonJournal3.0.15", "Dungeon Journal", "3.0.15"],
    ["LibSharedMedia-3.0-v12.1.3.zip", "LibSharedMedia-3.0", "12.1.3"],
    // CurseForge's whole names, with a tagline the file leaves out (seen on kaptan, 2027-01-02).
    ["ControllerForever4.2.14", "Controller Forever - Controller, Keyboard & Mouse UI for WoW Forever", "4.2.14"],
    ["Improved Forever 1.0.1", "Improved Forever - Controller & Gamepad", "1.0.1"],
    // Only the last part is the tagline.
    ["Foo - Bars 1.2", "Foo - Bars - Action bars", "1.2"],
  ])("%p of %p shows only the version", (displayName, addonName, version) => {
    expect(curseForgeFileVersion(displayName, day, addonName)).toBe(version);
  });
  test.each([
    // The name is all there is.
    ["Bartender4", "Bartender4"],
    ["Bartender4", "Bartender"],
    ["Improved Forever", "Improved Forever"],
    // The name's number runs on: cutting there would show half a version.
    ["Foo 2.1.0", "Foo 2"],
    ["Foo 21.0", "Foo 2"],
    // More than a version follows.
    ["RareScanner_CATA_4.4.2.3", "RareScanner"],
    ["RareScanner_FOREVER_1.60.1.b15", "RareScanner"],
    ["Improved Forever: Chat 0.7.0", "Improved Forever"],
    // It doesn't start with the addon's name.
    ["ZBartender-2.9.4-forever.1", "Zbartender Forever"],
    ["DetailsDragonFlight.031", "Details! Damage Meter"],
    ["Details_TWW-v1.3.9.10", "Details! + Blizzard Damage Meters - Skin 'The War Within'"],
    ["Release-r1403", "Ace3"],
    ["1.0.1", "!!!"],
    // Another addon's name, also when this one's name without its tagline starts it.
    ["Improved Forever: Chat 0.7.0", "Improved Forever - Controller & Gamepad"],
    ["Improved Forever 1.0.1", "Improved Forever: Chat"],
    // The name without its tagline is all there is, or its number runs on.
    ["Improved Forever", "Improved Forever - Controller & Gamepad"],
    ["Foo 2.1.0", "Foo 2 - Action bars"],
    // A number after the dash can be the name's own, not a tagline.
    ["LibFoo-3.0-v12.1.3", "LibFoo - 3.0 Media"],
    ["Foo 2.1.0", "Foo - 2"],
    // Too short to tell from a version's own letter.
    ["v1.2.3", "V - Voice lines"],
    // A dash inside a word starts no tagline.
    ["Foo 1.2", "Foo-Bars"],
  ])("%p of %p stays as it is", (displayName, addonName) => {
    expect(curseForgeFileVersion(displayName, day, addonName)).toBe(displayName);
  });
});
