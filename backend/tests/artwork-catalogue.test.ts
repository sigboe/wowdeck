/**
 * Install WoW's artwork catalogue (#409): each branding's sets and their five
 * pinned SteamGridDB images. Expected values come from #409's table and
 * Steam's capsule sizes, not from the module.
 */

import { describe, expect, test } from "bun:test";
import type { ArtworkSlot } from "../src/api/contracts";
import { ARTWORK_CATALOGUE, artworkFor, gridSlotFor } from "../src/wow/install/ArtworkCatalogue";
import { BRANDINGS } from "../src/wow/install/Brandings";

const SLOTS: readonly ArtworkSlot[] = ["grid", "wideGrid", "hero", "logo", "icon"];

describe("the slot a SteamGridDB grid fills, from its size", () => {
  test("taller than wide is the portrait grid", () => {
    expect(gridSlotFor(600, 900)).toBe("grid");
  });

  test("about 2.14:1 is the wide grid, in the current and the older size", () => {
    expect(gridSlotFor(920, 430)).toBe("wideGrid");
    expect(gridSlotFor(460, 215)).toBe("wideGrid");
  });

  test("any other shape fits neither grid slot", () => {
    expect(gridSlotFor(1920, 620)).toBeNull();
    expect(gridSlotFor(256, 256)).toBeNull();
    expect(gridSlotFor(1000, 400)).toBeNull();
  });
});

describe("the catalogue", () => {
  test("every set of every branding has all five slots", () => {
    for (const branding of BRANDINGS) {
      for (const set of branding.sets) {
        const slots = artworkFor({ branding: branding.id, set: set.id });
        expect(Object.keys(slots ?? {}).sort(), `${branding.name} ${set.id}`).toEqual([...SLOTS].sort());
      }
    }
  });

  test("holds no set the branding doesn't have", () => {
    for (const branding of BRANDINGS) {
      expect(Object.keys(ARTWORK_CATALOGUE[branding.id]), branding.name).toEqual(branding.sets.map((set) => set.id));
    }
    expect(artworkFor({ branding: "world-of-warcraft", set: "horde" })).toBeNull();
  });

  test("every grid sits in the slot its size gives, and every other image in its asset type's slot", () => {
    for (const branding of BRANDINGS) {
      for (const set of branding.sets) {
        const slots = artworkFor({ branding: branding.id, set: set.id });
        for (const slot of SLOTS) {
          const image = slots![slot];
          const where = `${branding.name} ${set.id} ${slot} ${image.id}`;
          const expected = image.assetType === "grid" ? gridSlotFor(image.width, image.height) : image.assetType;
          expect(expected, where).toBe(slot);
        }
      }
    }
  });

  test("World of Warcraft Classic and World of Warcraft: Forever list Alliance before Horde", () => {
    expect(Object.keys(ARTWORK_CATALOGUE["world-of-warcraft-classic"])).toEqual(["alliance", "horde"]);
    expect(Object.keys(ARTWORK_CATALOGUE["world-of-warcraft-forever"])).toEqual(["alliance", "horde"]);
  });

  test("a set's images are the ones pinned in #409's table", () => {
    expect(artworkFor({ branding: "world-of-warcraft-classic", set: "horde" })?.hero).toEqual({
      id: 6546,
      assetType: "hero",
      width: 3840,
      height: 1240,
      url: "https://cdn2.steamgriddb.com/hero/c95fd5284717784f1b6a1b907d33a62b.png",
    });
    expect(artworkFor({ branding: "mists-of-pandaria-classic", set: "main" })?.wideGrid).toEqual({
      id: 3545,
      assetType: "grid",
      width: 460,
      height: 215,
      url: "https://cdn2.steamgriddb.com/grid/06ee4c5c93a9957c9b1bb3bd89e800c8.png",
    });
  });

  test("an icon SteamGridDB stores as .ico is pinned by its 256×256 PNG rendition", () => {
    expect(artworkFor({ branding: "battle-net", set: "main" })?.icon).toEqual({
      id: 7238,
      assetType: "icon",
      width: 256,
      height: 256,
      url: "https://cdn2.steamgriddb.com/icon/937ea3f7714dc0d01475da7bff33b596/32/256x256.png",
    });
  });

  test("every image is a full-size file on SteamGridDB's CDN, no key in its URL", () => {
    for (const sets of Object.values(ARTWORK_CATALOGUE)) {
      for (const slots of Object.values(sets)) {
        for (const image of Object.values(slots ?? {})) {
          expect(image.url, String(image.id)).toMatch(
            new RegExp(`^https://cdn2\\.steamgriddb\\.com/${image.assetType}/[0-9a-f]{32}(/32/256x256)?\\.(png|jpg)$`),
          );
        }
      }
    }
  });
});
