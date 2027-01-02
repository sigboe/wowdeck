import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ComponentProps, HTMLAttributes, ReactNode, Ref } from "react";
import { act, cloneElement, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type {
  ExistingBattleNet,
  InstallableClient,
  InstallRunEnd,
  InstallRunRequest,
  InstallRunState,
  InstallRunStep,
  SavedShortcut,
  SetupCard,
  WowFolderChoice,
} from "../backend/src/api/contracts";
import type { ShortcutApps } from "./battleNetShortcut";
import type { ArtworkApps } from "./shortcutArtwork";
import type { SteamLocale } from "./steamLocale";
import { cardBattleNetChoice, type CardBattleNetFacts } from "../backend/src/wow/cards/CardChoice";
import { downloadStates } from "./testSupport/downloadStates";
import { runStates } from "./testSupport/runStates";
import { createFakeEngine, engineFailure, settle, type Answers } from "./testSupport/fakeEngine";
import { createManualClock } from "./testSupport/manualClock";
import { qamAction, qamActionNames } from "./testSupport/qamActions";

/** What Steam's folder picker answers next: a folder, or a rejection when the player backs out. */
let picker: (type: number, start: string) => Promise<{ path: string }> = () =>
  Promise.reject(new Error("no picker in this test"));
/** The routes the wizard navigated to, in order. */
const navigated: string[] = [];
mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  FileSelectionType: { FOLDER: 1 },
  openFilePicker: (type: number, start: string) => picker(type, start),
}));
type CancelProps = { children?: ReactNode; onCancelButton?: () => void };
type ButtonProps = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  ref?: Ref<HTMLButtonElement>;
};
type FieldProps = ComponentProps<typeof deckyUiStub.Field> & {
  focusable?: boolean;
  ref?: Ref<HTMLDivElement>;
};

/**
 * Steam's Field as a focus stop. When the one with focus goes, Steam may
 * put focus on a neighbour by itself (docs/ui/device-notes.md §8.4h): here
 * the footer's first button.
 */
function FocusField({ focusable, ref, ...field }: FieldProps) {
  const row = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(
    () => () => {
      if (row.current?.contains(document.activeElement)) footerButton()?.focus();
    },
    [],
  );
  return cloneElement(deckyUiStub.Field(field), {
    className: focusable ? "Focusable" : undefined,
    tabIndex: focusable ? -1 : undefined,
    ref: (el: HTMLDivElement | null) => {
      if (el) row.current = el;
      if (typeof ref === "function") ref(el);
    },
  } as HTMLAttributes<HTMLDivElement>);
}
// B is Escape (recipe R8). It goes up Steam's nav tree from the focused row:
// the first node with onCancelButton takes it; otherwise ModalRoot runs its
// onCancel and closes the modal (DEVICE kaptan 2026-12-03).
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  Field: FocusField,
  DialogButton: ({ children, disabled, onClick, ref }: ButtonProps) => (
    <button ref={ref} className="Focusable" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  // Steam's primary (blue) button, told apart from its plain one.
  DialogButtonPrimary: ({ children, disabled, onClick, ref }: ButtonProps) => (
    <button ref={ref} className="Focusable" data-primary="" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  // The window the controller is in, when a test says so.
  getFocusNavController: () =>
    controllerWindow && {
      GetActiveNavTree: () => ({ m_Root: { m_element: controllerWindow } }),
    },
  // The game page a started download opens (InstallWowModal).
  Navigation: { Navigate: (path: string) => void navigated.push(path) },
  ModalRoot: ({
    children,
    onCancel,
    closeModal,
  }: {
    children?: ReactNode;
    onCancel?: () => void;
    closeModal?: () => void;
  }) => (
    <div
      role="dialog"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        onCancel?.();
        closeModal?.();
      }}
    >
      {children}
    </div>
  ),
  Focusable: ({ children, onCancelButton }: CancelProps) => (
    <div
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !onCancelButton) return;
        e.stopPropagation();
        onCancelButton();
      }}
    >
      {children}
    </div>
  ),
}));

const { FindWowWidget } = await import("./components/FindWowWidget");
const { createInstallWow } = await import("./installWow");
const { createInstallDownload } = await import("./installDownload");
const { createBattleNetShortcut } = await import("./battleNetShortcut");
const { createShortcutArtwork } = await import("./shortcutArtwork");
const { createEventRouter } = await import("./engineLink");
const { rememberedFocus, rememberFocus, forgetFocus } = await import("./focusMemory");
const { QAM_VIEW } = await import("./qamState");
const { BATTLE_NET_ROWS, BRANDING_ROWS, CLIENT_ROWS, FOLDER_ROWS, openInstallWowModal } =
  await import("./components/InstallWowModal");

let dom: JSDOM;
let root: Root;
let container: HTMLElement;
/** Where showModal puts the modal: Steam draws it outside the QAM panel. */
let modalRoot: Root | null;
let modalContainer: HTMLElement;
/** An element in the window the controller is in; null when Steam doesn't say. */
let controllerWindow: HTMLElement | null = null;
/** The dialog footer's first button (Cancel, Back or Close). */
const footerButton = () => modalContainer.querySelector<HTMLElement>("footer button.Focusable");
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
  modalContainer = dom.window.document.createElement("div");
  dom.window.document.body.append(modalContainer);
  modalRoot = null;
  controllerWindow = null;
  steamStarts = true;
  navigated.length = 0;
});

afterEach(async () => {
  await act(async () => root.unmount());
  await act(async () => modalRoot?.unmount());
  Object.assign(globalThis, old);
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  dom.window.close();
});

const APP_ID = 3434826859;
/** Whether Steam starts the Battle.net shortcut when the handoff asks. */
let steamStarts = true;

/** What the engine holds when nothing runs: no install run, no client download. */
const NOTHING_RUNS: Answers = {
  "install.runState": { run: null },
  "install.downloadState": { download: null },
};

/** Steam as kaptan's was before #406's run: English, in the US unless a test says otherwise. */
const STEAM_EN_US: SteamLocale = { language: "english", country: "US" };

/**
 * Steam's `SteamClient.Apps` as a fake that records every call made on it,
 * whatever the method, and answers none.
 */
function recordingSteamApps(calls: string[]): ShortcutApps & ArtworkApps {
  return new Proxy({} as ShortcutApps & ArtworkApps, {
    get:
      (_, method) =>
      (...args: unknown[]) => {
        calls.push(`${String(method)} ${JSON.stringify(args)}`);
        return Promise.resolve(0);
      },
  });
}

/**
 * A wizard on a fake engine, a fake shortcut module (battleNetShortcut's
 * seam) and a fake Steam (steamLocale's seam) saying `steam`. `log` holds
 * every engine call and every shortcut made, removed or started, in the
 * order they happened. Nothing runs on the engine unless `answers` says
 * otherwise. A new wizard is what a plugin reload makes. Given `steamApps`,
 * the real shortcut and artwork modules run over it instead, for the new
 * Battle.net's shortcut, the handoff and the shortcut's art.
 */
function wizardOn(
  answers: Answers,
  steam: SteamLocale = STEAM_EN_US,
  steamApps?: ShortcutApps & ArtworkApps,
) {
  const log: string[] = [];
  const fake = createFakeEngine({ ...NOTHING_RUNS, ...answers }, {}, log);
  const router = createEventRouter();
  fake.subscribe(router.dispatch);
  const real =
    steamApps &&
    createBattleNetShortcut({ apps: () => steamApps, rpc: fake.rpc, wait: async () => {} });
  const artwork =
    steamApps &&
    createShortcutArtwork({ apps: () => steamApps, rpc: fake.rpc, wait: async () => {} });
  const wizard = createInstallWow({
    rpc: fake.rpc,
    events: router,
    clock: createManualClock(),
    shortcut: real ?? {
      async create({ name, card }) {
        log.push(`shortcut.create ${name}${card ? ` on ${card.name}` : ""}`);
        return {
          ok: true,
          shortcut: {
            appId: APP_ID,
            name,
            exe: '"x"',
            startDir: '"y"',
            icon: "",
            launchOptions: "",
          },
        };
      },
      remove: (appId) => void log.push(`shortcut.remove ${appId}`),
    },
    openBattleNet: real
      ? (appId) => real.start(appId)
      : (appId) => {
          log.push(`shortcut.start ${appId}`);
          return steamStarts;
        },
    fillArtwork: artwork
      ? (appId, branding) => artwork.fill(appId, branding)
      : async (appId, { branding, set }) =>
          void log.push(`shortcut.artwork ${appId} ${branding}/${set}`),
    steam: { read: async () => steam },
    toast: (title, body) => void log.push(`toast ${title}${body ? ` | ${body}` : ""}`),
  });
  downloads.set(wizard, createInstallDownload({ rpc: fake.rpc, events: router }));
  return { fake, wizard, log };
}

/** Each wizard's download store, on the same fake engine (the widget's progress reads it). */
const downloads = new WeakMap<
  ReturnType<typeof createInstallWow>,
  ReturnType<typeof createInstallDownload>
>();

/** The widget's actions in order: buttons and Field rows (testSupport/qamActions). */
const buttons = () => qamActionNames(container);

/** Show the modal the way Steam's showModal does: in its own root, closed by Close. */
const show = (element: ReactNode) => {
  // Called inside the press's act, which renders it.
  modalRoot = createRoot(modalContainer);
  modalRoot.render(element);
  return {
    Close: () => {
      modalRoot?.unmount();
      modalRoot = null;
    },
  };
};

function renderWidget(
  wizard: ReturnType<typeof createInstallWow>,
  installationCount = 0,
): Promise<void> {
  return act(async () =>
    root.render(
      <FindWowWidget
        installationCount={installationCount}
        detecting={false}
        result={null}
        onDetect={() => {}}
        session={{ addInstallation: async () => [] }}
        installWow={{ wizard, show, download: downloads.get(wizard) }}
      />,
    ),
  );
}

describe("Install WoW in the Set up WoW widget", () => {
  test("shows Install WoW first, as Steam's primary button with what it does under it, while there is no installation", async () => {
    const { wizard } = wizardOn({ "install.available": { available: true } });
    await renderWidget(wizard);

    expect(buttons()).toEqual(["Install WoW", "Find WoW installations", "Add WoW folder"]);
    expect(qamAction(container, "Install WoW").hasAttribute("data-primary")).toBe(true);
    expect(container.textContent).toContain("Sets up Battle.net and downloads the game");
  });

  // DEVICE kaptan 2026-12-05: the first open after a reload focused nothing.
  // My Addons' rows keep their own focus view (#426), so a remembered addon row is no Set up row.
  test.each([
    ["nothing is remembered", null],
    ["My Addons remembers an addon row", "addon:123"],
  ])("opens on Install WoW when %s", async (_, remembered) => {
    forgetFocus(QAM_VIEW.setup);
    if (remembered) rememberFocus(QAM_VIEW.installed, remembered);
    const { wizard } = wizardOn({ "install.available": { available: true } });
    await renderWidget(wizard);

    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
  });

  test("opens on Find WoW installations when Install WoW isn't offered, and on its own remembered row", async () => {
    forgetFocus(QAM_VIEW.setup);
    const droidDeck = wizardOn({ "install.available": { available: false } });
    await renderWidget(droidDeck.wizard);
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("findWow");

    await act(async () => root.unmount());
    root = createRoot(container);
    rememberFocus(QAM_VIEW.setup, "addWowFolder");
    const deck = wizardOn({ "install.available": { available: true } });
    await renderWidget(deck.wizard);
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("addWowFolder");
  });

  test("hides Install WoW on DroidDeck, when the availability read fails, and with an installation", async () => {
    const droidDeck = wizardOn({ "install.available": { available: false } });
    await renderWidget(droidDeck.wizard);
    expect(buttons()).toEqual(["Find WoW installations", "Add WoW folder"]);
    expect(container.textContent).not.toContain("Sets up Battle.net");

    const failed = wizardOn({ "install.available": engineFailure("lost") });
    await renderWidget(failed.wizard);
    expect(buttons()).toEqual(["Find WoW installations", "Add WoW folder"]);

    const deck = wizardOn({ "install.available": { available: true } });
    await renderWidget(deck.wizard, 1);
    expect(buttons()).toEqual([]);
  });
});

/** The clients as install.clients answers them, each with the branding the engine preselects for it. */
const RETAIL: InstallableClient = {
  versionUid: "wow",
  patchProduct: "wow",
  folder: "_retail_",
  name: "Retail",
  branding: { branding: "world-of-warcraft", set: "main" },
};
const CLASSIC_ERA: InstallableClient = {
  versionUid: "wow_classic_era",
  patchProduct: "wow_classic_era",
  folder: "_classic_era_",
  name: "Classic Era",
  branding: { branding: "world-of-warcraft-classic", set: "alliance" },
};
const FOREVER: InstallableClient = {
  versionUid: "wow_classic_titan",
  patchProduct: "wowf",
  folder: "_classic_titan_",
  name: "Forever",
  branding: { branding: "world-of-warcraft-forever", set: "alliance" },
};

