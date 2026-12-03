import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { InstallableClient } from "../backend/src/api/contracts";
import { createFakeEngine, engineFailure, type Answers } from "./testSupport/fakeEngine";
import { createManualClock } from "./testSupport/manualClock";

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  FileSelectionType: { FOLDER: 1 },
  openFilePicker: () => {},
}));
type CancelProps = { children?: ReactNode; onCancelButton?: () => void };
// B is Escape (recipe R8). It goes up Steam's nav tree from the focused row:
// the first node with onCancelButton takes it; otherwise ModalRoot runs its
// onCancel and closes the modal (DEVICE kaptan 2026-12-03).
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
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
const { rememberedFocus, forgetFocus } = await import("./focusMemory");
const { QAM_VIEW } = await import("./qamState");
const { CLIENT_ROWS } = await import("./components/InstallWowModal");

let dom: JSDOM;
let root: Root;
let container: HTMLElement;
/** Where showModal puts the modal: Steam draws it outside the QAM panel. */
let modalRoot: Root | null;
let modalContainer: HTMLElement;
const env = globalThis as { window?: unknown; document?: unknown };
const old = { window: env.window, document: env.document };

beforeEach(() => {
  dom = new JSDOM('<div id="root"></div>');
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
});

afterEach(async () => {
  await act(async () => root.unmount());
  await act(async () => modalRoot?.unmount());
  Object.assign(globalThis, old);
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  dom.window.close();
});

function wizardOn(answers: Answers) {
  const fake = createFakeEngine(answers);
  const wizard = createInstallWow({ rpc: fake.rpc, clock: createManualClock() });
  return { fake, wizard };
}

const buttons = () => [...container.querySelectorAll("button")].map((b) => b.textContent);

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
        installWow={{ wizard, show }}
      />,
    ),
  );
}

describe("Install WoW in the Find WoW widget", () => {
  test("shows Install WoW below Add WoW folder while there is no installation", async () => {
    const { wizard } = wizardOn({ "install.available": { available: true } });
    await renderWidget(wizard);

    expect(buttons()).toEqual(["Find WoW", "Add WoW folder", "Install WoW"]);
  });

  test("hides Install WoW on DroidDeck, when the availability read fails, and with an installation", async () => {
    const droidDeck = wizardOn({ "install.available": { available: false } });
    await renderWidget(droidDeck.wizard);
    expect(buttons()).toEqual(["Find WoW", "Add WoW folder"]);

    const failed = wizardOn({ "install.available": engineFailure("lost") });
    await renderWidget(failed.wizard);
    expect(buttons()).toEqual(["Find WoW", "Add WoW folder"]);

    const deck = wizardOn({ "install.available": { available: true } });
    await renderWidget(deck.wizard, 1);
    expect(buttons()).toEqual([]);
  });
});

const RETAIL: InstallableClient = {
  versionUid: "wow",
  patchProduct: "wow",
  folder: "_retail_",
  name: "Retail",
};
const CLASSIC_ERA: InstallableClient = {
  versionUid: "wow_classic_era",
  patchProduct: "wow_classic_era",
  folder: "_classic_era_",
  name: "Classic Era",
};
const FOREVER: InstallableClient = {
  versionUid: "wow_classic_titan",
  patchProduct: "wowf",
  folder: "_classic_titan_",
  name: "Forever",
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

/** A on the modal's row labelled `label`. */
const press = (label: string) =>
  act(async () =>
    [...modalContainer.querySelectorAll("div")]
      .find((d) => d.querySelector(":scope > b")?.textContent === label)!
      .dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })),
  );

async function openFromWidget(wizard: ReturnType<typeof createInstallWow>): Promise<void> {
  await renderWidget(wizard);
  const install = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Install WoW",
  )!;
  await act(async () => install.click());
}

describe("Install WoW's client page", () => {
  test("lists the live clients in the engine's order, the first preselected, under step 1 of 3", async () => {
    const { wizard } = wizardOn(live([RETAIL, CLASSIC_ERA, FOREVER]));
    await openFromWidget(wizard);

    expect(modal()).not.toBeNull();
    expect(modal()!.textContent).toContain("1 of 3");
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
    expect(modal()!.textContent).toContain("2 of 3");
    expect(clientRows()).toEqual([]);

    await pressB();
    expect(modal()!.textContent).toContain("1 of 3");
    expect(clientRows()).toEqual(["Retail", "Classic Era ✓", "Forever"]);
    // Focus goes back to the chosen client, not the first row (S21).
    expect(rememberedFocus(CLIENT_ROWS)).toBe("wow_classic_era");
  });

  test("B on the first page closes the wizard and focus goes back to Install WoW", async () => {
    const { wizard } = wizardOn(live([RETAIL, CLASSIC_ERA]));
    forgetFocus(QAM_VIEW.installed);
    await openFromWidget(wizard);

    await pressB();

    expect(modal()).toBeNull();
    expect(rememberedFocus(QAM_VIEW.installed)).toBe("installWow");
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

    expect(modal()!.textContent).toContain("1 of 3");
    expect(clientRows()).toEqual(["Retail ✓", "Classic Era"]);
    expect(fake.paramsOf("install.clients")).toHaveLength(2);
  });
});
