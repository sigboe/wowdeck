/// <reference types="bun-types" />
/**
 * What a panel tab shows until the engine has answered (#539): the gate
 * around Set up and My Addons over the real addon session and the typed
 * fake engine, whose answers each test gives one at a time.
 */
import { afterEach, expect, mock, test } from "bun:test";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { Addon, Installation } from "./types";
import { createAddonSession, listRefreshing, type AddonSession } from "./addonSession";
import { connectEngine, engine } from "./engineLink";
import { createFakeEngine, type FakeEngine, type PendingCall } from "./testSupport/fakeEngine";

const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  FileSelectionType: { FILE: 0, FOLDER: 1 },
  openFilePicker: () => {},
}));
mock.module("@decky/ui", () => deckyUiStub);
let session = newSession();
mock.module("./session", () => ({
  activeInstallationId: () => session.get().selectedId ?? "",
  addonSession: new Proxy({}, { get: (_, key) => session[key as keyof AddonSession] }),
}));

const { InstallationsGate } = await import("./components/InstallationsGate");
const { FindWowWidget } = await import("./components/FindWowWidget");
const { InstalledView } = await import("./components/InstalledView");
const { RecoveryNotice } = await import("./components/RecoveryNotice");

function newSession() {
  return createAddonSession({
    rpc: engine.rpc,
    toast: () => {},
    toastError: () => {},
    autoUpdateOn: () => false,
  });
}

const retail = { id: "i1", displayName: "Retail", selected: true } as Installation;
const classic = { id: "i2", displayName: "Classic" } as Installation;
const classicNow = { ...classic, selected: true } as Installation;
const details = { id: "a1", name: "Details", providerId: "Curse", externalId: "1" } as Addon;
let fake: FakeEngine;
const readable = { installations: [], stateFile: { status: "readable" as const } };

let close = async () => {};
afterEach(async () => {
  await close();
  close = async () => {};
});

/** Set up or My Addons, as the panel shows them. */
function Panel({ asked }: { asked: boolean }) {
  const state = useSyncExternalStore(session.subscribe, session.get);
  return (
    <>
      <RecoveryNotice view="qam.installed" />
      <InstallationsGate state={state} asked={asked}>
        <FindWowWidget
          installationCount={state.installations.length}
          detecting={false}
          result={null}
          onDetect={() => {}}
          session={session}
        />
        {state.installations.length > 0 && (
          <InstalledView
            addons={state.addons}
            loading={listRefreshing(state)}
            restoreRows={false}
            multipleInstallations={false}
          />
        )}
      </InstallationsGate>
    </>
  );
}

/** A new session with its panel closed and only the recovery status answered. */
function load() {
  fake = createFakeEngine({ "installations.recoveryStatus": readable });
  const disconnect = connectEngine(fake);
  session = newSession();
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  close = async () => {
    await act(async () => root.unmount());
    disconnect();
  };
  const render = (asked: boolean) => act(async () => root.render(<Panel asked={asked} />));
  return {
    /** The panel opens: it shows, then asks for its lists once the engine is ready. */
    render,
    async open() {
      await render(false);
      await act(async () => void session.reloadAll());
      await render(true);
    },
    text: () => container.textContent!,
    loading: () => container.querySelector('[role="status"]')?.textContent === "Loading…",
    /** Answer every installation list asked for so far. */
    list: (...installations: Installation[]) =>
      act(async () => {
        for (const call of fake.pending("installations.list"))
          await call.resolve({ installations });
      }),
    failList: () =>
      act(async () => {
        for (const call of fake.pending("installations.list")) await call.reject("timeout");
      }),
  };
}

test("until the engine has answered, the panel loads: no Set up WoW and no addon count", async () => {
  const panel = load();
  await panel.open();

  expect(panel.loading()).toBe(true);
  expect(panel.text()).not.toContain("Set up WoW");
  expect(panel.text()).not.toContain("Installed");
});

test("no installations: Set up WoW, once the engine has said so", async () => {
  const panel = load();
  await panel.open();
  await panel.list();

  expect(panel.loading()).toBe(false);
  expect(panel.text()).toContain("Set up WoW");
});

