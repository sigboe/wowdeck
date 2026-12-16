/// <reference types="bun-types" />
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { deckyUiStub } from "./deckyUiStub";
import type { ProviderInfo } from "./types";
import type { ForeverWowCraftState } from "../backend/src/api/contracts";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";

/**
 * ForeverWowCraft's row in Options' Helpers section and its consent dialog
 * (#474): off by default; turning it on before consent opens the dialog,
 * whose Accept turns it on and whose Cancel or B leaves it off; once agreed,
 * off and on again asks nothing. The dialog's body is text with no focus
 * stops; Y opens ForeverWowCraft's privacy policy from its footer and from
 * the row, named in the bottom bar.
 */

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  openFilePicker: () => {},
  FileSelectionType: { FILE: 0, FOLDER: 1 },
}));

const opened: string[] = [];
let modal: ReactElement | null = null;
let modalClosed = false;

/** Y's action and legend, rendered as a hidden test handle on a focus target. */
type Legend = { onOptionsButton?: () => void; onOptionsActionDescription?: string };
const yHandle = ({ onOptionsButton, onOptionsActionDescription }: Legend) =>
  onOptionsButton && (
    <button data-y="" hidden onClick={onOptionsButton}>
      {onOptionsActionDescription}
    </button>
  );

mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: { Decky: 999 },
  Navigation: {
    NavigateToExternalWeb: (url: string) => opened.push(url),
    NavigateBack: () => {},
  },
  // B on the dialog: ModalRoot's onCancel, as a hidden test handle.
  ModalRoot: ({ children, onCancel }: { children: ReactNode; onCancel?: () => void }) => (
    <div data-modal="">
      <button data-b="" hidden onClick={onCancel} />
      {children}
    </div>
  ),
  Focusable: ({ children, ...legend }: Legend & { children: ReactNode }) => (
    <div>
      {children}
      {yHandle(legend)}
    </div>
  ),
  Field: ({
    label,
    description,
    onClick,
    children,
    ...legend
  }: Legend & {
    label?: ReactNode;
    description?: ReactNode;
    onClick?: () => void;
    children?: ReactNode;
  }) => (
    <div data-row={typeof label === "string" ? label : undefined} onClick={onClick}>
      <b>{label}</b>
      <i>{description}</i>
      {children}
      {yHandle(legend)}
    </div>
  ),
  DialogButton: ({
    children,
    disabled,
    onClick,
    ...legend
  }: Legend & { children?: ReactNode; disabled?: boolean; onClick?: () => void }) => (
    <span data-dialog-button={String(children)}>
      <button disabled={disabled} onClick={onClick}>
        {children}
      </button>
      {yHandle(legend)}
    </span>
  ),
  ToggleField: ({
    label,
    description,
    checked,
    onChange,
  }: {
    label?: ReactNode;
    description?: ReactNode;
    checked?: boolean;
    onChange?: (on: boolean) => void;
  }) => (
    <button
      role="switch"
      className="Focusable"
      aria-checked={checked ?? false}
      onClick={() => onChange?.(!checked)}
    >
      {label}
      <small>{description}</small>
    </button>
  ),
  showModal: (element: ReactElement) => {
    modal = element;
    modalClosed = false;
    return {
      Close: () => {
        modalClosed = true;
      },
    };
  },
}));

const fwcSource = (o: Partial<ProviderInfo> = {}): ProviderInfo => ({
  id: "ForeverWowCraft",
  name: "ForeverWowCraft",
  enabled: false,
  available: false,
  requiresApiKey: false,
  configured: false,
  allowEdit: true,
  catalogSearch: false,
  discovers: false,
  ...o,
});

let engineProviders: ProviderInfo[] = [];
let consented = false;
const fwcState = (): ForeverWowCraftState => ({
  consented,
  client: "noForever",
  scanner: null,
  oldScanner: null,
  routes: null,
  scans: null,
  identity: false,
});
const fake = createFakeEngine({
  "providers.list": () => ({ providers: engineProviders }),
  "providers.setEnabled": ({ providerId, enabled }) => {
    engineProviders = engineProviders.map((p) => (p.id === providerId ? { ...p, enabled } : p));
    return { providers: engineProviders };
  },
  "tradeskillmaster.status": { state: "off", account: null },
  "foreverwowcraft.state": fwcState,
  "foreverwowcraft.acceptConsent": () => {
    consented = true;
    engineProviders = engineProviders.map((p) =>
      p.id === "ForeverWowCraft" ? { ...p, enabled: true, available: true, configured: true } : p,
    );
    return { providers: engineProviders };
  },
});
connectEngine(fake);

const dom = new JSDOM('<div id="root"></div><div id="modal"></div>');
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
const { HelpersSection } = await import("./components/settings/HelpersSection");
const { sourcesStore } = await import("./sourcesStore");
const { FWC_PRIVACY_LABEL, FWC_PRIVACY_URL } =
  await import("./components/settings/ForeverWowCraftConsentModal");

function Helpers() {
  const { providers } = useSyncExternalStore(sourcesStore.subscribe, sourcesStore.get);
  return <HelpersSection providers={providers} />;
}

let root: Root;
let modalRoot: Root | null = null;
afterAll(() => {
  env.window = old.window;
  env.document = old.document;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});
