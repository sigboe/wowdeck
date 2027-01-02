import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import { START_UNREACHABLE_CODE, type InstallDownload } from "../backend/src/api/contracts";
import { CARD, DOWNLOAD_APP_ID, downloadStates } from "./testSupport/downloadStates";
import { createFakeEngine, engineFailure, type Answers } from "./testSupport/fakeEngine";
import { createManualClock } from "./testSupport/manualClock";
import { qamAction, qamActionNames } from "./testSupport/qamActions";

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  FileSelectionType: { FOLDER: 1 },
  openFilePicker: () => Promise.reject(new Error("no picker in this test")),
}));
/** Modals the widget showed through Steam's showModal (its own Cancel confirmation). */
const modals: ReactElement[] = [];
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  showModal: (element: ReactElement) => {
    modals.push(element);
    return { Close: () => {} };
  },
}));

const { FindWowWidget } = await import("./components/FindWowWidget");
const { createInstallWow } = await import("./installWow");
const { createInstallDownload } = await import("./installDownload");
const { createCardsGettingReady } = await import("./cardsGettingReady");
const { createEventRouter } = await import("./engineLink");
const { rememberFocus, rememberedFocus, forgetFocus } = await import("./focusMemory");
const { QAM_VIEW } = await import("./qamState");

let dom: JSDOM;
let root: Root;
let container: HTMLElement;
const env = globalThis as { window?: unknown; document?: unknown };
const old = { window: env.window, document: env.document };

beforeEach(() => {
  dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  container = dom.window.document.getElementById("root")!;
  root = createRoot(container);
  forgetFocus(QAM_VIEW.setup);
  modals.length = 0;
});

afterEach(async () => {
  await act(async () => root.unmount());
  Object.assign(globalThis, old);
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  dom.window.close();
});

const APP_ID = DOWNLOAD_APP_ID;

/** Classic Era downloading on kaptan (spike #366), at 43 % of 4.4 GB. */
const DOWNLOADING = downloadStates.downloading();

/**
 * The widget over a fake engine holding `download`. `opened` records each
 * Battle.net shortcut the handoff's button starts; `confirms` each Cancel
 * confirmation shown, whose OK the test runs.
 */
function widgetOn(
  download: InstallDownload | null,
  answers: Answers = {},
  { steamConfirm = false }: { steamConfirm?: boolean } = {},
) {
  const fake = createFakeEngine({
    "install.available": { available: true },
    "install.downloadState": { download },
    "install.runState": { run: null },
    ...answers,
  });
  const router = createEventRouter();
  fake.subscribe(router.dispatch);
  const store = createInstallDownload({ rpc: fake.rpc, events: router });
  const gettingReady = createCardsGettingReady({ rpc: fake.rpc, events: router });
  const wizard = createInstallWow({
    rpc: fake.rpc,
    events: router,
    clock: createManualClock(),
    shortcut: {
      create: async () => ({ ok: false, error: "test" }),
      remove: () => {},
    },
    openBattleNet: () => true,
    fillArtwork: async () => undefined,
    steam: { read: async () => ({ language: "english", country: "US" }) },
    toast: () => {},
  });
  const opened: number[] = [];
  let steamStarts = true;
  const confirms: { title: string; description: string; ok: () => void }[] = [];
  const render = (installationCount = 0) =>
    act(async () =>
      root.render(
        <FindWowWidget
          installationCount={installationCount}
          detecting={false}
          result={null}
          onDetect={() => {}}
          session={{ addInstallation: async () => [] }}
          installWow={{
            wizard,
            show: () => ({ Close: () => {} }),
            download: store,
            openBattleNet: (appId) => {
              opened.push(appId);
              return steamStarts;
            },
            ...(!steamConfirm && {
              confirmCancel: (text, ok) => confirms.push({ ...text, ok }),
            }),
          }}
          gettingReady={gettingReady}
        />,
      ),
    );
  return {
    fake,
    store,
    render,
    opened,
    confirms,
    steamRefuses: () => (steamStarts = false),
    emit: (next: InstallDownload) =>
      act(async () => fake.emit({ event: "install.download", params: next })),
    emitGettingReady: (cards: { appId: number; name: string }[]) =>
      act(async () => fake.emit({ event: "install.cardsGettingReady", params: { cards } })),
  };
}