test("with an installation, My Addons counts its addons once their list is read", async () => {
  const panel = load();
  await panel.open();
  await panel.list(retail);

  expect(panel.loading()).toBe(false);
  expect(panel.text()).toContain("Installed");
  expect(panel.text()).not.toContain("Installed (");
  expect(panel.text()).not.toContain("All up to date");
  expect(panel.text()).not.toContain("No addons yet");

  await act(async () => fake.next("addons.list").resolve({ addons: [details] }));
  expect(panel.text()).toContain("Installed (1)");
  expect(panel.text()).toContain("All up to date");
});

test("an installation without addons counts zero once its list is read", async () => {
  const panel = load();
  await panel.open();
  await panel.list(retail);
  await act(async () => fake.next("addons.list").resolve({ addons: [] }));

  expect(panel.text()).toContain("Installed (0)");
  expect(panel.text()).toContain("No addons yet");
});

test("a failed addon list is an error, not an empty one, until a check reads it", async () => {
  const panel = load();
  await panel.open();
  await panel.list(retail);
  await act(async () => fake.next("addons.list").reject("timeout"));

  expect(panel.text()).toContain("Couldn't load addons");
  expect(panel.text()).not.toContain("Installed (");
  expect(panel.text()).not.toContain("No addons yet");

  await act(async () => {
    void session.refreshFromProviders();
    await fake
      .next("addons.refresh")
      .resolve({ addons: [details], updated: 0, failed: 0, failures: [] });
  });
  expect(panel.text()).toContain("Installed (1)");
  expect(panel.text()).not.toContain("Couldn't load addons");
});

test("a failed read shows the panel's error with Retry, not Set up WoW", async () => {
  const panel = load();
  await panel.open();
  await panel.failList();

  expect(panel.loading()).toBe(false);
  expect(panel.text()).toContain("WoWDeck Addon Manager couldn't start");
  expect(panel.text()).toContain("Retry");
  expect(panel.text()).not.toContain("Set up WoW");
});

test("the panel reads again after the plugin load's own read failed, and loads meanwhile", async () => {
  const panel = load();
  await act(async () => void session.reloadInstallations());
  await panel.failList();
  await panel.render(false);
  expect(panel.loading()).toBe(true);
  expect(panel.text()).not.toContain("couldn't start");

  await panel.open();
  expect(panel.loading()).toBe(true);

  await panel.list(retail);
  expect(panel.loading()).toBe(false);
  expect(panel.text()).toContain("Installed");
});

test("a state file the engine can't read shows its notice, not Set up WoW", async () => {
  const panel = load();
  delete fake.answers["installations.recoveryStatus"];
  await panel.open();
  await panel.list();
  expect(panel.text()).not.toContain("Set up WoW");

  const stateFile = { status: "unreadable" as const, reason: "It is damaged", nextStep: "Fix it" };
  await act(async () => {
    for (const call of fake.pending("installations.recoveryStatus")) {
      await call.resolve({ installations: [], stateFile });
    }
  });
  expect(panel.loading()).toBe(false);
  expect(panel.text()).toContain("It is damaged");
  expect(panel.text()).not.toContain("Set up WoW");
  expect(panel.text()).not.toContain("couldn't start");
});

test("another installation's addons aren't counted until its own list is read", async () => {
  const panel = load();
  await panel.open();
  await panel.list(retail, classic);
  await act(async () => fake.next("addons.list").resolve({ addons: [details] }));
  await act(async () => {
    void session.selectInstallation("i2");
    await fake.next("installations.select").resolve({ installation: classic });
  });
  expect(panel.text()).toContain("Installed");
  expect(panel.text()).not.toContain("Installed (");

  await act(async () => fake.next("addons.list").resolve({ addons: [] }));
  expect(panel.text()).toContain("Installed (0)");
});

/** The panel with Retail active, its one addon read, and Classic beside it. */
async function readRetail() {
  const panel = load();
  await panel.open();
  await panel.list(retail, classic);
  await act(async () => fake.next("addons.list").resolve({ addons: [details] }));
  expect(panel.text()).toContain("Installed (1)");
  return panel;
}

