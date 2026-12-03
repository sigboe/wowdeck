/**
 * Install WoW's brandings (GLOSSARY: Branding): which branding each client
 * preselects, and the rows the branding page offers. Expected values come
 * from #409's table, not from the module.
 */

import { describe, expect, test } from "bun:test";
import { brandingChoices, brandingFor, brandingName, preselectedBranding } from "../src/wow/install/Brandings";
import { WOW_CLIENTS } from "../src/wow/clients";
import { WowClientType } from "../src/wow/types";

/** #409: the branding each installable client preselects; every other client gets none. */
const PRESELECTED: Partial<Record<WowClientType, string>> = {
  [WowClientType.Retail]: "World of Warcraft",
  [WowClientType.Classic]: "Mists of Pandaria Classic",
  [WowClientType.ClassicEra]: "World of Warcraft Classic",
  [WowClientType.Anniversary]: "Burning Crusade Anniversary",
  [WowClientType.Forever]: "World of Warcraft: Forever",
};

describe("the branding a client preselects", () => {
  test("every installable client gets its branding, one to one; the PTRs, betas and the rest get none", () => {
    for (const client of WOW_CLIENTS) {
      expect(brandingFor(client)?.name ?? null, client.shortName).toBe(PRESELECTED[client.clientType] ?? null);
    }
  });

  test("every installable client has a branding, so a client made installable later fails here until it gets one", () => {
    for (const client of WOW_CLIENTS.filter((c) => c.installable)) {
      expect(brandingFor(client), client.shortName).not.toBeNull();
    }
  });

  test("by version UID: the client's branding and its first set, Alliance where there are two", () => {
    expect(preselectedBranding("wow")).toEqual({ branding: "world-of-warcraft", set: "main" });
    expect(preselectedBranding("wow_classic")).toEqual({ branding: "mists-of-pandaria-classic", set: "main" });
    expect(preselectedBranding("wow_classic_era")).toEqual({ branding: "world-of-warcraft-classic", set: "alliance" });
    expect(preselectedBranding("wow_anniversary")).toEqual({ branding: "burning-crusade-anniversary", set: "main" });
    expect(preselectedBranding("wow_forever")).toEqual({ branding: "world-of-warcraft-forever", set: "alliance" });
  });

  test("a version UID that isn't an installable client's, or none, preselects Battle.net", () => {
    expect(preselectedBranding("wow_classic_ptr")).toEqual({ branding: "battle-net", set: "main" });
    expect(preselectedBranding(null)).toEqual({ branding: "battle-net", set: "main" });
  });
});

describe("the branding page's rows", () => {
  test("one row per branding and set, Alliance before Horde, Battle.net last", () => {
    expect(brandingChoices().map((choice) => choice.label)).toEqual([
      "World of Warcraft",
      "Mists of Pandaria Classic",
      "World of Warcraft Classic (Alliance)",
      "World of Warcraft Classic (Horde)",
      "Burning Crusade Anniversary",
      "World of Warcraft: Forever (Alliance)",
      "World of Warcraft: Forever (Horde)",
      "Battle.net",
    ]);
  });

  test("both factions of a branding give the shortcut the branding's own name", () => {
    expect(brandingName({ branding: "world-of-warcraft-classic", set: "alliance" })).toBe("World of Warcraft Classic");
    expect(brandingName({ branding: "world-of-warcraft-classic", set: "horde" })).toBe("World of Warcraft Classic");
    expect(brandingName({ branding: "battle-net", set: "main" })).toBe("Battle.net");
  });
});