const text = () => container.textContent ?? "";
/** The widget's actions in order: buttons and Field rows (testSupport/qamActions). */
const buttons = () => qamActionNames(container);
const button = (label: string) => qamAction(container, label);
const press = (label: string) => act(async () => button(label).click());
/** Whether the action is greyed out: a Field row that takes no focus. */
const greyed = (label: string) => button(label).getAttribute("data-disabled") === "true";
/** Whether the action shows Steam's spinner in place of its glyph. */
const spinning = (label: string) => button(label).querySelector("[role=progressbar]") !== null;
/** The progress row's bar, as the stub renders Steam's ProgressBarWithInfo. */
const bar = () => container.querySelector("[aria-valuenow]")?.getAttribute("aria-valuenow");

describe("the client download in the Set up WoW widget", () => {
  test("a running download shows its phase, percent, bytes, rate and time left", async () => {
    const { render } = widgetOn(DOWNLOADING);
    await render();

    expect(text()).toContain("Classic Era");
    expect(text()).toContain("Downloading · 43%");
    expect(text()).toContain("1.9 GB of 4.4 GB");
    expect(text()).toContain("12 MB/s");
    expect(text()).toContain("4 minutes left");
    expect(bar()).toBe("43.67");
    expect(buttons()).toEqual(["Pause", "Cancel", "Find WoW installations", "Add WoW folder"]);
  });
});

describe("an adopted card getting ready in the Set up WoW widget (#422)", () => {
  const WOWCARD = { appId: APP_ID, name: "WoWCard" };

  test("shows Getting <card> ready… while the engine gets it ready, and the widget is back to normal when it ends", async () => {
    const { render, emitGettingReady } = widgetOn(null, {
      "install.cardsGettingReady": { cards: [WOWCARD] },
    });
    await render();
    expect(text()).toContain("Getting WoWCard ready…");
    expect(buttons()).toEqual(["Install WoW", "Find WoW installations", "Add WoW folder"]);

    await emitGettingReady([]);
    expect(text()).not.toContain("Getting WoWCard ready…");
    expect(buttons()).toEqual(["Install WoW", "Find WoW installations", "Add WoW folder"]);
  });

  test("goes when the engine exits, since its setup ended too (#519)", async () => {
    const { fake, render } = widgetOn(null, { "install.cardsGettingReady": { cards: [WOWCARD] } });
    await render();
    expect(text()).toContain("Getting WoWCard ready…");

    await act(async () => fake.emit({ event: "engine_exited", params: {} }));
    expect(text()).not.toContain("Getting WoWCard ready…");
  });

  test("a card that starts getting ready while the widget is up shows at once", async () => {
    const { render, emitGettingReady } = widgetOn(null, {
      "install.cardsGettingReady": { cards: [] },
    });
    await render();
    expect(text()).not.toContain("ready…");

    await emitGettingReady([WOWCARD]);
    expect(text()).toContain("Getting WoWCard ready…");
  });

  test("with the card's installation already listed, the widget shows only the card getting ready, and goes when it ends", async () => {
    const { render, emitGettingReady } = widgetOn(null, {
      "install.cardsGettingReady": { cards: [WOWCARD] },
    });
    await render(1);
    expect(text()).toContain("Getting WoWCard ready…");
    expect(buttons()).toEqual([]);

    await emitGettingReady([]);
    expect(text()).toBe("");
  });
});