const live = (clients: InstallableClient[]): Answers => ({
  "install.available": { available: true },
  "install.clients": { result: { clients }, error: null },
});

const modal = () => modalContainer.querySelector("[role=dialog]");
/** The client page's rows: each label, and whether it carries the check. */
const clientRows = () =>
  [...modalContainer.querySelectorAll("div[data-client]")].map(
    (row) => `${row.querySelector("b")?.textContent}${row.querySelector("svg") ? " ✓" : ""}`,
  );

/** A on the modal's row labelled `label`, else on its footer button `label` (Next, Start, Try again). */
const press = (label: string) =>
  act(async () =>
    (
      [...modalContainer.querySelectorAll("div")].find(
        (d) => d.querySelector(":scope > b")?.textContent === label,
      ) ??
      [...modalContainer.querySelectorAll("footer button")].find((b) => b.textContent === label)!
    ).dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })),
  );

async function openFromWidget(wizard: ReturnType<typeof createInstallWow>): Promise<void> {
  await renderWidget(wizard);
  await act(async () => qamAction(container, "Install WoW").click());
}

describe("Install WoW's client page", () => {
  test("lists the live clients in the engine's order, the first preselected, under step 1 of 3", async () => {
    const { wizard } = wizardOn(live([RETAIL, CLASSIC_ERA, FOREVER]));
    await openFromWidget(wizard);

    expect(modal()).not.toBeNull();
    expect(modal()!.textContent).toContain("1 of 4");
    expect(clientRows()).toEqual(["Retail ✓", "Classic Era", "Forever"]);
  });

  test("says the list is loading until the engine answers", async () => {
    const { wizard, fake } = wizardOn({ "install.available": { available: true } });
    await openFromWidget(wizard);

    expect(modal()!.textContent).toContain("Loading WoW clients");
    await act(() =>
      fake.next("install.clients").resolve({ result: { clients: [RETAIL] }, error: null }),
    );
    expect(clientRows()).toEqual(["Retail ✓"]);
  });

  test("a failed list says why and offers Try again, which reads the list again", async () => {
    const { wizard, fake } = wizardOn({ "install.available": { available: true } });
    await openFromWidget(wizard);
    await act(() =>
      fake.next("install.clients").resolve({
        result: null,
        error: { code: "versions_unreachable", message: "Couldn't reach Blizzard" },
      }),
    );

    expect(clientRows()).toEqual([]);
    expect(modal()!.textContent).toContain("Couldn't load the WoW clients");
    expect(modal()!.textContent).toContain("Blizzard's servers didn't answer.");
    await press("Try again");
    await act(() =>
      fake.next("install.clients").resolve({ result: { clients: [CLASSIC_ERA] }, error: null }),
    );
    expect(fake.paramsOf("install.clients")).toHaveLength(2);
    expect(clientRows()).toEqual(["Classic Era ✓"]);
  });
});

/** B on the open modal. */
const pressB = () =>
  act(async () =>
    // From the page's first row, where focus is.
    (modal()!.querySelector("b") ?? modal()!).dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );

describe("moving through Install WoW", () => {
  test("A on a client moves on to step 2; B comes back to it still chosen", async () => {
    const { wizard } = wizardOn(live([RETAIL, CLASSIC_ERA, FOREVER]));
    await openFromWidget(wizard);

    await press("Classic Era");
    expect(modal()!.textContent).toContain("2 of 4");
    expect(clientRows()).toEqual([]);

    await pressB();
    expect(modal()!.textContent).toContain("1 of 4");
    expect(clientRows()).toEqual(["Retail", "Classic Era ✓", "Forever"]);
    // Focus goes back to the chosen client, not the first row (S21).
    expect(rememberedFocus(CLIENT_ROWS)).toBe("wow_classic_era");
  });

  test("B on the first page closes the wizard and focus goes back to Install WoW", async () => {
    const { wizard } = wizardOn(live([RETAIL, CLASSIC_ERA]));
    forgetFocus(QAM_VIEW.setup);
    await openFromWidget(wizard);

    await pressB();

    expect(modal()).toBeNull();
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
  });

  test("the wizard keeps its place while the QAM panel under it is gone (G4)", async () => {
    const { wizard, fake } = wizardOn(live([RETAIL, CLASSIC_ERA]));
    await openFromWidget(wizard);
    await press("Classic Era");

    // showModal unmounts the panel the widget lives in.
    await act(async () => root.render(null));
    await pressB();

    expect(clientRows()).toEqual(["Retail", "Classic Era ✓"]);
    expect(fake.paramsOf("install.clients")).toHaveLength(1);
  });

  test("a wizard opened again starts on the first page with a fresh list", async () => {
    const { wizard, fake } = wizardOn(live([RETAIL, CLASSIC_ERA]));
    await openFromWidget(wizard);
    await press("Classic Era");
    await pressB();
    await pressB();

    await openFromWidget(wizard);

    expect(modal()!.textContent).toContain("1 of 4");
    expect(clientRows()).toEqual(["Retail ✓", "Classic Era"]);
    expect(fake.paramsOf("install.clients")).toHaveLength(2);
  });
});

const GB = 1_000_000_000;
const HOME_WOW: WowFolderChoice = {
  folder: "/home/deck/Games/World of Warcraft",
  kind: "default",
  exists: false,
  freeBytes: 120 * GB,
};
/** A Steam-formatted SD card: no label, so it mounts by its UUID. No Battle.net on it yet. */
const SD_WOW: WowFolderChoice = {
  folder: "/run/media/deck/3f2a9c1e-5b7d-4e08-9a61-c0d2b4e6f810/World of Warcraft",
  kind: "card",
  card: "SD card",
  battleNet: cardBattleNetChoice({ kind: "new", unknown: false }, null),
  exists: false,
  freeBytes: 58 * GB,
};

/** What install.clientSize answers: Classic Era's figure from the recorded patch data, Retail's too. */
const NEEDS: Record<string, number> = { wow: 144_363_088_115, wow_classic_era: 5_502_694_804 };

const offering = (choices: WowFolderChoice[], clients = [RETAIL, CLASSIC_ERA]): Answers => ({
  ...live(clients),
  "install.wowFolders": { result: { choices }, error: null },
  "install.clientSize": ({ versionUid }) => ({
    result: { size: { versionUid, needsUpTo: NEEDS[versionUid] ?? 5 * GB } },
    error: null,
  }),
});

/** A row's description; a line of facts (FactLine) reads with its "·" separators. */
const description = (row: Element) => {
  const facts = [...row.querySelectorAll("i .wowdeck-facts > span > span")];
  return facts.length
    ? facts.map((fact) => fact.textContent).join(" · ")
    : row.querySelector("i")?.textContent;
};

/** The location page's rows: label, description, and whether it carries the check. */
const folderRows = () =>
  [...modalContainer.querySelectorAll("div[data-wow-folder]")].map(
    (row) =>
      `${row.querySelector("b")?.textContent} · ${description(row)}${row.querySelector("svg") ? " ✓" : ""}`,
  );

/** Open the wizard and choose `client` to reach the location page. */
async function toLocation(wizard: ReturnType<typeof createInstallWow>, client = "Classic Era") {
  await openFromWidget(wizard);
  await press(client);
}

describe("Install WoW's location page", () => {
  test("names each card by its label, or as SD card or USB drive, never by the UUID it mounts at", async () => {
    const labelled: WowFolderChoice = {
      folder: "/run/media/deck/WoWCard/World of Warcraft",
      kind: "card",
      card: "WoWCard",
      exists: true,
      freeBytes: 30 * GB,
    };
    const usb: WowFolderChoice = {
      folder: "/run/media/deck/7c1e0b44-2f9a-4d3b-8e55-9a0f6c2d1b37/World of Warcraft",
      kind: "card",
      card: "USB drive",
      exists: false,
      freeBytes: 12 * GB,
    };
    const { wizard } = wizardOn(offering([HOME_WOW, SD_WOW, usb, labelled]));
    await toLocation(wizard);

    expect(folderRows()).toEqual([
      "/home/deck/Games/World of Warcraft · Needs up to 5.6 GB · 120 GB free ✓",
      "SD card · Needs up to 5.6 GB · 58 GB free",
      "USB drive · Needs up to 5.6 GB · 12 GB free",
      "WoWCard · Needs up to 5.6 GB · 30 GB free",
      "Custom · Choose a folder",
    ]);
    expect(modal()!.textContent).not.toContain("3f2a9c1e");
    expect(modal()!.textContent).not.toContain("7c1e0b44");
  });

  test("preselects ~/Games/World of Warcraft and shows each choice's free space, cards included", async () => {
    const { wizard } = wizardOn(offering([HOME_WOW, SD_WOW]));
    await toLocation(wizard);

    expect(modal()!.textContent).toContain("2 of 4");
    expect(folderRows()).toEqual([
      "/home/deck/Games/World of Warcraft · Needs up to 5.6 GB · 120 GB free ✓",
      "SD card · Needs up to 5.6 GB · 58 GB free",
      "Custom · Choose a folder",
    ]);
  });

  test("says the choices are loading, and a failed read says why with Try again", async () => {
    const { wizard, fake } = wizardOn(live([RETAIL]));
    await toLocation(wizard, "Retail");
    expect(modal()!.textContent).toContain("Loading");

    await act(() => fake.next("install.wowFolders").reject("internal", "disk on fire"));
    expect(modal()!.textContent).toContain("Couldn't read where WoW can go");
    await press("Try again");
    await act(() =>
      fake.next("install.wowFolders").resolve({ result: { choices: [HOME_WOW] }, error: null }),
    );
    // The room Retail needs is still being read.
    expect(folderRows()).toEqual([
      "/home/deck/Games/World of Warcraft · 120 GB free ✓",
      "Custom · Choose a folder",
    ]);
  });

  test("A on a choice takes it and moves on to step 3", async () => {
    const { wizard } = wizardOn(offering([HOME_WOW, SD_WOW]));
    await toLocation(wizard);

    await press("SD card");

    expect(modal()!.textContent).toContain("3 of 4");
    expect(wizard.wowFolder()).toEqual(SD_WOW);
  });

  test("Custom opens the folder picker and takes a folder the engine accepts, with its free space", async () => {
    const { wizard, fake } = wizardOn({
      ...offering([HOME_WOW]),
      "install.checkWowFolder": ({ folder }) => ({
        result: { choice: { folder, kind: "custom", exists: true, freeBytes: 9.5 * GB } },
        error: null,
      }),
    });
    const opened: number[] = [];
    picker = async (type) => {
      opened.push(type);
      return { path: "/home/deck/Wow" };
    };
    await toLocation(wizard);

    await press("Custom");

    expect(opened).toEqual([1]); // FileSelectionType.FOLDER, as Add WoW folder opens it
    expect(fake.paramsOf("install.checkWowFolder")).toEqual([
      { folder: "/home/deck/Wow", versionUid: "wow_classic_era" },
    ]);
    expect(folderRows()).toEqual([
      "/home/deck/Games/World of Warcraft · Needs up to 5.6 GB · 120 GB free",
      "/home/deck/Wow · Needs up to 5.6 GB · 9.5 GB free ✓",
      "Custom · Choose a folder",
    ]);
    expect(modal()!.textContent).toContain("2 of 4");
    // Focus lands on the folder just picked (S36).
    expect(rememberedFocus(FOLDER_ROWS)).toBe("/home/deck/Wow");

    await press("/home/deck/Wow");
    expect(modal()!.textContent).toContain("3 of 4");
  });

  test("a refused pick says why and leaves the earlier choice selected", async () => {
    const { wizard } = wizardOn({
      ...offering([HOME_WOW, SD_WOW]),
      "install.checkWowFolder": ({ folder }) =>
        folder.includes("pfx")
          ? {
              result: null,
              error: { code: "in_prefix", message: "The folder is inside a Proton prefix" },
            }
          : {
              result: null,
              error: {
                code: "not_a_folder",
                message: "The WoW folder is a link or a file, not a folder",
              },
            },
    });
    await toLocation(wizard);
    // The earlier choice: the card, then B back to this page.
    await press("SD card");
    await pressB();

    picker = async () => ({ path: "/home/deck/.steam/steam/steamapps/compatdata/1/pfx/drive_c" });
    await press("Custom");
    expect(folderRows()).toEqual([
      "/home/deck/Games/World of Warcraft · Needs up to 5.6 GB · 120 GB free",
      "SD card · Needs up to 5.6 GB · 58 GB free ✓",
      "Custom · That folder belongs to a game in Steam. Choose another one.",
    ]);

    picker = async () => ({ path: "/home/deck/Linked" });
    await press("Custom");
    expect(folderRows()[2]).toBe("Custom · That's a link or a file. Choose a folder.");
    expect(wizard.wowFolder()).toEqual(SD_WOW);
    // Focus goes back to Custom, where the reason is (S36).
    expect(rememberedFocus(FOLDER_ROWS)).toBe("custom");
  });

  test("backing out of the picker changes nothing and checks nothing", async () => {
    const { wizard, fake } = wizardOn(offering([HOME_WOW]));
    picker = () => Promise.reject(new Error("cancelled"));
    await toLocation(wizard);

    await press("Custom");

    expect(fake.paramsOf("install.checkWowFolder")).toEqual([]);
    expect(rememberedFocus(FOLDER_ROWS)).toBe("custom");
    expect(folderRows()).toEqual([
      "/home/deck/Games/World of Warcraft · Needs up to 5.6 GB · 120 GB free ✓",
      "Custom · Choose a folder",
    ]);
  });

  test("B goes back to the client page with the client kept, and from step 3 back to the folder kept", async () => {
    const { wizard } = wizardOn(offering([HOME_WOW, SD_WOW]));
    await toLocation(wizard, "Classic Era");
    await press("SD card");

    await pressB();
    expect(modal()!.textContent).toContain("2 of 4");
    expect(folderRows()[1]).toBe("SD card · Needs up to 5.6 GB · 58 GB free ✓");

    await pressB();
    expect(modal()!.textContent).toContain("1 of 4");
    expect(clientRows()).toEqual(["Retail", "Classic Era ✓"]);

    await press("Classic Era");
    expect(folderRows()[1]).toBe("SD card · Needs up to 5.6 GB · 58 GB free ✓");
  });

  test("a wizard opened again forgets the folder and reads the choices again", async () => {
    const { wizard, fake } = wizardOn(offering([HOME_WOW, SD_WOW]));
    await toLocation(wizard);
    await press("SD card");
    await pressB();
    await pressB();
    await pressB();

    await toLocation(wizard);

    expect(folderRows()[0]).toBe(
      "/home/deck/Games/World of Warcraft · Needs up to 5.6 GB · 120 GB free ✓",
    );
    expect(fake.paramsOf("install.wowFolders")).toHaveLength(2);
  });
});

