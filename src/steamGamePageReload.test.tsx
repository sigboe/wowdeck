import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
// Decky's own patcher, so renderFunc and the Play wrapper are patched as on a device.
import { afterPatch } from "@decky/ui/dist/utils/patcher.js";
import { JSDOM } from "jsdom";
import {
  act,
  Component,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ComponentType,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LaunchState } from "../backend/src/api/contracts";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { DOWNLOAD_APP_ID, downloadStates } from "./testSupport/downloadStates";
import { createFakeEngine, type FakeEngine } from "./testSupport/fakeEngine";
import { createSteamRouter, steamElement } from "./testSupport/steamRouter";
import {
  createSteamPlay,
  getReactInstance,
  steamPlayClassNames,
  type SteamOverview as Overview,
} from "./testSupport/steamPlay";

/*
 * WoW's page in Steam's library staying open while Decky reloads WoWDeck
 * (#569). Steam's page is shaped as on the device (docs/ui/device-notes.md
 * §8.4e and §8.4h), in the router of testSupport/steamRouter.tsx. Steam draws
 * the whole route again when its Play button mounts or gets focus (DEVICE
 * kaptan 2027-01-01), so a page that was open as WoWDeck unloaded comes back
 * without WoWDeck's patch.
 */

const WOW = 42;

const { SteamPlayWrapper } = createSteamPlay(undefined, () => steam.redraw());
/** Steam puts focus on its Activity tab when the element that has it goes. */
let steamMovesFocus = false;
const focusActivityTab = () => doc().querySelector<HTMLElement>(".tabs")!.focus();
/** Steam puts focus on Play when it draws the page the player is on anew. */
let steamFocusesPlay = true;

class PlayBar extends Component<{ overview: Overview }> {
  componentDidUpdate() {
    if (steamMovesFocus && focused() === doc().body) focusActivityTab();
  }
  render() {
    return <SteamPlayWrapper overview={this.props.overview} />;
  }
}

const PlaySectionContext = createContext<ComponentType<{ overview: Overview }>>(() => null);
const PlaySection = ({ overview }: { overview: Overview }) =>
  steamElement(
    "div",
    { className: "InnerContainer" },
    steamElement(PlayBar, { overview }),
    steamElement("button", { className: "tabs" }, "Activity"),
  );
const PageBody = ({ overview }: { overview: Overview }) => {
  const Section = useContext(PlaySectionContext);
  return <Section overview={overview} />;
};
/** The component under Steam's route: it draws the page through its `renderFunc` prop. */
class GamePage extends Component<{ renderFunc: () => ReactNode }> {
  static hadFocus = false;
  componentDidMount() {
    if (GamePage.hadFocus && steamFocusesPlay) play().focus();
    GamePage.hadFocus = false;
  }
  componentWillUnmount() {
    GamePage.hadFocus =
      activeDocument === doc() && (!!doc().querySelector(".gpfocus") || focused() !== doc().body);
  }
  render() {
    return this.props.renderFunc();
  }
}
let openPage: GamePage | null = null;
/** The app whose page Steam is on. */
let openApp = WOW;

const steam = createSteamRouter(
  "/library/app/:appid",
  steamElement(GamePage, {
    ref: (page: GamePage | null) => void (openPage = page),
    renderFunc: () =>
      steamElement(
        PlaySectionContext.Provider,
        { value: PlaySection },
        steamElement(PageBody, {
          overview: { appid: openApp, BIsSelectedClientLocal: () => true },
        }),
      ),
  }),
);

const classNames = steamPlayClassNames();

function findInReactTree(node: unknown, filter: (node: unknown) => boolean): unknown {
  if (!node || typeof node !== "object") return undefined;
  if (filter(node)) return node;
  const below = Array.isArray(node)
    ? node
    : [(node as { props?: unknown }).props, (node as { children?: unknown }).children];
  for (const next of below) {
    const found = findInReactTree(next, filter);
    if (found) return found;
  }
  return undefined;
}

/** Steam's Focusable, which leaves Steam's navigation as it unmounts. */
function Focusable(props: {
  className?: string;
  role?: string;
  onActivate?: () => void;
  children?: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const here = element.current!;
    return () => {
      if (steamMovesFocus && here.contains(focused())) focusActivityTab();
    };
  }, []);
  return (
    <div
      ref={element}
      className={props.className}
      role={props.role}
      tabIndex={props.onActivate ? -1 : undefined}
      onClick={props.onActivate}
    >
      {props.children}
    </div>
  );
}

/** The document holding Steam's active navigation tree; null when Steam doesn't say. */
let activeDocument: Document | null = null;

mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: {},
  Focusable,
  getFocusNavController: () =>
    activeDocument && {
      GetActiveNavTree: () => ({ m_Root: { m_element: activeDocument!.body } }),
    },
  afterPatch,
  appDetailsClasses: { InnerContainer: "InnerContainer" },
  createReactTreePatcher: () => () => {},
  findInReactTree,
  findSP: () => undefined,
  getReactInstance,
  getReactRoot: (node: object) =>
    (node as Record<string, unknown>)[
      Object.keys(node).find((key) => key.startsWith("__reactContainer$")) ?? ""
    ],
  findClassModule: (filter: (module: Record<string, unknown>) => boolean) =>
    filter(classNames) ? classNames : undefined,
  findModule: () => undefined,
  findModuleExport: (filter: (candidate: unknown) => boolean) =>
    [SteamPlayWrapper].find((candidate) => filter(candidate)),
}));
mock.module("@decky/api", () => ({ toaster: { toast: () => {} }, routerHook: steam.routerHook }));

// Each load of the plugin evaluates its bundle again, so nothing in module scope survives a reload.
const bundles = ["./steamGamePage", "./steamGamePage?reloaded"];
const [first, second] = (await Promise.all(bundles.map((path) => import(path)))) as [
  typeof import("./steamGamePage"),
  typeof import("./steamGamePage"),
];
const { settingsStore } = await import("./settings");
const { linkedGamesStore } = await import("./linkedGames");
const { installDownload } = await import("./installDownload");

const launchState: LaunchState = {
  clients: [],
  target: { kind: "wow", id: "forever", name: "World of Warcraft: Forever", shortName: "Forever" },
  entryRunning: false,
  gameRunning: "not_running",
  busy: false,
};

/** A game that isn't linked when a test starts. */
const other = { appId: 7, name: "Battle.net", source: "found" } as const;

