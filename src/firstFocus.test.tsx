/**
 * What has focus the first time a tab opens after WoWDeck loads, when no row
 * is remembered yet (#554), and after the focused addon is removed (#538).
 * My Addons and Options over the real addon
 * session and the typed fake engine; Steam's focus is testSupport/steamFocus.ts.
 */
import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { act, type ReactNode, type Ref, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { Addon, Installation, OperationResult } from "./types";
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
  ButtonItem: ({ children }: Stop) => stop({ label: children }),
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
const { GetAddonsTab } = await import("./components/GetAddonsTab");
const { SettingsView } = await import("./components/SettingsView");
const { UnavailableNotice } = await import("./components/UnavailableNotice");
const { forgetFocus, rememberFocus, resetFocusMemory } = await import("./focusMemory");

const retail = { id: "i1", displayName: "Retail", selected: true } as Installation;
const details = { id: "a1", name: "Details", providerId: "Curse", externalId: "1" } as Addon;
const outdated = { ...details, updateAvailable: true, latestVersion: "2" } as Addon;

let fake: FakeEngine;
let panel: HTMLElement;
let close = async () => {};

type Tab = "installed" | "browse" | "settings";

/** A tab under the tab bar's one stop, as in the panel. Get Addons is entered with R1 while the panel loads. */
function Panel({ tab, restoreRows }: { tab: Tab; restoreRows: boolean }) {
  const state = useSyncExternalStore(session.subscribe, session.get);
  const [onLoading, setOnLoading] = useState(false);
  const waitOn = { onLoadingFocus: () => setOnLoading(true) };
  const restore = restoreRows || onLoading;
  return (
    <>
      <button key={tab} id="tab" className="Focusable" />
      {tab === "installed" ? (
        <InstallationsGate state={state} asked {...waitOn}>
          <InstalledView
            addons={state.addons}
            loading={listRefreshing(state)}
            restoreRows={restore}
            multipleInstallations={state.installations.length > 1}
          />
        </InstallationsGate>
      ) : tab === "browse" ? (
        <InstallationsGate state={state} asked {...waitOn}>
          <GetAddonsTab
            installations={state.installations}
            selectedId={state.selectedId}
            landOnInstallation="ifOnNothing"
            onExitToNav={() => {}}
            onOpenSources={() => {}}
            onOpenInstallations={() => {}}
          />
        </InstallationsGate>
      ) : (
        <SettingsView
          installations={state.installations}
          selectedId={state.selectedId}
          session={session}
          restoreRows={restore}
          {...waitOn}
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
const open = async (tab: Tab, restoreRows = true) => {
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

test("an installation that needs recovery opens on Check for updates: Update all is switched off", async () => {
  fake.answers["installations.recoveryStatus"] = {
    installations: [{ installationId: "i1", status: "recoveryRequired" }],
    stateFile: { status: "readable" },
  };
  await read();
  // With a second installation Update all stays reachable, for ≡ (#544).
  await installationsAre(retail, { ...retail, id: "i2", selected: false });
  await addonsAre(outdated);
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

test("Options waits on its loading line to know its first row", async () => {
  await open("settings");
  await read();
  await wait(3000);
  expect(ring()).toBe("Loading…");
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

test("while the panel loads focus waits in it, and then goes to My Addons' first button", async () => {
  await open("installed");
  await read();
  await wait();
  expect(ring()).toBe("Loading…");
  await readInstallations(outdated);
  expect(ring()).toBe("Update all (1)");
});

test("R1 and L1 while the panel loads keep focus in it", async () => {
  await open("installed");
  await read();
  await wait();
  for (const tab of ["browse", "settings", "browse", "installed"] as const) {
    await open(tab);
    await wait(50);
    expect(ring()).toBe("Loading…");
  }
  await readInstallations(outdated);
  expect(ring()).toBe("Update all (1)");
});

test("a player who went down from a tab picked on the bar to the loading line goes on from there", async () => {
  for (const [tab, first] of [
    ["installed", "Update all (1)"],
    ["settings", "Active installation"],
  ] as const) {
    session = newSession();
    resetFocusMemory();
    await show(null);
    await open(tab, false);
    doc.getElementById("tab")!.focus();
    await read();
    await wait();
    await act(async () => panel.querySelector<HTMLElement>('[title="Loading…"]')!.focus());
    await readInstallations(outdated);
    expect(ring()).toBe(first);
  }
});

test("a first read that fails goes on to Retry", async () => {
  await open("installed");
  await read();
  await wait();
  await act(async () => fake.next("installations.list").reject("timeout"));
  await wait();
  expect(ring()).toBe("Retry");
});

test("R1 to Get Addons while the panel loads lands on the Installation row once it shows", async () => {
  await open("browse");
  await read();
  await installationsAre(retail);
  await wait();
  expect(ring()).toBe("Installation");
});

test("a player who went from there to the tab bar stays on it when Get Addons shows", async () => {
  await open("browse");
  await read();
  doc.getElementById("tab")!.focus();
  await installationsAre(retail);
  await wait(3000);
  expect(ring()).toBe("tab");
});

/** The engine lists Retail with these addons, and focus settles. */
const readInstallations = async (...addons: Addon[]) => {
  await installationsAre(retail);
  await addonsAre(...addons);
  await wait();
};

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

test("a remembered Update all that can't be used any more gives way to the first button", async () => {
  const classic = { ...retail, id: "i2" };
  await read();
  await installationsAre(retail, { ...classic, selected: false });
  await addonsAre(details);
  await open("installed");
  await wait();
  // Usable with nothing to update here: ≡ updates the other installation.
  expect(ring()).toBe("All up to date");

  await open("settings");
  await act(async () => void session.removeInstallation("i1"));
  await act(async () => fake.next("installations.remove").resolve({ installationId: "i1" }));
  await installationsAre(classic);
  await addonsAre(details);
  await open("installed");
  await wait();
  expect(ring()).toBe("Check for updates");
});

test("a remembered Update all waits for the list to say whether it can be used", async () => {
  rememberFocus("qam.installed", "updateAll");
  await read();
  await installationsAre(retail);
  await open("installed");
  await wait();
  await addonsAre(outdated);
  await wait();
  expect(ring()).toBe("Update all (1)");
});

test("a remembered Update all that is switched off for recovery keeps focus, for its ≡", async () => {
  fake.answers["installations.recoveryStatus"] = {
    installations: [{ installationId: "i1", status: "recoveryRequired" }],
    stateFile: { status: "readable" },
  };
  await read();
  await installationsAre(retail, { ...retail, id: "i2", selected: false });
  await addonsAre(outdated);
  rememberFocus("qam.installed", "updateAll");
  await open("installed");
  await wait();
  expect(ring()).toBe("Update all (1)");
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

/** My Addons with these addons, and the player on the row of one of them. */
const onRow = async (name: string, ...addons: Addon[]) => {
  await read();
  await installationsAre(retail);
  await addonsAre(...addons);
  await open("installed");
  panel.querySelector<HTMLElement>(`[title="${name}"]`)!.focus();
  expect(ring()).toBe(name);
};
const addon = (id: string, name: string) => ({ ...details, id, name }) as Addon;
const atlas = addon("atlas", "Atlas");
const bagnon = addon("bagnon", "Bagnon");
const cell = addon("cell", "Cell");
/** A menu or dialog opens over the panel, which Steam takes down, and closes again (guide G4). */
const throughDialog = async () => {
  await show(null);
  await open("installed");
};
/** The engine says the addon is gone. */
const removed = () =>
  act(async () =>
    fake.next("addons.remove").resolve({
      addonId: "",
      operation: { status: "removed" } as OperationResult,
    }),
  );
/** Remove, confirmed and answered by the engine, with the addons it leaves. */
const remove = async (gone: Addon, left: Addon[], removeLibraries = false) => {
  await throughDialog();
  await act(async () => void session.actions.remove(gone, removeLibraries));
  await removed();
  await addonsAre(...left);
  await wait();
};

test("removing an addon moves focus to the row that takes its place", async () => {
  await onRow("Bagnon", atlas, bagnon, cell);
  await remove(bagnon, [atlas, cell]);
  expect(ring()).toBe("Cell");
});

test("removing the last addon of the list moves focus to the new last one", async () => {
  await onRow("Cell", atlas, bagnon, cell);
  await remove(cell, [atlas, bagnon]);
  expect(ring()).toBe("Bagnon");
});

test("removing the only addon moves focus to the toolbar", async () => {
  await onRow("Atlas", atlas);
  await remove(atlas, []);
  expect(ring()).toBe("Check for updates");
});

test("removing an addon with its libraries moves focus past them", async () => {
  const library = {
    ...addon("lib", "Bagnon Library"),
    installedAsDependency: true,
    neededBy: ["Bagnon"],
  } as Addon;
  await onRow("Bagnon", atlas, bagnon, library, cell);
  await remove(bagnon, [atlas, cell], true);
  expect(fake.paramsOf("addons.remove")).toEqual([{ addonId: "bagnon", removeLibraries: true }]);
  expect(ring()).toBe("Cell");
});

test("an addon removed while the panel is down gives its place up too", async () => {
  await onRow("Bagnon", atlas, bagnon, cell);
  await show(null);
  await act(async () => void session.actions.remove(bagnon, false));
  await removed();
  await addonsAre(atlas, cell);
  await open("installed");
  await wait();
  expect(ring()).toBe("Cell");
});

test("a cancelled Remove leaves focus on its row", async () => {
  await onRow("Bagnon", atlas, bagnon, cell);
  await throughDialog();
  await wait();
  expect(ring()).toBe("Bagnon");
});

test("a failed Remove leaves focus on its row", async () => {
  await onRow("Bagnon", atlas, bagnon, cell);
  await throughDialog();
  await act(async () => void session.actions.remove(bagnon, false));
  await act(async () => fake.next("addons.remove").reject("remove_failed"));
  await addonsAre(atlas, bagnon, cell);
  await wait();
  expect(ring()).toBe("Bagnon");
});

test("a player who moved on during the removal stays there", async () => {
  await onRow("Bagnon", atlas, bagnon, cell);
  await throughDialog();
  await act(async () => void session.actions.remove(bagnon, false));
  await wait();
  doc.getElementById("tab")!.focus();
  await removed();
  await addonsAre(atlas, cell);
  await wait(3000);
  expect(ring()).toBe("tab");
});

test("a removal that ends with the panel closed takes no focus", async () => {
  await onRow("Bagnon", atlas, bagnon, cell);
  Object.defineProperty(doc, "visibilityState", { value: "hidden", configurable: true });
  try {
    await act(async () => void session.actions.remove(bagnon, false));
    await removed();
    await addonsAre(atlas, cell);
    await wait(3000);
    expect(ring()).toBeNull();
  } finally {
    Reflect.deleteProperty(doc, "visibilityState");
  }
});

test("the row that took the place keeps its focus when the list is read again", async () => {
  await onRow("Bagnon", atlas, bagnon, cell);
  await act(async () => void session.actions.remove(bagnon, false));
  await removed();
  await addonsAre(atlas, cell);
  await act(async () => void session.reloadAddons());
  await addonsAre(atlas, cell);
  await wait();
  expect(ring()).toBe("Cell");
});
