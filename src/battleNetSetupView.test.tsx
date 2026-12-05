import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { SavedShortcut, ShortcutBranding } from "../backend/src/api/contracts";
import { createFakeEngine, type FakeEngine } from "./testSupport/fakeEngine";
import { createEventRouter } from "./engineLink";

mock.module("@decky/ui", () => deckyUiStub);

const { BattleNetSetupView } = await import("./components/BattleNetSetupView");
const { createBattleNetSetup } = await import("./battleNetSetup");

const APP_ID = 3434826859;
/** The branding named "Battle.net" (Brandings.ts). */
const BATTLE_NET: ShortcutBranding = { branding: "battle-net", set: "main" };
const SAVED: SavedShortcut = {
  appId: APP_ID,
  name: "Battle.net",
  exe: '"x"',
  startDir: '"y"',
  icon: "",
  launchOptions: "",
};

let dom: JSDOM;
let root: Root;
let container: HTMLElement;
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
});

afterEach(async () => {
  await act(async () => root.unmount());
  Object.assign(globalThis, old);
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  dom.window.close();
});

function flow() {
  const fake: FakeEngine = createFakeEngine({
    "install.setupBattleNet": { result: { appId: APP_ID }, error: null },
    "install.setupJob": { job: null },
  });
  const router = createEventRouter();
  fake.subscribe(router.dispatch);
  const removed: number[] = [];
  const setup = createBattleNetSetup({
    rpc: fake.rpc,
    events: router,
    shortcut: {
      create: async () => ({ ok: true, shortcut: SAVED }),
      remove: (appId) => void removed.push(appId),
    },
  });
  const emit = async (event: Parameters<FakeEngine["emit"]>[0]) =>
    act(async () => fake.emit(event));
  return { fake, setup, emit, removed };
}

const rows = () =>
  [...container.querySelectorAll("div[data-step]")].map(
    (row) => `${row.querySelector("b")?.textContent}: ${row.querySelector("i")?.textContent}`,
  );
const text = () => container.textContent ?? "";

describe("the Battle.net setup view", () => {
  test("walks through the steps as the engine reports them", async () => {
    const { setup, emit } = flow();
    await act(async () => root.render(<BattleNetSetupView setup={setup} />));

    await act(async () => setup.start({ branding: BATTLE_NET }));
    await emit({
      event: "install.progress",
      params: { appId: APP_ID, step: "installer", status: "running" },
    });

    expect(rows()).toEqual([
      "Create the Battle.net shortcut: Done",
      "Prepare Windows files: Done",
      "Download Blizzard's installer: Working…",
      "Install Battle.net: ",
      "Close Battle.net: ",
    ]);
    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(1);

    await emit({ event: "install.setupCompleted", params: { appId: APP_ID, error: null } });
    expect(text()).toContain("Battle.net is ready");
  });

  test("a failure explains itself, offers Try again, and points to Desktop Mode", async () => {
    const { setup, emit, fake, removed } = flow();
    await act(async () => root.render(<BattleNetSetupView setup={setup} />));
    await act(async () => setup.start({ branding: BATTLE_NET }));

    await emit({
      event: "install.setupCompleted",
      params: {
        appId: APP_ID,
        error: { code: "proton_missing", message: "Proton Experimental is not installed" },
      },
    });

    expect(text()).toContain("Couldn't set up Battle.net");
    expect(text()).toContain(
      "Proton Experimental isn't installed. Install it from your Steam library, then try again.",
    );
    expect(text()).toContain("You can also install Battle.net yourself in Desktop Mode.");
    expect(removed).toEqual([APP_ID]);

    const tryAgain = [...container.querySelectorAll("div")].find(
      (d) => d.querySelector(":scope > b")?.textContent === "Try again",
    );
    expect(tryAgain).toBeDefined();
    await act(async () =>
      tryAgain!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })),
    );

    expect(fake.paramsOf("install.setupBattleNet")).toHaveLength(2);
    expect(rows()[0]).toBe("Create the Battle.net shortcut: Working…");
  });

  test("re-attaches to a setup the engine is running", async () => {
    const { setup, fake } = flow();
    fake.answers["install.setupJob"] = {
      job: {
        appId: APP_ID,
        step: "setup",
        lang: "enUS",
        region: null,
        download: null,
        branding: null,
        card: null,
      },
    };

    await act(async () => root.render(<BattleNetSetupView setup={setup} />));

    expect(rows()[3]).toBe("Install Battle.net: Working…");
  });
});
