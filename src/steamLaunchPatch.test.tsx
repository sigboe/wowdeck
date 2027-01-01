import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
// Decky's own patcher, so the wrapper patch runs against the real one.
import { afterPatch } from "@decky/ui/dist/utils/patcher.js";
import { JSDOM } from "jsdom";
import {
  act,
  Component,
  createElement,
  createRef,
  forwardRef,
  Fragment,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import type { InstallDownload, LaunchClient, LaunchState } from "../backend/src/api/contracts";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine, createEventRouter } from "./engineLink";
import { downloadStates } from "./testSupport/downloadStates";
import { createFakeEngine } from "./testSupport/fakeEngine";
import { saveSetting } from "./testSupport/saveSetting";

/*
 * Steam's private Play button, shaped like the Deck's (ADR 0016,
 * docs/ui/device-notes.md §8.4e): an exported forwardRef wrapper renders a
 * mobx observer class, whose prototype render locks each instance's own
 * render on first render. Its "Play from…" menu is built through the jsx
 * runtime module at call time.
 */

/** Steam's jsx runtime module: Steam calls `runtime.jsx(...)` when it builds the menu. */
const jsxRuntime = {
  jsx: (type: never, props: Record<string, unknown>, key?: string) =>
    createElement(type, key === undefined ? props : { ...props, key }),
  jsxs: () => null,
  Fragment,
};
const steamJsx = jsxRuntime.jsx;

/** The CSS module's class names, each the key itself. */
const cssModule = Object.fromEntries(
  [
    "PlayButtonContainer",
    "PlayButton",
    "ButtonChild",
    "HasRemoteText",
    "ShowingStreaming",
    "ButtonText",
    "ButtonRemoteText",
    "StreamingSelector",
    "StreamingContextMenuItem",
    "CheckContainer",
    "StreamingTargetLabel",
  ].map((key) => [key, key]),
);

interface Overview {
  appid: number;
  BIsSelectedClientLocal: () => boolean;
}

const Steam = {
  Label: (p: { text: string; remoteText?: ReactNode; showThrobber: boolean }) => (
    <div className="ButtonText">{p.remoteText ?? p.text}</div>
  ),
  Selector: (p: { overview: unknown; onClick?: (event: unknown) => void }) => (
    <button className="StreamingSelector" aria-label="Play from…" onClick={p.onClick} />
  ),
  Row: (p: { client: { clientid: string; client_name: string }; isLocalClient: boolean }) => (
    <div role="menuitem">
      {p.isLocalClient ? "Play on this Steam Deck" : `Stream from ${p.client.client_name}`}
    </div>
  ),
  Menu: (_: { onStreamingTargetSelected: () => void }) => (
    <div role="menu">
      {[
        [
          <Steam.Row key="0" client={{ clientid: "0", client_name: "steamdeck" }} isLocalClient />,
          <Steam.Row
            key="77"
            client={{ clientid: "77", client_name: "Kaptan" }}
            isLocalClient={false}
          />,
        ],
      ]}
    </div>
  ),
};

let shownMenu: ReactNode = null;
let menuFails = false;

class SteamPlayButton extends Component<{
  overview: Overview;
  navigator?: unknown;
  instance?: unknown;
}> {
  ShowStreamingMenu(event: { stopPropagation(): void; preventDefault(): void }) {
    event.stopPropagation();
    event.preventDefault();
    const menu = jsxRuntime.jsx(Steam.Menu as never, { onStreamingTargetSelected: () => {} });
    if (menuFails) throw new Error("Steam's menu failed");
    shownMenu = menu;
  }
  GetTextForRemoteClientAction() {
    return "";
  }
  // mobx-react's installer: the instance's own render, locked on first render.
  render(): ReactNode {
    Object.defineProperty(this, "render", {
      configurable: false,
      writable: false,
      value: () => (
        <div className="PlayButtonContainer Green ShowingStreaming">
          {[
            <button key="play" className="PlayButton ButtonChild">
              {[
                <svg key="icon" data-icon="play" />,
                <Steam.Label key="label" text="Play" showThrobber={false} />,
              ]}
            </button>,
            <Steam.Selector key="selector" overview={this.props.overview} onClick={() => {}} />,
          ]}
        </div>
      ),
    });
    return this.render();
  }
}