/** The folder rows greyed out because they lack room. */
const greyedRows = () =>
  [...modalContainer.querySelectorAll("div[data-wow-folder][data-room=short]")].map(
    (row) => row.querySelector("b")?.textContent,
  );

/** Answer the figure the client page asked for its preselected client, Retail. */
const answerPreselectedSize = (fake: ReturnType<typeof wizardOn>["fake"]) =>
  act(() =>
    fake.next("install.clientSize").resolve({
      result: { size: { versionUid: "wow", needsUpTo: NEEDS.wow! } },
      error: null,
    }),
  );

describe("the room the client needs, on the location page", () => {
  test("reads the chosen client's figure and shows it beside each choice's free space", async () => {
    const { wizard, fake } = wizardOn(offering([HOME_WOW, SD_WOW]));
    await toLocation(wizard, "Classic Era");

    // The client page read the preselected client's figure first, so it is ready if that one is chosen.
    expect(fake.paramsOf("install.clientSize")).toEqual([
      { versionUid: "wow" },
      { versionUid: "wow_classic_era" },
    ]);
    // 5,502,694,804 bytes, rounded up: the figure never reads lower than it is.
    expect(folderRows()[0]).toBe(
      "/home/deck/Games/World of Warcraft · Needs up to 5.6 GB · 120 GB free ✓",
    );
    expect(greyedRows()).toEqual([]);
  });

  test("a choice without room is greyed out, says why, and A on it stays on the page", async () => {
    const { wizard } = wizardOn(offering([HOME_WOW, SD_WOW]));
    await toLocation(wizard, "Retail");

    expect(folderRows()).toEqual([
      // The default stays the choice, but a greyed-out row carries no check.
      "/home/deck/Games/World of Warcraft · Needs up to 145 GB · Only 120 GB free",
      "SD card · Needs up to 145 GB · Only 58 GB free",
      "Custom · Choose a folder",
    ]);
    expect(greyedRows()).toEqual([HOME_WOW.folder, "SD card"]);

    await press("SD card");
    expect(modal()!.textContent).toContain("2 of 4");
    await press(HOME_WOW.folder);
    expect(modal()!.textContent).toContain("2 of 4");
  });

  test("a Custom folder with room is taken while the drives without room stay greyed out", async () => {
    const { wizard } = wizardOn({
      ...offering([SD_WOW]),
      "install.checkWowFolder": ({ folder }) => ({
        result: { choice: { folder, kind: "custom", exists: true, freeBytes: 300 * GB } },
        error: null,
      }),
    });
    picker = async () => ({ path: "/home/deck/Big" });
    await toLocation(wizard, "Retail");

    await press("Custom");
    expect(folderRows()[1]).toBe("/home/deck/Big · Needs up to 145 GB · 300 GB free ✓");
    expect(greyedRows()).toEqual(["SD card"]);

    await press("/home/deck/Big");
    expect(modal()!.textContent).toContain("3 of 4");
  });

  test("while the figure is read the page says so, and A on a choice stays on the page", async () => {
    const { wizard, fake } = wizardOn({
      ...offering([HOME_WOW]),
      "install.clientSize": undefined,
    });
    await toLocation(wizard, "Classic Era");
    await answerPreselectedSize(fake);

    expect(modal()!.textContent).toContain("Reading how much room Classic Era needs");
    expect(folderRows()[0]).toBe("/home/deck/Games/World of Warcraft · 120 GB free ✓");
    await press(HOME_WOW.folder);
    expect(modal()!.textContent).toContain("2 of 4");

    await act(() =>
      fake.next("install.clientSize").resolve({
        result: { size: { versionUid: "wow_classic_era", needsUpTo: NEEDS.wow_classic_era! } },
        error: null,
      }),
    );
    expect(modal()!.textContent).not.toContain("Reading how much room");
    await press(HOME_WOW.folder);
    expect(modal()!.textContent).toContain("3 of 4");
  });

  test("a failed read says why with Try again, and no choice moves on until a read succeeds", async () => {
    const { wizard, fake } = wizardOn({
      ...offering([HOME_WOW]),
      "install.clientSize": undefined,
    });
    await toLocation(wizard, "Classic Era");
    await answerPreselectedSize(fake);
    await act(() =>
      fake.next("install.clientSize").resolve({
        result: null,
        error: { code: "patch_unreachable", message: "Couldn't reach Blizzard" },
      }),
    );

    expect(modal()!.textContent).toContain("Couldn't read how much room Classic Era needs");
    expect(modal()!.textContent).toContain(
      "Blizzard's servers didn't answer. Check your connection and try again.",
    );
    await press(HOME_WOW.folder);
    expect(modal()!.textContent).toContain("2 of 4");

    await press("Try again");
    await act(() =>
      fake.next("install.clientSize").resolve({
        result: { size: { versionUid: "wow_classic_era", needsUpTo: NEEDS.wow_classic_era! } },
        error: null,
      }),
    );
    expect(modal()!.textContent).not.toContain("Couldn't read how much room");
    await press(HOME_WOW.folder);
    expect(modal()!.textContent).toContain("3 of 4");
  });
});

/** Every answer the start page needs, with no Battle.net on the machine. */
const ready = (choices: WowFolderChoice[] = [HOME_WOW, SD_WOW]): Answers => ({
  ...offering(choices),
  "install.battleNets": { result: { battleNets: [] }, error: null },
});

/** The start page's row labelled `label`. */
const startRow = (label: string) =>
  [...modalContainer.querySelectorAll("div")].find(
    (d) => d.querySelector(":scope > b")?.textContent === label,
  );

/** The footer's primary button: Next, or Start on the start page. */
const primaryButton = () =>
  modalContainer.querySelector<HTMLButtonElement>("footer button[data-primary]")!;

/**
 * Open the wizard and choose `client` and `folder` to reach the start
 * page, past the branding page (Next keeps its preselection) when Start
 * would create a shortcut.
 */
async function toStart(
  wizard: ReturnType<typeof createInstallWow>,
  client = "Classic Era",
  folder = HOME_WOW.folder,
) {
  await toLocation(wizard, client);
  await press(folder);
  if (wizard.get().step === "branding") await press("Next");
}

describe("Install WoW's start page", () => {
  test("sums up the client and the WoW folder under step 3 of 3", async () => {
    const { wizard } = wizardOn(ready());
    await toStart(wizard, "Classic Era", "SD card");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(startRow("Classic Era")).toBeDefined();
    expect(description(startRow("SD card")!)).toBe("Needs up to 5.6 GB · 58 GB free");
    expect(description(startRow("Battle.net")!)).toBe(
      "WoWDeck sets up a new Battle.net on SD card",
    );
  });

  test("Start is disabled until WoWDeck knows whether there is a Battle.net, and pressing it meanwhile does nothing", async () => {
    const { wizard, fake, log } = wizardOn({ ...ready(), "install.battleNets": undefined });
    await toStart(wizard);

    expect(primaryButton().disabled).toBe(true);
    expect(description(startRow("Battle.net")!)).toBe("Checking for Battle.net…");
    await press("Start");
    expect(log.filter((line) => line.startsWith("shortcut"))).toEqual([]);

    await act(() =>
      fake.next("install.battleNets").resolve({ result: { battleNets: [] }, error: null }),
    );
    expect(primaryButton().disabled).toBe(false);
  });

  test("a failed Battle.net check says why with Try again, and Start stays disabled until it succeeds", async () => {
    const { wizard, fake } = wizardOn({ ...ready(), "install.battleNets": undefined });
    await toStart(wizard);
    await act(() =>
      fake.next("install.battleNets").resolve({
        result: null,
        error: { code: "steam_missing", message: "no Steam" },
      }),
    );

    expect(startRow("Couldn't check for Battle.net")).toBeDefined();
    expect(primaryButton().disabled).toBe(true);

    await press("Try again");
    await act(() =>
      fake.next("install.battleNets").resolve({ result: { battleNets: [] }, error: null }),
    );
    expect(primaryButton().disabled).toBe(false);
  });
});

/** What the player is on: a row's label, or a footer button's text. Null for nothing. */
const focused = () => {
  const { activeElement: el, body } = dom.window.document;
  if (!el || el === body) return null;
  return (el.querySelector("b") ?? el).textContent;
};

/** Move the player to the row labelled `label`, or without one to the footer's first button. */
const moveTo = (label?: string) =>
  act(async () =>
    (label === undefined
      ? footerButton()!
      : [...modalContainer.querySelectorAll<HTMLElement>(".Focusable")].find(
          (el) => el.querySelector("b")?.textContent === label,
        )!
    ).focus(),
  );

describe("focus while a wizard page's read fails and is tried again (#578)", () => {
  type Fake = ReturnType<typeof wizardOn>["fake"];
  const unreachable = { code: "patch_unreachable", message: "Couldn't reach Blizzard" };
  const clientsFail = (fake: Fake) =>
    act(() => fake.next("install.clients").resolve({ result: null, error: unreachable }));
  const clientsLoad = (fake: Fake) =>
    act(() =>
      fake
        .next("install.clients")
        .resolve({ result: { clients: [RETAIL, CLASSIC_ERA] }, error: null }),
    );
  const sizeFails = (fake: Fake) =>
    act(() => fake.next("install.clientSize").resolve({ result: null, error: unreachable }));
  const sizeLoads = (fake: Fake) =>
    act(() =>
      fake.next("install.clientSize").resolve({
        result: { size: { versionUid: "wow", needsUpTo: NEEDS.wow! } },
        error: null,
      }),
    );

  /** The wizard with its client list unread, on the one stop it has then: Cancel. */
  async function loadingClients() {
    const { wizard, fake } = wizardOn({ "install.available": { available: true } });
    await openFromWidget(wizard);
    // showModal unmounts the panel, which would take lost focus back (G4).
    await act(async () => root.render(null));
    await moveTo();
    expect(focused()).toBe("Cancel");
    return fake;
  }

  test("a client list that can't be loaded puts focus on Try again, not on Cancel", async () => {
    const fake = await loadingClients();
    await clientsFail(fake);
    expect(focused()).toBe("Try again");
  });

  test("a retry keeps focus on Try again while it loads and when it fails too", async () => {
    const fake = await loadingClients();
    await clientsFail(fake);
    await press("Try again");
    expect(focused()).toBe("Try again");

    await clientsFail(fake);
    expect(focused()).toBe("Try again");
  });

  test("a retry that succeeds moves focus to the chosen client", async () => {
    const fake = await loadingClients();
    await clientsFail(fake);
    await press("Try again");
    await clientsLoad(fake);
    expect(focused()).toBe("Retail");
  });

  test("a player who moved to Cancel stays there, whether the retry fails or succeeds", async () => {
    const fake = await loadingClients();
    await clientsFail(fake);
    await press("Try again");
    await moveTo();

    await clientsFail(fake);
    expect(focused()).toBe("Cancel");
    // A tap on Try again leaves the controller where it is.
    await press("Try again");
    await clientsLoad(fake);
    expect(focused()).toBe("Cancel");
  });

  // Steam's own focus is a class: the browser's can be on nothing (docs/ui/device-notes.md §8.4c).
  test("a player on Cancel by Steam's focus alone stays there", async () => {
    const fake = await loadingClients();
    await clientsFail(fake);
    await press("Try again");
    await act(async () => {
      (dom.window.document.activeElement as HTMLElement).blur();
      footerButton()!.classList.add("gpfocus");
    });

    await clientsLoad(fake);
    expect(focused()).toBeNull();
  });

  test("a player in another window, such as the Quick Access menu, isn't pulled back", async () => {
    const fake = await loadingClients();
    await clientsFail(fake);
    await press("Try again");
    controllerWindow = new JSDOM("").window.document.body;

    await clientsLoad(fake);
    expect(focused()).not.toBe("Retail");
  });

  /** The location page for Retail, its room unread, with focus on the chosen folder. */
  async function readingRoom() {
    const { wizard, fake } = wizardOn({
      ...offering([HOME_WOW, SD_WOW]),
      "install.clientSize": undefined,
    });
    await toLocation(wizard, "Retail");
    expect(focused()).toBe(HOME_WOW.folder);
    return fake;
  }

  test("on the location page, focus goes from the chosen folder to Try again, and back when the retry succeeds", async () => {
    const fake = await readingRoom();
    await sizeFails(fake);
    expect(focused()).toBe("Try again");

    await press("Try again");
    expect(focused()).toBe("Try again");
    await sizeLoads(fake);
    expect(focused()).toBe(HOME_WOW.folder);
  });

  test("on the location page, a player who moved to another folder stays there", async () => {
    const fake = await readingRoom();
    await moveTo("SD card");
    await sizeFails(fake);
    expect(focused()).toBe("SD card");

    // Then goes to Try again by hand: a retry that succeeds still hands focus on.
    await moveTo("Try again");
    await press("Try again");
    await sizeLoads(fake);
    expect(focused()).toBe(HOME_WOW.folder);
  });

  test("folders that arrive while Try again shows leave focus on it", async () => {
    const { wizard, fake } = wizardOn({
      ...live([RETAIL]),
      "install.battleNets": { result: { battleNets: [] }, error: null },
    });
    await toLocation(wizard, "Retail");
    await sizeFails(fake);
    expect(focused()).toBe("Try again");

    await act(() =>
      fake.next("install.wowFolders").resolve({ result: { choices: [HOME_WOW] }, error: null }),
    );
    expect(focused()).toBe("Try again");
  });

  test("on the start page, a failed Battle.net check has focus on Try again, then on Start once it succeeds", async () => {
    const { wizard, fake } = wizardOn({ ...ready(), "install.battleNets": undefined });
    await toStart(wizard);
    await moveTo();
    expect(focused()).toBe("Back");
    await act(() => fake.next("install.battleNets").reject("steam_missing", "no Steam"));
    expect(focused()).toBe("Try again");

    await press("Try again");
    await act(() =>
      fake.next("install.battleNets").resolve({ result: { battleNets: [] }, error: null }),
    );
    expect(focused()).toBe("Start");
  });
});

