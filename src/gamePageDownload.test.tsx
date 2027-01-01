import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { InstallDownload, LinkedGames } from "../backend/src/api/contracts";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { CARD, DOWNLOAD_APP_ID, downloadStates } from "./testSupport/downloadStates";
import { createFakeEngine, type FakeEngine } from "./testSupport/fakeEngine";

mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: {},
  afterPatch: () => ({ unpatch: () => {} }),
  appDetailsClasses: {},
  createReactTreePatcher: () => () => {},
  findInReactTree: () => undefined,
  findModule: () => undefined,
  findSP: () => undefined,
  getReactInstance: () => undefined,
}));
mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  routerHook: { addPatch: () => ({}), removePatch: () => {} },
}));

const { WowGamePageSection } = await import("./steamGamePage");
const { settingsStore } = await import("./settings");
const { linkedGamesStore } = await import("./linkedGames");
const { createInstallDownload } = await import("./installDownload");
const { createEventRouter } = await import("./engineLink");
const { installWow } = await import("./installWow");

/** The new Battle.net shortcut the download runs in (kaptan, #416). */
const SHORTCUT = DOWNLOAD_APP_ID;
/** Another Battle.net shortcut, linked to WoW. */
const LINKED = 42;

/** Classic Era downloading on kaptan (spike #366), at 43 % of 4.4 GB. */
const DOWNLOADING = downloadStates.downloading();
/** The download in `state`, on another shortcut. */
const on = (appId: number, state: InstallDownload): InstallDownload => ({ ...state, appId });

const linkedTo = (...appIds: number[]): LinkedGames => ({
  enabled: true,
  games: appIds.map((appId) => ({ appId, name: "World of Warcraft", source: "found" as const })),
  removed: [],
  playOwner: "wowdeck",
});

const env = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const oldWindow = env.window;

let dom: JSDOM;
let root: Root;
let fake: FakeEngine;
let disconnect: () => void;

beforeEach(() => {
  dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  env.window = dom.window;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  linkedGamesStore.reset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  disconnect();
  dom.window.close();
  env.window = oldWindow;
  delete env.IS_REACT_ACT_ENVIRONMENT;
});

/**
 * Steam's page for `appId` with the engine holding `download` and these
 * linked games. `opened` records each shortcut the handoff's button
 * starts; `confirms` each Cancel confirmation, whose OK the test runs.
 */
async function pageOf(
  appId: number,
  { download, linked }: { download: InstallDownload | null; linked: LinkedGames },
) {
  fake = createFakeEngine({
    "addons.updateSummary": { installations: [], failures: [] },
    "launch.state": { state: null },
    "settings.get": { settings: { ...defaultSettings(), steamAutoCheck: false } },
    "linkedGames.get": linked,
    "install.downloadState": { download },
    "install.runState": { run: null },
  });
  disconnect = connectEngine(fake);
  const router = createEventRouter();
  fake.subscribe(router.dispatch);
  const store = createInstallDownload({ rpc: fake.rpc, events: router });
  await settingsStore.load();
  await linkedGamesStore.load();
  await store.load();
  const opened: number[] = [];
  const attached: number[] = [];
  const confirms: { title: string; description: string; ok: () => void }[] = [];
  root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () =>
    root.render(
      <WowGamePageSection
        appId={appId}
        attachLaunch={(_anchor, id) => {
          attached.push(id);
          return () => {};
        }}
        download={store}
        openBattleNet={(id) => {
          opened.push(id);
          return true;
        }}
        confirmCancel={(text, ok) => confirms.push({ ...text, ok })}
      />,
    ),
  );
  return {
    store,
    opened,
    attached,
    confirms,
    emit: (next: InstallDownload) =>
      act(async () => fake.emit({ event: "install.download", params: next })),
    linkedChanged: (next: LinkedGames) =>
      act(async () => fake.emit({ event: "linkedGames.changed", params: next })),
  };
}

const doc = () => dom.window.document;
const section = () => doc().querySelector(".wowdeck-game-section");
const boxes = () => [...doc().querySelectorAll<HTMLElement>(".wowdeck-page-box")];
const text = () => section()?.textContent ?? "";
const buttons = () =>
  [...doc().querySelectorAll<HTMLElement>("[role=button]")].map((b) => b.textContent);
const button = (label: string) =>
  [...doc().querySelectorAll<HTMLElement>("[role=button]")].find((b) => b.textContent === label)!;
const press = (label: string) => act(async () => button(label).click());
const inert = (label: string) => button(label).getAttribute("aria-disabled") === "true";
const bar = () =>
  doc().querySelector(".wowdeck-page-box-track")?.getAttribute("aria-valuenow") ?? null;

