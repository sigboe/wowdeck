/**
 * What has focus the first time a tab opens after WoWDeck loads, when no row
 * is remembered yet (#554). My Addons and Options over the real addon
 * session and the typed fake engine; Steam's focus is testSupport/steamFocus.ts.
 */
import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { act, type ReactNode, type Ref, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { Addon, Installation } from "./types";
import { createAddonSession, listRefreshing, type AddonSession } from "./addonSession";
import { connectEngine, engine } from "./engineLink";
import { createFakeEngine, type FakeEngine } from "./testSupport/fakeEngine";
import { createSteamFocus, type SteamFocus } from "./testSupport/steamFocus";

const dom = new JSDOM("", { pretendToBeVisual: true });
const doc = dom.window.document;
Object.assign(globalThis, {
  window: dom.window,
  document: doc,
  IS_REACT_ACT_ENVIRONMENT: true,
});

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  FileSelectionType: { FILE: 0, FOLDER: 1 },
  openFilePicker: () => {},
}));

let steam: SteamFocus;
interface Stop {
  children?: ReactNode;
  label?: ReactNode;
  focusable?: boolean;
  disabled?: boolean;
  onGamepadFocus?: () => void;
  "aria-label"?: string;
  ref?: Ref<never>;
}
/** A control the controller can stop on, named by its label. */
const stop = ({ children, label, onGamepadFocus, ref }: Stop) => (
  <div ref={ref} className="Focusable" tabIndex={-1} title={`${label}`} onFocus={onGamepadFocus}>
    {children}
  </div>
);
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: { Decky: 999 },
  NavEntryPositionPreferences: { MAINTAIN_X: 1 },
  getFocusNavController: () => steam.controller,
  Focusable: ({ children, onGamepadFocus, ref }: Stop) => (
    <div ref={ref} className="Focusable" onFocus={onGamepadFocus}>
      {children}
    </div>
  ),
  Field: (props: Stop) => (props.focusable ? stop(props) : <div>{props.children}</div>),
  DropdownItem: stop,
  ToggleField: stop,
  // Steam tells a disabled button by a class only, and the controller still
  // stops on it (Steam's bundle from 2026-12; DEVICE 2026-11-24).
  DialogButton: ({ children, disabled, focusable, onGamepadFocus, ref, ...props }: Stop) => (
    <button
      ref={ref}
      className={`DialogButton${focusable === false ? "" : " Focusable"}${disabled ? " Disabled" : ""}`}
      aria-label={props["aria-label"]}
      onFocus={onGamepadFocus}
    >
      {children}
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

const { InstallationsGate } = await import("./components/InstallationsGate");
const { InstalledView } = await import("./components/InstalledView");
const { SettingsView } = await import("./components/SettingsView");
const { UnavailableNotice } = await import("./components/UnavailableNotice");
const { forgetFocus, rememberFocus, resetFocusMemory } = await import("./focusMemory");

const retail = { id: "i1", displayName: "Retail", selected: true } as Installation;
const details = { id: "a1", name: "Details", providerId: "Curse", externalId: "1" } as Addon;
const outdated = { ...details, updateAvailable: true, latestVersion: "2" } as Addon;

let fake: FakeEngine;
let panel: HTMLElement;
let close = async () => {};

/** A tab under the tab bar's one stop, as in the panel. */
function Panel({ tab, restoreRows }: { tab: "installed" | "settings"; restoreRows: boolean }) {
  const state = useSyncExternalStore(session.subscribe, session.get);
  return (
    <>
      <button key={tab} id="tab" className="Focusable" />
      {tab === "installed" ? (
        <InstallationsGate state={state} asked>
          <InstalledView
            addons={state.addons}
            loading={listRefreshing(state)}
            restoreRows={restoreRows}
            multipleInstallations={state.installations.length > 1}
          />
        </InstallationsGate>
      ) : (
        <SettingsView
          installations={state.installations}
          selectedId={state.selectedId}
          session={session}
          restoreRows={restoreRows}
        />
      )}
    </>
  );
}

beforeEach(() => {
  jest.useFakeTimers();
  steam = createSteamFocus(doc);
  panel = steam.open("QuickAccess-NA", "");
  resetFocusMemory();
  fake = createFakeEngine({
    "installations.recoveryStatus": {
      installations: [],
      stateFile: { status: "readable" as const },
    },
  });
  const disconnect = connectEngine(fake);
  session = newSession();
  const root = createRoot(panel);
  show = (node) => act(async () => root.render(node));
  close = async () => {
    await act(async () => root.unmount());
    disconnect();
    steam.close();
  };
});
afterEach(async () => {
  await close();
  jest.useRealTimers();
});

let show: (node: ReactNode) => Promise<void>;
const open = async (tab: "installed" | "settings", restoreRows = true) => {
  await show(<Panel tab={tab} restoreRows={restoreRows} />);
};
const read = () => act(async () => void session.reloadAll());
const installationsAre = (...installations: Installation[]) =>
  act(async () => fake.next("installations.list").resolve({ installations }));
const addonsAre = (...addons: Addon[]) =>
  act(async () => fake.next("addons.list").resolve({ addons }));
const wait = (ms = 200) => act(async () => void jest.advanceTimersByTime(ms));
/** The name of what has Steam's focus ring. */
const ring = () => {
  const el = steam.ring();
  return (
    el && (el.id || el.getAttribute("title") || el.getAttribute("aria-label") || el.textContent)
  );
};

test("My Addons opens on Update all", async () => {
  await read();
  await installationsAre(retail);
  await addonsAre(outdated);
  await open("installed");
  await wait();
  expect(ring()).toBe("Update all (1)");
});

test("with nothing to update, My Addons opens on Check for updates", async () => {
  await read();
  await installationsAre(retail);
  await addonsAre(details);
  await open("installed");
  await wait();
  expect(ring()).toBe("Check for updates");
});

test("while a check runs with no update known, My Addons opens on the filter", async () => {
  await read();
  await installationsAre(retail);
  await addonsAre(details);
  await open("installed");
  await act(async () => void session.refreshFromProviders());
  await wait();
  expect(ring()).toBe("Filter");
});

test("an addon list that comes late gets focus on Update all then", async () => {
  await open("installed");
  await read();
  await wait(3000);
  await installationsAre(retail);
  await wait(3000);
  expect(ring()).toBeNull();
  await addonsAre(outdated);
  await wait();
  expect(ring()).toBe("Update all (1)");
});

test("Options opens on the active installation", async () => {
  await read();
  await installationsAre(retail);
  await addonsAre(details);
  await open("settings");
  await wait();
  expect(ring()).toBe("Active installation");
});

test("Options waits for the installations to know its first row", async () => {
  await open("settings");
  await read();
  await wait(3000);
  expect(ring()).toBeNull();
  await installationsAre(retail);
  await wait();
  expect(ring()).toBe("Active installation");
});

test("without an installation, Options opens on Find WoW installations", async () => {
  await read();
  await installationsAre();
  await open("settings");
  await wait();
  expect(ring()).toBe("Find WoW installations");
});

test("an installation out of reach opens My Addons on its notice", async () => {
  await show(
    <UnavailableNotice
      view="qam.installed"
      installation={{ availability: "notInserted" }}
      restoreRows
      onCheckAgain={() => {}}
    />,
  );
  await wait();
  expect(steam.ring()?.textContent).toBe(panel.textContent);
  expect(steam.ring()).not.toBeNull();
});

test("R1 from My Addons' tab to Options moves focus from the bar to the first row", async () => {
  await read();
  await installationsAre(retail);
  await addonsAre(outdated);
  await open("installed", false);
  doc.getElementById("tab")!.focus();
  await open("settings");
  await wait();
  expect(ring()).toBe("Active installation");
});

/** My Addons with an update waiting: it would open on Update all. */
const readAll = async () => {
  await read();
  await installationsAre(retail);
  await addonsAre(outdated);
};

test("a remembered row wins over the first button", async () => {
  await readAll();
  rememberFocus("qam.installed", "addon:a1");
  await open("installed");
  await wait(3000);
  expect(ring()).toBe("Details");
});

test("a remembered row that loads late wins too", async () => {
  rememberFocus("qam.installed", "addon:a1");
  await open("installed");
  await read();
  // With two installations Update all can be used before the list is read.
  await installationsAre(retail, { ...retail, id: "i2", selected: false });
  await wait(500);
  await addonsAre(outdated);
  await wait(3000);
  expect(ring()).toBe("Details");
});

test("a player who moved to the tab bar while it loaded stays there", async () => {
  await open("installed");
  await read();
  doc.getElementById("tab")!.focus();
  await installationsAre(retail);
  await addonsAre(outdated);
  await wait(3000);
  expect(ring()).toBe("tab");
});

test("a player who moved to a row first stays there", async () => {
  await open("installed");
  await read();
  await installationsAre(retail);
  panel.querySelector<HTMLElement>('[aria-label="Filter"]')!.focus();
  await addonsAre(outdated);
  await wait(3000);
  expect(ring()).toBe("Filter");
});

test("a tab picked on the tab bar by touch starts on no row", async () => {
  await readAll();
  await open("installed", false);
  await wait(3000);
  expect(ring()).toBeNull();
});

test("the panel gets focus once Steam gives it the controller", async () => {
  const other = new JSDOM("").window.document;
  const here = steam.controller;
  steam.controller = { GetActiveNavTree: () => ({ m_Root: { m_element: other.body } }) };
  await readAll();
  await open("installed");
  await wait(500);
  expect(ring()).toBeNull();
  steam.controller = here;
  await wait();
  expect(ring()).toBe("Update all (1)");
});

test("a player in another window isn't pulled back", async () => {
  const other = new JSDOM("").window.document;
  const here = steam.controller;
  steam.controller = { GetActiveNavTree: () => ({ m_Root: { m_element: other.body } }) };
  await readAll();
  await open("installed");
  await wait(2500);
  steam.controller = here;
  await wait(3000);
  expect(ring()).toBeNull();
});

test("the first button gets Steam's focus also when the page counts it as focused", async () => {
  await readAll();
  await open("installed");
  // While Steam's window isn't active, the page keeps its focused element (#568).
  const button = [...panel.querySelectorAll("button")].find((b) => b.textContent!.includes("(1)"))!;
  button.focus();
  forgetFocus("qam.installed");
  steam.setActive(false);
  await wait();
  expect(ring()).toBe("Update all (1)");
});
