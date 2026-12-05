import { describe, expect, mock, test } from "bun:test";
import type { AdoptableCard, MovedCard } from "../backend/src/api/contracts";
import { createBattleNetShortcut, type ShortcutApps } from "./battleNetShortcut";
import { createShortcutArtwork, type ArtworkApps } from "./shortcutArtwork";
import type { SteamGame } from "./steamLibrary";
import { createFakeEngine, settle } from "./testSupport/fakeEngine";

// The plugin's own toast; every test hands adopt its own.
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));
const { createCardAdopt } = await import("./cardAdopt");

const APP_ID = 3434826859;
const CARD = "/run/media/deck/WoWCard";
const PREFIX = `${CARD}/WoWDeck/prefix`;
const BATTLE_NET = `${PREFIX}/pfx/drive_c/Program Files (x86)/Battle.net`;
const LAUNCH_OPTIONS = `STEAM_COMPAT_DATA_PATH="${PREFIX}" %command%`;

const card: AdoptableCard = {
  cardId: "5f0c1d2e-8a4b-4c6d-9e7f-0a1b2c3d4e5f",
  folder: `${CARD}/World of Warcraft`,
  name: "WoWCard",
  branding: { branding: "world-of-warcraft-classic", set: "horde" },
  writable: true,
};

interface Saved {
  name: string;
  exe: string;
  startDir: string;
  launchOptions: string;
  icon: string;
  compatTool?: string;
  art: number[];
}

/**
 * Steam's client API with its library: AddShortcut hands out an appid, the
 * setters change what `shortcuts.vdf` holds, and the art setters take
 * every slot. Shortcuts the player already has are in `library`.
 */
function fakeSteam(library: SteamGame[] = []) {
  const shortcuts = new Map<number, Saved>();
  const calls: string[] = [];
  let next = APP_ID;
  const edit = (appId: number, change: Partial<Saved>) => {
    const saved = shortcuts.get(appId);
    if (saved) Object.assign(saved, change);
  };
  const apps: ShortcutApps & ArtworkApps = {
    AddShortcut: async (name) => {
      calls.push(`AddShortcut ${name}`);
      shortcuts.set(next, { name, exe: "", startDir: "", launchOptions: "", icon: "", art: [] });
      return next++;
    },
    SetShortcutName: (appId, name) => edit(appId, { name }),
    SetShortcutExe: (appId, exe) => edit(appId, { exe }),
    SetShortcutStartDir: (appId, startDir) => edit(appId, { startDir }),
    SetShortcutLaunchOptions: (appId, launchOptions) => edit(appId, { launchOptions }),
    SpecifyCompatTool: (appId, compatTool) => edit(appId, { compatTool }),
    RemoveShortcut: (appId) => {
      calls.push(`RemoveShortcut ${appId}`);
      shortcuts.delete(appId);
    },
    SetCustomArtworkForApp: async (appId, _base64, _format, assetType) => {
      shortcuts.get(appId)?.art.push(assetType);
      return { result: 1 };
    },
    SetShortcutIcon: (appId, icon) => edit(appId, { icon }),
  };
  return {
    apps,
    calls,
    shortcuts,
    library: () => [...library, ...[...shortcuts].map(([appId, { name }]) => ({ appId, name }))],
  };
}

/**
 * The engine as adopt sees it: install.adoptable lists `cards` until
 * install.adopt records one, install.launcher points into the card's
 * prefix, and install.shortcut reads Steam's saved shortcut back.
 */
function fixture({
  cards = [card],
  library = [] as SteamGame[],
  adoptFails = false,
  moved = [] as MovedCard[],
} = {}) {
  const steam = fakeSteam(library);
  /** The engine's records: each card id with the shortcut it made. */
  const recorded = new Map<string, number>();
  const fake = createFakeEngine({
    // A recorded card stays off the list; Find WoW also gets one whose shortcut the player removed.
    "install.adoptable": ({ findWow }) => ({
      cards: cards.filter((c) => {
        const appId = recorded.get(c.cardId);
        return appId === undefined || (findWow === true && !steam.shortcuts.has(appId));
      }),
    }),
    // A moved card's shortcut is listed until Steam saved it pointing at the card's new path.
    "install.cardsMoved": () => ({
      cards: moved.filter((m) => {
        const saved = steam.shortcuts.get(m.appId);
        return saved && (saved.exe !== `"${m.exe}"` || saved.launchOptions !== m.launchOptions);
      }),
    }),
    "install.launcher": () => ({
      result: {
        exe: `${BATTLE_NET}/Battle.net Launcher.exe`,
        startDir: BATTLE_NET,
        launchOptions: LAUNCH_OPTIONS,
      },
      error: null,
    }),
    "install.shortcut": ({ appId }) => {
      const saved = steam.shortcuts.get(appId);
      return {
        shortcut: saved
          ? {
              appId,
              name: saved.name,
              exe: saved.exe,
              startDir: saved.startDir,
              icon: saved.icon,
              launchOptions: saved.launchOptions,
            }
          : null,
      };
    },
    "install.adopt": ({ appId, card: folder, findWow }) => {
      if (adoptFails) return { result: null, error: { code: "shortcut_missing", message: "no" } };
      const cardId = cards.find((c) => c.folder === folder)!.cardId;
      const known = recorded.get(cardId);
      if (known !== undefined && (findWow !== true || steam.shortcuts.has(known))) {
        return { result: null, error: { code: "not_adoptable", message: "no" } };
      }
      recorded.set(cardId, appId);
      return { result: { appId }, error: null };
    },
    "install.artwork": ({ branding, slot }) => ({
      result: {
        image: { slot, format: "png", base64: `${branding.branding}/${branding.set}/${slot}` },
      },
      error: null,
    }),
    "install.icon": ({ appId }) => ({ result: { path: `/grid/${appId}_icon.png` }, error: null }),
  });
  const wait = async () => {};
  const toasts: string[] = [];
  /** Adopt as a plugin load makes it, over the same Steam and engine. */
  const load = () =>
    createCardAdopt({
      rpc: fake.rpc,
      events: {
        on: (event, handler) =>
          fake.subscribe((e) => e.event === event && handler(e.params as never)),
      },
      shortcut: createBattleNetShortcut({
        apps: () => steam.apps,
        rpc: fake.rpc,
        wait,
        library: steam.library,
      }),
      artwork: createShortcutArtwork({ apps: () => steam.apps, rpc: fake.rpc, wait }),
      toast: (title, body = "") => void toasts.push(body ? `${title} | ${body}` : title),
    });
  const adopt = load();
  return { steam, fake, adopt, load, toasts, cards, moved };
}

