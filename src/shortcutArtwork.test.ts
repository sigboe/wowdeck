import { describe, expect, test } from "bun:test";
import type {
  ArtworkImage,
  ArtworkSlot,
  CustomArtworkSlot,
  ShortcutBranding,
} from "../backend/src/api/contracts";
import { createShortcutArtwork, type ArtworkApps, type FilledSlots } from "./shortcutArtwork";
import type { Rpc } from "./services/envelope";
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

/** Where the fake engine saves a shortcut's icon (install.icon): its owner's grid folder. */
const iconPath = (appId: number) =>
  `/home/deck/.local/share/Steam/userdata/54679723/config/grid/${appId}_icon.png`;

/**
 * install.artwork answering every slot of every set and install.icon saving
 * every icon, unless `failing` names the slot and its code. install.shortcut
 * reads `steam`'s saved icon back, as the engine reads `shortcuts.vdf`.
 */
function engineWith(
  failing: Partial<Record<ArtworkSlot, string>> = {},
  steam: { savedIcons: Map<number, string> } = { savedIcons: new Map() },
) {
  const answers: Answers = {
    "install.artwork": ({ branding, slot }) => {
      const code = failing[slot];
      return code
        ? { result: null, error: { code, message: code } }
        : { result: { image: imageOf(branding, slot) }, error: null };
    },
    "install.icon": ({ appId }) => {
      const code = failing.icon;
      return code
        ? { result: null, error: { code, message: code } }
        : { result: { path: iconPath(appId) }, error: null };
    },
    "install.shortcut": ({ appId }) => ({
      shortcut: {
        appId,
        name: "Battle.net",
        exe: '"x"',
        startDir: '"y"',
        icon: steam.savedIcons.get(appId) ?? "",
        launchOptions: "",
      },
    }),
  };
  return createFakeEngine(answers);
}

/**
 * Steam's art setters as the spike saw them on kaptan:
 * SetCustomArtworkForApp resolves once the file is written, and
 * SetShortcutIcon returns nothing and saves the path to `shortcuts.vdf`.
 * `refuses` lists asset types it rejects; `savesIcon` false: Steam takes
 * the icon but never saves it.
 */
function fakeSteam(refuses: number[] = [], { savesIcon = true } = {}) {
  const calls: [number, string, string, number][] = [];
  const iconCalls: [number, string][] = [];
  const savedIcons = new Map<number, string>();
  const apps: ArtworkApps = {
    SetCustomArtworkForApp: async (appId, base64, format, assetType) => {
      calls.push([appId, base64, format, assetType]);
      if (refuses.includes(assetType)) throw { result: 2 };
    },
    SetShortcutIcon: (appId, path) => {
      iconCalls.push([appId, path]);
      if (savesIcon) savedIcons.set(appId, path);
    },
  };
  return { apps, calls, iconCalls, savedIcons };
}

/** The deps of a shortcutArtwork over `steam` and `fake`, with waits that pass at once. */
function artworkOver(steam: { apps: ArtworkApps } | undefined, fake: { rpc: Rpc }) {
  return createShortcutArtwork({ apps: () => steam?.apps, rpc: fake.rpc, wait: async () => {} });
}

