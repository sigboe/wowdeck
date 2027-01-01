import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { afterPatch } from "@decky/ui/dist/utils/patcher.js";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LaunchClient, LaunchState } from "../backend/src/api/contracts";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";
import { createSteamPlay, getReactInstance } from "./testSupport/steamPlay";

/*
 * steamPlayNoClasses.test.tsx's Steam build, with WoW's page already open as
 * WoWDeck loads: Steam drew Play before the patch. In a file of its own
 * because the warning comes once per session.
 */

const { SteamPlayWrapper } = createSteamPlay();

mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: {},
  afterPatch,
  appDetailsClasses: { InnerContainer: "InnerContainer" },
  getReactInstance,
  findClassModule: () => undefined,
  findModuleExport: (filter: (candidate: unknown) => boolean) => [SteamPlayWrapper].find(filter),
}));
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));

const { createSteamLaunchSwitch } = await import("./steamLaunchPatch");
const { WowGameSection } = await import("./components/WowGameSection");
const { settingsStore } = await import("./settings");
const { linkedGamesStore } = await import("./linkedGames");

const LINKED = 42;
/** Linked, but WoWDeck leaves its Play alone: a shortcut to WoW.exe has no launch state. */
const LINKED_DIRECT = 43;

const battlenet: LaunchClient = {
  kind: "battlenet",
  id: "battlenet",
  name: "Battle.net",
  shortName: "Battle.net",
};
const state: LaunchState = {
  clients: [battlenet],
  target: battlenet,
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
let dom: JSDOM;
let root: Root;
let disconnect: () => void;
const warn = spyOn(console, "warn").mockImplementation(() => {});
// Decky's patcher logs every patch and unpatch.
const debug = spyOn(console, "debug").mockImplementation(() => {});

beforeAll(async () => {
  dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  env.window = dom.window;
  env.CSS = { escape: (value: string) => value };
  env.IS_REACT_ACT_ENVIRONMENT = true;
  disconnect = connectEngine(
    createFakeEngine({
      "addons.updateSummary": { installations: [], failures: [] },
      "settings.get": { settings: { ...defaultSettings(), steamAutoCheck: false } },
      "linkedGames.get": {
        enabled: true,
        games: [LINKED, LINKED_DIRECT].map((appId) => ({ appId, name: "WoW", source: "found" })),
        removed: [],
        playOwner: "wowdeck",
      },
      "launch.state": ({ appId }) => ({ state: appId === LINKED ? state : null }),
    }),
  );
  await settingsStore.load();
  await linkedGamesStore.load();
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterAll(async () => {
  await act(async () => root.unmount());
  disconnect();
  dom.window.close();
  env.window = oldWindow;
  delete env.CSS;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  warn.mockRestore();
  debug.mockRestore();
});

const doc = () => dom.window.document;
const play = () => doc().querySelector<HTMLElement>(".PlayButton")!;

/** Steam draws app `appId`'s page, then WoWDeck loads; `unload` takes it off again. */
async function loadOnOpenPage(appId: number) {
  const overview = { appid: appId, BIsSelectedClientLocal: () => true };
  // One element, as Steam doesn't draw Play again when WoWDeck's section comes or goes.
  const steams = <SteamPlayWrapper key="play" overview={overview} />;
  const page = (section: React.ReactNode) =>
    act(async () => root.render(<div className="InnerContainer">{[steams, section]}</div>));
  await act(async () => root.render(null));
  await page(null);
  const launchSwitch = createSteamLaunchSwitch();
  await page(<WowGameSection key="section" appId={appId} attachLaunch={launchSwitch.attach} />);
  await act(async () => {});
  return {
    unload: async () => {
      launchSwitch.dispose();
      await page(null);
    },
  };
}

// One test: the page that must not warn has to come before the one that does.
test("loading with the page open warns once, only where WoWDeck would change Play", async () => {
  const direct = await loadOnOpenPage(LINKED_DIRECT);
  expect(warn).not.toHaveBeenCalled();
  await direct.unload();

  for (let load = 0; load < 2; load++) {
    const { unload } = await loadOnOpenPage(LINKED);
    expect(play().textContent).toBe("Play");
    await unload();
  }
  expect(warn.mock.calls).toEqual([
    ["wowdeck: WoW client choice not shown on Steam's Play button (no Play button classes)", ""],
  ]);
});

test("focus on a box goes to the page's first button when WoWDeck unloads", async () => {
  const { unload } = await loadOnOpenPage(LINKED);
  const box = doc().querySelector<HTMLElement>(".wowdeck-page-box-button")!;
  await act(async () => box.focus());
  await unload();
  expect(doc().activeElement).toBe(play());
});
