/// <reference types="bun-types" />
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, type ReactElement, type ReactNode, type Ref } from "react";
import type { Root } from "react-dom/client";
import { deckyUiStub } from "./deckyUiStub";
import type { Addon } from "./types";
import type { AddonOperation, ForeverWowCraftState } from "../backend/src/api/contracts";
import { connectEngine } from "./engineLink";
import { createFakeEngine, settle } from "./testSupport/fakeEngine";

/**
 * Focus in the Scanner view once its scanner work settles (#479): Install,
 * Update and Replace go away when they're done, so focus moves to the
 * scanner row instead of landing on nothing (DEVICE 2026-12-15). A failure
 * keeps its button and focus stays on it; a player who moved on while the
 * work ran stays where they went.
 */

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  openFilePicker: () => {},
  FileSelectionType: { FILE: 0, FOLDER: 1 },
}));

type FocusProps = { ref?: Ref<HTMLDivElement>; onGamepadFocus?: () => void };
const setRef = (ref: Ref<HTMLDivElement> | undefined, el: HTMLDivElement | null) => {
  if (typeof ref === "function") ref(el);
  else if (ref) (ref as { current: HTMLDivElement | null }).current = el;
};
let modal:
  { element: ReactElement<{ onOK(): void }>; options?: { fnOnClose?: () => void } } | undefined;
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: { Decky: 999 },
  Navigation: { OpenQuickAccessMenu: () => {} },
  // A group: no focus stop of its own; Steam reports focus inside it.
  Focusable: ({ children, ref, onGamepadFocus }: FocusProps & { children?: ReactNode }) => (
    <div ref={(el) => setRef(ref, el)} onFocus={onGamepadFocus}>
      {children}
    </div>
  ),
  // A focusable Field is itself a focus stop.
  Field: (p: Parameters<typeof deckyUiStub.Field>[0] & FocusProps & { focusable?: boolean }) =>
    p.focusable ? (
      <div
        className="Focusable"
        tabIndex={-1}
        ref={(el) => setRef(p.ref, el)}
        onFocus={p.onGamepadFocus}
      >
        {deckyUiStub.Field(p)}
      </div>
    ) : (
      deckyUiStub.Field(p)
    ),
  // Steam's disabled ButtonItem is no focus stop.
  ButtonItem: (p: Parameters<typeof deckyUiStub.ButtonItem>[0]) => (
    <div className="Focusable" tabIndex={p.disabled ? undefined : -1}>
      {deckyUiStub.ButtonItem(p)}
    </div>
  ),
  showModal: (
    element: ReactElement<{ onOK(): void }>,
    _parent: unknown,
    options?: { fnOnClose?: () => void },
  ) => {
    modal = { element, options };
    return { Close: () => {} };
  },
}));

const scanner = (o: Partial<Addon> = {}) =>
  ({
    id: "scanner-1",
    installationId: "forever",
    folderName: "ForeverWowCraftScanner",
    name: "ForeverWowCraftScanner",
    providerId: "ForeverWowCraft",
    version: "1.8.11",
    updateAvailable: false,
    availableVersion: null,
    ...o,
  }) as Addon;
const notInstalled: ForeverWowCraftState = {
  consented: true,
  client: "forever",
  scanner: null,
  oldScanner: null,
  routes: null,
  scans: null,
  identity: false,
};
const installed: ForeverWowCraftState = { ...notInstalled, scanner: scanner() };

let state: ForeverWowCraftState = notInstalled;
let status: AddonOperation["operation"]["status"] = "installed";
/** Holds the install or update open until released. */
let hold: Promise<void> | undefined;
const answer = (operationId: string) =>
  (hold ?? Promise.resolve()).then(() => ({
    addon: scanner(),
    operation: { operationId, addonId: "scanner-1", status, error: null },
  }));
connectEngine(
  createFakeEngine({
    "foreverwowcraft.state": () => state,
    "addons.install": () => answer("1"),
    "addons.update": () => answer("2"),
    "foreverwowcraft.replaceOldScanner": () => ({ backupFileName: "WTF-backup.zip", carried: 2 }),
  }),
);