describe("each phase of the client download in the widget", () => {
  test("phases with nothing to measure show a spinner and the phase in a player's words", async () => {
    const { render, emit, fake } = widgetOn(downloadStates.preparing());
    await render();
    expect(text()).toContain("Preparing");
    expect(bar()).toBeUndefined();
    expect(buttons()).toEqual(["Pause", "Cancel", "Find WoW installations", "Add WoW folder"]);

    // Resume's row stays, with Steam's spinner, so focus on it stays too
    // (DEVICE kaptan 2026-12-04); A on it does nothing until the phase moves on.
    await emit(downloadStates.resuming());
    expect(text()).toContain("Resuming");
    expect(text()).not.toContain("1.9 GB");
    expect(buttons()).toEqual(["Resuming…", "Cancel", "Find WoW installations", "Add WoW folder"]);
    expect(greyed("Resuming…")).toBe(false);
    expect(spinning("Resuming…")).toBe(true);
    await press("Resuming…");
    expect(fake.log.filter((call) => /install\.(pause|resume)/.test(call))).toEqual([]);

    for (const [state, words] of [
      [downloadStates.checking(), "Checking"],
      [downloadStates.repairing(), "Repairing"],
      [downloadStates.registering(), "Adding the installation"],
      [downloadStates.stopping(), "Stopping"],
    ] as const) {
      await emit(state);
      expect(text()).toContain(words);
      expect(buttons()).toEqual(["Find WoW installations", "Add WoW folder"]);
    }
  });

  test("a paused download keeps its bar and says the player paused it", async () => {
    const { render } = widgetOn(downloadStates.pausedByPlayer());
    await render();

    expect(text()).toContain("Paused · 43%");
    expect(text()).toContain("You paused it");
    expect(bar()).toBe("43.67");
    expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);
  });

  test("a download paused for a running game says it goes on once the game closes", async () => {
    const { render } = widgetOn(downloadStates.pausedForGameplay());
    await render();

    expect(text()).toContain("Paused while a game runs. It goes on once the game closes.");
    // Resume downloads through the game; Pause keeps it paused once the game stops.
    expect(buttons()).toEqual([
      "Resume",
      "Pause",
      "Cancel",
      "Find WoW installations",
      "Add WoW folder",
    ]);
  });

  test("Pause during a game's pause makes it the player's: Pause goes, and focus on it falls back to the progress row", async () => {
    const widget = widgetOn(downloadStates.pausedForGameplay());
    await widget.render();
    rememberFocus(QAM_VIEW.setup, "installWow.pause");

    await press("Pause");
    expect(spinning("Pausing…")).toBe(true);
    expect(greyed("Resume")).toBe(true);
    await widget.fake
      .next("install.pause")
      .resolve({ result: { download: downloadStates.pausedByPlayer() }, error: null });

    expect(text()).toContain("You paused it");
    expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
  });

  test("the card pulled under the player's pause: the row names the card, and no Resume shows until it is back", async () => {
    const widget = widgetOn(downloadStates.pausedByPlayer());
    await widget.render();

    await widget.emit(downloadStates.pausedCardOut());
    expect(text()).toContain(`Insert ${CARD} to resume`);
    expect(buttons()).toEqual(["Cancel", "Find WoW installations", "Add WoW folder"]);

    await widget.emit(downloadStates.pausedByPlayer());
    expect(text()).toContain("You paused it");
    expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);
  });

  test("a download waiting for its card names the card, and offers Pause, not a Resume that fails", async () => {
    const { render } = widgetOn(downloadStates.waitingForCard());
    await render();

    expect(text()).toContain(`Insert ${CARD}. The download goes on once it's in.`);
    // The player can take the wait over, so it stays paused once the card is back; Resume would fail.
    expect(buttons()).toEqual(["Pause", "Cancel", "Find WoW installations", "Add WoW folder"]);
  });

  test("a download the engine couldn't carry on says why in a player's words", async () => {
    const { render } = widgetOn(downloadStates.pausedByEngine("prefix_busy"));
    await render();

    expect(text()).toContain(
      "Couldn't start Blizzard's downloader. Battle.net is running. Close it, then resume.",
    );
    expect(text()).not.toContain("prefix");
  });

  test.each([
    [
      "the connection",
      START_UNREACHABLE_CODE,
      "Blizzard's servers didn't answer. Check your connection, then resume.",
    ],
    [
      "the Agent's answer",
      "agent_unexpected",
      "Blizzard's downloader stopped unexpectedly. Resume to try again.",
    ],
    [
      "an Agent that kept stopping",
      "agent_lost",
      "Blizzard's downloader stopped unexpectedly. Resume to try again.",
    ],
  ])(
    "a download that can't go on because of %s stays, says so, and offers Resume",
    async (_, code, note) => {
      const { render } = widgetOn(downloadStates.pausedByEngine(code));
      await render();

      expect(text()).toContain("Paused · 43%");
      expect(text()).toContain(note);
      expect(text()).not.toContain("Couldn't start Blizzard's downloader");
      expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);
    },
  );

  test("the handoff shows ADR 0022's message, and its button starts the Battle.net shortcut", async () => {
    const widget = widgetOn(downloadStates.handoff());
    await widget.render();

    expect(text()).toContain(
      "Couldn't start the downloadOpen Battle.net and install World of Warcraft there.",
    );
    expect(text()).not.toContain("Agent");
    expect(buttons()).toEqual([
      "Install WoW",
      "Open Battle.net",
      "Find WoW installations",
      "Add WoW folder",
    ]);

    await press("Open Battle.net");
    expect(widget.opened).toEqual([APP_ID]);

    widget.steamRefuses();
    await press("Open Battle.net");
    expect(text()).toContain("Couldn't open Battle.net. Start it from your library.");
  });

  const NO_CONNECTION =
    "Couldn't start the downloadBlizzard's servers didn't answer. Check your connection and try again.";

  test("while the engine checks the connection of a failed start, it says so and offers Cancel", async () => {
    const widget = widgetOn(downloadStates.checkingConnection());
    await widget.render();

    expect(text()).toContain("Checking the connection");
    expect(buttons()).toEqual(["Cancel", "Find WoW installations", "Add WoW folder"]);
  });

  test("a start that failed without a connection names it, and Try again runs the same install again (#577)", async () => {
    const widget = widgetOn(downloadStates.startUnreachable());
    await widget.render();

    expect(text()).toContain(NO_CONNECTION);
    expect(buttons()).toEqual([
      "Install WoW",
      "Try again",
      "Find WoW installations",
      "Add WoW folder",
    ]);

    await press("Try again");
    // The row keeps its place, with Steam's spinner; A on it waits.
    expect(spinning("Trying again…")).toBe(true);
    await press("Trying again…");
    expect(widget.fake.paramsOf("install.run")).toEqual([
      {
        versionUid: "wow_classic_era",
        folder: "/home/deck/Games/World of Warcraft",
        lang: "enUS",
        region: "us",
        battleNet: APP_ID,
      },
    ]);
    expect(widget.opened).toEqual([]);

    await widget.emit(downloadStates.starting());
    expect(text()).not.toContain("Couldn't start the download");
    expect(text()).toContain("Starting");
  });

  test("a Try again that starts nothing says why under it, and can be pressed again", async () => {
    const widget = widgetOn(downloadStates.startUnreachable(), {
      "install.run": new Error("Request install.run timed out"),
    });
    await widget.render();

    await press("Try again");

    expect(buttons()).toContain("Try again");
    expect(container.querySelector("[role=alert]")?.textContent).toBeTruthy();
    expect(text()).not.toContain("install.run");
    await press("Try again");
    expect(widget.fake.paramsOf("install.run")).toHaveLength(2);
  });

  test("the handoff stays until a new download starts", async () => {
    const widget = widgetOn(downloadStates.handoff());
    await widget.render();
    await widget.render();
    expect(buttons()).toContain("Open Battle.net");

    await widget.emit(downloadStates.starting());
    expect(text()).not.toContain("Couldn't start the download");
    expect(text()).toContain("Starting");
    expect(buttons()).toEqual(["Find WoW installations", "Add WoW folder"]);
  });

  test("a cancelled download shows nothing, and Install WoW is back", async () => {
    const widget = widgetOn(DOWNLOADING);
    await widget.render();
    await widget.emit(downloadStates.cancelled());

    expect(text()).not.toContain("Classic Era");
    expect(buttons()).toEqual(["Install WoW", "Find WoW installations", "Add WoW folder"]);
  });

  test("a finished download gives way to My Addons once its installation is listed", async () => {
    const widget = widgetOn(downloadStates.registering());
    await widget.render();
    await widget.emit(downloadStates.finished());
    await widget.render(1);

    expect(container.innerHTML).toBe("");
  });
});