beforeEach(() => {
  fake.calls.length = 0;
  opened.length = 0;
  modal = null;
  consented = false;
  sourcesStore.reset();
  root = createRoot(doc.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  if (modalRoot) {
    const r = modalRoot;
    await act(async () => r.unmount());
    modalRoot = null;
  }
});

async function show(providers: ProviderInfo[]) {
  engineProviders = providers;
  await sourcesStore.load();
  await act(async () => root.render(<Helpers />));
}
const toggle = () =>
  [...doc.querySelectorAll<HTMLElement>("#root [role=switch]")].find((t) =>
    t.textContent?.startsWith("ForeverWowCraft"),
  )!;
const flip = async () => {
  await act(async () => toggle().click());
  if (modal) {
    modalRoot = createRoot(doc.getElementById("modal")!);
    const r = modalRoot;
    await act(async () => r.render(modal!));
  }
};
const inModal = (selector: string) => doc.querySelector<HTMLElement>(`#modal ${selector}`);
const footerButton = (text: string) =>
  inModal(`[data-dialog-button="${text}"] button:not([data-y])`)!;
const methods = () => fake.calls.map((c) => c.method);

describe("ForeverWowCraft's row in Helpers", () => {
  test("is listed in Helpers, off by default, saying what turning it on brings", async () => {
    await show([fwcSource()]);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().textContent).toContain(
      "Turn on for profession routes on World of Warcraft: Forever",
    );
  });

  test("turning it on before consent opens the dialog and leaves it off", async () => {
    await show([fwcSource()]);
    await flip();
    expect(modal).not.toBeNull();
    expect(methods()).not.toContain("providers.setEnabled");
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  test("turning it off and on again after consenting asks nothing", async () => {
    consented = true;
    await show([fwcSource({ enabled: true, available: true, configured: true })]);
    await flip();
    expect(fake.paramsOf("providers.setEnabled")).toEqual([
      { providerId: "ForeverWowCraft", enabled: false },
    ]);
    await flip();
    expect(modal).toBeNull();
    expect(fake.paramsOf("providers.setEnabled")).toEqual([
      { providerId: "ForeverWowCraft", enabled: false },
      { providerId: "ForeverWowCraft", enabled: true },
    ]);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  for (const agreed of [false, true]) {
    test(`Y opens ForeverWowCraft's privacy policy from the row (${agreed ? "after" : "before"} consent)`, async () => {
      consented = agreed;
      await show([fwcSource({ enabled: agreed, available: agreed, configured: agreed })]);
      const y = doc.querySelector<HTMLElement>("#root [data-y]")!;
      expect(y.textContent).toBe(FWC_PRIVACY_LABEL);
      await act(async () => y.click());
      expect(opened).toEqual([FWC_PRIVACY_URL]);
      expect(modal).toBeNull();
    });
  }
});

describe("the consent dialog", () => {
  test("says what is sent, what comes back, what is never sent, and what turning off means", async () => {
    await show([fwcSource()]);
    await flip();
    const text = inModal("[data-modal]")!.textContent!;
    for (const part of [
      "Turn on ForeverWowCraft?",
      "ForeverWowCraft Helper",
      "WoWDeck does the same job",
      "Turning this off stops sending. What was sent stays with the project.",
      "ForeverWowCraft's privacy policy",
      "foreverwowcraft.com/privacy",
    ]) {
      expect(text).toContain(part);
    }
    const bullets = [...doc.querySelectorAll("#modal li")].map((li) => li.textContent);
    expect(bullets).toEqual([
      "Auction prices from the scans you save in game",
      "The merchants and trainers you visit, with where your character stood",
      "Recipe colours and realm names",
      "Routes and prices for your auction houses",
      "The lists of items to scan, and when each auction house was last scanned",
      "Character names, account name, gold, bags, bank, mail, chat and guild",
    ]);
  });

  test("the body is text to read: no rows to move focus to", async () => {
    await show([fwcSource()]);
    await flip();
    expect(doc.querySelectorAll("#modal [data-row]").length).toBe(0);
  });

  test("Accept turns ForeverWowCraft on and closes", async () => {
    await show([fwcSource()]);
    await flip();
    await act(async () => footerButton("Accept").click());
    expect(methods()).toContain("foreverwowcraft.acceptConsent");
    expect(modalClosed).toBe(true);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  test("Cancel leaves it off and agrees to nothing", async () => {
    await show([fwcSource()]);
    await flip();
    await act(async () => footerButton("Cancel").click());
    expect(modalClosed).toBe(true);
    expect(methods()).not.toContain("foreverwowcraft.acceptConsent");
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  test("B leaves it off and agrees to nothing", async () => {
    await show([fwcSource()]);
    await flip();
    await act(async () => inModal("[data-b]")!.click());
    expect(modalClosed).toBe(true);
    expect(methods()).not.toContain("foreverwowcraft.acceptConsent");
  });

  test("the privacy address is a touch target that opens the page", async () => {
    await show([fwcSource()]);
    await flip();
    await act(async () => inModal('[role="link"]')!.click());
    expect(opened).toEqual([FWC_PRIVACY_URL]);
    expect(FWC_PRIVACY_URL).toBe("https://www.foreverwowcraft.com/privacy");
  });

  test("Y opens the privacy policy from both footer buttons, named in the bottom bar", async () => {
    await show([fwcSource()]);
    await flip();
    const handles = [...doc.querySelectorAll<HTMLElement>("#modal [data-dialog-button] [data-y]")];
    expect(handles.length).toBe(2);
    expect(handles.every((h) => h.textContent === FWC_PRIVACY_LABEL)).toBe(true);
    await act(async () => inModal('[data-dialog-button="Accept"] [data-y]')!.click());
    expect(opened).toEqual([FWC_PRIVACY_URL]);
    expect(methods()).not.toContain("foreverwowcraft.acceptConsent");
  });
});
