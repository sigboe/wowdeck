import { afterEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useLayoutEffect, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PluginSettings } from "../backend/src/api/contracts";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { createFakeEngine, type FakeEngine } from "./testSupport/fakeEngine";
import { saveSetting } from "./testSupport/saveSetting";

mock.module("@decky/ui", () => ({ ...deckyUiStub, QuickAccessTab: {} }));
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));

const { SteamPageBox } = await import("./components/SteamPageBox");
const { WowGameSection } = await import("./components/WowGameSection");
const { settingsStore } = await import("./settings");
const { steamLaunchState } = await import("./steamLaunchActions");
const { useResource } = await import("./useResource");

const env = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const oldWindow = env.window;
let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

/**
 * The addon section on linked app 42's page, with these settings:
 * `boxAbove` in the download box's place, `below` under the section.
 */
async function showSection(
  settings: Partial<PluginSettings> = {},
  { boxAbove, below }: { boxAbove?: ReactNode; below?: ReactNode } = {},
) {
  const dom = new JSDOM('<div id="root"></div>');
  env.window = dom.window;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const fake = createFakeEngine({
    "addons.updateSummary": { installations: [], failures: [] },
    "settings.get": {
      settings: {
        ...defaultSettings(),
        steamAutoCheck: false,
        ...settings,
      },
    },
  });
  const disconnect = connectEngine(fake);
  const container = dom.window.document.getElementById("root")!;
  const root: Root = createRoot(container);
  cleanup = async () => {
    await act(async () => root.unmount());
    disconnect();
    dom.window.close();
    env.window = oldWindow;
    delete env.IS_REACT_ACT_ENVIRONMENT;
  };
  await settingsStore.load();
  await act(async () => {
    root.render(
      <>
        <WowGameSection appId={42} attachLaunch={() => () => {}}>
          {boxAbove}
        </WowGameSection>
        {below}
      </>,
    );
  });
  const addonSection = () => container.querySelector(".wowdeck-game-section")!;
  const all = () => [...addonSection().querySelectorAll<HTMLElement>("[role=button]")];
  const buttons = () => all().map((b) => b.textContent);
  const retry = () => all().find((button) => button.textContent === "Retry");
  /** The label with focus; null while nothing has it. */
  const focused = () => {
    const { activeElement, body } = dom.window.document;
    return activeElement === body ? null : activeElement?.textContent;
  };
  return { fake, addonSection, all, buttons, retry, focused };
}

const setLaunchMenu = (fake: FakeEngine, on: boolean) =>
  saveSetting(settingsStore, fake, { steamLaunchMenu: on });

const inert = (b: HTMLElement | undefined) => b?.getAttribute("aria-disabled") === "true";

test("a failed launch read gets a box of its own with Retry", async () => {
  const { fake, addonSection, retry } = await showSection();
  expect(addonSection().querySelectorAll(".wowdeck-page-box")).toHaveLength(1);
  await act(async () => fake.next("launch.state").fail(new Error("bridge disconnected")));
  const boxes = addonSection().querySelectorAll(".wowdeck-page-box");
  expect(boxes).toHaveLength(2);
  expect(boxes[1]!.textContent).toContain("Couldn't check WoW launch status");
  expect(inert(retry())).toBe(false);
  await act(async () => retry()?.click());
  expect(inert(retry())).toBe(true);
  await act(async () => fake.next("launch.state").resolve({ state: null }));
  expect(retry()).toBeUndefined();
});

test("a linked page with no launch state (DroidDeck owns Play) shows no launch lines", async () => {
  const { fake, addonSection, buttons } = await showSection();
  await act(async () => fake.next("launch.state").resolve({ state: null }));
  expect(addonSection().textContent).toContain("WoW addons");
  expect(addonSection().textContent).not.toContain("launch");
  expect(buttons()).toEqual(["Check for updates", "My Addons"]);
});

test("with Choose the WoW version from Play off, the section reads no launch state and shows no launch lines", async () => {
  const { fake, addonSection, buttons } = await showSection({ steamLaunchMenu: false });
  expect(fake.paramsOf("launch.state")).toEqual([]);
  expect(addonSection().textContent).not.toContain("launch");
  expect(buttons()).toEqual(["Check for updates", "My Addons"]);

  // Turning it on with the page open starts the read (no line while it
  // reads); off again drops the launch box.
  await setLaunchMenu(fake, true);
  expect(fake.paramsOf("launch.state")).toHaveLength(1);
  expect(addonSection().textContent).not.toContain("launch");
  await act(async () => fake.next("launch.state").fail(new Error("bridge disconnected")));
  expect(buttons()).toContain("Retry");

  await setLaunchMenu(fake, false);
  expect(addonSection().textContent).not.toContain("launch");
  expect(buttons()).toEqual(["Check for updates", "My Addons"]);
});

describe("focus as the launch box goes", () => {
  /** The page with the launch box showing and focus on its Retry, pressed. */
  async function retrying(extra: { boxAbove?: ReactNode; below?: ReactNode } = {}) {
    const page = await showSection({}, extra);
    await act(async () => page.fake.next("launch.state").fail(new Error("bridge disconnected")));
    await act(async () => page.retry()!.focus());
    await act(async () => page.retry()!.click());
    expect(page.focused()).toBe("Retry");
    return page;
  }
  const answers = (fake: FakeEngine) =>
    act(async () => fake.next("launch.state").resolve({ state: null }));

  test("focus on Retry moves to the addons box's first button", async () => {
    const { fake, retry, focused } = await retrying();
    await answers(fake);
    expect(retry()).toBeUndefined();
    expect(focused()).toBe("Check for updates");
  });

  test("also when Steam has put it on its own tab already", async () => {
    /** Steam's tabs: they take the focus that a button leaves behind as it goes. */
    function SteamTabs() {
      const tab = useRef<HTMLButtonElement>(null);
      const { error } = useResource(steamLaunchState, "42");
      useLayoutEffect(() => {
        const doc = tab.current!.ownerDocument;
        if (!error && doc.activeElement === doc.body) tab.current!.focus();
      }, [error]);
      return <button ref={tab}>Activity</button>;
    }
    const { fake, focused } = await retrying({ below: <SteamTabs /> });
    await answers(fake);
    expect(focused()).toBe("Check for updates");
  });

  test("with a download's box above, it's still the addons box", async () => {
    const { fake, focused } = await retrying({
      boxAbove: <SteamPageBox line1="" line2="" buttons={[{ label: "Pause", onActivate() {} }]} />,
    });
    await answers(fake);
    expect(focused()).toBe("Check for updates");
  });

  test("a player who moved on while Retry was reading stays where they are", async () => {
    const { fake, all, retry, focused } = await retrying();
    await act(async () =>
      all()
        .find((b) => b.textContent === "My Addons")!
        .focus(),
    );
    await answers(fake);
    expect(retry()).toBeUndefined();
    expect(focused()).toBe("My Addons");
  });
});