describe("Pause, Resume and Cancel in the widget", () => {
  test("Pause asks the engine, spins on its row while it answers, then shows the paused state", async () => {
    const widget = widgetOn(DOWNLOADING);
    await widget.render();

    await press("Pause");
    // The row the player pressed keeps focus, with Steam's spinner; Cancel waits, greyed.
    expect(greyed("Pausing…")).toBe(false);
    expect(spinning("Pausing…")).toBe(true);
    expect(greyed("Cancel")).toBe(true);
    await press("Pausing…");
    expect(widget.fake.log.filter((call) => call.startsWith("install.pause"))).toHaveLength(1);

    await widget.fake.next("install.pause").resolve({
      result: { download: downloadStates.pausedByPlayer() },
      error: null,
    });
    expect(text()).toContain("You paused it");
    expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);
  });

  test("once the engine reports paused, the button says Resume while the call still answers", async () => {
    const widget = widgetOn(DOWNLOADING);
    await widget.render();

    await press("Pause");
    // The engine emits the phase before its answer (ClientDownloadRunner).
    await widget.emit(downloadStates.pausedByPlayer());
    expect(text()).toContain("Paused · 43%");
    expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);
    expect(greyed("Resume")).toBe(false);

    await widget.fake.next("install.pause").resolve({
      result: { download: downloadStates.pausedByPlayer() },
      error: null,
    });
    expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);
  });

  test("Resume asks the engine and shows resuming", async () => {
    const widget = widgetOn(downloadStates.pausedForGameplay(), {
      "install.resume": { result: { download: downloadStates.resuming() }, error: null },
    });
    await widget.render();

    await press("Resume");
    expect(widget.fake.log).toContain("install.resume {}");
    expect(text()).toContain("Resuming");
  });

  test("a refused call says why, and the download stays as the engine reports it", async () => {
    const widget = widgetOn(downloadStates.pausedByPlayer(), {
      "install.resume": {
        result: null,
        error: {
          code: "wow_folder_unavailable",
          message: "Waiting for the WoW folder. Is the SD card inserted?",
        },
      },
    });
    await widget.render();

    await press("Resume");
    expect(text()).toContain(
      "Couldn't resume the downloadWaiting for the WoW folder. Is the SD card inserted?",
    );
    expect(text()).toContain("Paused · 43%");
    expect(buttons()).toEqual(["Resume", "Cancel", "Find WoW installations", "Add WoW folder"]);

    // The refusal was about the paused download: it goes once the phase moves on.
    await widget.emit(downloadStates.resuming());
    expect(text()).not.toContain("Couldn't resume");
  });

  test("a lost call reads as a failure in plain words", async () => {
    const widget = widgetOn(DOWNLOADING, { "install.pause": new Error("Python Exception") });
    await widget.render();

    await press("Pause");
    expect(text()).toContain("Couldn't pause the download");
    expect(buttons()).toEqual(["Pause", "Cancel", "Find WoW installations", "Add WoW folder"]);
  });

  test("Cancel asks first, naming what is deleted and what stays, and cancels on OK", async () => {
    const widget = widgetOn(DOWNLOADING, {
      "install.cancel": { result: { download: downloadStates.cancelled() }, error: null },
    });
    await widget.render();
    rememberFocus(QAM_VIEW.setup, "installWow.cancel");

    await press("Cancel");
    expect(widget.confirms.map(({ title, description }) => ({ title, description }))).toEqual([
      {
        title: "Cancel the download?",
        description:
          "WoWDeck stops downloading Classic Era and deletes what it downloaded. Battle.net stays installed.",
      },
    ]);
    expect(widget.fake.log).not.toContain("install.cancel {}");
    // It opens a confirmation, so its row carries the chevron (S39).
    expect(button("Cancel").querySelector("svg")).not.toBeNull();
    // The modal unmounted the panel (G4): Keep download brings focus back to Cancel (S36).
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow.cancel");

    await act(async () => widget.confirms[0]!.ok());
    // Confirmed, Cancel goes with the download: focus lands where the progress was.
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
    expect(widget.fake.log).toContain("install.cancel {}");
    expect(text()).not.toContain("Classic Era");
    expect(buttons()).toEqual(["Install WoW", "Find WoW installations", "Add WoW folder"]);
  });

  test.each([
    {
      action: "pause",
      label: "Pause",
      from: DOWNLOADING,
      reached: downloadStates.pausedByPlayer(),
      answer: { result: { download: downloadStates.stopping() }, error: null },
    },
    {
      action: "resume",
      label: "Resume",
      from: downloadStates.pausedByPlayer(),
      reached: downloadStates.resuming(),
      // What the engine answers a resume that a cancel overtook.
      answer: {
        result: null,
        error: { code: "cancelled", message: "The download was cancelled" },
      },
    },
  ] as const)(
    "Cancel while $action still answers reaches the engine, and the older answer changes nothing",
    async ({ action, label, from, reached, answer }) => {
      // kaptan, 2027-01-01: the engine reports the phase at once, but install.pause took 2.6 s to answer.
      const widget = widgetOn(from);
      await widget.render();
      await press(label);
      await widget.emit(reached);

      await press("Cancel");
      await act(async () => widget.confirms[0]!.ok());
      expect(widget.fake.log).toContain("install.cancel {}");
      expect(spinning("Cancelling…")).toBe(true);

      // The older call ends first: Cancel still waits for its own answer, and a second one isn't sent.
      await widget.fake.next(`install.${action}`).resolve(answer);
      expect(text()).not.toContain("Couldn't");
      expect(spinning("Cancelling…")).toBe(true);
      await act(async () => widget.confirms[0]!.ok());
      expect(widget.fake.log.filter((call) => call.startsWith("install.cancel"))).toHaveLength(1);

      await widget.fake
        .next("install.cancel")
        .resolve({ result: { download: downloadStates.cancelled() }, error: null });
      expect(buttons()).toEqual(["Install WoW", "Find WoW installations", "Add WoW folder"]);
    },
  );

  test("Steam's confirmation opens on Keep download, so a stray A deletes nothing (S12)", async () => {
    const widget = widgetOn(DOWNLOADING, {}, { steamConfirm: true });
    await widget.render();

    await press("Cancel");
    const props = modals[0]!.props as Record<string, unknown>;
    expect(props.strOKButtonText).toBe("Cancel download");
    expect(props.strCancelButtonText).toBe("Keep download");
    expect(props.focusButton).toBe("secondary");
    expect(props.bDestructiveWarning).toBe(true);
  });

  test("a refused cancel says why", async () => {
    const widget = widgetOn(DOWNLOADING, {
      "install.cancel": engineFailure("lost"),
    });
    await widget.render();
    await press("Cancel");
    await act(async () => widget.confirms[0]!.ok());

    expect(text()).toContain("Couldn't cancel the download");
    expect(text()).toContain("Downloading · 43%");
  });
});

