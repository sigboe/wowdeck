import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import type { InstallDownload, LinkedGames, PluginSettings } from "../../backend/src/api/contracts";
import { defaultSettings } from "../../backend/src/wow/storage/settings";
import { connectEngine } from "../engineLink";
import { DOWNLOAD_APP_ID, downloadStates } from "../testSupport/downloadStates";
import { createFakeEngine, type FakeEngine } from "../testSupport/fakeEngine";

// Steam's window, holding the library with linked app 42's tile.
let dom: JSDOM;
mock.module("@decky/ui", () => ({ findSP: () => dom.window }));
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));

const { startHomeBadge } = await import("./homeBadge");
const { settingsStore } = await import("../settings");
const { linkedGamesStore } = await import("../linkedGames");
const { createEventRouter } = await import("../engineLink");
const { createInstallDownload } = await import("../installDownload");

const WOW = { appId: 42, name: "World of Warcraft", source: "found" } as const;
let fake: FakeEngine;
let disconnect: () => void;
let stop: () => void;

beforeEach(() => {
  jest.useFakeTimers();
  dom = new JSDOM(
    '<div class="tile"><img src="https://steamloopback.host/customimages/42.png"></div>',
  );
  (globalThis as { MutationObserver?: unknown }).MutationObserver = dom.window.MutationObserver;
  // JSDOM lays nothing out: the tile and its image share one tile-sized box.
  dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 113, height: 170 }) as DOMRect;
  fake = createFakeEngine({
    "addons.updateSummary": {
      failures: [],
      installations: [{ installationId: "r", displayName: "Retail", updates: 2 }],
    },
  });
  disconnect = connectEngine(fake);
});

afterEach(() => {
  stop();
  disconnect();
  dom.window.close();
  delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
  jest.useRealTimers();
});

/** Let the badge's coalesced pass run, and the summary it asks for land. */
async function settle() {
  for (let i = 0; i < 3; i++) {
    jest.advanceTimersByTime(250);
    for (let j = 0; j < 10; j++) await Promise.resolve();
  }
}
const badge = () => dom.window.document.querySelector(".wowdeck-tile-badge");

async function load(linked: LinkedGames, options: Partial<PluginSettings> = {}) {
  const settings = settingsStore.load();
  fake
    .next("settings.get")
    .resolve({ settings: { ...defaultSettings(), steamAutoCheck: false, ...options } });
  await settings;
  const games = linkedGamesStore.load();
  fake.next("linkedGames.get").resolve(linked);
  await games;
}

test("the badge draws nothing, and starts no check, until the settings and the linked games have loaded", async () => {
  stop = startHomeBadge();
  await settle();
  expect(badge()).toBeNull();
  expect(fake.paramsOf("addons.updateSummary")).toEqual([]);

  await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
  await settle();
  expect(badge()?.getAttribute("aria-label")).toBe("WoW addon updates available");
});

test("Show in Steam off removes the badge", async () => {
  stop = startHomeBadge();
  await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
  await settle();
  expect(badge()).not.toBeNull();
  fake.emit({
    event: "linkedGames.changed",
    params: { enabled: false, games: [WOW], removed: [], playOwner: "wowdeck" },
  });
  await settle();
  expect(badge()).toBeNull();
});

/** Gives `el`, and everything in it, the box `[left, top, width, height]`. */
function place(el: Element, [left, top, width, height]: [number, number, number, number]) {
  for (const e of [el, ...Array.from(el.querySelectorAll("*"))]) {
    e.getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect;
  }
}