describe("the download on a new Battle.net shortcut with nothing linked", () => {
  test("its page shows only the download: phase, percent, bytes, rate and time left", async () => {
    await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });

    expect(boxes()).toHaveLength(1);
    expect(text()).toContain("Classic Era · Downloading · 43%");
    expect(text()).toContain("1.9 GB of 4.4 GB · 12 MB/s · 4 minutes left");
    expect(bar()).toBe("43");
    expect(buttons()).toEqual(["Pause", "Cancel"]);
    expect(text()).not.toContain("WoW addons");
  });
});

describe("Play on the download's page (#414)", () => {
  test("a new shortcut's page hands its Play to the launch switch while the download runs", async () => {
    const { attached } = await pageOf(SHORTCUT, {
      download: DOWNLOADING,
      linked: linkedTo(LINKED),
    });
    expect(attached).toEqual([SHORTCUT]);
  });
});

describe("which pages show the download", () => {
  test("another unlinked shortcut's page shows nothing", async () => {
    await pageOf(7, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    expect(section()).toBeNull();
  });

  test("a linked game that isn't the download's shortcut keeps only its addons box", async () => {
    await pageOf(LINKED, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    expect(boxes()).toHaveLength(1);
    expect(text()).toContain("WoW addons");
    expect(text()).not.toContain("Classic Era");
  });

  test("Show in Steam off hides it, and on brings it back", async () => {
    const { linkedChanged } = await pageOf(SHORTCUT, {
      download: DOWNLOADING,
      linked: linkedTo(LINKED),
    });
    await linkedChanged({ ...linkedTo(LINKED), enabled: false });
    expect(section()).toBeNull();
    await linkedChanged(linkedTo(LINKED));
    expect(text()).toContain("Classic Era · Downloading · 43%");
  });

  test("nothing shows before a download started", async () => {
    await pageOf(SHORTCUT, { download: null, linked: linkedTo(LINKED) });
    expect(section()).toBeNull();
  });
});

describe("the download's phases on its new shortcut's page", () => {
  test("paused by the player: the bar stays, line 2 says who paused it, and Resume replaces Pause", async () => {
    const { emit } = await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    await emit(downloadStates.pausedByPlayer());
    expect(text()).toContain("Classic Era · Paused · 43%");
    expect(text()).toContain("You paused it");
    expect(bar()).toBe("43");
    expect(buttons()).toEqual(["Resume", "Cancel"]);
    expect(inert("Resume")).toBe(false);
  });

  test("paused for a game: Resume downloads through it, and Pause beside it keeps it paused once the game stops", async () => {
    const { emit } = await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    await emit(downloadStates.pausedForGameplay());
    expect(text()).toContain("Paused while a game runs. It goes on once the game closes.");
    expect(buttons()).toEqual(["Resume", "Pause", "Cancel"]);
    expect(inert("Pause")).toBe(false);

    await press("Pause");
    expect(fake.pending("install.pause")).toHaveLength(1);
    await act(async () =>
      fake
        .next("install.pause")
        .resolve({ result: { download: downloadStates.pausedByPlayer() }, error: null }),
    );
    expect(text()).toContain("You paused it");
    expect(buttons()).toEqual(["Resume", "Cancel"]);
  });

  test("waiting for its card: line 2 names the card, and Pause is offered, not a Resume that fails", async () => {
    const { emit } = await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    await emit(downloadStates.waitingForCard());
    expect(text()).toContain(`Insert ${CARD}. The download goes on once it's in.`);
    expect(buttons()).toEqual(["Pause", "Cancel"]);
    expect(inert("Pause")).toBe(false);
  });

  test("the card pulled under the player's pause: line 2 names the card, and Resume does nothing", async () => {
    const { emit } = await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    await emit(downloadStates.pausedCardOut());
    expect(text()).toContain(`Insert ${CARD} to resume`);
    expect(text()).not.toContain("You paused it");
    expect(buttons()).toEqual(["Resume", "Cancel"]);
    expect(inert("Resume")).toBe(true);
    await press("Resume");
    expect(fake.pending("install.resume")).toHaveLength(0);
  });

  test("resuming and checking keep both buttons in place, faded where they do nothing", async () => {
    const { emit } = await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    await emit(downloadStates.resuming());
    expect(text()).toContain("Classic Era · Resuming");
    expect(buttons()).toEqual(["Resuming…", "Cancel"]);
    expect(inert("Resuming…")).toBe(true);
    expect(inert("Cancel")).toBe(false);

    await emit(downloadStates.checking());
    expect(text()).toContain("Classic Era · Checking");
    expect(bar()).toBeNull();
    expect(buttons()).toEqual(["Pause", "Cancel"]);
    expect(inert("Pause")).toBe(true);
    expect(inert("Cancel")).toBe(true);
  });

  test("the handoff shows ADR 0022's message, and its button starts the shortcut", async () => {
    const { emit, opened } = await pageOf(SHORTCUT, {
      download: DOWNLOADING,
      linked: linkedTo(LINKED),
    });
    await emit(downloadStates.handoff());
    expect(text()).toContain("Couldn't start the download");
    expect(text()).toContain("Open Battle.net and install World of Warcraft there.");
    expect(buttons()).toEqual(["Open Battle.net"]);
    await press("Open Battle.net");
    expect(opened).toEqual([SHORTCUT]);
  });

  test("a start that failed without a connection: the page checks it, names it, and Try again runs the same install again (#577)", async () => {
    const { emit, opened } = await pageOf(SHORTCUT, {
      download: DOWNLOADING,
      linked: linkedTo(LINKED),
    });
    await emit(downloadStates.checkingConnection());
    expect(text()).toContain("Classic Era · Checking the connection");
    expect(buttons()).toEqual(["Pause", "Cancel"]);
    expect(inert("Pause")).toBe(true);
    expect(inert("Cancel")).toBe(false);

    await emit(downloadStates.startUnreachable());
    expect(text()).toContain("Couldn't start the download");
    expect(text()).toContain(
      "Blizzard's servers didn't answer. Check your connection and try again.",
    );
    expect(buttons()).toEqual(["Try again"]);

    await press("Try again");
    expect(buttons()).toEqual(["Trying again…"]);
    expect(inert("Trying again…")).toBe(true);
    await act(async () => {});
    expect(fake.paramsOf("install.run")).toMatchObject([
      { versionUid: "wow_classic_era", battleNet: SHORTCUT },
    ]);
    expect(opened).toEqual([]);
    const refused = { code: "has_client", message: "x" };
    await act(async () => fake.next("install.run").resolve({ result: null, error: refused }));
    expect(text()).toContain("Already has Classic Era");
    expect(buttons()).toEqual(["Try again"]);
    await act(async () => installWow.run.reset());
  });

  test("a cancelled download leaves the page as Steam drew it", async () => {
    const { emit } = await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    await emit(downloadStates.cancelled());
    expect(section()).toBeNull();
  });

  test("finished and linked, the page becomes the linked game's usual section", async () => {
    const { emit, linkedChanged } = await pageOf(SHORTCUT, {
      download: DOWNLOADING,
      linked: linkedTo(LINKED),
    });
    await emit(downloadStates.finished());
    await linkedChanged(linkedTo(LINKED, SHORTCUT));
    expect(boxes()).toHaveLength(1);
    expect(text()).toContain("WoW addons");
    expect(text()).not.toContain("Classic Era");
    expect(buttons()).toEqual(["Check for updates", "My Addons"]);
  });
});

describe("the download on a Battle.net shortcut that's already linked", () => {
  const linkedDownload = on(LINKED, DOWNLOADING);

  test("running: the usual section gains the download's box above the addons box", async () => {
    await pageOf(LINKED, { download: linkedDownload, linked: linkedTo(LINKED) });
    expect(boxes()).toHaveLength(2);
    expect(boxes()[0]!.textContent).toContain("Classic Era · Downloading · 43%");
    expect(boxes()[1]!.textContent).toContain("WoW addons");
    expect(buttons()).toEqual(["Pause", "Cancel", "Check for updates", "My Addons"]);
  });

  test("paused, handoff and finished change only the download's box", async () => {
    const { emit, opened } = await pageOf(LINKED, {
      download: linkedDownload,
      linked: linkedTo(LINKED),
    });
    await emit(on(LINKED, downloadStates.pausedByPlayer()));
    expect(boxes()[0]!.textContent).toContain("You paused it");
    expect(buttons()).toEqual(["Resume", "Cancel", "Check for updates", "My Addons"]);

    await emit(on(LINKED, downloadStates.handoff()));
    expect(boxes()[0]!.textContent).toContain("Couldn't start the download");
    await press("Open Battle.net");
    expect(opened).toEqual([LINKED]);

    await emit(on(LINKED, downloadStates.finished()));
    expect(boxes()).toHaveLength(1);
    expect(buttons()).toEqual(["Check for updates", "My Addons"]);
  });
});

describe("Pause, Resume and Cancel on the game page", () => {
  test("Pause asks the engine and fades while it answers; the event moves it on", async () => {
    const { emit } = await pageOf(SHORTCUT, { download: DOWNLOADING, linked: linkedTo(LINKED) });
    await press("Pause");
    expect(buttons()).toEqual(["Pausing…", "Cancel"]);
    expect(inert("Pausing…")).toBe(true);
    expect(inert("Cancel")).toBe(true);
    await act(async () =>
      fake.next("install.pause").resolve({
        result: { download: downloadStates.pausedByPlayer() },
        error: null,
      }),
    );
    expect(buttons()).toEqual(["Resume", "Cancel"]);

    await press("Resume");
    await act(async () =>
      fake
        .next("install.resume")
        .resolve({ result: { download: downloadStates.resuming() }, error: null }),
    );
    expect(buttons()).toEqual(["Resuming…", "Cancel"]);
    await emit(DOWNLOADING);
    expect(buttons()).toEqual(["Pause", "Cancel"]);
  });

  test("a refused call says why on the box, and the download stays as the engine reports it", async () => {
    const { emit } = await pageOf(SHORTCUT, {
      download: downloadStates.pausedByPlayer(),
      linked: linkedTo(LINKED),
    });
    fake.answers["install.resume"] = {
      result: null,
      error: { code: "prefix_busy", message: "something runs in the prefix" },
    };
    await press("Resume");
    expect(text()).toContain("Couldn't resume the download");
    expect(text()).toContain("Battle.net is running. Close it, then resume.");
    expect(doc().querySelector(".wowdeck-page-box-error")?.textContent).toBe(
      "Couldn't resume the download",
    );
    expect(buttons()).toEqual(["Resume", "Cancel"]);

    // The phase moving on drops it.
    await emit(DOWNLOADING);
    expect(text()).toContain("Classic Era · Downloading · 43%");
  });

  test("a refused resume goes once the card is back, though the download stays paused (kaptan, 2026-12-05)", async () => {
    const { emit } = await pageOf(SHORTCUT, {
      download: downloadStates.pausedByPlayer(),
      linked: linkedTo(LINKED),
    });
    // The card went before the engine looked: the call is refused, and the state then names the card.
    const out = downloadStates.pausedCardOut();
    await press("Resume");
    await emit(out);
    await act(async () =>
      fake.next("install.resume").resolve({ result: null, error: out.actions.resume.reason }),
    );
    expect(text()).toContain("Couldn't resume the download");
    expect(text()).toContain(`Insert ${CARD} to resume`);

    await emit(downloadStates.pausedByPlayer());
    expect(text()).not.toContain("Couldn't resume");
    expect(text()).toContain("You paused it");
    expect(inert("Resume")).toBe(false);
  });

  test("Cancel asks first, naming what is deleted and what stays, and cancels on OK", async () => {
    const { confirms } = await pageOf(SHORTCUT, {
      download: DOWNLOADING,
      linked: linkedTo(LINKED),
    });
    await press("Cancel");
    expect(fake.pending("install.cancel")).toHaveLength(0);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]!.title).toBe("Cancel the download?");
    expect(confirms[0]!.description).toBe(
      "WoWDeck stops downloading Classic Era and deletes what it downloaded. Battle.net stays installed.",
    );
    await act(async () => confirms[0]!.ok());
    expect(fake.pending("install.cancel")).toHaveLength(1);
    expect(buttons()).toEqual(["Pause", "Cancelling…"]);
  });

  test("a faded button does nothing", async () => {
    const { confirms } = await pageOf(SHORTCUT, {
      download: downloadStates.checking(),
      linked: linkedTo(LINKED),
    });
    await press("Pause");
    await press("Cancel");
    expect(fake.pending("install.pause")).toHaveLength(0);
    expect(confirms).toHaveLength(0);
  });
});