const env = globalThis as {
  window?: unknown;
  CSS?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const oldWindow = env.window;
const oldDebug = console.debug;

let dom: JSDOM;
let root: Root;
let fake: FakeEngine;
let disconnect: () => void;
let unload: (() => void) | undefined;

beforeEach(async () => {
  dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  env.window = dom.window;
  env.CSS = { escape: (value: string) => value };
  env.IS_REACT_ACT_ENVIRONMENT = true;
  // Decky's patcher logs every patch and unpatch.
  console.debug = () => {};
  steamMovesFocus = false;
  steamFocusesPlay = true;
  GamePage.hadFocus = false;
  activeDocument = dom.window.document;
  fake = createFakeEngine({
    "addons.updateSummary": { installations: [], failures: [] },
    "settings.get": { settings: { ...defaultSettings(), steamAutoCheck: false } },
    "linkedGames.get": {
      enabled: true,
      games: [{ appId: WOW, name: "World of Warcraft", source: "found" }],
      removed: [],
      playOwner: "wowdeck",
    },
    "launch.state": { state: launchState },
    "launch.icon": { icon: null },
    "install.downloadState": { download: null },
  });
  disconnect = connectEngine(fake);
  await settingsStore.load();
  await linkedGamesStore.load();
  await installDownload.load();
  root = createRoot(doc().getElementById("root")!);
  doc().addEventListener("focusin", (event) => {
    if ((event.target as Element).closest(".PlayButton")) steam.redraw();
  });
  await act(async () => root.render(steam.element));
});

afterEach(async () => {
  // In this order, or the patch stays for the next test's page.
  await act(async () => unload?.());
  unload = undefined;
  await act(async () => root.unmount());
  disconnect();
  dom.window.close();
  env.window = oldWindow;
  delete env.CSS;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  console.debug = oldDebug;
});

const load = (plugin: typeof first) =>
  act(async () => {
    unload = plugin.patchGamePage();
  });
const unloaded = () =>
  act(async () => {
    unload!();
    unload = undefined;
  });
const open = async (appId = WOW) => {
  await act(async () => steam.go(false));
  openApp = appId;
  await act(async () => steam.go(true));
};

const doc = () => dom.window.document;
const sections = () => doc().querySelectorAll(".wowdeck-game-section");
const boxes = () => [...doc().querySelectorAll(".wowdeck-page-box")].map((b) => b.textContent);
const button = (label: string) =>
  [...doc().querySelectorAll<HTMLElement>("[role=button]")].find((b) => b.textContent === label);
const play = () => doc().querySelector<HTMLElement>(".PlayButton")!;
const focused = () => doc().activeElement;
/** What Steam draws by itself. */
const STEAMS_OWN = '<div class="InnerContainer">';
const isSteamsOwn = () => {
  const html = doc().getElementById("root")!.innerHTML;
  return html.startsWith(STEAMS_OWN) && !html.includes("wowdeck") && play().textContent === "Play";
};

describe("WoWDeck reloads with WoW's page open", () => {
  test("unloading leaves Steam's own page", async () => {
    await load(first);
    await open();
    expect(boxes()).toHaveLength(1);
    expect(play().textContent).toBe("PlayForever");

    await unloaded();
    expect(isSteamsOwn()).toBe(true);
  });

  test("loading again puts one working set of boxes on the open page", async () => {
    await load(first);
    await open();
    await unloaded();

    fake.answers["launch.state"] = new Error("bridge disconnected");
    await load(second);
    expect(sections()).toHaveLength(1);
    expect(boxes()).toHaveLength(2);

    fake.answers["launch.state"] = { state: launchState };
    await act(async () => button("Retry")!.click());
    expect(boxes()).toHaveLength(1);
    expect(play().textContent).toBe("PlayForever");

    const before = fake.paramsOf("addons.updateSummary").length;
    await act(async () => button("Check for updates")!.click());
    expect(fake.paramsOf("addons.updateSummary").length).toBeGreaterThan(before);
  });

  test("the open page keeps one set when Steam draws it again, and so does a page opened later", async () => {
    await load(first);
    await open();
    await unloaded();
    await load(second);

    await act(async () => openPage!.forceUpdate());
    expect(sections()).toHaveLength(1);
    expect(boxes()).toHaveLength(1);

    await open();
    expect(sections()).toHaveLength(1);
    expect(boxes()).toHaveLength(1);

    await unloaded();
    expect(isSteamsOwn()).toBe(true);
    await open();
    expect(isSteamsOwn()).toBe(true);
  });

  test("the first press after a reload moves, on a page that stays as it is", async () => {
    await load(first);
    await open();
    await act(async () => play().focus());
    await unloaded();
    await load(second);

    const page = doc().querySelector(".InnerContainer");
    await act(async () => button("Check for updates")!.focus());
    await act(async () => play().focus());
    await act(async () => button("Check for updates")!.focus());
    expect(focused()).toBe(button("Check for updates")!);
    expect(doc().querySelector(".InnerContainer")).toBe(page);
    expect(boxes()).toHaveLength(1);
  });

  test("a page opened while WoWDeck was off gets the boxes and Play too", async () => {
    await open();
    expect(isSteamsOwn()).toBe(true);
    await load(first);
    expect(sections()).toHaveLength(1);
    expect(boxes()).toHaveLength(1);
    expect(play().textContent).toBe("PlayForever");
  });

  test("another game's open page is left alone until it is linked", async () => {
    await open(other.appId);
    const page = doc().querySelector(".InnerContainer");
    await load(first);
    expect(doc().querySelector(".InnerContainer")).toBe(page);

    const linked = linkedGamesStore.get();
    await act(async () =>
      linkedGamesStore.changed({
        ...linked,
        games: [...linked.games, other],
      }),
    );
    expect(sections()).toHaveLength(1);
    expect(boxes()).toHaveLength(1);
    expect(play().textContent).toBe("PlayForever");
  });

  test("nothing is drawn again once the player has left that page", async () => {
    await open(other.appId);
    await load(first);
    await act(async () => steam.go(false));
    const before = steam.draws();
    await act(async () => linkedGamesStore.changed({ ...linkedGamesStore.get(), games: [other] }));
    expect(steam.draws()).toBe(before);
  });

  test("with Play starts WoW off, unloading and loading change the boxes alone", async () => {
    fake.answers["settings.get"] = {
      settings: { ...defaultSettings(), steamAutoCheck: false, steamLaunchMenu: false },
    };
    await settingsStore.load();
    await load(first);
    await open();
    const tabs = doc().querySelector<HTMLElement>(".tabs")!;
    await act(async () => tabs.focus());
    await unloaded();
    expect(isSteamsOwn()).toBe(true);
    expect(focused()).toBe(tabs);

    await load(second);
    expect(boxes()).toHaveLength(1);
    expect(play().textContent).toBe("Play");
  });

  test("a download cancelled after the reload leaves no download box", async () => {
    const running = { ...downloadStates.downloading(), appId: DOWNLOAD_APP_ID };
    fake.emit({ event: "install.download", params: running });
    await load(first);
    await open(DOWNLOAD_APP_ID);
    expect(button("Pause")).toBeDefined();
    await unloaded();
    expect(isSteamsOwn()).toBe(true);

    await load(second);
    expect(boxes()).toHaveLength(1);
    await act(async () => button("Pause")!.click());
    expect(fake.pending("install.pause")).toHaveLength(1);

    await act(async () =>
      fake.emit({
        event: "install.download",
        params: { ...downloadStates.cancelled(), appId: DOWNLOAD_APP_ID },
      }),
    );
    expect(isSteamsOwn()).toBe(true);
  });
});

describe("focus as WoWDeck's boxes go", () => {
  test("focus on a box moves to Steam's Play button when WoWDeck unloads", async () => {
    await load(first);
    await open();
    await act(async () => button("My Addons")!.focus());
    await unloaded();
    expect(focused()).toBe(play());
  });

  test("so does focus on Retry", async () => {
    fake.answers["launch.state"] = new Error("bridge disconnected");
    await load(first);
    await open();
    await act(async () => button("Retry")!.focus());
    await unloaded();
    expect(focused()).toBe(play());
  });

  test("focus on Play stays on Play through a reload", async () => {
    await load(first);
    await open();
    await act(async () => play().focus());
    await unloaded();
    expect(focused()).toBe(play());
    await load(second);
    expect(play().textContent).toBe("PlayForever");
    expect(focused()).toBe(play());
  });

  test.each([[true], [false]])(
    "focus elsewhere on the page goes to Play as the page is drawn again (Steam does it: %s)",
    async (steams) => {
      steamFocusesPlay = steams;
      await open();
      await act(async () => doc().querySelector<HTMLElement>(".tabs")!.focus());
      await load(first);
      expect(boxes()).toHaveLength(1);
      expect(focused()).toBe(play());
    },
  );

  test("a page with no focus in it gets none", async () => {
    await load(first);
    await open();
    await unloaded();
    await load(second);
    expect(focused()).toBe(doc().body);
  });

  // Steam's own focus marker, with the browser's focus on <body> (§8.4c).
  const gamepadFocus = (element: HTMLElement) => element.classList.add("gpfocus");

  test("gamepad focus that the browser doesn't report counts too", async () => {
    await load(first);
    await open();
    gamepadFocus(button("My Addons")!);
    expect(focused()).toBe(doc().body);
    await unloaded();
    expect(focused()).toBe(play());

    play().blur();
    gamepadFocus(play());
    await load(second);
    expect(focused()).toBe(play());
  });

  test.each([["My Addons"], ["Retry"]])(
    "focus on %s goes to Play, also when Steam moves it to its Activity tab first",
    async (label) => {
      steamMovesFocus = true;
      fake.answers["launch.state"] = new Error("bridge disconnected");
      await load(first);
      await open();
      await act(async () => button(label)!.focus());
      await unloaded();
      expect(focused()).toBe(play());
    },
  );

  test("focus on Play comes back to Play when Steam moves it to its Activity tab first", async () => {
    steamMovesFocus = true;
    await load(first);
    await open();
    await act(async () => play().focus());
    await unloaded();
    expect(focused()).toBe(play());
    await load(second);
    expect(focused()).toBe(play());
  });

  describe("while the Quick Access menu has the controller", () => {
    /** What took focus on the page from here on. */
    async function inQuickAccess(from: HTMLElement) {
      await act(async () => from.focus());
      activeDocument = new JSDOM("").window.document;
      const taken: unknown[] = [];
      doc().addEventListener("focusin", (event) => taken.push(event.target));
      return taken;
    }

    test("a Retry that works leaves focus there", async () => {
      fake.answers["launch.state"] = new Error("bridge disconnected");
      await load(first);
      await open();
      const taken = await inQuickAccess(button("Retry")!);
      fake.answers["launch.state"] = { state: launchState };
      await act(async () => button("Retry")!.click());
      expect(button("Retry")).toBeUndefined();
      expect(taken).toEqual([]);
    });

    test("so does a reload, whatever had focus on the page", async () => {
      await load(first);
      await open();
      const taken = await inQuickAccess(play());
      await unloaded();
      await load(second);
      expect(play().textContent).toBe("PlayForever");
      expect(taken).toEqual([]);
    });
  });

  test("focus on a Cancel the handoff takes away goes to the box's button, then to Play", async () => {
    const at = (state: object) => ({ ...state, appId: DOWNLOAD_APP_ID }) as never;
    fake.emit({ event: "install.download", params: at(downloadStates.downloading()) });
    await load(first);
    await open(DOWNLOAD_APP_ID);
    await act(async () => button("Cancel")!.focus());
    await act(async () =>
      fake.emit({ event: "install.download", params: at(downloadStates.handoff()) }),
    );
    expect(focused()).toBe(button("Open Battle.net")!);

    await act(async () =>
      fake.emit({ event: "install.download", params: at(downloadStates.cancelled()) }),
    );
    expect(sections()).toHaveLength(0);
    expect(focused()).toBe(play());
  });
});
