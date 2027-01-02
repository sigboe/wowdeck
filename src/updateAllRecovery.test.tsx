/**
 * My Addons' Update all while the active installation needs recovery (#544):
 * with other installations it stays reachable for ≡, looks switched off, and
 * A says why it does nothing. InstalledView over the real addon session and
 * the typed fake engine.
 */
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, type CSSProperties, type ReactNode, type Ref, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { Addon, Installation } from "./types";
import { createAddonSession, listRefreshing, type AddonSession } from "./addonSession";
import { connectEngine, engine } from "./engineLink";
import { createFakeEngine, type FakeEngine } from "./testSupport/fakeEngine";

// Steam's rule for a switched-off button (sp.css, 2026-10-27), without its hashed class.
const dom = new JSDOM(
  `<style>button.DialogButton.Disabled { opacity: .4; pointer-events: none }</style>
   <div id="root"></div>`,
  { pretendToBeVisual: true },
);
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

let toasts: { title: string; body: string }[] = [];
mock.module("@decky/api", () => ({
  toaster: {
    toast: ({ title, body }: { title: string; body: string }) => toasts.push({ title, body }),
  },
}));

// As Steam's own (sp.js, 2026-10-27): `disabled` adds a class and drops the
// click, while the other controller buttons keep working. ≡ is a context menu here.
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  DialogButton: (p: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
    disabled?: boolean;
    onClick?: () => void;
    onMenuButton?: () => void;
    onMenuActionDescription?: string;
    "aria-label"?: string;
    ref?: Ref<HTMLButtonElement>;
  }) => (
    <button
      ref={p.ref}
      className={["DialogButton", p.className, p.disabled && "Disabled"].filter(Boolean).join(" ")}
      style={p.style}
      aria-label={p["aria-label"]}
      title={p.onMenuActionDescription}
      onClick={p.disabled ? undefined : p.onClick}
      onContextMenu={p.onMenuButton}
    >
      {p.children}
    </button>
  ),
}));

const newSession = () =>
  createAddonSession({
    rpc: engine.rpc,
    toast: () => {},
    toastError: () => {},
    autoUpdateOn: () => false,
  });
let session = newSession();
mock.module("./session", () => ({
  activeInstallationId: () => session.get().selectedId ?? "",
  addonSession: new Proxy({}, { get: (_, key) => session[key as keyof AddonSession] }),
}));

const { InstalledView } = await import("./components/InstalledView");

const retail = { id: "i1", displayName: "Retail", selected: true } as Installation;
const classic = { id: "i2", displayName: "Classic", selected: false } as Installation;
const details = { id: "a1", name: "Details", providerId: "Curse", externalId: "1" } as Addon;
const outdated = { ...details, updateAvailable: true, latestVersion: "2" } as Addon;

let fake: FakeEngine;
let close = async () => {};

function View() {
  const state = useSyncExternalStore(session.subscribe, session.get);
  return (
    <InstalledView
      addons={state.addons}
      loading={listRefreshing(state)}
      restoreRows={false}
      multipleInstallations={state.installations.length > 1}
    />
  );
}

/** My Addons on Retail, which needs recovery or not, with these addons. */
async function open(
  recovery: "ready" | "recoveryRequired",
  installations: Installation[],
  addons: Addon[] = [outdated],
) {
  fake.answers = {
    "installations.recoveryStatus": {
      installations: [{ installationId: "i1", status: recovery }],
      stateFile: { status: "readable" },
    },
    "installations.list": { installations },
    "addons.list": { addons },
  };
  await act(async () => void (await session.reloadAll()));
}

beforeEach(async () => {
  toasts = [];
  fake = createFakeEngine();
  const disconnect = connectEngine(fake);
  session = newSession();
  const root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => root.render(<View />));
  close = async () => {
    await act(async () => root.unmount());
    disconnect();
  };
});
afterEach(() => close());

const updateAll = () =>
  [...dom.window.document.querySelectorAll("button")].find((b) =>
    /^(Update all|All up to date)/.test(b.textContent!),
  )!;
const pressA = () => act(async () => updateAll().click());
const pressMenu = () =>
  act(
    async () =>
      void updateAll().dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true })),
  );
const look = () => dom.window.getComputedStyle(updateAll());
const NOTE = "This installation needs recovery before its addons can change.";

test("with other installations, A says the installation needs recovery and updates nothing", async () => {
  await open("recoveryRequired", [retail, classic]);
  await pressA();
  expect(toasts).toEqual([{ title: "Couldn't update addons", body: NOTE }]);
  expect(fake.paramsOf("addons.updateAll")).toEqual([]);
});

test("it looks switched off, and a tap still reaches it", async () => {
  await open("recoveryRequired", [retail, classic]);
  expect(look().opacity).toBe("0.4");
  expect(look().pointerEvents).toBe("auto");
});

test("A says so with nothing to update too", async () => {
  await open("recoveryRequired", [retail, classic], [details]);
  expect(look().opacity).toBe("0.4");
  await pressA();
  expect(toasts.map((t) => t.body)).toEqual([NOTE]);
});

test("≡ still updates every installation", async () => {
  await open("recoveryRequired", [retail, classic]);
  expect(updateAll().title).toBe("Update all installations");
  await pressMenu();
  expect(fake.paramsOf("addons.updateAll")).toEqual([{ allInstallations: true }]);
  expect(toasts).toEqual([]);
});

test("with one installation it is disabled and A does nothing", async () => {
  await open("recoveryRequired", [retail]);
  expect(look().opacity).toBe("0.4");
  await pressA();
  await pressMenu();
  expect(toasts).toEqual([]);
  expect(fake.paramsOf("addons.updateAll")).toEqual([]);
});

test("without recovery, A updates this installation", async () => {
  await open("ready", [retail, classic]);
  expect(updateAll().classList.contains("Disabled")).toBe(false);
  await pressA();
  expect(fake.paramsOf("addons.updateAll")).toEqual([{ installationId: "i1" }]);
  expect(toasts).toEqual([]);
});

test("without recovery, ≡ updates every installation", async () => {
  await open("ready", [retail, classic]);
  await pressMenu();
  expect(fake.paramsOf("addons.updateAll")).toEqual([{ allInstallations: true }]);
});