describe("adopting a card set up on another machine", () => {
  test("creates the shortcut under the marker's branding, in the card's prefix with Proton Experimental, records it and says so once", async () => {
    const f = fixture();

    await f.adopt.run();

    const saved = f.steam.shortcuts.get(APP_ID)!;
    expect({ ...saved, art: [...saved.art].sort() }).toEqual({
      name: "World of Warcraft Classic",
      exe: `"${BATTLE_NET}/Battle.net Launcher.exe"`,
      startDir: `"${BATTLE_NET}"`,
      launchOptions: LAUNCH_OPTIONS,
      compatTool: "proton_experimental",
      icon: `/grid/${APP_ID}_icon.png`,
      // The grid, hero, logo and wide grid of the marker's set.
      art: [0, 1, 2, 3],
    });
    expect(f.fake.paramsOf("install.launcher")).toEqual([{ appId: APP_ID, card: card.folder }]);
    expect(f.fake.paramsOf("install.adopt")).toEqual([{ appId: APP_ID, card: card.folder }]);
    expect(f.fake.paramsOf("install.artwork").map((p) => p?.branding)).toEqual(
      Array(4).fill(card.branding),
    );
    expect(f.toasts).toEqual(["Added World of Warcraft Classic to your library | From WoWCard"]);
  });

  test("puts the card's name after the branding's when another shortcut already has it", async () => {
    const f = fixture({ library: [{ appId: 2596113170, name: "World of Warcraft Classic" }] });

    await f.adopt.run();

    expect(f.steam.shortcuts.get(APP_ID)?.name).toBe("World of Warcraft Classic (WoWCard)");
    expect(f.toasts).toEqual([
      "Added World of Warcraft Classic (WoWCard) to your library | From WoWCard",
    ]);
  });

  test("never makes a second shortcut for a card it adopted, also when a load and an insert ask at once", async () => {
    const f = fixture();

    await Promise.all([f.adopt.run(), f.adopt.run()]);
    await f.adopt.run();

    expect(f.steam.calls).toEqual(["AddShortcut World of Warcraft Classic"]);
    expect(f.toasts).toHaveLength(1);
  });

  test("a card inserted later is adopted when the engine names it", async () => {
    const f = fixture();
    const stop = f.adopt.start();

    f.fake.emit({ event: "install.adoptable", params: { cards: [card] } });
    for (let i = 0; i < 20; i++) await settle();

    expect(f.steam.calls).toEqual(["AddShortcut World of Warcraft Classic"]);
    stop();
  });

  test("a card whose prefix the user can't write gets no shortcut, and one toast per insert", async () => {
    const locked = { ...card, writable: false };
    const f = fixture({ cards: [locked] });

    await f.adopt.run();
    await f.adopt.run();
    expect(f.steam.calls).toEqual([]);
    expect(f.fake.paramsOf("install.adopt")).toEqual([]);
    expect(f.toasts).toEqual(["Couldn't add WoW from WoWCard | Its files belong to another user."]);

    // Out, then in again: it says so again.
    f.cards.splice(0);
    await f.adopt.run();
    f.cards.push(locked);
    await f.adopt.run();
    expect(f.toasts).toHaveLength(2);
  });

  test("a shortcut the engine won't record goes again, and the player is told", async () => {
    const f = fixture({ adoptFails: true });

    await f.adopt.run();

    expect(f.steam.shortcuts.size).toBe(0);
    expect(f.steam.calls).toEqual([
      "AddShortcut World of Warcraft Classic",
      `RemoveShortcut ${APP_ID}`,
    ]);
    expect(f.toasts).toEqual(["Couldn't add WoW from WoWCard"]);
  });

  test("a Steam that can't create the shortcut records nothing, and the player is told", async () => {
    const f = fixture();
    f.steam.apps.AddShortcut = async () => {
      throw new Error("refused");
    };

    await f.adopt.run();

    expect(f.fake.paramsOf("install.adopt")).toEqual([]);
    expect(f.toasts).toEqual(["Couldn't add WoW from WoWCard"]);
  });
});