describe("the shortcut's artwork", () => {
  test("each slot gets its image from the chosen set, under Steam's asset type for that slot", async () => {
    const steam = fakeSteam();
    const fake = engineWith();
    const artwork = artworkOver(steam, fake);

    const filled = await artwork.fill(APP_ID, CLASSIC_ALLIANCE);

    // LIVE (spike #366, kaptan): 0 grid, 1 hero, 2 logo, 3 wide grid.
    expect(steam.calls).toEqual([
      [APP_ID, "world-of-warcraft-classic/alliance/grid", "png", 0],
      [APP_ID, "world-of-warcraft-classic/alliance/wideGrid", "png", 3],
      [APP_ID, "world-of-warcraft-classic/alliance/hero", "jpg", 1],
      [APP_ID, "world-of-warcraft-classic/alliance/logo", "png", 2],
    ]);
    expect(filled).toMatchObject({ grid: "set", wideGrid: "set", hero: "set", logo: "set" });
  });

  test("the icon goes in through SetShortcutIcon with the path the engine saved it to, once Steam saved it", async () => {
    const steam = fakeSteam();
    const fake = engineWith({}, steam);
    const artwork = artworkOver(steam, fake);

    const filled = await artwork.fill(APP_ID, CLASSIC_HORDE);

    expect(fake.paramsOf("install.icon")).toEqual([{ appId: APP_ID, branding: CLASSIC_HORDE }]);
    expect(steam.iconCalls).toEqual([[APP_ID, iconPath(APP_ID)]]);
    // LIVE (spike #366, kaptan): asset type 4, the icon, is refused; it never goes there.
    expect(steam.calls.map(([, , , assetType]) => assetType)).not.toContain(4);
    expect(filled.icon).toBe("set");
    expect(fake.paramsOf("install.shortcut")).toContainEqual({ appId: APP_ID });
  });

  test("the Horde set of a two-set branding gets the Horde images", async () => {
    const steam = fakeSteam();
    const fake = engineWith({}, steam);
    const artwork = artworkOver(steam, fake);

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
    const fake = engineWith({ hero: "artwork_vanished" }, steam);
    const artwork = artworkOver(steam, fake);

    const filled = await artwork.fill(APP_ID, CLASSIC_HORDE);

    expect(filled).toEqual({
      grid: "set",
      wideGrid: "set",
      hero: "default",
      logo: "set",
      icon: "set",
    });
    expect(steam.calls.map(([, , , assetType]) => assetType)).toEqual([0, 3, 2]);
  });

  test("a slot Steam refuses keeps its default; the others are still set", async () => {
    const steam = fakeSteam([3]);
    const fake = engineWith({}, steam);
    const artwork = artworkOver(steam, fake);

    const filled = await artwork.fill(APP_ID, CLASSIC_HORDE);

    expect(filled).toEqual({
      grid: "set",
      wideGrid: "default",
      hero: "set",
      logo: "set",
      icon: "set",
    });
    expect(steam.calls).toHaveLength(4);
  });

  test("an icon whose download failed keeps Steam's default icon: Steam is never asked", async () => {
    const steam = fakeSteam();
    const fake = engineWith({ icon: "artwork_vanished" }, steam);
    const artwork = artworkOver(steam, fake);

    const filled = await artwork.fill(APP_ID, CLASSIC_HORDE);

    expect(filled).toEqual({
      grid: "set",
      wideGrid: "set",
      hero: "set",
      logo: "set",
      icon: "default",
    });
    expect(steam.iconCalls).toEqual([]);
  });

  test("an icon Steam takes but never saves, or refuses, keeps the default", async () => {
    const unsaved = fakeSteam([], { savesIcon: false });
    const fake = engineWith({}, unsaved);
    const waits: number[] = [];
    const artwork = createShortcutArtwork({
      apps: () => unsaved.apps,
      rpc: fake.rpc,
      wait: async (ms) => void waits.push(ms),
    });

    expect((await artwork.fill(APP_ID, CLASSIC_HORDE)).icon).toBe("default");
    expect(unsaved.iconCalls).toEqual([[APP_ID, iconPath(APP_ID)]]);
    // Read back about 5 s, as the shortcut's own read-back waits.
    expect(fake.paramsOf("install.shortcut")).toHaveLength(20);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(19 * 250);

    const refusing = fakeSteam();
    refusing.apps.SetShortcutIcon = () => {
      throw new Error("refused");
    };
    expect(
      (await artworkOver(refusing, engineWith({}, refusing)).fill(APP_ID, CLASSIC_HORDE)).icon,
    ).toBe("default");
  });

  test("every slot failing leaves all of Steam's defaults, and never throws", async () => {
    const steam = fakeSteam();
    const unreachable = engineWith(
      {
        grid: "artwork_unreachable",
        wideGrid: "artwork_unreachable",
        hero: "artwork_unreachable",
        logo: "artwork_unreachable",
        icon: "artwork_unreachable",
      },
      steam,
    );
    const artwork = artworkOver(steam, unreachable);
    const allDefault: FilledSlots = {
      grid: "default",
      wideGrid: "default",
      hero: "default",
      logo: "default",
      icon: "default",
    };

    expect(await artwork.fill(APP_ID, CLASSIC_HORDE)).toEqual(allDefault);
    expect(steam.calls).toEqual([]);
    expect(steam.iconCalls).toEqual([]);

    // A lost engine call, and a Steam that refuses every slot and never saves the icon.
    const lost = createFakeEngine({
      "install.artwork": new Error("lost"),
      "install.icon": new Error("lost"),
    });
    const fromLost = artworkOver(steam, lost);
    expect(await fromLost.fill(APP_ID, CLASSIC_HORDE)).toEqual(allDefault);
    const refusing = fakeSteam([0, 1, 2, 3], { savesIcon: false });
    const toRefusing = artworkOver(refusing, engineWith({}, refusing));
    expect(await toRefusing.fill(APP_ID, CLASSIC_HORDE)).toEqual(allDefault);
  });

  test("a Steam without SetCustomArtworkForApp downloads nothing and keeps every default", async () => {
    const fake = engineWith();
    const artwork = artworkOver(undefined, fake);

    expect(await artwork.fill(APP_ID, CLASSIC_HORDE)).toEqual({
      grid: "default",
      wideGrid: "default",
      hero: "default",
      logo: "default",
      icon: "default",
    });
    expect(fake.paramsOf("install.artwork")).toEqual([]);
    expect(fake.paramsOf("install.icon")).toEqual([]);
  });

  test("a Steam without SetShortcutIcon keeps the default icon and downloads no icon; the rest is set", async () => {
    const steam = fakeSteam();
    delete steam.apps.SetShortcutIcon;
    const fake = engineWith({}, steam);

    const filled = await artworkOver(steam, fake).fill(APP_ID, CLASSIC_HORDE);

    expect(filled).toEqual({
      grid: "set",
      wideGrid: "set",
      hero: "set",
      logo: "set",
      icon: "default",
    });
    expect(fake.paramsOf("install.icon")).toEqual([]);
  });
});
