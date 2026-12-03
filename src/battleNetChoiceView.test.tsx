import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { ExistingBattleNet, SavedShortcut } from "../backend/src/api/contracts";
import { createFakeEngine, engineFailure, type Answers } from "./testSupport/fakeEngine";
import { createManualClock } from "./testSupport/manualClock";
import { createEventRouter } from "./engineLink";

mock.module("@decky/ui", () => deckyUiStub);

const { BattleNetChoiceView } = await import("./components/BattleNetChoiceView");
const { createBattleNetChoice } = await import("./battleNetChoice");
const { createBattleNetSetup } = await import("./battleNetSetup");

const SPIKE: ExistingBattleNet = { appId: 3434826859, name: "Battle.net", clients: [] };
const OLDER: ExistingBattleNet = { appId: 2596113170, name: "World of Warcraft", clients: [] };
const NEW_APP_ID = 4000000001;
const SAVED: SavedShortcut = { appId: NEW_APP_ID, name: "Battle.net", exe: '"x"', startDir: '"y"' };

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

function flow(answers: Answers) {
  const fake = createFakeEngine({
    "install.setupBattleNet": { result: { appId: NEW_APP_ID }, error: null },
    "install.setupJob": { job: null },
    ...answers,
  });
  const router = createEventRouter();
  fake.subscribe(router.dispatch);
  const setup = createBattleNetSetup({
    rpc: fake.rpc,
    events: router,
    shortcut: { create: async () => ({ ok: true, shortcut: SAVED }), remove: () => {} },
  });
  const choice = createBattleNetChoice({ rpc: fake.rpc, clock: createManualClock(), setup });
  const render = () =>
    act(async () => root.render(<BattleNetChoiceView choice={choice} setup={setup} />));
  return { fake, setup, choice, render };
}

const listed = (battleNets: ExistingBattleNet[]): Answers => ({
  "install.battleNets": { result: { battleNets }, error: null },
});

/** Each row: its label, and whether it carries the check. */
const rows = () =>
  [...container.querySelectorAll("div[data-choice]")].map(
    (row) => `${row.querySelector("b")?.textContent}${row.querySelector("svg") ? " ✓" : ""}`,
  );
const row = (label: string) =>
  [...container.querySelectorAll("div")].find(
    (d) => d.querySelector(":scope > b")?.textContent === label,
  )!;
const press = (label: string) =>
  act(async () => row(label).dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })));
const text = () => container.textContent ?? "";

describe("the Battle.net choice", () => {
  test("offers each existing Battle.net with the first preselected, and a new one beside them", async () => {
    const { choice, render } = flow(listed([SPIKE, OLDER]));
    await render();

    expect(rows()).toEqual(["Battle.net ✓", "World of Warcraft", "Set up a new Battle.net"]);
    expect(choice.current()).toEqual({ kind: "existing", appId: SPIKE.appId });
  });

  test("A on another Battle.net moves the choice to it", async () => {
    const { choice, render, fake } = flow(listed([SPIKE, OLDER]));
    await render();

    await press("World of Warcraft");

    expect(rows()).toEqual(["Battle.net", "World of Warcraft ✓", "Set up a new Battle.net"]);
    expect(choice.current()).toEqual({ kind: "existing", appId: OLDER.appId });
    expect(fake.paramsOf("install.setupBattleNet")).toHaveLength(0);
  });

  test("Set up a new Battle.net starts the new-setup flow and shows its steps", async () => {
    const { choice, render, fake } = flow(listed([SPIKE]));
    await render();

    await press("Set up a new Battle.net");

    expect(choice.current()).toEqual({ kind: "new" });
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([{ appId: NEW_APP_ID }]);
    expect(container.querySelector("div[data-choice]")).toBeNull();
    expect(container.querySelector("div[data-step]")).not.toBeNull();
  });

  test("with no existing Battle.net the choice is skipped for the new-setup path", async () => {
    const { choice, render, fake } = flow(listed([]));
    await render();

    expect(container.querySelector("div[data-choice]")).toBeNull();
    expect(choice.current()).toEqual({ kind: "new" });

    await act(async () => choice.startNew());
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([{ appId: NEW_APP_ID }]);
    expect(container.querySelector("div[data-step]")).not.toBeNull();
  });

  test("shows the search while it runs and no choice before the answer", async () => {
    const { choice, render, fake } = flow({});
    await render();

    expect(text()).toContain("Looking for Battle.net");
    expect(container.querySelector("div[data-choice]")).toBeNull();
    expect(choice.current()).toBeNull();

    await act(async () =>
      fake.next("install.battleNets").resolve({ result: { battleNets: [SPIKE] }, error: null }),
    );
    expect(rows()).toEqual(["Battle.net ✓", "Set up a new Battle.net"]);
  });

  test("a failed search reads as an error with Try again, not as no Battle.net", async () => {
    const { choice, render, fake } = flow({ "install.battleNets": new Error("lost") });
    await render();

    expect(text()).toContain("Couldn't look for Battle.net");
    expect(container.querySelector("div[data-choice]")).toBeNull();
    expect(choice.current()).toBeNull();

    fake.answers["install.battleNets"] = { result: { battleNets: [OLDER] }, error: null };
    await press("Try again");
    expect(rows()).toEqual(["World of Warcraft ✓", "Set up a new Battle.net"]);
  });

  test("on DroidDeck nothing is offered", async () => {
    const { choice, render } = flow({
      "install.battleNets": {
        result: null,
        error: { code: "not_on_droiddeck", message: "DroidDeck sets up Battle.net itself" },
      },
    });
    await render();

    expect(container.textContent).toBe("");
    expect(choice.current()).toBeNull();
  });
});

describe("whether Install WoW is offered", () => {
  test("follows the engine: hidden on DroidDeck, offered elsewhere", async () => {
    const { readInstallWowAvailable } = await import("./battleNetChoice");
    const droidDeck = createFakeEngine({ "install.available": { available: false } });
    const deck = createFakeEngine({ "install.available": { available: true } });
    const lost = createFakeEngine({ "install.available": engineFailure("lost") });

    expect(await readInstallWowAvailable(droidDeck.rpc)).toBe(false);
    expect(await readInstallWowAvailable(deck.rpc)).toBe(true);
    expect(await readInstallWowAvailable(lost.rpc)).toBe(false);
  });
});