test("after the active installation is removed, its addons don't show under the next one", async () => {
  const panel = await readRetail();
  await act(async () => void session.removeInstallation("i1"));
  await act(async () => fake.next("installations.remove").resolve({ installationId: "i1" }));
  await panel.list(classicNow);
  expect(panel.text()).not.toContain("Details");
  expect(panel.text()).not.toContain("Installed (");

  expect(fake.pending("addons.list").map((call) => call.params)).toEqual([
    { installationId: "i2" },
  ]);
  await act(async () => fake.next("addons.list").reject("timeout"));
  expect(panel.text()).toContain("Couldn't load addons");
  expect(panel.text()).not.toContain("Details");
});

test("an engine that says another installation is active takes the old one's addons away", async () => {
  const panel = await readRetail();
  await act(async () => session.installationsChanged([classicNow]));
  expect(panel.text()).not.toContain("Details");
  expect(panel.text()).not.toContain("Installed (");

  await act(async () => fake.next("addons.list").resolve({ addons: [] }));
  expect(panel.text()).toContain("Installed (0)");
});

test("another active installation found by a read of the installations alone gets its addons read", async () => {
  const panel = await readRetail();
  await act(async () => void session.updateInstallation("i1", { hidden: true }));
  await act(async () => fake.next("installations.update").resolve({ installation: retail }));
  await panel.list(classicNow);
  expect(panel.text()).not.toContain("Installed (");

  await act(async () => fake.next("addons.list").resolve({ addons: [] }));
  expect(panel.text()).toContain("Installed (0)");
});

test("the same installation keeps its addons while the installations are read again", async () => {
  const panel = await readRetail();
  await act(async () => void session.reloadInstallations());
  await panel.list(retail, classic);
  await act(async () => session.installationsChanged([retail]));
  expect(panel.text()).toContain("Installed (1)");
  expect(fake.pending("addons.list")).toEqual([]);
});

test("a retry after failed reads goes on loading until the state file is known to be unreadable", async () => {
  const panel = load();
  delete fake.answers["installations.recoveryStatus"];
  const answerStatus = (answer: (call: PendingCall) => Promise<void>) =>
    act(async () => {
      for (const call of fake.pending("installations.recoveryStatus")) await answer(call);
    });
  // The plugin load's own reads.
  await act(async () => void session.reloadInstallations());
  await panel.failList();
  await answerStatus((call) => call.reject("timeout"));

  await panel.open();
  await panel.list();
  expect(panel.loading()).toBe(true);
  expect(panel.text()).not.toContain("Set up WoW");

  const stateFile = { status: "unreadable" as const, reason: "It is damaged", nextStep: "Fix it" };
  await answerStatus((call) => call.resolve({ installations: [], stateFile }));
  expect(panel.loading()).toBe(false);
  expect(panel.text()).toContain("It is damaged");
});

test("one failed status read of two running says nothing about the state file yet", async () => {
  const panel = load();
  delete fake.answers["installations.recoveryStatus"];
  await act(async () => void session.reloadInstallations());
  await panel.open();
  await panel.list();
  const [first, second] = fake.pending("installations.recoveryStatus");
  await act(async () => first!.reject("timeout"));
  expect(panel.loading()).toBe(true);

  await act(async () => second!.reject("timeout"));
  expect(panel.text()).toContain("Set up WoW");
});

test("one failed read of two running is no failure yet", async () => {
  const panel = load();
  await act(async () => void session.reloadInstallations());
  await panel.open();
  const [first, second] = fake.pending("installations.list");
  await act(async () => first!.reject("timeout"));
  expect(panel.loading()).toBe(true);

  await act(async () => second!.reject("timeout"));
  expect(panel.text()).toContain("couldn't start");
});

test("a failed read later keeps the installations it had", async () => {
  const panel = load();
  await panel.open();
  await panel.list(retail);
  await act(async () => void session.reloadInstallations());
  await panel.failList();
  expect(panel.text()).toContain("Installed");
  expect(panel.text()).not.toContain("couldn't start");
});