const steamClassRender = SteamPlayButton.prototype.render;

// Steam's wrapper adds `navigator` and `instance`; the patch finds it by those props.
const SteamPlayWrapper = forwardRef<unknown, { overview: Overview }>(
  function PlayWrapper(props, ref) {
    return createElement(SteamPlayButton, { ...props, navigator: null, instance: ref });
  },
);

/** The game page: Steam's Play block, then the addon section's anchor. */
class GamePage extends Component<{ appId: number; remote?: boolean }> {
  render() {
    const remote = this.props.remote === true;
    const overview = { appid: this.props.appId, BIsSelectedClientLocal: () => !remote };
    return (
      <div className="InnerContainer">
        <SteamPlayWrapper overview={overview} />
        <div className="wowdeck-anchor" />
      </div>
    );
  }
}

/** Decky's `getReactInstance` (its module reads `window` on import): the DOM node's fiber. */
const getReactInstance = (node: object) =>
  (node as Record<string, unknown>)[
    Object.keys(node).find((key) => key.startsWith("__reactFiber")) ?? ""
  ];

mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: {},
  afterPatch,
  getReactInstance,
  appDetailsClasses: { InnerContainer: "InnerContainer" },
  findClassModule: (filter: (module: Record<string, unknown>) => boolean) =>
    filter(cssModule) ? cssModule : undefined,
  findModule: (filter: (module: unknown) => boolean) =>
    filter(jsxRuntime) ? jsxRuntime : undefined,
  findModuleExport: (filter: (candidate: unknown) => boolean) =>
    [Steam.Menu, SteamPlayWrapper].find(filter),
}));
/** Every toast's title and body, in order. */
const toasts: Array<{ title: string; body: string }> = [];
mock.module("@decky/api", () => ({
  toaster: {
    toast: ({ title, body }: { title: string; body: string }) => toasts.push({ title, body }),
  },
}));

const { createSteamLaunchPatch, createSteamLaunchSwitch } = await import("./steamLaunchPatch");
const { settingsStore } = await import("./settings");
const { linkedGamesStore } = await import("./linkedGames");
const { createInstallDownload } = await import("./installDownload");
const { steamLaunchState } = await import("./steamLaunchActions");

const battlenet: LaunchClient = {
  kind: "battlenet",
  id: "battlenet",
  name: "Battle.net",
  shortName: "Battle.net",
};
const forever: LaunchClient = {
  kind: "wow",
  id: "forever",
  name: "World of Warcraft: Forever",
  shortName: "Forever",
};
const state: LaunchState = {
  clients: [battlenet, forever],
  target: forever,
  entryRunning: false,
  gameRunning: "not_running",
  busy: false,
};

const FOREVER_ICON = "data:image/x-icon;base64,AAABAA==";

