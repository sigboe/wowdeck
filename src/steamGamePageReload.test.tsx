import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
// Decky's own patcher, so renderFunc and the Play wrapper are patched as on a device.
import { afterPatch } from "@decky/ui/dist/utils/patcher.js";
import { JSDOM } from "jsdom";
import {
  act,
  Component,
  createContext,
  createElement,
  forwardRef,
  useContext,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LaunchState } from "../backend/src/api/contracts";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { DOWNLOAD_APP_ID, downloadStates } from "./testSupport/downloadStates";
import { createFakeEngine, type FakeEngine } from "./testSupport/fakeEngine";

/*
 * WoW's page in Steam's library staying open while Decky reloads WoWDeck
 * (#569). Steam's page is shaped as on the device (docs/ui/device-notes.md
 * §8.4e and §8.4h), and Decky's router as in its router-hook.tsx: a patch
 * counts for pages opened after it, and adding or removing one never redraws
 * the page that is open.
 */

const WOW = 42;

interface Overview {
  appid: number;
  BIsSelectedClientLocal: () => boolean;
}
type Patch = (tree: { children: ReactElement }) => { children: ReactElement };

/** An element as Steam's production React makes it: React's development build freezes it, and patches write to it. */
function steamElement(
  type: unknown,
  props: Record<string, unknown>,
  ...children: ReactNode[]
): ReactElement {
  const element = createElement(type as ComponentType, props);
  const kids =
    children.length > 1 ? { children } : children.length ? { children: children[0] } : {};
  return { ...element, props: { ...props, ...kids } } as ReactElement;
}

/** Steam's Play button: a mobx observer class, which locks an instance's render on its first render. */
class SteamPlayButton extends Component<{ overview: Overview }> {
  ShowStreamingMenu() {}
  GetTextForRemoteClientAction() {}
  render(): ReactNode {
    Object.defineProperty(this, "render", {
      configurable: false,
      writable: false,
      value: () => (
        <div className="PlayButtonContainer">
          {[
            <button key="play" className="PlayButton">
              {[<svg key="icon" />, <SteamLabel key="label" text="Play" showThrobber={false} />]}
            </button>,
            <i key="selector" className="StreamingSelector" />,
          ]}
        </div>
      ),
    });
    return this.render();
  }
}
const SteamLabel = (p: { text: string; remoteText?: ReactNode; showThrobber: boolean }) => (
  <div className="ButtonText">{p.remoteText ?? p.text}</div>
);
const SteamPlayWrapper = forwardRef<unknown, { overview: Overview }>(
  function PlayWrapper(props, ref) {
    return createElement(SteamPlayButton as ComponentType<object>, {
      ...props,
      ...{ navigator: null, instance: ref },
    });
  },
);
class PlayBar extends Component<{ overview: Overview }> {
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
  render() {
    return this.props.renderFunc();
  }
}

const patches = new Set<Patch>();
const routerHook = {
  addPatch: (_path: string, patch: Patch) => (patches.add(patch), patch),
  removePatch: (_path: string, patch: Patch) => void patches.delete(patch),
};
/** App `appId`'s page as Steam draws it when it opens, with the patches Decky has then. */
function pageElement(appId: number): ReactElement {
  const overview = { appid: appId, BIsSelectedClientLocal: () => true };
  let tree = {
    children: steamElement(GamePage, {
      ref: (page: GamePage | null) => void (openPage = page),
      renderFunc: () =>
        steamElement(
          PlaySectionContext.Provider,
          { value: PlaySection },
          steamElement(PageBody, { overview }),
        ),
    }),
  };
  for (const patch of patches) tree = patch(tree);
  return tree.children;
}
let openPage: GamePage | null = null;

const classNames = Object.fromEntries(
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

mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: {},
  afterPatch,
  appDetailsClasses: { InnerContainer: "InnerContainer" },
  createReactTreePatcher: () => () => {},
  findInReactTree,
  findSP: () => undefined,
  getReactInstance: (node: object) =>
    (node as Record<string, unknown>)[
      Object.keys(node).find((key) => key.startsWith("__reactFiber")) ?? ""
    ],
  findClassModule: (filter: (module: Record<string, unknown>) => boolean) =>
    filter(classNames) ? classNames : undefined,
  findModule: () => undefined,
  findModuleExport: (filter: (candidate: unknown) => boolean) =>
    [SteamPlayWrapper].find((candidate) => filter(candidate)),
}));
mock.module("@decky/api", () => ({ toaster: { toast: () => {} }, routerHook }));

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
  patches.clear();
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
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterEach(async () => {
  await act(async () => root.unmount());
  unload?.();
  unload = undefined;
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
  await act(async () => root.render(null));
  await act(async () => root.render(pageElement(appId)));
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

  test("focus elsewhere on the page stays there", async () => {
    await load(first);
    await open();
    const tabs = doc().querySelector<HTMLElement>(".tabs")!;
    await act(async () => tabs.focus());
    await unloaded();
    await load(second);
    expect(focused()).toBe(tabs);
  });

  test("a page with no focus in it gets none", async () => {
    await load(first);
    await open();
    await unloaded();
    await load(second);
    expect(focused()).toBe(doc().body);
  });
});