/** The branding page's heading (#408), which a new Battle.net's run shows before the last page. */
const BRANDING_PAGE = "Library name and artwork";

/** The last page's words, as subspec #372 has them. */
const FIRST_PLAY = "Tip: Tick “Keep me logged in” when Battle.net asks you to sign in.";

/** Every answer the wizard needs, the engine taking the run at once (install.run). */
const running = (): Answers => ({ ...ready(), "install.run": RUN });

/** The run page's step rows: label and their state ("Done" with its check, "Working…" with its clock, or nothing). */
const runSteps = () =>
  [...modalContainer.querySelectorAll<HTMLElement>("div[data-step]")].map((row) => {
    const state = row.dataset.state;
    const said =
      state === "done" && row.querySelector("svg")
        ? "Done"
        : state === "working" && row.querySelector("i")?.textContent?.startsWith("Working… ")
          ? "Working…"
          : "";
    return `${row.querySelector("b")?.textContent}: ${said}`;
  });

/** The shortcut changes Start made through Steam (the fake shortcut module's log), in order. */
const shortcutLog = (log: string[]) => log.filter((line) => line.startsWith("shortcut."));

/** Classic Era's preselected branding: a new Battle.net's shortcut is created under it. */
const CLASSIC_ALLIANCE = { branding: "world-of-warcraft-classic", set: "alliance" } as const;

/**
 * What Start sends the engine's run for a new Battle.net: Classic Era into
 * `folder` (default ~/Games) through the shortcut Start just created under
 * `branding`, on `card` when the folder is on one, in Steam's `lang` and
 * `region` (default English, us).
 */
const newRun = ({
  lang = "enUS",
  region = "us",
  folder = HOME_WOW.folder,
  branding = CLASSIC_ALLIANCE,
  card,
}: {
  lang?: string;
  region?: InstallRunRequest["region"];
  folder?: string;
  branding?: { branding: "world-of-warcraft-classic"; set: "alliance" | "horde" };
  card?: SetupCard;
} = {}): InstallRunRequest => ({
  versionUid: "wow_classic_era",
  folder,
  lang,
  region,
  battleNet: APP_ID,
  setup: { branding, ...(card ? { card } : {}) },
});

describe("Start with a new Battle.net: the shortcut, then the engine's run", () => {
  test("Start creates the shortcut, then runs the install in the engine, which sets Battle.net up; the wizard draws each step the engine reports", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard, "Classic Era", HOME_WOW.folder);

    await press("Start");

    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft Classic"]);
    expect(fake.paramsOf("install.run")).toEqual([newRun()]);
    const run = engineRun(fake);
    await run.at("prefix");
    expect(runSteps().slice(0, 3)).toEqual([
      "Create the Battle.net shortcut: Done",
      "Prepare Windows files: Working…",
      "Download Blizzard's installer: ",
    ]);
    expect(modal()!.textContent).not.toContain("4 of 4");
    // The sign-in tip shows while the long setup runs (owner, 2026-12-08).
    expect(modal()!.textContent).toContain(FIRST_PLAY);
    await run.at("agent");
    expect(runSteps()[runSteps().length - 2]).toBe("Start Blizzard's downloader: Working…");
    await run.at("form");
    expect(runSteps()[runSteps().length - 1]).toBe("Start downloading Classic Era: Working…");

    await run.end("started");

    // The download started: the wizard closes onto the game page, which shows it.
    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);
    expect(shortcutLog(log)).toEqual([
      "shortcut.create World of Warcraft Classic",
      "shortcut.artwork 3434826859 world-of-warcraft-classic/alliance",
    ]);
  });

  test("Start creates the shortcut under the branding the engine's client list preselects for the client", async () => {
    const battleNetBranded = {
      ...CLASSIC_ERA,
      branding: { branding: "battle-net", set: "main" },
    } as const;
    const { wizard, fake, log } = wizardOn({ ...running(), ...live([RETAIL, battleNetBranded]) });
    await toStart(wizard, "Classic Era", HOME_WOW.folder);

    await press("Start");

    expect(shortcutLog(log)).toEqual(["shortcut.create Battle.net"]);
    expect(fake.paramsOf("install.run")[0]?.setup?.branding).toEqual({
      branding: "battle-net",
      set: "main",
    });
  });

  test("Battle.net's install shows its own progress and time left in place of the clock, and the next step its clock again", async () => {
    const { wizard, fake } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    const states = runStates(fake.paramsOf("install.run")[0]!);

    await emitRun(fake, {
      ...states.at("setup"),
      setupProgress: { percent: 36, secondsLeft: 120 },
    });

    const setupRow = modalContainer.querySelector("div[data-step=setup]")!;
    expect(setupRow.querySelector("i")!.textContent).toBe("36% · 2 minutes left");
    expect(setupRow.querySelector("[aria-valuenow]")!.getAttribute("aria-valuenow")).toBe("36");
    await emitRun(fake, states.at("stop"));
    expect(runSteps()[4]).toBe("Close Battle.net: Working…");
  });

  test("B during the run closes the wizard and cancels nothing: the download still starts, and no game page opens", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    const run = engineRun(fake);
    await run.at("setup");

    await pressB();
    expect(modal()).toBeNull();

    await run.end("started");
    expect(wizard.run.get().phase).toBe("started");
    expect(navigated).toEqual([]);
    expect(shortcutLog(log)[0]).toBe("shortcut.create World of Warcraft Classic");
    expect(log.some((line) => /install\.(cancel|pause)/.test(line))).toBe(false);
  });

  test("once the download starts the wizard closes onto the game page; reopened while the engine downloads it says so with the tip, B closes it, and it is back on page 1 once nothing downloads", async () => {
    const { wizard, fake } = wizardOn(running());
    forgetFocus(QAM_VIEW.setup);
    await toStart(wizard);
    await press("Start");
    await engineRun(fake).end("started");
    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);

    fake.answers["install.downloadState"] = { download: downloadStates.downloading() };
    await openFromWidget(wizard);
    expect(modal()!.textContent).toContain("is downloading");
    expect(modal()!.textContent).toContain(FIRST_PLAY);
    await pressB();
    expect(modal()).toBeNull();
    expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");

    fake.answers["install.downloadState"] = { download: downloadStates.cancelled() };
    await openFromWidget(wizard);
    expect(modal()!.textContent).toContain("1 of 4");
  });

  test("OK on the downloading page closes the wizard", async () => {
    const { wizard, fake } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    await engineRun(fake).end("started");
    fake.answers["install.downloadState"] = { download: downloadStates.downloading() };
    await openFromWidget(wizard);

    await press("OK");

    expect(modal()).toBeNull();
  });
});

/** The last page's line for a card (ADR 0025). */
const LEND = "Sign out in Battle.net before you lend this card";

describe("Install WoW onto a card: the card gets its own Battle.net (ADR 0025)", () => {
  test("a card location skips the Battle.net page, even with a Battle.net here, and Start sets up a new one on the card", async () => {
    const { wizard, fake, log } = wizardOn({
      ...running(),
      "install.battleNets": { result: { battleNets: [OWN] }, error: null },
    });
    await toStart(wizard, "Classic Era", "SD card");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(battleNetRows()).toEqual([]);
    expect(description(startRow("Battle.net")!)).toBe(
      "WoWDeck sets up a new Battle.net on SD card",
    );

    await press("Start");

    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft Classic on SD card"]);
    expect(fake.paramsOf("install.run")).toEqual([
      newRun({ folder: SD_WOW.folder, card: { folder: SD_WOW.folder, name: "SD card" } }),
    ]);
  });

  test("a folder picked through Custom on a card gets the card's own Battle.net too", async () => {
    const picked = "/run/media/deck/WoWCard/Games/WoW";
    const { wizard, fake, log } = wizardOn({
      ...running(),
      "install.battleNets": { result: { battleNets: [OWN] }, error: null },
      "install.checkWowFolder": ({ folder }) => ({
        result: {
          choice: {
            folder,
            kind: "custom",
            card: "WoWCard",
            battleNet: cardBattleNetChoice({ kind: "new", unknown: false }, null),
            exists: false,
            freeBytes: 58 * GB,
          },
        },
        error: null,
      }),
    });
    picker = async () => ({ path: picked });
    await toLocation(wizard);
    await press("Custom");
    await press(picked);

    expect(modal()!.textContent).toContain("3 of 4");
    await press("Next");
    expect(description(startRow("Battle.net")!)).toBe(
      "WoWDeck sets up a new Battle.net on WoWCard",
    );

    await press("Start");

    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft Classic on WoWCard"]);
    expect(fake.paramsOf("install.run")).toEqual([
      newRun({ folder: picked, card: { folder: picked, name: "WoWCard" } }),
    ]);
  });

  test("B from Start on a card goes back through the branding page to the location page, past no Battle.net page", async () => {
    const { wizard } = wizardOn(withBattleNets([OWN]));
    await toStart(wizard, "Classic Era", "SD card");

    await pressB();
    expect(modal()!.textContent).toContain("3 of 4");
    await pressB();

    expect(modal()!.textContent).toContain("2 of 4");
    expect(folderRows().length).toBeGreaterThan(0);
  });

  test("a branding picked before Start names the card's shortcut, with the card's name after it", async () => {
    const { wizard, log } = wizardOn(running());
    await toLocation(wizard, "Classic Era");
    await press("SD card");

    await press("Battle.net");
    await press("Start");

    expect(log).toContain("shortcut.create Battle.net on SD card");
  });

  test("the run page warns about lending the card, only for a card", async () => {
    const card = wizardOn(running());
    await toStart(card.wizard, "Classic Era", "SD card");
    await press("Start");
    await engineRun(card.fake, { onCard: true }).at("prefix");
    expect(modal()!.textContent).toContain(FIRST_PLAY);
    expect(modal()!.textContent).toContain(LEND);
    await pressB();

    const internal = wizardOn(running());
    await toStart(internal.wizard);
    await press("Start");
    await engineRun(internal.fake).at("prefix");
    expect(modal()!.textContent).toContain(FIRST_PLAY);
    expect(modal()!.textContent).not.toContain(LEND);
  });
});

/** The SD card's own Battle.net, set up on this machine by an earlier Install WoW (#419), holding Retail. */
const CARD_OWN: CardBattleNetFacts = {
  kind: "own",
  appId: 2833419657,
  name: "World of Warcraft",
  clients: ["wow"],
};