let dom: JSDOM;
let root: Root;
let menuRoot: Root;
let disconnect: () => void;
let fake: ReturnType<typeof createFakeEngine>;
let patch: ReturnType<typeof createSteamLaunchPatch>;
const page = createRef<GamePage>();
const env = globalThis as {
  window?: unknown;
  CSS?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const oldWindow = env.window;
const oldDebug = console.debug;

beforeEach(async () => {
  dom = new JSDOM('<div id="root"></div><div id="menu"></div>');
  env.window = dom.window;
  env.CSS = { escape: (value: string) => value };
  env.IS_REACT_ACT_ENVIRONMENT = true;
  // Decky's patcher logs every patch and unpatch.
  console.debug = () => {};
  shownMenu = null;
  menuFails = false;
  toasts.length = 0;
  fake = createFakeEngine({
    "addons.updateSummary": { installations: [], failures: [] },
    "settings.get": {
      settings: {
        ...defaultSettings(),
        steamAutoCheck: false,
      },
    },
    "linkedGames.get": {
      enabled: true,
      games: [{ appId: 42, name: "WoW", source: "found" }],
      removed: [],
      playOwner: "wowdeck",
    },
    "launch.state": { state },
    "launch.icon": ({ targetId }) => ({ icon: targetId === "forever" ? FOREVER_ICON : null }),
  });
  disconnect = connectEngine(fake);
  await settingsStore.load();
  await linkedGamesStore.load();
  root = createRoot(dom.window.document.getElementById("root")!);
  menuRoot = createRoot(dom.window.document.getElementById("menu")!);
  patch = createSteamLaunchPatch();
});

afterEach(async () => {
  patch.dispose();
  await act(async () => {
    root.unmount();
    menuRoot.unmount();
  });
  disconnect();
  dom.window.close();
  env.window = oldWindow;
  delete env.CSS;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  console.debug = oldDebug;
});

const doc = () => dom.window.document;
const playText = () => doc().querySelector("#root .PlayButton")?.textContent;
const anchor = () => doc().querySelector(".wowdeck-anchor") as HTMLElement;

async function showPage(appId = 42, { remote = false } = {}) {
  await act(async () => root.render(<GamePage ref={page} appId={appId} remote={remote} />));
}

/** The addon section mounted: attach, then let the launch state arrive. */
async function attach(appId = 42) {
  await act(async () => patch.attach(anchor(), appId));
  await act(async () => {});
}

async function openMenu() {
  await act(async () => (doc().querySelector('[aria-label="Play from…"]') as HTMLElement).click());
}

test("a page open when the plugin loads remounts Play through the patch, and disposal restores Steam's", async () => {
  await showPage();
  expect(playText()).toBe("Play");

  patch.install();
  await attach();
  expect(playText()).toBe("PlayForever");
  expect(doc().querySelector("#root .PlayButton")?.className).toContain("HasRemoteText");

  patch.dispose();
  // Steam's export gets its own render back, not an inert patch.
  expect((SteamPlayWrapper as unknown as { render: { name: string } }).render.name).toBe(
    "PlayWrapper",
  );
  await act(async () => page.current!.forceUpdate());
  expect(playText()).toBe("Play");
  expect(doc().querySelector("#root .PlayButton")?.className).not.toContain("HasRemoteText");
});

test("Play draws the target's icon from its own read, once per page open", async () => {
  patch.install();
  await showPage();
  await attach();
  const icon = () => doc().querySelector("#root .PlayButton image")?.getAttribute("href");
  expect(icon()).toBe(FOREVER_ICON);
  expect(JSON.stringify(state)).not.toContain("data:");
  expect(fake.paramsOf("launch.icon")).toEqual([{ appId: 42, targetId: "forever" }]);

  // Reopening the page reads again: an icon that failed to read gets another try.
  await act(async () => root.render(null));
  await showPage();
  await attach();
  expect(icon()).toBe(FOREVER_ICON);
  expect(fake.paramsOf("launch.icon")).toHaveLength(2);
});

test("a page opened after the plugin loads renders patched, and other games keep Steam's Play", async () => {
  patch.install();
  await showPage();
  await attach();
  expect(playText()).toBe("PlayForever");

  await showPage(7);
  await attach(7);
  expect(playText()).toBe("Play");
});

test("a linked page with no launch state (DroidDeck owns Play) keeps Steam's Play", async () => {
  fake.answers["launch.state"] = { state: null };
  patch.install();
  await showPage();
  await attach();
  expect(fake.paramsOf("launch.state")).toEqual([{ appId: 42 }]);
  expect(playText()).toBe("Play");
  expect(doc().querySelector("#root .PlayButton")?.className).not.toContain("HasRemoteText");
});

test("Play from… shows Steam's menu with our rows in place of the local one, then restores Steam's jsx", async () => {
  patch.install();
  await showPage();
  await attach();

  await openMenu();
  expect(jsxRuntime.jsx).toBe(steamJsx);
  await act(async () => menuRoot.render(shownMenu));
  await act(async () => {});
  const rows = [...doc().querySelectorAll('#menu [role="menuitem"]')].map((row) => row.textContent);
  expect(rows).toEqual(["Battle.net", "World of Warcraft: Forever", "Stream from Kaptan"]);
});

describe("the check mark's box in Play from… (#567)", () => {
  afterEach(() => {
    cssModule.CheckContainer = "CheckContainer";
  });

  /** Each WoWDeck row's box: its class, its size and the size of a check in it. */
  async function boxes() {
    patch.install();
    await showPage();
    await attach();
    await openMenu();
    await act(async () => menuRoot.render(shownMenu));
    await act(async () => {});
    const size = (element: Element) => {
      const { width, height } = dom.window.getComputedStyle(element);
      return `${width} ${height}`;
    };
    return [...doc().querySelectorAll('#menu [role="menuitem"]')].slice(0, 2).map((row) => {
      const box = row.firstElementChild!;
      const check = box.querySelector("svg");
      return { box: box.className, size: size(box), check: check && size(check) };
    });
  }

  test("Steam's class sizes it, and WoWDeck adds no size of its own", async () => {
    const [unchecked, checked] = await boxes();
    expect(unchecked).toEqual({ box: "CheckContainer", size: "auto auto", check: null });
    expect(checked).toMatchObject({ box: "CheckContainer", size: "auto auto" });
    expect(checked?.check).not.toBeNull();
    expect(doc().querySelector("#menu style")).toBeNull();
  });

  // Decky 4's table reads "" for a class it doesn't map.
  test.each([["missing"], ["empty"]])(
    "18×18 on every row when Steam's class is %s",
    async (kind) => {
      if (kind === "missing") delete cssModule.CheckContainer;
      else cssModule.CheckContainer = "";
      const [unchecked, checked] = await boxes();
      expect(unchecked).toMatchObject({ size: "18px 18px", check: null });
      expect(checked).toMatchObject({ size: "18px 18px", check: "18px 18px" });
    },
  );
});

test("a menu that throws while it is built still gets Steam's jsx back", async () => {
  patch.install();
  await showPage();
  await attach();

  menuFails = true;
  // The chevron's handler, called directly: a click would rethrow through React's dispatch.
  const chevron = doc().querySelector('[aria-label="Play from…"]')!;
  const { onClick } = (getReactInstance(chevron) as { memoizedProps: { onClick: () => void } })
    .memoizedProps;
  expect(() => onClick()).toThrow("Steam's menu failed");
  expect(jsxRuntime.jsx).toBe(steamJsx);
  expect(shownMenu).toBeNull();
});

/** Steam's Play button has no WoWDeck hook: its wrapper and class render are Steam's own. */
function steamUnhooked(): boolean {
  return (
    (SteamPlayWrapper as unknown as { render: { name: string } }).render.name === "PlayWrapper" &&
    SteamPlayButton.prototype.render === steamClassRender
  );
}

/** Options' "Choose the WoW version from Play" toggle, then the launch state arrives. */
async function setLaunchMenu(on: boolean) {
  await saveSetting(settingsStore, fake, { steamLaunchMenu: on });
  await act(async () => {});
}

describe("Choose the WoW version from Play", () => {
  let launchSwitch: ReturnType<typeof createSteamLaunchSwitch> | undefined;
  afterEach(async () => {
    await act(async () => launchSwitch?.dispose());
    launchSwitch = undefined;
  });

  /** The addon section mounted on the open page and handed it to the switch. */
  async function attachToSwitch(appId = 42) {
    await act(async () => void launchSwitch!.attach(anchor(), appId));
    await act(async () => {});
  }

  test("off: a linked page keeps Steam's Play button, with no hook and no launch reads", async () => {
    await setLaunchMenu(false);
    launchSwitch = createSteamLaunchSwitch();
    await showPage();
    await attachToSwitch();
    expect(playText()).toBe("Play");
    expect(steamUnhooked()).toBe(true);
    expect(fake.paramsOf("launch.state")).toEqual([]);
    expect(fake.paramsOf("launch.icon")).toEqual([]);
  });

  test("flipped with the page open: on remounts Play through the patch, off restores Steam's, on again keeps the target", async () => {
    await setLaunchMenu(false);
    launchSwitch = createSteamLaunchSwitch();
    await showPage();
    await attachToSwitch();

    await setLaunchMenu(true);
    expect(playText()).toBe("PlayForever");
    expect(steamUnhooked()).toBe(false);

    await setLaunchMenu(false);
    expect(playText()).toBe("Play");
    expect(doc().querySelector("#root .PlayButton")?.className).not.toContain("HasRemoteText");
    expect(steamUnhooked()).toBe(true);

    await setLaunchMenu(true);
    expect(playText()).toBe("PlayForever");
    expect(fake.paramsOf("launch.select")).toEqual([]);
  });

  test("after off then on, the next page open renders through the patch", async () => {
    launchSwitch = createSteamLaunchSwitch();
    await showPage();
    let detach: () => void = () => {};
    await act(async () => {
      detach = launchSwitch!.attach(anchor(), 42);
    });
    detach();
    await setLaunchMenu(false);
    await setLaunchMenu(true);
    await act(async () => root.render(null));
    await showPage();
    await attachToSwitch();
    expect(playText()).toBe("PlayForever");
  });
});

test("an icon-change event updates the open Play button and ignores another target", async () => {
  patch.install();
  await showPage();
  await attach();
  const icon = () => doc().querySelector("#root .PlayButton image")?.getAttribute("href");
  const svg = "data:image/svg+xml;base64,PHN2Zy8+";
  fake.answers["launch.icon"] = { icon: svg };
  await act(async () =>
    fake.emit({ event: "launch.iconChanged", params: { appId: 42, targetId: "retail" } }),
  );
  expect(icon()).toBe(FOREVER_ICON);
  await act(async () =>
    fake.emit({ event: "launch.iconChanged", params: { appId: 42, targetId: "forever" } }),
  );
  expect(icon()).toBe(svg);
});

test("switching targets discards artwork still arriving for the old target", async () => {
  patch.install();
  await showPage();
  await attach();
  delete fake.answers["launch.icon"];
  await act(async () =>
    fake.emit({ event: "launch.iconChanged", params: { appId: 42, targetId: "forever" } }),
  );
  const old = fake.next("launch.icon");
  fake.answers["launch.state"] = { state: { ...state, target: state.clients[0]! } };
  await act(async () =>
    fake.emit({
      event: "launch.completed",
      params: { appId: 42, clientName: "Battle.net", outcome: "confirmed" },
    }),
  );
  await act(async () => old.resolve({ icon: "data:image/svg+xml;base64,c3RhbGU=" }));
  expect(doc().querySelector("#root .PlayButton image")?.getAttribute("href")).not.toBe(
    "data:image/svg+xml;base64,c3RhbGU=",
  );
});

test("an image render failure retains the generic Play glyph", async () => {
  patch.install();
  await showPage();
  await attach();
  const image = doc().querySelector("#root .PlayButton image")!;
  await act(async () => {
    image.dispatchEvent(new dom.window.Event("error"));
  });
  expect(doc().querySelector("#root .PlayButton image")).toBeNull();
  expect(playText()).toBe("PlayForever");
});

for (const id of ["classic", "forever", "battlenet"]) {
  test(`${id} keeps its icon dimensions and accepts only its own artwork updates`, async () => {
    const target: LaunchClient =
      id === "battlenet"
        ? battlenet
        : {
            kind: "wow",
            id,
            name: id === "classic" ? "World of Warcraft Classic" : forever.name,
            shortName: id === "classic" ? "Classic" : "Forever",
          };
    fake.answers["launch.state"] = { state: { ...state, clients: [battlenet, target], target } };
    fake.answers["launch.icon"] = { icon: FOREVER_ICON };
    patch.install();
    await showPage();
    await attach();
    await act(async () =>
      fake.emit({ event: "launch.iconChanged", params: { appId: 42, targetId: id } }),
    );
    const image = () => doc().querySelector("#root .PlayButton image");
    const dimensions = [image()?.getAttribute("width"), image()?.getAttribute("height")];
    expect(image()?.getAttribute("href")).toBe(FOREVER_ICON);
    const svg = "data:image/svg+xml;base64,PHN2Zy8+";
    if (id !== "battlenet") fake.answers["launch.icon"] = { icon: svg };
    await act(async () =>
      fake.emit({ event: "launch.iconChanged", params: { appId: 99, targetId: id } }),
    );
    expect(image()?.getAttribute("href")).toBe(FOREVER_ICON);
    await act(async () =>
      fake.emit({ event: "launch.iconChanged", params: { appId: 42, targetId: id } }),
    );
    expect(image()?.getAttribute("href")).toBe(id === "battlenet" ? FOREVER_ICON : svg);
    expect([image()?.getAttribute("width"), image()?.getAttribute("height")]).toEqual(dimensions);
    expect(dimensions).toEqual(["24", "24"]);
  });
}

test("switching from Classic to Forever rejects a late Classic SVG", async () => {
  const classic: LaunchClient = {
    kind: "wow",
    id: "classic",
    name: "World of Warcraft Classic",
    shortName: "Classic",
  };
  fake.answers["launch.state"] = {
    state: { ...state, target: classic, clients: [battlenet, classic, forever] },
  };
  patch.install();
  await showPage();
  await attach();
  delete fake.answers["launch.icon"];
  await act(async () =>
    fake.emit({ event: "launch.iconChanged", params: { appId: 42, targetId: "classic" } }),
  );
  const old = fake.next("launch.icon");
  fake.answers["launch.state"] = { state };
  fake.answers["launch.icon"] = { icon: FOREVER_ICON };
  await act(async () =>
    fake.emit({
      event: "launch.completed",
      params: { appId: 42, clientName: "Forever", outcome: "confirmed" },
    }),
  );
  await act(async () => old.resolve({ icon: "data:image/svg+xml;base64,c3RhbGU=" }));
  expect(playText()).toBe("PlayForever");
  expect(doc().querySelector("#root .PlayButton image")?.getAttribute("href")).toBe(FOREVER_ICON);
});

describe("Play while Install WoW's client download runs (#414)", () => {
  /** A Battle.net shortcut Install WoW made: not linked until its download finishes. */
  const NEW_SHORTCUT = 7;
  /** The download in `state` (built by the engine's state machine), on shortcut `appId`. */
  const on = (
    appId: number,
    state: InstallDownload = downloadStates.downloading(),
  ): InstallDownload => ({ ...state, appId });

  /** The download store, read once from the engine and following its events. */
  async function downloadStore(download: InstallDownload | null) {
    fake.answers["install.downloadState"] = { download };
    const router = createEventRouter();
    fake.subscribe(router.dispatch);
    const store = createInstallDownload({ rpc: fake.rpc, events: router });
    await store.load();
    return store;
  }

  const emitDownload = (download: InstallDownload) =>
    act(async () => fake.emit({ event: "install.download", params: download }));

  async function pressPlay() {
    await act(async () => (doc().querySelector("#root .PlayButton") as HTMLElement).click());
  }

  test("a new shortcut's Play reads Installing… and does nothing while its download runs, then is Steam's again", async () => {
    const download = await downloadStore(on(NEW_SHORTCUT));
    patch.dispose();
    patch = createSteamLaunchPatch({ download });
    patch.install();
    await showPage(NEW_SHORTCUT);
    await attach(NEW_SHORTCUT);
    expect(playText()).toBe("Installing…");
    await pressPlay();
    expect(fake.paramsOf("launch.start")).toEqual([]);
    // Not linked: no launch state to read.
    expect(fake.paramsOf("launch.state")).toEqual([]);

    await emitDownload(on(NEW_SHORTCUT, downloadStates.pausedByPlayer()));
    expect(playText()).toBe("Installing…");
    // Waiting for its card it still runs, as the page's box and the tile say.
    await emitDownload(on(NEW_SHORTCUT, downloadStates.waitingForCard()));
    expect(playText()).toBe("Installing…");
    await emitDownload(on(NEW_SHORTCUT, downloadStates.registering()));
    expect(playText()).toBe("Installing…");

    await emitDownload(on(NEW_SHORTCUT, downloadStates.finished()));
    expect(playText()).toBe("Play");
  });

  test("Play on another app's page stays Steam's while a download runs elsewhere", async () => {
    const download = await downloadStore(on(NEW_SHORTCUT));
    patch.dispose();
    patch = createSteamLaunchPatch({ download });
    patch.install();
    await showPage(9);
    await attach(9);
    expect(playText()).toBe("Play");
  });

  test("a download that ended in the handoff leaves a new shortcut's Play Steam's", async () => {
    const download = await downloadStore(on(NEW_SHORTCUT, downloadStates.handoff()));
    patch.dispose();
    patch = createSteamLaunchPatch({ download });
    patch.install();
    await showPage(NEW_SHORTCUT);
    await attach(NEW_SHORTCUT);
    expect(playText()).toBe("Play");
  });

  test("a linked shortcut's Play reads Installing… over its client and starts nothing, its menu unchanged", async () => {
    const download = await downloadStore(on(42));
    patch.dispose();
    patch = createSteamLaunchPatch({ download });
    patch.install();
    await showPage();
    await attach();
    expect(playText()).toBe("Installing…Forever");
    await pressPlay();
    expect(fake.paramsOf("launch.start")).toEqual([]);

    await openMenu();
    await act(async () => menuRoot.render(shownMenu));
    await act(async () => {});
    const rows = [...doc().querySelectorAll('#menu [role="menuitem"]')].map((r) => r.textContent);
    expect(rows).toEqual(["Battle.net", "World of Warcraft: Forever", "Stream from Kaptan"]);

    await emitDownload(on(42, downloadStates.finished()));
    expect(playText()).toBe("PlayForever");
  });

  test("with Play starts WoW off, a downloading shortcut's Play is Steam's, with no hook", async () => {
    const download = await downloadStore(on(NEW_SHORTCUT));
    await setLaunchMenu(false);
    const launchSwitch = createSteamLaunchSwitch({ download });
    try {
      await showPage(NEW_SHORTCUT);
      await act(async () => void launchSwitch.attach(anchor(), NEW_SHORTCUT));
      expect(playText()).toBe("Play");
      expect(steamUnhooked()).toBe(true);

      await setLaunchMenu(true);
      expect(playText()).toBe("Installing…");
    } finally {
      await act(async () => launchSwitch.dispose());
    }
  });
});

describe("Play while the card is out (#420)", () => {
  const cardOut = { state: null, cardOut: { name: "WoWCard" } };

  async function pressPlay() {
    await act(async () => (doc().querySelector("#root .PlayButton") as HTMLElement).click());
  }

  test("a card shortcut's Play reads Insert card over the card's name, and pressing it says so and starts nothing", async () => {
    fake.answers["launch.state"] = cardOut;
    patch.install();
    await showPage();
    await attach();
    expect(playText()).toBe("Insert cardWoWCard");
    expect(doc().querySelector("#root .PlayButton")?.className).toContain("HasRemoteText");

    await pressPlay();
    expect(toasts).toEqual([{ title: "Insert WoWCard to play", body: "" }]);
    expect(fake.paramsOf("launch.start")).toEqual([]);
  });

  test("with the card back in, Play is WoWDeck's usual Play again on the next read, and starts the client", async () => {
    fake.answers["launch.state"] = cardOut;
    fake.answers["launch.start"] = { state };
    patch.install();
    await showPage();
    await attach();
    expect(playText()).toBe("Insert cardWoWCard");

    fake.answers["launch.state"] = { state };
    // The page reads launch state every 2 s; this stands in for the next read.
    await act(async () => steamLaunchState.invalidate());
    await act(async () => {});
    expect(playText()).toBe("PlayForever");

    // Steam can start the shortcut: Play asks the engine to start Forever.
    (dom.window as unknown as { SteamClient: unknown }).SteamClient = {
      Apps: { RunGame: () => true },
    };
    await pressPlay();
    await act(async () => {});
    expect(fake.paramsOf("launch.start")).toEqual([{ appId: 42, canStartSteam: true }]);
    expect(toasts).toEqual([]);
  });

  test("a linked shortcut on internal storage with no launch state never reads Insert card", async () => {
    fake.answers["launch.state"] = { state: null };
    patch.install();
    await showPage();
    await attach();
    expect(playText()).toBe("Play");

    await pressPlay();
    expect(toasts).toEqual([]);
  });

  test("with a stream target selected, Play stays Steam's: the streaming PC may hold the card", async () => {
    fake.answers["launch.state"] = cardOut;
    patch.install();
    await showPage(42, { remote: true });
    await attach();
    expect(playText()).toBe("Play");
  });
});

describe("Play while an adopted card is getting ready (#422)", () => {
  const gettingReady = { state: null, gettingReady: { name: "WoWCard" } };

  async function pressPlay() {
    await act(async () => (doc().querySelector("#root .PlayButton") as HTMLElement).click());
  }

  test("reads Getting <card> ready…, and pressing it says so and starts nothing", async () => {
    fake.answers["launch.state"] = gettingReady;
    patch.install();
    await showPage();
    await attach();
    expect(playText()).toBe("Getting WoWCard ready…");

    await pressPlay();
    expect(toasts).toEqual([
      {
        title: "Getting WoWCard ready…",
        body: "Play works once it's done. This can take several minutes.",
      },
    ]);
    expect(fake.paramsOf("launch.start")).toEqual([]);
  });

  test("once the setup ends, Play is WoWDeck's usual Play again on the next read", async () => {
    fake.answers["launch.state"] = gettingReady;
    patch.install();
    await showPage();
    await attach();
    expect(playText()).toBe("Getting WoWCard ready…");

    fake.answers["launch.state"] = { state };
    // The page reads launch state every 2 s; this stands in for the next read.
    await act(async () => steamLaunchState.invalidate());
    await act(async () => {});
    expect(playText()).toBe("PlayForever");
  });

  test("with a stream target selected, Play stays Steam's", async () => {
    fake.answers["launch.state"] = gettingReady;
    patch.install();
    await showPage(42, { remote: true });
    await attach();
    expect(playText()).toBe("Play");
  });
});

describe("the Play from… chevron's pulse (#484)", () => {
  const row = () => doc().querySelector("#root .PlayButtonContainer")!;
  const pulsing = () => row().classList.contains("wowdeck-play-from-attention");
  const pulseCss = () => doc().querySelector("#root style")?.textContent ?? "";

  test("a fresh install pulses the chevron until the first press, and then never again", async () => {
    patch.install();
    await showPage();
    await attach();
    expect(pulsing()).toBe(true);
    expect(pulseCss()).toContain(".wowdeck-play-from-attention .StreamingSelector");

    await openMenu();
    expect(shownMenu).not.toBeNull();
    expect(fake.paramsOf("settings.set")).toEqual([{ settings: { playFromMenuOpened: true } }]);
    await act(async () =>
      fake
        .next("settings.set")
        .resolve({ settings: { ...settingsStore.get().settings, playFromMenuOpened: true } }),
    );
    expect(pulsing()).toBe(false);
    expect(toasts).toEqual([]);

    await openMenu();
    expect(fake.paramsOf("settings.set")).toHaveLength(1);
    expect(pulsing()).toBe(false);
  });

  test("a failed note of the first press stays silent, and the pulse shows again", async () => {
    patch.install();
    await showPage();
    await attach();
    await openMenu();
    await act(async () => fake.next("settings.set").reject("engine_restarting"));
    expect(toasts).toEqual([]);
    expect(pulsing()).toBe(true);
  });

  test("a player who opened the menu before sees no pulse", async () => {
    await saveSetting(settingsStore, fake, { playFromMenuOpened: true });
    patch.install();
    await showPage();
    await attach();
    expect(row().className).toContain("ShowingStreaming");
    expect(pulsing()).toBe(false);
    expect(pulseCss()).toBe("");
  });
});