// The big home tile as Steam draws it (kaptan, 2026-12-31): the art, and
// beside it the focus glow, a blurred copy of the art behind the tile.
test.each([
  ["with focus", "0.5"],
  ["without focus", "0"],
])("a home tile %s gets one badge, and its focus glow none", async (_, opacity) => {
  const body = dom.window.document.body;
  const img = '<img src="https://steamloopback.host/customimages/42.png">';
  body.innerHTML = `
    <div class="item" style="position: relative">
      <div class="tile" style="position: relative">${img}</div>
      <div class="glow" style="position: absolute; z-index: -1; opacity: ${opacity};
        filter: saturate(3) brightness(2) blur(3px)">${img}</div>
    </div>`;
  place(body.querySelector(".item")!, [36, 90, 565, 316]);
  place(body.querySelector(".tile")!, [36, 90, 565, 264]);
  place(body.querySelector(".glow")!, [-264, 204, 420, 210]);
  stop = startHomeBadge();
  await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
  await settle();
  const badges = Array.from(body.querySelectorAll(".wowdeck-tile-badge"));
  expect(badges.map((b) => b.parentElement?.className)).toEqual(["tile"]);
});

test("an unfocused tile, which Steam dims, still gets its badge", async () => {
  const tile = dom.window.document.querySelector<HTMLElement>(".tile")!;
  tile.style.filter = "brightness(0.9)";
  stop = startHomeBadge();
  await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
  await settle();
  expect(badgeOn(42)).not.toBeNull();
});

/** The background checks a tile started: summaries asked of the providers. */
const checks = () => fake.paramsOf("addons.updateSummary").filter((p) => p?.refresh);

