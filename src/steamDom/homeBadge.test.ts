import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import type { InstallDownload, LinkedGames, PluginSettings } from "../../backend/src/api/contracts";
import { defaultSettings } from "../../backend/src/wow/storage/settings";
import { connectEngine } from "../engineLink";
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
const SHORTCUT = 3838588476;
/** Classic Era downloading on kaptan (spike #366). */
const DOWNLOADING: InstallDownload = {
  appId: SHORTCUT,
  versionUid: "wow_classic_era",
  folder: "/home/deck/Games/World of Warcraft",
  phase: "downloading",
  percent: 42.6,
  bytes: { done: 1_870_000_000, total: 4_400_000_000 },
  bytesPerSecond: 12_400_000,
  secondsLeft: 205,
  playable: false,
  error: null,
  installationId: null,
  pausedBy: null,
};
const at = (changes: Partial<InstallDownload>): InstallDownload => ({ ...DOWNLOADING, ...changes });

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
    expect(badgeOn(SHORTCUT)?.getAttribute("aria-label")).toBe("Classic Era · Downloading · 42%");
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("WoW addon updates available");
    expect(checks()).toHaveLength(asked);
  });

  test("on a linked shortcut the download takes the addons badge's place, through pause and resume, until it finishes", async () => {
    const emit = startWithDownload();
    await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
    await settle();
    const linkedDownload = at({ appId: WOW.appId });

    await emit({ ...linkedDownload, percent: 12 });
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Downloading · 12%");
    await emit({ ...linkedDownload, phase: "paused", pausedBy: "player", percent: 30 });
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Paused · 30%");
    await emit({ ...linkedDownload, phase: "resuming", percent: 30 });
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Resuming");
    await emit({ ...linkedDownload, percent: 75 });
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("Classic Era · Downloading · 75%");
    expect(dom.window.document.querySelectorAll(".wowdeck-tile-badge")).toHaveLength(1);

    await emit({
      ...linkedDownload,
      phase: "finished",
      percent: 100,
      installationId: "ea10c2ff0f95",
    });
    expect(badgeOn(42)?.getAttribute("aria-label")).toBe("WoW addon updates available");
  });

  test("a new shortcut's tile loses the mark once the download finishes, and keeps it in the handoff", async () => {
    addTile(SHORTCUT);
    const emit = startWithDownload();
    await load({ enabled: true, games: [WOW], removed: [], playOwner: "wowdeck" });
    await emit(DOWNLOADING);
    await emit(at({ phase: "handoff", error: { code: "agent_lost", message: "lost" } }));
    expect(badgeOn(SHORTCUT)?.getAttribute("aria-label")).toBe("Couldn't start the download");

    await emit(at({ phase: "cancelled" }));
    expect(badgeOn(SHORTCUT)).toBeNull();
    await emit(DOWNLOADING);
    await emit(at({ phase: "finished", percent: 100, installationId: "ea10c2ff0f95" }));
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
      await emit(at({ percent: 50 }));
      await emit(at({ phase: "paused", pausedBy: "player" }));
      expect(dom.window.document.querySelectorAll(".wowdeck-tile-badge")).toHaveLength(1);
      expect(badgeOn(42)?.getAttribute("aria-label")).toBe("WoW addon updates available");
      const missing = warn.mock.calls.filter((call) => String(call[0]).includes(String(SHORTCUT)));
      expect(missing).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});