describe("a card at a new mount path", () => {
  const RELABELLED = "/run/media/deck/Relabelled";
  const NEW_BATTLE_NET = `${RELABELLED}/WoWDeck/prefix/pfx/drive_c/Program Files (x86)/Battle.net`;
  const moved: MovedCard = {
    appId: APP_ID,
    name: "Relabelled",
    exe: `${NEW_BATTLE_NET}/Battle.net Launcher.exe`,
    startDir: NEW_BATTLE_NET,
    launchOptions: `STEAM_COMPAT_DATA_PATH="${RELABELLED}/WoWDeck/prefix" %command%`,
  };
  /** The card adopted earlier, its shortcut pointing at the old path, the card now at the new one. */
  async function adoptedThenMoved() {
    const f = fixture();
    await f.adopt.run();
    f.steam.calls.splice(0);
    f.toasts.splice(0);
    f.moved.push(moved);
    return f;
  }

  test("points the shortcut at the new path, keeping its name, art and app id; adds no shortcut and shows no toast", async () => {
    const f = await adoptedThenMoved();
    const before = { ...f.steam.shortcuts.get(APP_ID)! };

    await f.adopt.run();

    expect(f.steam.shortcuts.get(APP_ID)).toEqual({
      ...before,
      exe: `"${moved.exe}"`,
      startDir: `"${moved.startDir}"`,
      launchOptions: moved.launchOptions,
    });
    expect([...f.steam.shortcuts.keys()]).toEqual([APP_ID]);
    expect(f.steam.calls).toEqual([]);
    expect(f.toasts).toEqual([]);
  });

  test("when the engine names it after a mount", async () => {
    const f = await adoptedThenMoved();
    const stop = f.adopt.start();
    for (let i = 0; i < 20; i++) await settle();
    f.steam.shortcuts.get(APP_ID)!.exe = "stale";

    f.fake.emit({ event: "install.cardsMoved", params: { cards: [moved] } });
    for (let i = 0; i < 20; i++) await settle();

    expect(f.steam.shortcuts.get(APP_ID)?.exe).toBe(`"${moved.exe}"`);
    stop();
  });

  test("a Steam without the launch option's setter leaves the shortcut as it is, to try again later", async () => {
    const f = await adoptedThenMoved();
    const before = { ...f.steam.shortcuts.get(APP_ID)! };
    delete f.steam.apps.SetShortcutLaunchOptions;

    await f.adopt.run();

    expect(f.steam.shortcuts.get(APP_ID)).toEqual(before);
  });
});

describe("an adopted shortcut the player removed", () => {
  const NEW_APP_ID = APP_ID + 1;
  /** The card adopted here, then its shortcut removed in Steam. */
  async function adoptedThenRemoved() {
    const f = fixture();
    await f.adopt.run();
    f.steam.apps.RemoveShortcut(APP_ID);
    f.steam.calls.splice(0);
    f.toasts.splice(0);
    return f;
  }

  test("stays removed across reinserts and plugin reloads: no shortcut, no toast", async () => {
    const f = await adoptedThenRemoved();
    const stop = f.adopt.start();

    // Out and in again: the engine names no card to adopt.
    f.cards.splice(0);
    await f.adopt.run();
    f.cards.push(card);
    f.fake.emit({ event: "install.cardsMoved", params: { cards: [] } });
    for (let i = 0; i < 20; i++) await settle();
    stop();
    await f.load().run();

    expect(f.steam.calls).toEqual([]);
    expect(f.toasts).toEqual([]);
  });

  test("Find WoW installations recreates it once, with the branding, art and card's prefix, and leaves the toast to Find WoW", async () => {
    const f = await adoptedThenRemoved();

    expect(await f.adopt.findWow()).toEqual(["World of Warcraft Classic"]);
    expect(await f.adopt.findWow()).toEqual([]);
    await f.adopt.run();

    expect(f.steam.calls).toEqual(["AddShortcut World of Warcraft Classic"]);
    const saved = f.steam.shortcuts.get(NEW_APP_ID)!;
    expect(saved.launchOptions).toBe(LAUNCH_OPTIONS);
    expect(saved.compatTool).toBe("proton_experimental");
    expect([...saved.art].sort()).toEqual([0, 1, 2, 3]);
    expect(f.fake.paramsOf("install.adopt")).toEqual([
      { appId: APP_ID, card: card.folder },
      { appId: NEW_APP_ID, card: card.folder, findWow: true },
    ]);
    expect(f.toasts).toEqual([]);
  });
});