/** The SD card's own Battle.net, set up on another machine: this one has no shortcut for it (#442). */
const CARD_FOUND: CardBattleNetFacts = {
  kind: "found",
  branding: { branding: "world-of-warcraft", set: "main" },
  writable: true,
  clients: ["wow"],
};

/**
 * Every answer the wizard needs, the engine taking the run at once, with
 * the SD card's Battle.net `facts` as the engine answers the location page
 * for the client asked about (CardChoice). `adopts`: the run adopts it.
 */
const onCard = (facts: CardBattleNetFacts, { adopts = false } = {}): Answers => ({
  ...running(),
  "install.wowFolders": ({ versionUid }) => ({
    result: {
      choices: [HOME_WOW, { ...SD_WOW, battleNet: cardBattleNetChoice(facts, versionUid ?? null) }],
    },
    error: null,
  }),
  "install.battleNets": { result: { battleNets: [] }, error: null },
  "install.run": (request) => ({
    result: { run: runStates(request, facts.kind !== "new", adopts).first },
    error: null,
  }),
});

/** The location page's rows greyed out because the engine refuses the card's Battle.net for the client. */
const takenRows = () =>
  [...modalContainer.querySelectorAll("div[data-wow-folder][data-taken=true]")].map(
    (row) => row.querySelector("b")?.textContent,
  );

describe("A second Install WoW onto a card uses the card's Battle.net (#419, #442)", () => {
  test("Start runs the install through the card's Battle.net in the engine: no shortcut, no setup", async () => {
    const { wizard, fake, log } = wizardOn(onCard(CARD_OWN));
    await toStart(wizard, "Classic Era", "SD card");

    // The card's own Battle.net keeps its name: no branding page.
    expect(modal()!.textContent).toContain("3 of 3");
    expect(description(startRow("World of Warcraft")!)).toBe("Use the Battle.net on SD card");
    await press("Start");

    expect(shortcutLog(log)).toEqual([]);
    expect(fake.paramsOf("install.run")).toEqual([existingRun(2833419657, SD_WOW.folder)]);
    // The card still carries Battle.net's "Keep me logged in".
    expect(modal()!.textContent).toContain(LEND);
    await engineRun(fake, { onCard: true }).end("started");
    expect(navigated).toEqual(["/library/app/2833419657"]);
  });

  test("a card whose Battle.net already has the client is greyed out, says so, and A on it stays on the page", async () => {
    const { wizard } = wizardOn(onCard({ ...CARD_OWN, clients: ["wow_classic_era"] }));
    await toLocation(wizard, "Classic Era");

    expect(folderRows()).toContain("SD card · Already has Classic Era");
    expect(takenRows()).toEqual(["SD card"]);
    await press("SD card");
    expect(modal()!.textContent).toContain("2 of 4");
  });

  test("the engine answers for the client chosen: the card holding Retail is greyed out for Retail only", async () => {
    const { wizard } = wizardOn(onCard(CARD_OWN));
    await toLocation(wizard, "Retail");

    expect(folderRows()).toContain("SD card · Already has Retail");
    await pressB();
    await press("Classic Era");

    expect(takenRows()).toEqual([]);
    await press("SD card");
    expect(modal()!.textContent).toContain("3 of 3");
  });

  test("a card whose Battle.net this machine has no shortcut for: Start adds it under its marker's branding, and the run adopts it rather than setting one up", async () => {
    const { wizard, fake, log } = wizardOn(onCard(CARD_FOUND, { adopts: true }));
    await toStart(wizard, "Classic Era", "SD card");

    expect(description(startRow("Battle.net")!)).toBe("Use the Battle.net on SD card");
    await press("Start");

    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft on SD card"]);
    expect(fake.paramsOf("install.run")).toEqual([
      {
        versionUid: "wow_classic_era",
        folder: SD_WOW.folder,
        lang: "enUS",
        region: "us",
        battleNet: APP_ID,
        setup: {
          branding: { branding: "world-of-warcraft", set: "main" },
          card: { folder: SD_WOW.folder, name: "SD card" },
        },
      },
    ]);
    expect(runSteps()).toEqual([
      "Create the Battle.net shortcut: Working…",
      "Prepare Windows files: ",
      "Start Blizzard's downloader: ",
      "Start downloading Classic Era: ",
    ]);
  });

  test("a card whose Battle.net belongs to another user is greyed out and says so", async () => {
    const { wizard } = wizardOn(onCard({ ...CARD_FOUND, writable: false }));
    await toLocation(wizard, "Classic Era");

    expect(folderRows()).toContain("SD card · Its Battle.net belongs to another user");
    await press("SD card");
    expect(modal()!.textContent).toContain("2 of 4");
  });

  test("a run the engine refuses because the Battle.net already has the client says why on the start page", async () => {
    const { wizard } = wizardOn({
      ...onCard(CARD_OWN),
      "install.run": {
        result: null,
        error: {
          code: "has_client",
          message: "[has_client] This Battle.net already has the client",
        },
      },
    });
    await toStart(wizard, "Classic Era", "SD card");

    await press("Start");

    expect(modal()!.textContent).toContain(
      "Already has Classic Era. Go back and choose another location.",
    );
  });

  test("the branding the player settles on for a card's shortcut goes into the card's marker", async () => {
    const card = wizardOn(running());
    await toLocation(card.wizard, "Classic Era");
    await press("SD card");
    await press("Battle.net");
    await press("Start");

    await engineRun(card.fake).end("started");

    expect(card.fake.paramsOf("install.cardBranding")).toEqual([
      { appId: APP_ID, branding: { branding: "battle-net", set: "main" } },
    ]);
  });

  test("a branding the card's marker can't take is said, with why; the download goes on", async () => {
    const card = wizardOn({
      ...running(),
      "install.cardBranding": {
        result: null,
        error: {
          code: "card_unavailable",
          message:
            "[card_unavailable] The card isn't in, or isn't the one this shortcut belongs to",
        },
      },
    });
    await toStart(card.wizard, "Classic Era", "SD card");
    await press("Start");

    await engineRun(card.fake).end("started");
    await settle();

    expect(card.log).toContain(
      "toast Couldn't save the branding on SD card | The card isn't in, or isn't the one this shortcut belongs to",
    );
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);
  });

  test("a shortcut on internal storage has no marker to write", async () => {
    const internal = wizardOn(running());
    await toStart(internal.wizard);
    await press("Start");

    await engineRun(internal.fake).end("started");

    expect(internal.fake.paramsOf("install.cardBranding")).toEqual([]);
  });
});

describe("Start: the language and region follow Steam (#406)", () => {
  test("the start page shows the language Steam's maps to, as plain text", async () => {
    const { wizard } = wizardOn(ready(), { language: "german", country: "NO" });
    await toStart(wizard);

    expect(startRow("German")).toBeDefined();
    expect(description(startRow("German")!)).toBe("Language, from Steam");
  });

  test.each([
    ["German in Norway: deDE, in region eu", { language: "german", country: "NO" }, "deDE", "eu"],
    ["Italian: itIT, in region eu", { language: "italian", country: "IT" }, "itIT", "eu"],
    [
      "Chinese in China: zhCN, in region tw (there is no China region)",
      { language: "schinese", country: "CN" },
      "zhCN",
      "tw",
    ],
    ["neither said: English, in region us", { language: null, country: null }, "enUS", "us"],
  ] as const)("Steam in %s, for the engine's run", async (_, steam, lang, region) => {
    const { wizard, fake } = wizardOn(running(), steam);
    await toStart(wizard);

    await press("Start");

    expect(fake.paramsOf("install.run")).toEqual([newRun({ lang, region })]);
  });

  test("Try again after a reload uses the run's language and region, not Steam's now", async () => {
    const run = runStates(newRun({ lang: "deDE", region: "eu" }));
    const { wizard, fake } = wizardOn(
      { ...running(), "install.runState": { run: run.at("setup") } },
      STEAM_EN_US,
    );
    await openFromWidget(wizard);
    await emitRun(fake, run.ended("setupFailed", "setup", { code: "setup_failed", message: "x" }));
    fake.answers["install.runState"] = { run: null };

    await press("Try again");

    expect(fake.paramsOf("install.run")).toEqual([newRun({ lang: "deDE", region: "eu" })]);
  });
});

/** The client download as the engine holds it, `phase` aside. */

describe("reopening Install WoW mid-run: the engine's state decides the page", () => {
  test("while the engine downloads, a wizard opened after a reload shows the last page, not the client page", async () => {
    const { wizard } = wizardOn({
      ...ready(),
      "install.downloadState": { download: downloadStates.downloading() },
    });
    // The widget shows the download's progress in Install WoW's place (#416);
    // opened anyway (a reload mid-run), the wizard shows the run it finds.
    await renderWidget(wizard);
    expect(buttons()).not.toContain("Install WoW");

    await act(async () => openInstallWowModal({ wizard, show }));

    expect(modal()!.textContent).toContain(FIRST_PLAY);
    expect(modal()!.textContent).toContain("Classic Era is downloading");
    expect(modal()!.textContent).not.toContain("1 of 4");
  });

  test("closed during the setup and opened again, it shows the setup's current step, then the game page once the download started", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    const run = engineRun(fake);
    await run.at("installer");
    await pressB();
    expect(modal()).toBeNull();
    await run.at("setup");

    await openFromWidget(wizard);

    expect(modal()!.textContent).not.toContain("1 of 4");
    expect(runSteps()[3]).toBe("Install Battle.net: Working…");
    // Named from the run, not from the wizard that opened afresh (DEVICE kaptan 2026-12-03: "WoW").
    expect(runSteps()[runSteps().length - 1]).toBe("Start downloading Classic Era: ");
    await run.end("started");
    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);
    expect(shortcutLog(log)[0]).toBe("shortcut.create World of Warcraft Classic");
  });

  test("after a reload during the setup, it shows the engine's setup step, and the game page once the download started; it starts nothing itself", async () => {
    // A fresh wizard, as after a plugin reload, on an engine whose run is setting Battle.net up.
    const run = runStates(newRun());
    const { wizard, fake, log } = wizardOn({
      ...running(),
      "install.runState": { run: run.at("setup") },
    });

    await openFromWidget(wizard);

    expect(runSteps()[3]).toBe("Install Battle.net: Working…");
    expect(runSteps()[runSteps().length - 1]).toBe("Start downloading Classic Era: ");
    await emitRun(fake, run.ended("started"));
    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);
    expect(fake.paramsOf("install.run")).toEqual([]);
    // Only the art of the branding the run was created under: no new shortcut.
    expect(shortcutLog(log)).toEqual([
      "shortcut.artwork 3434826859 world-of-warcraft-classic/alliance",
    ]);
  });

  test("a run re-attached after a reload whose setup then fails says why; its shortcut is removed, and Try again makes a new one and starts the run over", async () => {
    const run = runStates(newRun());
    const { wizard, fake, log } = wizardOn({
      ...running(),
      "install.runState": { run: run.at("installer") },
    });
    await openFromWidget(wizard);

    await emitRun(
      fake,
      run.ended("setupFailed", "installer", { code: "installer_failed", message: "x" }),
    );

    expect(description(startRow("Couldn't set up Battle.net")!)).toBe(
      "Couldn't download Blizzard's installer. Check your connection and try again.",
    );
    expect(shortcutLog(log)).toEqual([`shortcut.remove ${APP_ID}`]);
    fake.answers["install.runState"] = { run: null };
    await press("Try again");
    expect(shortcutLog(log)).toEqual([
      `shortcut.remove ${APP_ID}`,
      "shortcut.create World of Warcraft Classic",
    ]);
    expect(fake.paramsOf("install.run")).toEqual([newRun()]);
  });

  // A plugin reload restores the engine's run (#433): it can end while no frontend hears install.run.
  const newBattleNet = runStates(newRun());
  const existing = runStates({ ...newRun(), setup: undefined });
  test.each([
    [
      "whose setup failed",
      newBattleNet.ended("setupFailed", "installer", { code: "installer_failed", message: "x" }),
    ],
    ["the engine refused", newBattleNet.ended("refused", "shortcut")],
  ])(
    "a run %s while the frontend reloaded: the reloaded frontend removes its shortcut without the wizard opening",
    async (_, ended) => {
      const { log } = wizardOn({ ...running(), "install.runState": { run: ended } });

      await act(async () => settle());

      expect(shortcutLog(log)).toEqual([`shortcut.remove ${APP_ID}`]);
    },
  );

  test.each([
    ["still under way", newBattleNet.at("setup")],
    ["that started its download", newBattleNet.ended("started")],
    ["that handed off", newBattleNet.ended("handoff", "form")],
    ["through an existing Battle.net that the engine refused", existing.ended("refused", "agent")],
    [
      "whose Battle.net was still removing a cancelled download",
      newBattleNet.ended("unstarted", "agent", { code: "forget_held", message: "x" }),
    ],
  ])("a run %s keeps its shortcut after a reload", async (_, run) => {
    const { log } = wizardOn({ ...running(), "install.runState": { run } });

    await act(async () => settle());

    expect(shortcutLog(log)).toEqual([]);
  });
});