describe("focus as the download moves on", () => {
  test("focus on a button that goes with the phase falls back to the progress row", async () => {
    const widget = widgetOn(DOWNLOADING);
    await widget.render();
    rememberFocus(QAM_VIEW.setup, "installWow.toggle");

    await widget.emit(downloadStates.checking());
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
  });

  test("a retry that fails again puts focus back on Try again, not on Install WoW (#577)", async () => {
    const widget = widgetOn(downloadStates.startUnreachable());
    await widget.render();
    rememberFocus(QAM_VIEW.setup, "installWow.tryAgain");

    await widget.emit(downloadStates.checkingConnection());
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
    await widget.emit(downloadStates.startUnreachable());
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow.tryAgain");
  });

  test("a failed start leaves focus on Install WoW when the player went there", async () => {
    const widget = widgetOn(downloadStates.startUnreachable());
    await widget.render();
    rememberFocus(QAM_VIEW.setup, "installWow");

    await widget.emit({ ...downloadStates.startUnreachable() });
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
  });

  test("focus on a button that stays is left where it is", async () => {
    const widget = widgetOn(DOWNLOADING);
    await widget.render();
    rememberFocus(QAM_VIEW.setup, "installWow.cancel");

    await widget.emit(downloadStates.pausedForGameplay());
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow.cancel");
  });
});