test("with Tile badge off, a linked tile appearing still starts a check and draws no badge", async () => {
  stop = startHomeBadge();
  await load(
    { enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" },
    { steamBadge: false, steamAutoCheck: true },
  );
  await settle();
  expect(checks()).toHaveLength(1);
  expect(badge()).toBeNull();
});

test("with Check for updates off, a linked tile appearing draws the badge and starts no check", async () => {
  stop = startHomeBadge();
  await load(
    { enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" },
    { steamBadge: true, steamAutoCheck: false },
  );
  await settle();
  expect(badge()?.getAttribute("aria-label")).toBe("WoW addon updates available");
  expect(checks()).toEqual([]);
});

test("with Show in Steam off, a linked tile appearing draws nothing and asks the engine nothing", async () => {
  stop = startHomeBadge();
  await load(
    { enabled: false, games: [WOW], removed: [], playOwner: "wowdeck" },
    { steamBadge: true, steamAutoCheck: true },
  );
  await settle();
  expect(badge()).toBeNull();
  expect(fake.paramsOf("addons.updateSummary")).toEqual([]);
});

test("turning Tile badge off removes the badge; the tile stays seen, so it starts nothing", async () => {
  stop = startHomeBadge();
  await load(
    { enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" },
    { steamBadge: true },
  );
  await settle();
  expect(badge()).not.toBeNull();
  const asked = fake.paramsOf("addons.updateSummary").length;

  const reload = settingsStore.load();
  fake.next("settings.get").resolve({ settings: { ...defaultSettings(), steamBadge: false } });
  await reload;
  await settle();
  expect(badge()).toBeNull();
  expect(fake.paramsOf("addons.updateSummary")).toHaveLength(asked);
});

// The client download (#415) on its Battle.net shortcut's tile.

/** The new Battle.net shortcut the download runs in (kaptan, #416). */
const SHORTCUT = DOWNLOAD_APP_ID;
/** Classic Era downloading on kaptan (spike #366), at 43 %. */
const DOWNLOADING = downloadStates.downloading();
/** The download in `state`, on another shortcut. */
const on = (appId: number, state: InstallDownload): InstallDownload => ({ ...state, appId });

/** Adds a library tile showing app `appId`'s custom art. */
function addTile(appId: number) {
  const doc = dom.window.document;
  const tile = doc.createElement("div");
  tile.className = "tile";
  tile.innerHTML = `<img src="https://steamloopback.host/customimages/${appId}.png">`;
  doc.body.appendChild(tile);
}
const badgeOn = (appId: number) =>
  dom.window.document
    .querySelector(`img[src*="/customimages/${appId}."]`)
    ?.parentElement?.querySelector(".wowdeck-tile-badge") ?? null;

/** The home badge reading its own download store, fed through the fake engine's events. */
function startWithDownload() {
  const router = createEventRouter();
  fake.subscribe(router.dispatch);
  const download = createInstallDownload({ rpc: fake.rpc, events: router });
  stop = startHomeBadge({ download });
  return async (next: InstallDownload) => {
    fake.emit({ event: "install.download", params: next });
    await settle();
  };
}

describe("the client download on its shortcut's tile", () => {
  test("a new shortcut, not linked yet, shows the download on its tile and starts no addon check", async () => {
    addTile(SHORTCUT);
    const emit = startWithDownload();
    await load(
      { enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" },
      { steamAutoCheck: true },
    );
    await settle();
    const asked = checks().length;

    await emit(DOWNLOADING);
    expect(badgeOn(SHORTCUT)?.getAttribute("aria-label")).toBe("Classic Era · Downloading · 43%");
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("WoW addon updates available");
    expect(checks()).toHaveLength(asked);
  });

  test("on a linked shortcut the download takes the addons badge's place, through pause and resume, until it finishes", async () => {
    const emit = startWithDownload();
    await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
    await settle();
    await emit(on(WOW.appId, downloadStates.downloading(3)));
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Downloading · 4%");
    await emit(on(WOW.appId, downloadStates.pausedByPlayer()));
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Paused · 43%");
    await emit(on(WOW.appId, downloadStates.resuming()));
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Resuming");
    await emit(on(WOW.appId, downloadStates.downloading(28)));
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Downloading · 67%");
    expect(dom.window.document.querySelectorAll(".wowdeck-tile-badge")).toHaveLength(1);

    await emit(on(WOW.appId, downloadStates.finished()));
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("WoW addon updates available");
  });

  test("a new shortcut's tile loses the mark once the download finishes, and keeps it in the handoff", async () => {
    addTile(SHORTCUT);
    const emit = startWithDownload();
    await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
    await emit(DOWNLOADING);
    await emit(downloadStates.handoff());
    expect(badgeOn(SHORTCUT)?.getAttribute("aria-label")).toBe("Couldn't start the download");

    await emit(downloadStates.cancelled());
    expect(badgeOn(SHORTCUT)).toBeNull();
    await emit(DOWNLOADING);
    await emit(downloadStates.finished());
    expect(badgeOn(SHORTCUT)).toBeNull();
  });

  test("Tile badge off or Show in Steam off draws no download", async () => {
    addTile(SHORTCUT);
    const emit = startWithDownload();
    await load(
      { enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" },
      { steamBadge: false },
    );
    await emit(DOWNLOADING);
    expect(badgeOn(SHORTCUT)).toBeNull();

    const reload = settingsStore.load();
    fake.next("settings.get").resolve({ settings: { ...defaultSettings(), steamBadge: true } });
    await reload;
    await settle();
    expect(badgeOn(SHORTCUT)).not.toBeNull();

    fake.emit({
      event: "linkedGames.changed",
      params: { enabled: false, games: [WOW], removed: [], playOwner: "wowdeck" },
    });
    await settle();
    expect(dom.window.document.querySelector(".wowdeck-tile-badge")).toBeNull();
  });

  test("with no tile for the shortcut (Steam's default art), nothing is drawn and it logs once", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const emit = startWithDownload();
      await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
      await emit(DOWNLOADING);
      await emit(downloadStates.downloading(22));
      await emit(downloadStates.pausedByPlayer());
      expect(dom.window.document.querySelectorAll(".wowdeck-tile-badge")).toHaveLength(1);
      expect(badgeOn(42)?.getAttribute("aria-label")).toBe("WoW addon updates available");
      const missing = warn.mock.calls.filter((call) => String(call[0]).includes(String(SHORTCUT)));
      expect(missing).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});