describe("focus as the download's box goes", () => {
  test("on a linked page, focus on the box moves to the addons box when the download finishes", async () => {
    const linkedDownload = on(LINKED, DOWNLOADING);
    const { emit } = await pageOf(LINKED, { download: linkedDownload, linked: linkedTo(LINKED) });
    await act(async () => button("Pause").focus());
    expect(doc().activeElement?.textContent).toBe("Pause");

    await emit(on(LINKED, downloadStates.finished()));
    expect(boxes()).toHaveLength(1);
    expect(doc().activeElement?.textContent).toBe("Check for updates");
  });

  test("focus elsewhere on the page stays where it is", async () => {
    const linkedDownload = on(LINKED, DOWNLOADING);
    const { emit } = await pageOf(LINKED, { download: linkedDownload, linked: linkedTo(LINKED) });
    await act(async () => button("Pause").focus());
    await act(async () => button("My Addons").focus());

    await emit(on(LINKED, downloadStates.finished()));
    expect(doc().activeElement?.textContent).toBe("My Addons");
  });

  test("focus on a button the handoff takes away moves to the box's own, then to the addons box", async () => {
    const { emit } = await pageOf(LINKED, {
      download: on(LINKED, DOWNLOADING),
      linked: linkedTo(LINKED),
    });
    await act(async () => button("Cancel").focus());
    await emit(on(LINKED, downloadStates.handoff()));
    expect(doc().activeElement?.textContent).toBe("Open Battle.net");

    await emit(on(LINKED, downloadStates.finished()));
    expect(doc().activeElement?.textContent).toBe("Check for updates");
  });
});