describe("Start's failures", () => {
  test("a failed setup says why with Try again, which starts the same run over; the failed setup's shortcut is gone", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    await engineRun(fake).end("setupFailed", "prefix", {
      code: "proton_missing",
      message: "no Proton",
    });

    expect(startRow("Couldn't set up Battle.net")).toBeDefined();
    expect(description(startRow("Couldn't set up Battle.net")!)).toBe(
      "Proton Experimental isn't installed. Install it from your Steam library, then try again.",
    );
    expect(rememberedFocus("installWow.primary")).toBe("primary");
    expect(shortcutLog(log)).toEqual([
      "shortcut.create World of Warcraft Classic",
      `shortcut.remove ${APP_ID}`,
    ]);

    await press("Try again");
    expect(startRow("Couldn't set up Battle.net")).toBeUndefined();
    expect(runSteps()[0]).toBe("Create the Battle.net shortcut: Working…");
    expect(fake.paramsOf("install.run")).toEqual([newRun(), newRun()]);
    await engineRun(fake).end("started");

    expect(shortcutLog(log)).toEqual([
      "shortcut.create World of Warcraft Classic",
      `shortcut.remove ${APP_ID}`,
      "shortcut.create World of Warcraft Classic",
      "shortcut.artwork 3434826859 world-of-warcraft-classic/alliance",
    ]);
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);
  });

  test("with Steam's own client: a setup failure removes the shortcut Start created, and a handoff leaves it", async () => {
    const failed = fakeSteamShortcuts();
    const setupFailed = wizardOn({ ...running(), ...failed.answers }, STEAM_EN_US, failed.apps);
    await toStart(setupFailed.wizard);
    await press("Start");
    expect(failed.steam.saved.has(APP_ID)).toBe(true);
    await engineRun(setupFailed.fake).end("setupFailed", "setup", {
      code: "setup_timeout",
      message: "x",
    });
    expect(failed.steam.calls).toContain(`RemoveShortcut ${APP_ID}`);
    expect(failed.steam.saved.has(APP_ID)).toBe(false);
    await act(async () => modalRoot?.unmount());

    const handedOff = fakeSteamShortcuts();
    const handoff = wizardOn({ ...running(), ...handedOff.answers }, STEAM_EN_US, handedOff.apps);
    await toStart(handoff.wizard);
    await press("Start");
    await engineRun(handoff.fake).end("handoff", "form");
    expect(handedOff.steam.calls).not.toContain(`RemoveShortcut ${APP_ID}`);
    expect(handedOff.steam.saved.has(APP_ID)).toBe(true);
  });

  test("a shortcut Steam doesn't keep is a failed setup: the engine's run never starts", async () => {
    const shortcuts = fakeSteamShortcuts();
    shortcuts.steam.saves = false;
    const { wizard, fake } = wizardOn(
      { ...running(), ...shortcuts.answers },
      STEAM_EN_US,
      shortcuts.apps,
    );
    await toStart(wizard);

    await press("Start");

    expect(description(startRow("Couldn't set up Battle.net")!)).toBe(
      "Steam didn't keep the Battle.net shortcut.",
    );
    expect(fake.paramsOf("install.run")).toEqual([]);
  });

  const HANDOFF = "Open Battle.net and install World of Warcraft there.";

  test("a handoff after the setup: Battle.net stays, and Open Battle.net starts its shortcut through Steam and closes the wizard", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    await press("Start");

    await engineRun(fake).end("handoff", "agent");

    expect(description(startRow("Couldn't start the download")!)).toBe(HANDOFF);
    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft Classic"]);

    await press("Open Battle.net");

    expect(log[log.length - 1]).toBe(`shortcut.start ${APP_ID}`);
    expect(modal()).toBeNull();
  });

  const UNREACHABLE = { code: "patch_unreachable", message: "x" };
  const NO_CONNECTION = "Blizzard's servers didn't answer. Check your connection and try again.";

  test("a start that failed without a connection names it, and Try again runs the same install through the Battle.net the first one set up (#577)", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    await press("Start");

    await engineRun(fake).end("handoff", "form", UNREACHABLE);

    expect(description(startRow("Couldn't start the download")!)).toBe(NO_CONNECTION);
    expect(modal()!.textContent).not.toContain("Open Battle.net");
    // Its shortcut stays, so it gets its art now: the next run uses it as an existing one.
    expect(shortcutLog(log)).toEqual([
      "shortcut.create World of Warcraft Classic",
      `shortcut.artwork ${APP_ID} world-of-warcraft-classic/alliance`,
    ]);

    await press("Try again");

    expect(shortcutLog(log)).toHaveLength(2);
    expect(fake.paramsOf("install.run")[1]).toEqual(existingRun(APP_ID));
    expect(runSteps()[0]).toBe("Start Blizzard's downloader: Working…");
    await engineRun(fake).end("started");
    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);
  });

  test("a Try again that starts nothing stays on the page with the reason, never offering a second Battle.net", async () => {
    const { wizard, fake } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    await engineRun(fake).end("handoff", "form", UNREACHABLE);

    await press("Try again");
    await engineRun(fake).end("unstarted", "agent", { code: "forget_held", message: "x" });

    expect(description(startRow("Couldn't try again")!)).toBe(
      "Battle.net is still removing an earlier download. Try again in a moment.",
    );
    await press("Try again");
    expect(fake.paramsOf("install.run")).toHaveLength(3);
  });

  test("a run the player cancelled while the connection was checked puts the wizard back at its start page, with no reason (#577)", async () => {
    const { wizard, fake } = wizardOn(running());
    await toStart(wizard);
    await press("Start");

    await engineRun(fake).end("cancelled", "form");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(startRow("Couldn't start the download")).toBeUndefined();
  });

  test("a start that failed without a connection has focus on Try again, on Close while the retry runs, and back on Try again when it fails (#578)", async () => {
    const { wizard, fake } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    await engineRun(fake).end("handoff", "form", UNREACHABLE);
    expect(focused()).toBe("Try again");

    await press("Try again");
    expect(focused()).toBe("Close");
    await engineRun(fake).end("handoff", "form", UNREACHABLE);
    expect(focused()).toBe("Try again");
  });

  test("when Steam can't start Battle.net, the page says so and the wizard stays", async () => {
    const { wizard, fake } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    await engineRun(fake).end("handoff", "agent");
    steamStarts = false;

    await press("Open Battle.net");

    expect(modal()).not.toBeNull();
    expect(description(startRow("Couldn't open Battle.net")!)).toBe(
      "Couldn't open Battle.net. Start it from your library.",
    );
  });

  test("with another WoWDeck download under way, Start says so and makes no shortcut", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    // It started after the wizard opened.
    fake.answers["install.downloadState"] = {
      download: { ...downloadStates.pausedByPlayer(), versionUid: "wow" },
    };

    await press("Start");

    expect(shortcutLog(log)).toEqual([]);
    expect(fake.paramsOf("install.run")).toEqual([]);
    expect(modal()!.textContent).toContain("4 of 4");
    expect(description(startRow("Couldn't start the download")!)).toBe(
      "WoWDeck is already downloading Retail. One download runs at a time.",
    );
  });

  test("a run the engine refuses because a download started meanwhile says so, and the shortcut Start made is removed", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    fake.answers["install.downloadState"] = {
      download: { ...downloadStates.pausedByPlayer(), versionUid: "wow" },
    };

    await engineRun(fake).end("refused", "shortcut");

    expect(description(startRow("Couldn't start the download")!)).toBe(
      "WoWDeck is already downloading Retail. One download runs at a time.",
    );
    expect(shortcutLog(log)).toEqual([
      "shortcut.create World of Warcraft Classic",
      `shortcut.remove ${APP_ID}`,
    ]);
  });

  test("a run the engine doesn't take says why on the start page, and the shortcut Start made is removed", async () => {
    const { wizard, log } = wizardOn({
      ...running(),
      "install.run": {
        result: null,
        error: { code: "invalid_request", message: "Not a Blizzard locale" },
      },
    });
    await toStart(wizard);

    await press("Start");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(startRow("Couldn't start the download")).toBeDefined();
    expect(shortcutLog(log)).toEqual([
      "shortcut.create World of Warcraft Classic",
      `shortcut.remove ${APP_ID}`,
    ]);
  });
});

/** The player's own Battle.net, set up before Install WoW, holding no WoW client yet. */
const OWN: ExistingBattleNet = { appId: 3250576637, name: "Battle.net", clients: [] };
/** Another, holding Classic Era already. */
const ERA_HOLDER: ExistingBattleNet = {
  appId: 2596113170,
  name: "World of Warcraft",
  clients: ["wow_classic_era"],
};

/** Every answer the wizard needs, with these Battle.nets on the machine. */
const withBattleNets = (battleNets: ExistingBattleNet[]): Answers => ({
  ...ready(),
  "install.battleNets": { result: { battleNets }, error: null },
});

/** Open the wizard and choose Classic Era and the default folder: the Battle.net page, when it shows. */
const toBattleNetPage = (wizard: ReturnType<typeof createInstallWow>) => toStart(wizard);

/** The Battle.net page's rows: label, description, and whether it carries the check. */
const battleNetRows = () =>
  [...modalContainer.querySelectorAll("div[data-battle-net]")].map(
    (row) =>
      `${row.querySelector("b")?.textContent} · ${description(row)}${row.querySelector("svg") ? " ✓" : ""}`,
  );

describe("Install WoW with an existing Battle.net: its own page before Start", () => {
  test("with one Battle.net here, the page after the location offers it preselected, under step 3 of 4", async () => {
    const { wizard } = wizardOn(withBattleNets([OWN]));
    await toBattleNetPage(wizard);

    expect(modal()!.textContent).toContain("3 of 4");
    expect(battleNetRows()).toEqual([
      "Battle.net · Use the Battle.net you have ✓",
      "Set up a new Battle.net · Installs another Battle.net from Blizzard",
    ]);
    expect(rememberedFocus(BATTLE_NET_ROWS)).toBe(String(OWN.appId));

    // The counter counts the page from the first page on.
    await pressB();
    await pressB();
    expect(modal()!.textContent).toContain("1 of 4");
  });

  test("with none, there is no such page: the location leads past the branding page to Start, step 4 of 4", async () => {
    const { wizard } = wizardOn(ready());
    await toStart(wizard);

    expect(modal()!.textContent).toContain("4 of 4");
    expect(battleNetRows()).toEqual([]);
    expect(primaryButton().textContent).toBe("Start");
  });

  test("A on a Battle.net takes it on to Start, step 4 of 4, which names it; B comes back to it", async () => {
    const { wizard } = wizardOn(withBattleNets([OWN]));
    await toBattleNetPage(wizard);

    await press("Battle.net");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(description(startRow("Battle.net")!)).toBe("Use the Battle.net you have");
    expect(primaryButton().textContent).toBe("Start");

    await pressB();
    expect(modal()!.textContent).toContain("3 of 4");
    expect(battleNetRows()[0]).toBe("Battle.net · Use the Battle.net you have ✓");
  });
});

/** What Start sends the engine's run for the existing Battle.net `appId`: Classic Era into ~/Games, Steam in English in the US. */
const existingRun = (appId: number, folder = HOME_WOW.folder): InstallRunRequest => ({
  versionUid: "wow_classic_era",
  folder,
  lang: "enUS",
  region: "us",
  battleNet: appId,
});

/** install.run's answer, as the engine gives it at once: the run on its Agent step. */
const RUN: Answers["install.run"] = (request) => ({
  result: { run: runStates(request).first },
  error: null,
});

/** The engine's run for the last install.run the wizard sent, moving on and ending as the engine reports it. */
const engineRun = (fake: ReturnType<typeof wizardOn>["fake"], { onCard = false } = {}) => {
  const sent = fake.paramsOf("install.run");
  const states = runStates(sent[sent.length - 1]!, onCard);
  return {
    at: (step: InstallRunStep) => emitRun(fake, states.at(step)),
    end: (end: InstallRunEnd, step?: InstallRunStep, error?: InstallRunState["error"]) =>
      emitRun(fake, states.ended(end, step, error)),
  };
};

/** The engine's install run changed (the `install.run` event). */
const emitRun = (fake: ReturnType<typeof wizardOn>["fake"], run: InstallRunState) =>
  act(async () => fake.emit({ event: "install.run", params: run }));

/** Every answer the wizard needs with these Battle.nets here, the engine taking the run at once. */
const runningWith = (battleNets: ExistingBattleNet[]): Answers => ({
  ...running(),
  "install.battleNets": { result: { battleNets }, error: null },
});

