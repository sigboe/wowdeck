import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { afterPatch } from "@decky/ui/dist/utils/patcher.js";
import { JSDOM } from "jsdom";
import { act, Component, createElement, forwardRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LaunchState } from "../backend/src/api/contracts";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";

/*
 * A Steam build whose Play button classes WoWDeck can't find (#562). The
 * class lookup and the warning each run once per session, so this Steam
 * has a file, and so a module registry, of its own.
 */

interface Overview {
  appid: number;
  BIsSelectedClientLocal: () => boolean;
}

/** Steam's Play button class, found by these method names. */
class SteamPlayButton extends Component<{ overview: Overview }> {
  ShowStreamingMenu() {}
  GetTextForRemoteClientAction() {
    return "";
  }
  render() {
    return (
      <div className="Renamed1">
        <button className="Renamed2">Play</button>
      </div>
    );
  }
}

const SteamPlayWrapper = forwardRef<unknown, { overview: Overview }>(
  function PlayWrapper(props, ref) {
    return createElement(SteamPlayButton, { ...props, navigator: null, instance: ref } as never);
  },
);
const STEAM_BUTTON = '<div class="Renamed1"><button class="Renamed2">Play</button></div>';

mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: {},
  afterPatch,
  findClassModule: () => undefined,
  findModuleExport: (filter: (candidate: unknown) => boolean) => [SteamPlayWrapper].find(filter),
}));
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));

const { createSteamLaunchPatch } = await import("./steamLaunchPatch");
const { settingsStore } = await import("./settings");
const { linkedGamesStore } = await import("./linkedGames");

const LINKED = 42;
/** Linked, but WoWDeck leaves its Play alone: a shortcut to WoW.exe has no launch state. */
const LINKED_DIRECT = 43;
const NOT_LINKED = 7;

const state: LaunchState = {
  clients: [{ kind: "battlenet", id: "battlenet", name: "Battle.net", shortName: "Battle.net" }],
  target: { kind: "battlenet", id: "battlenet", name: "Battle.net", shortName: "Battle.net" },
  entryRunning: false,
  gameRunning: "not_running",
  busy: false,
};

const env = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const oldWindow = env.window;
let dom: JSDOM;
let root: Root;
let disconnect: () => void;
let patch: ReturnType<typeof createSteamLaunchPatch>;
const warn = spyOn(console, "warn").mockImplementation(() => {});
// Decky's patcher logs every patch and unpatch.
const debug = spyOn(console, "debug").mockImplementation(() => {});

beforeAll(async () => {
  dom = new JSDOM('<div id="root"></div>');
  env.window = dom.window;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  disconnect = connectEngine(
    createFakeEngine({
      "addons.updateSummary": { installations: [], failures: [] },
      "settings.get": { settings: { ...defaultSettings(), steamAutoCheck: false } },
      "linkedGames.get": {
        enabled: true,
        games: [
          { appId: LINKED, name: "WoW", source: "found" },
          { appId: LINKED_DIRECT, name: "WoW.exe", source: "found" },
        ],
        removed: [],
        playOwner: "wowdeck",
      },
      "launch.state": ({ appId }) => ({ state: appId === LINKED ? state : null }),
    }),
  );
  await settingsStore.load();
  await linkedGamesStore.load();
  root = createRoot(dom.window.document.getElementById("root")!);
  patch = createSteamLaunchPatch();
  patch.install();
});

afterAll(async () => {
  patch.dispose();
  await act(async () => root.unmount());
  disconnect();
  dom.window.close();
  env.window = oldWindow;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  warn.mockRestore();
  debug.mockRestore();
});

/** Open app `appId`'s page, let its launch state arrive, and draw Play twice more. */
async function openPage(appId: number): Promise<string> {
  await act(async () => root.render(null));
  for (let draw = 0; draw < 3; draw++) {
    const overview = { appid: appId, BIsSelectedClientLocal: () => true };
    await act(async () => root.render(<SteamPlayWrapper overview={overview} />));
    await act(async () => {});
  }
  return dom.window.document.getElementById("root")!.innerHTML;
}

// One test: the warning comes once per session, so the pages that must not
// warn have to come before the one that does.
test("without Steam's Play button classes, only a page WoWDeck would change warns, once, and Steam's button stays", async () => {
  expect(await openPage(NOT_LINKED)).toBe(STEAM_BUTTON);
  expect(warn).not.toHaveBeenCalled();

  expect(await openPage(LINKED_DIRECT)).toBe(STEAM_BUTTON);
  expect(warn).not.toHaveBeenCalled();

  expect(await openPage(LINKED)).toBe(STEAM_BUTTON);
  expect(await openPage(LINKED)).toBe(STEAM_BUTTON);
  expect(warn.mock.calls).toEqual([
    ["wowdeck: WoW client choice not shown on Steam's Play button (no Play button classes)", ""],
  ]);
});
