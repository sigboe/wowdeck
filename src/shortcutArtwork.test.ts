import { describe, expect, test } from "bun:test";
import type {
  ArtworkImage,
  CustomArtworkSlot,
  ShortcutBranding,
} from "../backend/src/api/contracts";
import { createShortcutArtwork, type ArtworkApps, type FilledSlots } from "./shortcutArtwork";
import { createFakeEngine, type Answers } from "./testSupport/fakeEngine";

const APP_ID = 3434826859;
const CLASSIC_HORDE: ShortcutBranding = { branding: "world-of-warcraft-classic", set: "horde" };
const CLASSIC_ALLIANCE: ShortcutBranding = {
  branding: "world-of-warcraft-classic",
  set: "alliance",
};

/** The image the fake engine hands over for a slot of a set: its bytes name both. */
function imageOf({ branding, set }: ShortcutBranding, slot: CustomArtworkSlot): ArtworkImage {
  return { slot, format: slot === "hero" ? "jpg" : "png", base64: `${branding}/${set}/${slot}` };
}

/** install.artwork answering every slot of every set, unless `failing` names the slot and its code. */
function engineWith(failing: Partial<Record<CustomArtworkSlot, string>> = {}) {
  const answers: Answers = {
    "install.artwork": ({ branding, slot }) => {
      const code = failing[slot];
      return code
        ? { result: null, error: { code, message: code } }
        : { result: { image: imageOf(branding, slot) }, error: null };
    },
  };
  return createFakeEngine(answers);
}

/**
 * Steam's SetCustomArtworkForApp as the spike saw it on kaptan: it resolves
 * once the file is written. `refuses` lists asset types it rejects.
 */
function fakeSteam(refuses: number[] = []) {
  const calls: [number, string, string, number][] = [];
  const apps: ArtworkApps = {
    SetCustomArtworkForApp: async (appId, base64, format, assetType) => {
      calls.push([appId, base64, format, assetType]);
      if (refuses.includes(assetType)) throw { result: 2 };
    },
  };
  return { apps, calls };
}

describe("the shortcut's artwork", () => {
  test("each slot gets its image from the chosen set, under Steam's asset type for that slot", async () => {
    const steam = fakeSteam();
    const fake = engineWith();
    const artwork = createShortcutArtwork({ apps: () => steam.apps, rpc: fake.rpc });

    const filled = await artwork.fill(APP_ID, CLASSIC_ALLIANCE);

    // LIVE (spike #366, kaptan): 0 grid, 1 hero, 2 logo, 3 wide grid.
    expect(steam.calls).toEqual([
      [APP_ID, "world-of-warcraft-classic/alliance/grid", "png", 0],
      [APP_ID, "world-of-warcraft-classic/alliance/wideGrid", "png", 3],
      [APP_ID, "world-of-warcraft-classic/alliance/hero", "jpg", 1],
      [APP_ID, "world-of-warcraft-classic/alliance/logo", "png", 2],
    ]);
    expect(filled).toEqual({ grid: "set", wideGrid: "set", hero: "set", logo: "set" });
  });

  test("the Horde set of a two-set branding gets the Horde images", async () => {
    const steam = fakeSteam();
    const fake = engineWith();
    const artwork = createShortcutArtwork({ apps: () => steam.apps, rpc: fake.rpc });

    await artwork.fill(APP_ID, CLASSIC_HORDE);

    expect(fake.paramsOf("install.artwork")).toEqual([
      { branding: CLASSIC_HORDE, slot: "grid" },
      { branding: CLASSIC_HORDE, slot: "wideGrid" },
      { branding: CLASSIC_HORDE, slot: "hero" },
      { branding: CLASSIC_HORDE, slot: "logo" },
    ]);
    expect(steam.calls.map(([, base64]) => base64)).toEqual([
      "world-of-warcraft-classic/horde/grid",
      "world-of-warcraft-classic/horde/wideGrid",
      "world-of-warcraft-classic/horde/hero",
      "world-of-warcraft-classic/horde/logo",
    ]);
  });

  test("a slot whose image failed keeps Steam's default; the others are still set", async () => {
    const steam = fakeSteam();
    const fake = engineWith({ hero: "artwork_vanished" });
    const artwork = createShortcutArtwork({ apps: () => steam.apps, rpc: fake.rpc });

    const filled = await artwork.fill(APP_ID, CLASSIC_HORDE);

    expect(filled).toEqual({ grid: "set", wideGrid: "set", hero: "default", logo: "set" });
    expect(steam.calls.map(([, , , assetType]) => assetType)).toEqual([0, 3, 2]);
  });

  test("a slot Steam refuses keeps its default; the others are still set", async () => {
    const steam = fakeSteam([3]);
    const fake = engineWith();
    const artwork = createShortcutArtwork({ apps: () => steam.apps, rpc: fake.rpc });

    const filled = await artwork.fill(APP_ID, CLASSIC_HORDE);

    expect(filled).toEqual({ grid: "set", wideGrid: "default", hero: "set", logo: "set" });
    expect(steam.calls).toHaveLength(4);
  });

  test("every slot failing leaves all of Steam's defaults, and never throws", async () => {
    const unreachable = engineWith({
      grid: "artwork_unreachable",
      wideGrid: "artwork_unreachable",
      hero: "artwork_unreachable",
      logo: "artwork_unreachable",
    });
    const steam = fakeSteam();
    const artwork = createShortcutArtwork({ apps: () => steam.apps, rpc: unreachable.rpc });
    const allDefault: FilledSlots = {
      grid: "default",
      wideGrid: "default",
      hero: "default",
      logo: "default",
    };

    expect(await artwork.fill(APP_ID, CLASSIC_HORDE)).toEqual(allDefault);
    expect(steam.calls).toEqual([]);

    // A lost engine call, and a Steam that refuses every slot.
    const lost = createFakeEngine({ "install.artwork": new Error("lost") });
    const fromLost = createShortcutArtwork({ apps: () => steam.apps, rpc: lost.rpc });
    expect(await fromLost.fill(APP_ID, CLASSIC_HORDE)).toEqual(allDefault);
    const refusing = fakeSteam([0, 1, 2, 3]);
    const toRefusing = createShortcutArtwork({ apps: () => refusing.apps, rpc: engineWith().rpc });
    expect(await toRefusing.fill(APP_ID, CLASSIC_HORDE)).toEqual(allDefault);
  });

  test("a Steam without SetCustomArtworkForApp downloads nothing and keeps every default", async () => {
    const fake = engineWith();
    const artwork = createShortcutArtwork({ apps: () => undefined, rpc: fake.rpc });

    expect(await artwork.fill(APP_ID, CLASSIC_HORDE)).toEqual({
      grid: "default",
      wideGrid: "default",
      hero: "default",
      logo: "default",
    });
    expect(fake.paramsOf("install.artwork")).toEqual([]);
  });
});