describe("the download store", () => {
  test("a reopened QAM shows what the engine holds, read once and followed by its events", async () => {
    const widget = widgetOn(DOWNLOADING);
    await widget.render();
    await act(async () => root.unmount());

    // The QAM is closed: the store still follows the engine.
    await act(async () =>
      widget.fake.emit({
        event: "install.download",
        params: downloadStates.pausedForGameplay(),
      }),
    );
    root = createRoot(container);
    await widget.render();

    expect(text()).toContain("Paused while a game runs");
    expect(widget.fake.log.filter((call) => call.startsWith("install.downloadState"))).toEqual([
      "install.downloadState {}",
    ]);
  });

  test("an event that comes while the first read is out wins over its older answer", async () => {
    const widget = widgetOn(null, { "install.downloadState": undefined });
    await widget.render();
    await widget.emit(downloadStates.pausedByPlayer());
    await widget.fake.next("install.downloadState").resolve({ download: DOWNLOADING });

    expect(text()).toContain("You paused it");
  });

  test("a failed read says so with Try again, which reads again", async () => {
    const widget = widgetOn(null, { "install.downloadState": new Error("timed out") });
    await widget.render();

    expect(text()).toContain("Couldn't check the WoW download");
    expect(buttons()).toEqual([
      "Install WoW",
      "Try again",
      "Find WoW installations",
      "Add WoW folder",
    ]);

    widget.fake.answers["install.downloadState"] = { download: DOWNLOADING };
    await press("Try again");
    expect(text()).not.toContain("Couldn't check");
    expect(text()).toContain("Downloading · 43%");
  });
});