describe("Start with an existing Battle.net", () => {
  test("Start runs the install in the engine with one call and draws the steps the engine reports, then opens its game page: no shortcut, no setup, no Steam call", async () => {
    const steamCalls: string[] = [];
    const { wizard, fake, log } = wizardOn(
      withBattleNets([OWN]),
      STEAM_EN_US,
      recordingSteamApps(steamCalls),
    );
    await toBattleNetPage(wizard);
    await press("Battle.net");

    await press("Start");
    // Only the run's own steps: there is no Battle.net to set up.
    expect(runSteps()).toEqual([
      "Start Blizzard's downloader: Working…",
      "Start downloading Classic Era: ",
    ]);
    expect(fake.paramsOf("install.run")).toEqual([existingRun(OWN.appId)]);
    const run = runStates(existingRun(OWN.appId));
    await act(() => fake.next("install.run").resolve({ result: { run: run.first }, error: null }));
    expect(runSteps()[0]).toBe("Start Blizzard's downloader: Working…");
    await emitRun(fake, run.at("form"));
    expect(runSteps()).toEqual([
      "Start Blizzard's downloader: Done",
      "Start downloading Classic Era: Working…",
    ]);
    expect(modal()!.textContent).toContain(FIRST_PLAY);
    expect(modal()!.textContent).not.toContain(LEND);

    await emitRun(fake, run.ended("started"));

    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${OWN.appId}`]);
    expect(
      log.filter((line) =>
        /install\.(shortcut|launcher|createPrefix|useBattleNet|agentStart|form|download )/.test(
          line,
        ),
      ),
    ).toEqual([]);
    expect(steamCalls).toEqual([]);
  });

  test("Set up a new Battle.net takes the new path: a shortcut, then the engine's run sets it up", async () => {
    const { wizard, fake, log } = wizardOn(runningWith([OWN]));
    await toBattleNetPage(wizard);

    await press("Set up a new Battle.net");
    // A new Battle.net gets a new shortcut, so its name and artwork come first.
    expect(modal()!.textContent).toContain("4 of 5");
    await press("Next");
    expect(modal()!.textContent).toContain("5 of 5");
    expect(description(startRow("Battle.net")!)).toBe("WoWDeck sets up a new Battle.net");
    await press("Start");

    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft Classic"]);
    expect(fake.paramsOf("install.run")).toEqual([newRun()]);
    expect(runSteps()[0]).toBe("Create the Battle.net shortcut: Working…");
  });

  test("a Battle.net that already has the chosen client is greyed out and says so, and the first that hasn't is preselected", async () => {
    const { wizard } = wizardOn(withBattleNets([ERA_HOLDER, OWN]));
    await toBattleNetPage(wizard);

    expect(battleNetRows()).toEqual([
      "World of Warcraft · Already has Classic Era",
      "Battle.net · Use the Battle.net you have ✓",
      "Set up a new Battle.net · Installs another Battle.net from Blizzard",
    ]);
    await press("World of Warcraft");
    expect(modal()!.textContent).toContain("3 of 4");
  });

  test("when every Battle.net here already has the client, the new one is preselected", async () => {
    const { wizard, fake, log } = wizardOn(runningWith([ERA_HOLDER]));
    await toBattleNetPage(wizard);

    expect(battleNetRows()).toEqual([
      "World of Warcraft · Already has Classic Era",
      "Set up a new Battle.net · Installs another Battle.net from Blizzard ✓",
    ]);
    expect(rememberedFocus(BATTLE_NET_ROWS)).toBe("new");
    await press("Set up a new Battle.net");
    await press("Next");
    await press("Start");
    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft Classic"]);
    expect(fake.paramsOf("install.run")).toEqual([newRun()]);
  });

  test("a Battle.net with another client can still take this one", async () => {
    const { wizard } = wizardOn(withBattleNets([{ ...ERA_HOLDER, clients: ["wow"] }]));
    await toBattleNetPage(wizard);

    expect(battleNetRows()[0]).toBe("World of Warcraft · Use the Battle.net you have ✓");
  });

  test("a run that ends in the handoff shows the client download's handoff: Open Battle.net starts that Battle.net's shortcut and closes the wizard", async () => {
    const { wizard, fake, log } = wizardOn(runningWith([OWN]));
    await toBattleNetPage(wizard);
    await press("Battle.net");
    await press("Start");

    await engineRun(fake).end("handoff", "form");

    expect(description(startRow("Couldn't start the download")!)).toBe(
      "Open Battle.net and install World of Warcraft there.",
    );
    expect(rememberedFocus("installWow.primary")).toBe("primary");
    await press("Open Battle.net");
    expect(log[log.length - 1]).toBe(`shortcut.start ${OWN.appId}`);
    expect(modal()).toBeNull();
  });

  test("with another WoWDeck download under way, the engine's run ends refused: the start page says so, and B goes back", async () => {
    const { wizard, fake } = wizardOn(runningWith([OWN]));
    await toBattleNetPage(wizard);
    await press("Battle.net");
    fake.answers["install.downloadState"] = {
      download: { ...downloadStates.pausedByPlayer(), versionUid: "wow" },
    };

    await press("Start");
    await engineRun(fake).end("refused", "agent");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(description(startRow("Couldn't start the download")!)).toBe(
      "WoWDeck is already downloading Retail. One download runs at a time.",
    );
    await pressB();
    expect(modal()!.textContent).toContain("3 of 4");
  });

  test("a run whose Battle.net is still removing a cancelled download ends unstarted: the start page says so, and Start can run again (#447)", async () => {
    const { wizard, fake } = wizardOn(runningWith([OWN]));
    await toBattleNetPage(wizard);
    await press("Battle.net");

    await press("Start");
    await engineRun(fake).end("unstarted", "agent", { code: "forget_held", message: "x" });

    expect(modal()!.textContent).toContain("4 of 4");
    expect(description(startRow("Couldn't start the download")!)).toBe(
      "Battle.net is still removing an earlier download. Press Start to try again.",
    );
    await press("Start");
    expect(fake.paramsOf("install.run")).toHaveLength(2);
  });

  test("a run that would have Battle.net carry a cancelled download on, on the wrong drive, starts nothing: the start page and Try again say which drive to put in (#532)", async () => {
    const reason =
      "Battle.net would carry on an unfinished Classic Era download on the wrong drive. Put back the drive it was going to, or take out the one in its place, then try again.";
    const { wizard, fake } = wizardOn(runningWith([OWN]));
    await toBattleNetPage(wizard);
    await press("Battle.net");

    await press("Start");
    await engineRun(fake).end("unstarted", "agent", { code: "another_drive", message: reason });
    expect(description(startRow("Couldn't start the download")!)).toBe(reason);

    await press("Start");
    await engineRun(fake).end("handoff", "form", { code: "patch_unreachable", message: "x" });
    await press("Try again");
    await engineRun(fake).end("unstarted", "agent", { code: "another_drive", message: reason });
    expect(description(startRow("Couldn't try again")!)).toBe(reason);
  });

  test("an engine that didn't take the run says why on the start page, and Start can run again", async () => {
    const { wizard, fake } = wizardOn({
      ...runningWith([OWN]),
      "install.run": new Error("Request install.run timed out"),
    });
    await toBattleNetPage(wizard);
    await press("Battle.net");

    await press("Start");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(startRow("Couldn't start the download")).toBeDefined();
    expect(description(startRow("Couldn't start the download")!)).not.toContain("install.run");
    fake.answers["install.run"] = RUN;
    await press("Start");
    expect(fake.paramsOf("install.run")).toHaveLength(2);
    expect(runSteps()[0]).toBe("Start Blizzard's downloader: Working…");
  });

  test("a run the engine already has under way (busy) is the one the wizard shows", async () => {
    const { wizard, fake } = wizardOn({
      ...runningWith([OWN]),
      "install.run": {
        result: null,
        error: { code: "busy", message: "An install run is under way" },
      },
    });
    await toBattleNetPage(wizard);
    await press("Battle.net");
    // Another wizard started it after this one opened.
    const other = runStates(existingRun(OWN.appId, SD_WOW.folder));
    fake.answers["install.runState"] = { run: other.at("form") };

    await press("Start");

    expect(runSteps()).toEqual([
      "Start Blizzard's downloader: Done",
      "Start downloading Classic Era: Working…",
    ]);
    await emitRun(fake, other.ended("started"));
    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${OWN.appId}`]);
  });
});

describe("reopening Install WoW during the engine's run: the run's state decides the page", () => {
  test("closed during the run and opened again, it shows the step the engine is on, then the game page once the download started", async () => {
    const { wizard, fake } = wizardOn(runningWith([OWN]));
    await toBattleNetPage(wizard);
    await press("Battle.net");
    await press("Start");
    await pressB();
    expect(modal()).toBeNull();
    const run = runStates(existingRun(OWN.appId));
    await emitRun(fake, run.at("form"));
    fake.answers["install.runState"] = { run: run.at("form") };

    await openFromWidget(wizard);

    expect(modal()!.textContent).not.toContain("1 of 3");
    expect(runSteps()).toEqual([
      "Start Blizzard's downloader: Done",
      "Start downloading Classic Era: Working…",
    ]);
    await emitRun(fake, run.ended("started"));
    expect(modal()).toBeNull();
    expect(navigated).toEqual([`/library/app/${OWN.appId}`]);
  });

  test("a wizard opened after a reload mid-run shows the engine's run, named from it, and never a second Start", async () => {
    const run = runStates(existingRun(OWN.appId));
    // The reload took the client list's read with it: only the run names the client.
    const { wizard, fake } = wizardOn({
      ...runningWith([OWN]),
      "install.clients": { result: { clients: [] }, error: null },
      "install.runState": { run: run.first },
    });

    await openFromWidget(wizard);

    expect(runSteps()).toEqual([
      "Start Blizzard's downloader: Working…",
      "Start downloading Classic Era: ",
    ]);
    expect(modal()!.textContent).toContain("Close");
    await emitRun(fake, run.ended("handoff", "agent"));
    expect(description(startRow("Couldn't start the download")!)).toBe(
      "Open Battle.net and install World of Warcraft there.",
    );
    expect(fake.paramsOf("install.run")).toEqual([]);
  });

  test("opened after a run through a card's Battle.net started, the last page still warns about lending the card", async () => {
    const run = runStates(existingRun(2833419657, SD_WOW.folder), true);
    const { wizard } = wizardOn({
      ...ready(),
      "install.runState": { run: run.ended("started") },
      "install.downloadState": { download: downloadStates.downloading() },
    });

    await act(async () => openInstallWowModal({ wizard, show }));

    expect(modal()!.textContent).toContain(FIRST_PLAY);
    expect(modal()!.textContent).toContain(LEND);
  });
});

/**
 * Steam's shortcut API as a fake SteamClient.Apps: every call recorded, and
 * each shortcut saved to `shortcuts.vdf` (what install.shortcut reads) as
 * Steam saves it. `saves` false: Steam takes the setters but saves nothing
 * more. `refusesName`: SetShortcutName throws. The art Steam is given is
 * recorded too.
 */
function fakeSteamShortcuts() {
  const calls: string[] = [];
  const saved = new Map<number, SavedShortcut>();
  const steam = { calls, saved, saves: true, refusesName: false };
  const update = (appId: number, patch: Partial<SavedShortcut>) => {
    if (steam.saves) saved.set(appId, { ...saved.get(appId)!, ...patch });
  };
  const apps: ShortcutApps & ArtworkApps = {
    AddShortcut: async (name, exe, startDir) => {
      calls.push(`AddShortcut ${name}`);
      saved.set(APP_ID, { appId: APP_ID, name, exe, startDir, icon: "", launchOptions: "" });
      return APP_ID;
    },
    SetShortcutName: (appId, name) => {
      calls.push(`SetShortcutName ${appId} ${name}`);
      if (steam.refusesName) throw new Error("refused");
      update(appId, { name });
    },
    SetShortcutExe: (appId, exe) => update(appId, { exe }),
    SetShortcutStartDir: (appId, startDir) => update(appId, { startDir }),
    SpecifyCompatTool: (appId, tool) => void calls.push(`SpecifyCompatTool ${appId} ${tool}`),
    RemoveShortcut: (appId) => {
      calls.push(`RemoveShortcut ${appId}`);
      saved.delete(appId);
    },
    SetCustomArtworkForApp: async (appId, base64) => {
      calls.push(`SetCustomArtworkForApp ${appId} ${base64}`);
    },
    SetShortcutIcon: (appId, path) => {
      calls.push(`SetShortcutIcon ${appId} ${path}`);
      update(appId, { icon: path });
    },
  };
  const answers: Answers = {
    "install.launcher": {
      result: { exe: "/bnet/Battle.net Launcher.exe", startDir: "/bnet", launchOptions: "" },
      error: null,
    },
    "install.shortcut": ({ appId }) => ({ shortcut: saved.get(appId) ?? null }),
  };
  return { steam, apps, answers };
}

/** The branding page's rows: the name, the faction in its own grey text after " · ", and whether it carries the check. */
const brandingRows = () =>
  [...modalContainer.querySelectorAll("div[data-branding]")].map((row) => {
    const faction = row.querySelector("[data-faction]")?.textContent;
    return `${row.querySelector("[data-name]")?.textContent}${faction ? ` · ${faction}` : ""}${row.querySelector("svg") ? " ✓" : ""}`;
  });