const dom = new JSDOM('<div id="root"></div>');
const doc = dom.window.document;
const env = globalThis as unknown as {
  window?: unknown;
  document?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const old = { window: env.window, document: env.document };
env.window = dom.window;
env.document = doc;
env.IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = await import("react-dom/client");
const { FwcDestination } = await import("./components/FwcDestination");
const { fwcModule, resetFwcScannerWork } = await import("./fwcReads");
const { resetFocusMemory } = await import("./focusMemory");

let root: Root;
afterAll(() => {
  env.window = old.window;
  env.document = old.document;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});
beforeEach(() => {
  modal = undefined;
  status = "installed";
  hold = undefined;
  fwcModule.state.invalidate();
  for (const key of ["", "forever"]) fwcModule.state.forget(key);
  resetFwcScannerWork();
  resetFocusMemory();
  root = createRoot(doc.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

async function show(answer: ForeverWowCraftState) {
  state = answer;
  await act(async () => root.render(<FwcDestination installationId="forever" />));
  await act(settle);
}
const button = (label: string) =>
  [...doc.querySelectorAll<HTMLButtonElement>("#root button")].find(
    (b) => b.textContent === label,
  ) ?? null;
/** Focus a button's focus stop, as the D-pad does. */
const focusButton = (label: string) => button(label)!.closest<HTMLElement>(".Focusable")!.focus();
/** Focus a focusable Field by its label. */
const focusRow = (label: string) =>
  [...doc.querySelectorAll<HTMLElement>("#root .Focusable")]
    .find((el) => el.querySelector("b")?.textContent === label)!
    .focus();
/** The focused stop's label, or what's focused when it has none. */
const focused = () => {
  const el = doc.activeElement;
  if (!el || el === doc.body) return "<nothing>";
  return el.querySelector("b")?.textContent || el.textContent || "<nothing>";
};

describe("focus once the scanner work settles", () => {
  test("Install, once done, leaves focus on the scanner row", async () => {
    await show(notInstalled);
    focusButton("Install");
    state = installed;
    await act(async () => button("Install")!.click());
    await act(settle);
    expect(button("Install")).toBeNull();
    expect(focused()).toBe("ForeverWowCraftScanner");
  });

  test("Update, once done, leaves focus on the scanner row", async () => {
    await show({
      ...notInstalled,
      scanner: scanner({ updateAvailable: true, availableVersion: "1.8.12" }),
    });
    focusButton("Update");
    state = { ...notInstalled, scanner: scanner({ version: "1.8.12" }) };
    status = "updated";
    await act(async () => button("Update")!.click());
    await act(settle);
    expect(button("Update")).toBeNull();
    expect(focused()).toBe("ForeverWowCraftScanner");
  });

  test("Replace, once done, leaves focus on the scanner row", async () => {
    await show({ ...notInstalled, oldScanner: { version: "1.7.0" } });
    focusButton("Replace");
    await act(async () => button("Replace")!.click());
    state = installed;
    await act(async () => modal!.element.props.onOK());
    await act(async () => modal!.options!.fnOnClose!());
    await act(settle);
    expect(button("Replace")).toBeNull();
    expect(focused()).toBe("ForeverWowCraftScanner");
  });

  test("a failed install keeps focus on Install", async () => {
    await show(notInstalled);
    focusButton("Install");
    status = "failed";
    await act(async () => button("Install")!.click());
    await act(settle);
    expect(focused()).toBe("Install");
  });

  test("a player who moved on while it ran stays where they went", async () => {
    const routes = { lookedAt: null, houses: [], problem: null };
    await show({
      ...installed,
      scanner: scanner({ updateAvailable: true, availableVersion: "1.8.12" }),
      routes,
    });
    focusButton("Update");
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    await act(async () => button("Update")!.click());
    focusRow("Routes");
    state = { ...installed, scanner: scanner({ version: "1.8.12" }), routes };
    status = "updated";
    await act(async () => release());
    await act(settle);
    expect(button("Update")).toBeNull();
    expect(focused()).toBe("Routes");
  });
});
