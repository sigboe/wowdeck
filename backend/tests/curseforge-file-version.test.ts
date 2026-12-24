import { describe, expect, test } from "bun:test";
import { curseForgeFileVersion } from "../src/wow/providers/curseforge/fileVersion";

// Real display names from a real install, 2026-10-17.
describe("curseForgeFileVersion", () => {
  const day = "2026-10-16T08:00:00Z";
  test("an author's own version text stays as it is", () => {
    expect(curseForgeFileVersion("12.1.15-3-gc539b0a", day)).toBe("12.1.15-3-gc539b0a");
    expect(curseForgeFileVersion("v4.11.23-127-g5966adf", day)).toBe("v4.11.23-127-g5966adf");
    expect(curseForgeFileVersion("Details.20261015.15339.172", day)).toBe("Details.20261015.15339.172");
    expect(curseForgeFileVersion("837", day)).toBe("837");
    // a name that only starts like the addon's stays as it is
    expect(curseForgeFileVersion("Chat 0.7.0 beta", day, "Chat")).toBe("Chat 0.7.0 beta");
  });
  test("the addon's name and then a version gives the version (#497)", () => {
    expect(curseForgeFileVersion("Improved Forever: Chat 0.7.0", day, "Improved Forever: Chat")).toBe("0.7.0");
    expect(curseForgeFileVersion("Improved Forever: Wheel v0.13.7", day, "improved forever: wheel")).toBe("0.13.7");
    expect(curseForgeFileVersion("Improved Forever: Chat 0.7.0", day)).toBe("Improved Forever: Chat 0.7.0");
  });
  test("a file name gives its trailing version", () => {
    expect(curseForgeFileVersion("AtlasLootClassic-Continued-12488.zip", day)).toBe("12488");
    expect(curseForgeFileVersion("Peggle+ (Flight Minigames) 2.3.1.zip", day)).toBe("2.3.1");
    expect(curseForgeFileVersion("WoWTranslator_V2.09.zip", day)).toBe("2.09");
    // #497: no separator between the name and the version
    expect(curseForgeFileVersion("DungeonJournal3.0.15.zip", day)).toBe("3.0.15");
    // a digit in the name stays the name's when a separator comes before the version
    expect(curseForgeFileVersion("Bartender4-4.15.0.zip", day)).toBe("4.15.0");
    expect(curseForgeFileVersion("Details.20261015.zip", day)).toBe("20261015");
  });
  test("a file name without a version gives the release day", () => {
    expect(curseForgeFileVersion("ControllerForever.zip", day)).toBe("16 Oct release");
    expect(curseForgeFileVersion("KicoreControllerFishingFix.zip", day)).toBe("16 Oct release");
    // a digit at the end of the name is not a version
    expect(curseForgeFileVersion("Bartender4.zip", day)).toBe("16 Oct release");
  });
});