/** A on the branding row of `key` (`branding/set`). */
const pressBranding = (key: string) =>
  act(async () =>
    modalContainer
      .querySelector(`div[data-branding="${key}"] > div`)!
      .dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })),
  );

/** The rows #409's catalogue gives, Classic Era's preselection checked. */
const CLASSIC_ERA_PRESELECTED = [
  "World of Warcraft",
  "Mists of Pandaria Classic",
  "World of Warcraft Classic · Alliance ✓",
  "World of Warcraft Classic · Horde",
  "Burning Crusade Anniversary",
  "World of Warcraft: Forever · Alliance",
  "World of Warcraft: Forever · Horde",
  "Battle.net",
];

/** The grid artwork the branding page previews beside its rows; null while there is none. */
const preview = () =>
  modalContainer.querySelector("[data-preview] img")?.getAttribute("src") ?? null;

/** Focus the branding row of `key` (`branding/set`), as the D-pad does. */
const focusBranding = (key: string) =>
  act(async () =>
    modalContainer
      .querySelector(`div[data-branding="${key}"]`)!
      .dispatchEvent(new dom.window.FocusEvent("focusin", { bubbles: true })),
  );

/** Open the wizard over a fake engine and choose Classic Era and ~/Games: the branding page. */
async function toBrandingPage(answers: Answers = running()) {
  const on = wizardOn(answers);
  await toLocation(on.wizard);
  await press(HOME_WOW.folder);
  return on;
}

/**
 * A wizard over the fake Steam, run to Start and pressed: Classic Era into
 * ~/Games, under the branding row `pick` (`branding/set`; else the preselection). `started`:
 * the engine then reports the download started.
 */
async function toStarted(
  answers: Answers = running(),
  { started = true, pick }: { started?: boolean; pick?: string } = {},
) {
  const shortcuts = fakeSteamShortcuts();
  const on = wizardOn({ ...answers, ...shortcuts.answers }, STEAM_EN_US, shortcuts.apps);
  await toLocation(on.wizard);
  await press(HOME_WOW.folder);
  if (pick) await pressBranding(pick);
  else await press("Next");
  await press("Start");
  if (started) await engineRun(on.fake).end("started");
  return { ...on, ...shortcuts };
}

describe("Install WoW names the shortcut after its branding (#408)", () => {
  test("the new shortcut is created under the client's branding, and the engine's run carries it", async () => {
    const { steam, fake } = await toStarted();

    expect(steam.calls.slice(0, 2)).toEqual([
      "AddShortcut World of Warcraft Classic",
      `SetShortcutName ${APP_ID} World of Warcraft Classic`,
    ]);
    expect(steam.saved.get(APP_ID)?.name).toBe("World of Warcraft Classic");
    expect(fake.paramsOf("install.run")[0]?.setup?.branding).toEqual(CLASSIC_ALLIANCE);
  });

  test("the branding page comes before Start for a new Battle.net, the client's preselection checked and focused, its grid artwork beside the rows", async () => {
    await toBrandingPage({ ...running(), ...ARTWORK });

    expect(modal()!.textContent).toContain("3 of 4");
    expect(modal()!.textContent).toContain(BRANDING_PAGE);
    expect(brandingRows()).toEqual(CLASSIC_ERA_PRESELECTED);
    expect(rememberedFocus(BRANDING_ROWS)).toBe("world-of-warcraft-classic/alliance");
    expect(preview()).toBe("data:image/png;base64,world-of-warcraft-classic/alliance/grid");
  });

  test("the preview follows focus; a preview that can't be read says so and changes nothing", async () => {
    const { fake } = await toBrandingPage({ ...running(), ...ARTWORK });

    await focusBranding("battle-net/main");
    expect(preview()).toBe("data:image/png;base64,battle-net/main/grid");

    fake.answers["install.artwork"] = {
      result: null,
      error: { code: "artwork_vanished", message: "gone" },
    };
    await focusBranding("world-of-warcraft-forever/horde");
    await settle();
    expect(preview()).toBeNull();
    expect(modal()!.textContent).toContain("No preview");
    expect(brandingRows()).toEqual(CLASSIC_ERA_PRESELECTED);
  });

  test("A on another branding goes on to Start, which names it; Start creates the shortcut under it", async () => {
    const { fake, log } = await toBrandingPage();

    await press("Battle.net");

    expect(modal()!.textContent).toContain("4 of 4");
    expect(startRow("Battle.net")).toBeDefined();
    await press("Start");
    expect(shortcutLog(log)).toEqual(["shortcut.create Battle.net"]);
    expect(fake.paramsOf("install.run")[0]?.setup?.branding).toEqual({
      branding: "battle-net",
      set: "main",
    });
  });

  test("the other faction of the same branding keeps the name and changes only the set", async () => {
    const { fake, log } = await toBrandingPage();

    await pressBranding("world-of-warcraft-classic/horde");
    expect(description(startRow("World of Warcraft Classic (Horde)")!)).toBe(
      "Name and artwork in your library",
    );
    await press("Start");

    expect(shortcutLog(log)).toEqual(["shortcut.create World of Warcraft Classic"]);
    expect(fake.paramsOf("install.run")).toEqual([
      newRun({ branding: { branding: "world-of-warcraft-classic", set: "horde" } }),
    ]);
  });

  test("B from Start comes back to the branding page with the pick kept; another client forgets it", async () => {
    const { wizard } = await toBrandingPage();
    await pressBranding("world-of-warcraft-classic/horde");

    await pressB();
    expect(brandingRows()[3]).toBe("World of Warcraft Classic · Horde ✓");

    await pressB();
    await pressB();
    await press("Retail");
    expect(wizard.branding()).toEqual({ branding: "world-of-warcraft", set: "main" });
  });

  test("an existing Battle.net never sees the page: its shortcut keeps the player's name", async () => {
    const { wizard, fake, log } = wizardOn(runningWith([OWN]));
    await toBattleNetPage(wizard);
    await press("Battle.net");

    expect(brandingRows()).toEqual([]);
    expect(modal()!.textContent).toContain("4 of 4");
    await press("Start");
    await engineRun(fake).end("started");
    expect(shortcutLog(log)).toEqual([]);
  });
});

describe("Try again and a re-attached run keep the branding (#408)", () => {
  test("Try again after a failed setup creates the shortcut under the same branding", async () => {
    const { wizard, fake, log } = wizardOn(running());
    await toStart(wizard);
    await press("Start");
    await engineRun(fake).end("setupFailed", "installer", {
      code: "installer_failed",
      message: "x",
    });

    await press("Try again");

    expect(log.filter((line) => line.startsWith("shortcut.create"))).toEqual([
      "shortcut.create World of Warcraft Classic",
      "shortcut.create World of Warcraft Classic",
    ]);
    expect(fake.paramsOf("install.run").map((p) => p?.setup?.branding)).toEqual([
      CLASSIC_ALLIANCE,
      CLASSIC_ALLIANCE,
    ]);
  });

  /** The engine's run after a reload, its shortcut created under Classic's Horde set. */
  const HORDE_RUN = runStates(
    newRun({ branding: { branding: "world-of-warcraft-classic", set: "horde" } }),
  );

  test("a run re-attached after a reload keeps its set: the shortcut gets that set's art once the download started", async () => {
    const { wizard, fake, log } = wizardOn({
      ...running(),
      "install.runState": { run: HORDE_RUN.at("setup") },
    });
    await openFromWidget(wizard);
    await emitRun(fake, HORDE_RUN.ended("started"));

    expect(shortcutLog(log)).toEqual([
      `shortcut.artwork ${APP_ID} world-of-warcraft-classic/horde`,
    ]);
  });

  test("a re-attached run whose setup fails: Try again creates the shortcut under the run's branding and set", async () => {
    const { wizard, fake, log } = wizardOn({
      ...running(),
      "install.runState": { run: HORDE_RUN.at("setup") },
    });
    await openFromWidget(wizard);
    await emitRun(
      fake,
      HORDE_RUN.ended("setupFailed", "setup", { code: "setup_failed", message: "x" }),
    );
    fake.answers["install.runState"] = { run: null };

    await press("Try again");

    expect(log.filter((line) => line.startsWith("shortcut.create"))).toEqual([
      "shortcut.create World of Warcraft Classic",
    ]);
    expect(fake.paramsOf("install.run")[0]?.setup?.branding).toEqual({
      branding: "world-of-warcraft-classic",
      set: "horde",
    });
  });
});

/**
 * install.artwork answering every slot: the image's bytes name the set and
 * slot. install.icon saves each shortcut's icon under a path naming its set.
 */
const ARTWORK: Answers = {
  "install.artwork": ({ branding, slot }) => ({
    result: {
      image: { slot, format: "png", base64: `${branding.branding}/${branding.set}/${slot}` },
    },
    error: null,
  }),
  "install.icon": ({ appId, branding }) => ({
    result: { path: `/grid/${appId}_icon.png#${branding.branding}/${branding.set}` },
    error: null,
  }),
};

/** The art Steam was given, as "<appid> <set's bytes>", in the order it was set. */
const artworkSet = (calls: string[]) =>
  calls
    .filter((call) => call.startsWith("SetCustomArtworkForApp"))
    .map((call) => call.replace("SetCustomArtworkForApp ", ""));

describe("Install WoW fills the shortcut's art from its branding's set (#410)", () => {
  test("once the download started, the shortcut gets its set's grid, wide grid, hero, logo and icon", async () => {
    const { steam, fake } = await toStarted({ ...running(), ...ARTWORK });

    expect(artworkSet(steam.calls)).toEqual([
      `${APP_ID} world-of-warcraft-classic/alliance/grid`,
      `${APP_ID} world-of-warcraft-classic/alliance/wideGrid`,
      `${APP_ID} world-of-warcraft-classic/alliance/hero`,
      `${APP_ID} world-of-warcraft-classic/alliance/logo`,
    ]);
    expect(fake.paramsOf("install.icon")).toEqual([
      { appId: APP_ID, branding: { branding: "world-of-warcraft-classic", set: "alliance" } },
    ]);
    expect(steam.saved.get(APP_ID)?.icon).toBe(
      `/grid/${APP_ID}_icon.png#world-of-warcraft-classic/alliance`,
    );
  });

  test("no art before the download started: only the branding page's own art was read", async () => {
    const { steam, fake } = await toStarted({ ...running(), ...ARTWORK }, { started: false });

    // The branding page's own art only: icons, the banner's hero and logo, the capsule. No wide grid, which only the shortcut takes.
    expect(new Set(fake.paramsOf("install.artwork").map((asked) => asked?.slot))).toEqual(
      new Set(["icon", "hero", "logo", "grid"]),
    );
    expect(fake.paramsOf("install.icon")).toEqual([]);
    expect(artworkSet(steam.calls)).toEqual([]);
  });

  test("the other faction gets that faction's art, and Battle.net's branding Battle.net's", async () => {
    const horde = await toStarted(
      { ...running(), ...ARTWORK },
      { pick: "world-of-warcraft-classic/horde" },
    );
    expect(artworkSet(horde.steam.calls)).toEqual([
      `${APP_ID} world-of-warcraft-classic/horde/grid`,
      `${APP_ID} world-of-warcraft-classic/horde/wideGrid`,
      `${APP_ID} world-of-warcraft-classic/horde/hero`,
      `${APP_ID} world-of-warcraft-classic/horde/logo`,
    ]);
    await act(async () => root.unmount());
    root = createRoot(container);

    const battleNet = await toStarted({ ...running(), ...ARTWORK }, { pick: "battle-net/main" });
    expect(battleNet.steam.saved.get(APP_ID)?.name).toBe("Battle.net");
    expect(artworkSet(battleNet.steam.calls)[0]).toBe(`${APP_ID} battle-net/main/grid`);
  });

  test("art that fails keeps Steam's default and never touches the download or the game page", async () => {
    const { steam, log } = await toStarted({
      ...running(),
      "install.artwork": ({ slot }) =>
        slot === "hero"
          ? { result: null, error: { code: "artwork_vanished", message: "gone" } }
          : { result: { image: { slot, format: "png", base64: slot } }, error: null },
    });
    await settle();

    expect(artworkSet(steam.calls)).toEqual([
      `${APP_ID} grid`,
      `${APP_ID} wideGrid`,
      `${APP_ID} logo`,
    ]);
    expect(navigated).toEqual([`/library/app/${APP_ID}`]);
    expect(log.some((line) => /install\.(cancel|pause|agentStop)/.test(line))).toBe(false);
  });

  test("an existing Battle.net gets no art: no download, no Steam call", async () => {
    const steamCalls: string[] = [];
    const { wizard, fake } = wizardOn(
      { ...runningWith([OWN]), ...ARTWORK },
      STEAM_EN_US,
      recordingSteamApps(steamCalls),
    );
    await toBattleNetPage(wizard);
    await press("Battle.net");

    await press("Start");
    await engineRun(fake).end("started");

    expect(fake.paramsOf("install.artwork")).toEqual([]);
    expect(fake.paramsOf("install.icon")).toEqual([]);
    expect(steamCalls).toEqual([]);
  });
});
