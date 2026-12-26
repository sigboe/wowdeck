/// <reference types="bun-types" />
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { JSDOM } from "jsdom";
import { act, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { deckyUiStub } from "./deckyUiStub";
import type { Addon } from "./types";
import type {
  AddonOperation,
  ForeverWowCraftRoutes,
  ForeverWowCraftScans,
  ForeverWowCraftState,
} from "../backend/src/api/contracts";
import { connectEngine } from "./engineLink";
import { createFakeEngine, engineFailure, settle } from "./testSupport/fakeEngine";
import { BROWSE_TABS } from "./browseSessionState";
import { BROWSE_BAR_ITEMS, destinationListed } from "./sourceAccess";

/**
 * The ForeverWowCraft destination (#474): listed after TradeSkillMaster's
 * while its source is on, with one view, Scanner, and no pill bar. The
 * Scanner view shows whether the scanner is installed, its version and a
 * waiting update, installs or updates it in the active Forever
 * installation, and says so for another client or no Forever installation.
 * A stubbed engine answers foreverwowcraft.state and the addon calls.
 */

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  openFilePicker: () => {},
  FileSelectionType: { FILE: 0, FOLDER: 1 },
}));
/** The modal Steam would show, and its options: tests accept, decline or close it. */
interface ShownModal {
  element: ReactElement<{
    strTitle: string;
    strDescription: string;
    strOKButtonText: string;
    strCancelButtonText: string;
    onOK(): void;
  }>;
  options?: { fnOnClose?: () => void };
}
let modal: ShownModal | undefined;
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: { Decky: 999 },
  Navigation: { OpenQuickAccessMenu: () => {} },
  showModal: (
    element: ShownModal["element"],
    _parent: unknown,
    options?: ShownModal["options"],
  ) => {
    modal = { element, options };
    return { Close: () => {} };
  },
}));

const scanner = (o: Partial<Addon> = {}) =>
  ({
    id: "scanner-1",
    installationId: "forever",
    folderName: "ForeverWowCraftScanner",
    name: "ForeverWowCraftScanner",
    providerId: "ForeverWowCraft",
    version: "1.8.11",
    updateAvailable: false,
    availableVersion: null,
    ...o,
  }) as Addon;

let state: ForeverWowCraftState | Error = {
  consented: true,
  client: "forever",
  scanner: null,
  oldScanner: null,
  routes: null,
  scans: null,
  identity: false,
};
let operation: AddonOperation["operation"]["status"] = "installed";
/** The failed operation's code, when the engine gives one. */
let operationCode: string | undefined;
/** The install call refused outright, as the engine refuses a call. */
let installRefusal: ReturnType<typeof engineFailure> | undefined;
let holdState: Promise<void> | undefined;
const fake = createFakeEngine({
  "foreverwowcraft.state": () => {
    const answer = state;
    return answer instanceof Error
      ? engineFailure("internal_error", answer.message)
      : (holdState ?? Promise.resolve()).then(() => answer);
  },
  "addons.install": () =>
    installRefusal ?? {
      addon: scanner(),
      operation: {
        operationId: "1",
        addonId: "scanner-1",
        status: operation,
        error: null,
        ...(operationCode ? { errorCode: operationCode } : {}),
      },
    },
  "addons.update": () => ({
    addon: scanner({ version: "1.8.12" }),
    operation: {
      operationId: "2",
      addonId: "scanner-1",
      status: operation,
      error: null,
      ...(operationCode ? { errorCode: operationCode } : {}),
    },
  }),
  "foreverwowcraft.replaceOldScanner": () =>
    replaceRefusal ?? { backupFileName: "WTF-backup.zip", carried: 2 },
});
let replaceRefusal: ReturnType<typeof engineFailure> | undefined;
connectEngine(fake);

const dom = new JSDOM('<div id="root"></div>');
const doc = dom.window.document;
const env = globalThis as unknown as {
  window?: unknown;
  document?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const old = { window: env.window, document: env.document };
env.window = dom.window;
env.document = doc;
env.IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = await import("react-dom/client");
const { FwcDestination } = await import("./components/FwcDestination");
const { fwcModule, resetFwcScannerWork } = await import("./fwcReads");

let root: Root;
afterAll(() => {
  env.window = old.window;
  env.document = old.document;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});
beforeEach(() => {
  fake.calls.length = 0;
  operation = "installed";
  operationCode = undefined;
  installRefusal = undefined;
  modal = undefined;
  replaceRefusal = undefined;
  fwcModule.state.invalidate();
  for (const key of ["", "forever", "retail"]) fwcModule.state.forget(key);
  resetFwcScannerWork();
  root = createRoot(doc.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

async function show(installationId: string | null, answer: ForeverWowCraftState | Error) {
  state = answer;
  await act(async () => root.render(<FwcDestination installationId={installationId} />));
  await act(settle);
}
const text = () => doc.getElementById("root")!.textContent ?? "";
/** Each compact house line: its mark and its words. */
const lines = () =>
  [...doc.querySelectorAll<HTMLElement>("#root [data-house-line]")].map((l) => ({
    mark: l.dataset.houseLine,
    text: l.textContent,
  }));
/** Each warning's words: its heading and lines. */
const warnings = () =>
  [...doc.querySelectorAll<HTMLElement>("#root [role=note]")].map((w) => w.textContent);
/** Every row's label. */
const rows = () => [...doc.querySelectorAll("#root b")].map((b) => b.textContent);
const NONE_SHARED = { scans: 0, prices: 0, places: 0 };
const button = (label: string) =>
  [...doc.querySelectorAll<HTMLButtonElement>("#root button")].find(
    (b) => b.textContent === label,
  ) ?? null;

describe("the ForeverWowCraft destination in Get Addons", () => {
  test("is listed after TradeSkillMaster's while its source is on, and absent while off", () => {
    expect(BROWSE_TABS.slice(-2)).toEqual(["tsm", "fwc"]);
    expect(destinationListed("fwc", [{ id: "ForeverWowCraft", enabled: true }])).toBe(true);
    expect(destinationListed("fwc", [{ id: "ForeverWowCraft", enabled: false }])).toBe(false);
    expect(destinationListed("fwc", [])).toBe(false);
    expect(BROWSE_BAR_ITEMS.fwc).toEqual([]);
  });

  test("titles its one view with no pill bar", async () => {
    await show("forever", {
      consented: true,
      client: "forever",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    expect(doc.querySelector(".wowdeck-pane-title")!.textContent).toBe("ForeverWowCraft");
    expect(doc.querySelector(".wowdeck-tab")).toBeNull();
  });
});

describe("the Scanner view", () => {
  test("shows reading while the state loads", async () => {
    state = {
      consented: true,
      client: "forever",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    };
    let release!: () => void;
    holdState = new Promise<void>((r) => (release = r));
    await act(async () => root.render(<FwcDestination installationId="forever" />));
    expect(text()).toContain("Reading the scanner…");
    release();
    holdState = undefined;
    await act(settle);
    expect(text()).toContain("Not installed");
  });

  test("a failed read is an error, not 'not installed'", async () => {
    await show("forever", new Error("boom"));
    expect(text()).toContain("Couldn't read the scanner's state");
    expect(text()).not.toContain("Not installed");
  });

  test("a failed read says why, in plain words", async () => {
    await show("forever", new Error("ENOSPC: no space left on device"));
    expect(text()).toContain("Couldn't read the scanner's state. Not enough free space");
    expect(text()).not.toContain("ENOSPC");
  });

  test("not installed: says so, and Install installs it from ForeverWowCraft into the active installation", async () => {
    await show("forever", {
      consented: true,
      client: "forever",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    expect(text()).toContain("Not installed");
    state = {
      consented: true,
      client: "forever",
      scanner: scanner(),
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    };
    await act(async () => button("Install")!.click());
    await act(settle);
    expect(fake.paramsOf("addons.install")).toEqual([
      {
        providerId: "ForeverWowCraft",
        externalId: "ForeverWowCraft/ForeverWowCraft-Helper",
        installationId: "forever",
      },
    ]);
    expect(text()).toContain("Version 1.8.11");
    expect(button("Install")).toBeNull();
  });

  test("installed and current: its version, and nothing to do", async () => {
    await show("forever", {
      consented: true,
      client: "forever",
      scanner: scanner(),
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    expect(text()).toContain("ForeverWowCraftScanner");
    expect(text()).toContain("Version 1.8.11");
    expect(button("Install")).toBeNull();
    expect(button("Update")).toBeNull();
  });

  test("a waiting update shows, and Update updates that addon", async () => {
    await show("forever", {
      consented: true,
      client: "forever",
      scanner: scanner({ updateAvailable: true, availableVersion: "1.8.12" }),
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    expect(text()).toContain("Version 1.8.11 · 1.8.12 is ready to install");
    await act(async () => button("Update")!.click());
    await act(settle);
    expect(fake.paramsOf("addons.update")).toEqual([{ addonId: "scanner-1" }]);
  });

  test("a failed install says so", async () => {
    operation = "failed";
    await show("forever", {
      consented: true,
      client: "forever",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    await act(async () => button("Install")!.click());
    await act(settle);
    expect(text()).toContain("Couldn't install the scanner. Try again.");
  });

  test("a download that doesn't match what was published says so, and that nothing changed", async () => {
    operation = "failed";
    operationCode = "digest_mismatch";
    await show("forever", {
      consented: true,
      client: "forever",
      scanner: scanner({ updateAvailable: true, availableVersion: "1.8.12" }),
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    await act(async () => button("Update")!.click());
    await act(settle);
    expect(text()).toContain(
      "Couldn't update the scanner. The download didn't match the file ForeverWowCraft published, so nothing changed. Try again later.",
    );
    expect(text()).not.toContain("Couldn't update the scanner. Try again.");
  });

  test("an install the engine refuses says why, in plain words", async () => {
    installRefusal = engineFailure("internal_error", "EACCES: permission denied, open '/x'");
    await show("forever", {
      consented: true,
      client: "forever",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    await act(async () => button("Install")!.click());
    await act(settle);
    expect(text()).toContain("Couldn't install the scanner. No permission to change those files");
    expect(text()).not.toContain("EACCES");
  });

  test("another client's installation: the scanner is for Forever, with nothing to install", async () => {
    await show("retail", {
      consented: true,
      client: "otherClient",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    expect(text()).toContain("The scanner is for World of Warcraft: Forever");
    expect(button("Install")).toBeNull();
  });

  test("no Forever installation: says there is none", async () => {
    await show("retail", {
      consented: true,
      client: "noForever",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    expect(text()).toContain("No World of Warcraft: Forever installation");
    expect(button("Install")).toBeNull();
  });
});

describe("Details on the Scanner view (#510)", () => {
  const forever = (installed: Addon | null): ForeverWowCraftState => ({
    consented: true,
    client: "forever",
    scanner: installed,
    oldScanner: null,
    routes: null,
    scans: null,
    identity: false,
  });
  const details = () =>
    modal!.element.props as unknown as {
      result: {
        providerId: string;
        externalId: string;
        name: string;
        latestVersion: string | null;
      };
      installationId: string;
      news?: unknown;
      withoutChangelog?: boolean;
    };

  test("opens the scanner's Details, not installed too, in the active installation", async () => {
    await show("forever", forever(null));
    await act(async () => button("Details")!.click());
    await act(settle);
    expect(details()).toMatchObject({
      result: {
        providerId: "ForeverWowCraft",
        externalId: "ForeverWowCraft/ForeverWowCraft-Helper",
        name: "ForeverWowCraftScanner",
      },
      installationId: "forever",
    });
    expect(details().news).toBeUndefined();
    expect(details().withoutChangelog).toBeUndefined();
  });

  test("installed, it is the installed scanner's Details", async () => {
    await show(
      "forever",
      forever(scanner({ externalId: "ForeverWowCraft/ForeverWowCraft-Helper", dependencies: [] })),
    );
    await act(async () => button("Details")!.click());
    await act(settle);
    expect(details()).toMatchObject({
      result: {
        providerId: "ForeverWowCraft",
        name: "ForeverWowCraftScanner",
        latestVersion: "1.8.11",
      },
      installationId: "forever",
    });
  });
});

describe("the offer to replace the scanner's old name", () => {
  const withOld: ForeverWowCraftState = {
    consented: true,
    client: "forever",
    scanner: null,
    oldScanner: { version: "1.7.0" },
    routes: null,
    scans: null,
    identity: false,
  };

  test("shows ForeverCraftScanner with Replace instead of Install", async () => {
    await show("forever", withOld);
    expect(text()).toContain("ForeverCraftScanner");
    expect(text()).toContain("Version 1.7.0");
    expect(button("Replace")).not.toBeNull();
    expect(button("Install")).toBeNull();
  });

  test("Replace asks first, saying WTF is backed up and the saved scans carry over", async () => {
    await show("forever", withOld);
    await act(async () => button("Replace")!.click());
    expect(modal!.element.props.strTitle).toBe("Replace ForeverCraftScanner?");
    expect(modal!.element.props.strDescription).toContain("backs up WTF");
    expect(modal!.element.props.strDescription).toContain("saved scans");
    expect(modal!.element.props.strOKButtonText).toBe("Replace");
    expect(fake.paramsOf("foreverwowcraft.replaceOldScanner")).toEqual([]);
  });

  test("declining sends nothing and leaves the offer", async () => {
    await show("forever", withOld);
    await act(async () => button("Replace")!.click());
    await act(async () => modal!.options!.fnOnClose!());
    await act(settle);
    expect(fake.paramsOf("foreverwowcraft.replaceOldScanner")).toEqual([]);
    expect(button("Replace")).not.toBeNull();
  });

  test("accepting replaces it in the active installation, and the view reads the state again", async () => {
    await show("forever", withOld);
    await act(async () => button("Replace")!.click());
    state = {
      ...withOld,
      scanner: scanner(),
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    };
    await act(async () => modal!.element.props.onOK());
    await act(settle);
    expect(fake.paramsOf("foreverwowcraft.replaceOldScanner")).toEqual([
      { installationId: "forever" },
    ]);
    expect(text()).toContain("Version 1.8.11");
    expect(text()).not.toContain("ForeverCraftScanner");
    expect(button("Replace")).toBeNull();
  });

  test("a refusal says why, and the offer stays", async () => {
    replaceRefusal = engineFailure(
      "game_running",
      "Close World of Warcraft first. It rewrites the saved scans when you log out.",
    );
    await show("forever", withOld);
    await act(async () => button("Replace")!.click());
    await act(async () => modal!.element.props.onOK());
    await act(settle);
    expect(text()).toContain(
      "Couldn't replace ForeverCraftScanner. Close World of Warcraft first.",
    );
    expect(button("Replace")).not.toBeNull();
  });
});

describe("the routes in the Scanner view", () => {
  const NOW = Date.UTC(2026, 11, 15, 12);
  const MIN = 60_000;
  beforeEach(() => setSystemTime(new Date(NOW)));
  afterEach(() => setSystemTime());
  const withRoutes = (routes: ForeverWowCraftRoutes): ForeverWowCraftState => ({
    consented: true,
    client: "forever",
    scanner: scanner(),
    oldScanner: null,
    routes,
    scans: null,
    identity: false,
  });

  test("each house with when its routes were fetched, and when WoWDeck last looked", async () => {
    await show(
      "forever",
      withRoutes({
        lookedAt: NOW - 5 * MIN,
        houses: [
          {
            key: "eupve--alliance",
            realm: "EU PvE",
            faction: "Alliance",
            fetchedAt: NOW - 120 * MIN,
            generated: NOW - 150 * MIN,
          },
          {
            key: "uspvp--horde",
            realm: "US PvP",
            faction: "Horde",
            fetchedAt: NOW - 5 * MIN,
            generated: NOW - 20 * MIN,
          },
        ],
        problem: null,
      }),
    );
    expect(text()).toContain("RoutesLooked for new routes 5 minutes ago");
    // One compact line per house inside the one Routes row, marked current.
    expect(lines()).toEqual([
      { mark: "done", text: "EU PvE Alliance2 hours ago" },
      { mark: "done", text: "US PvP Horde5 minutes ago" },
    ]);
    expect(rows()).not.toContain("EU PvE Alliance");
  });

  test("before the first look, says none are fetched yet", async () => {
    await show("forever", withRoutes({ lookedAt: null, houses: [], problem: null }));
    expect(text()).toContain("RoutesNot fetched yet");
  });

  test("a look that found no house of the player's says so", async () => {
    await show("forever", withRoutes({ lookedAt: NOW - MIN, houses: [], problem: null }));
    expect(text()).toContain("None of your auction houses has routes yet");
  });

  const problems: [ForeverWowCraftRoutes["problem"] & object, string][] = [
    [{ kind: "reach", at: NOW - 10 * MIN }, "Couldn't reach ForeverWowCraft's site"],
    [{ kind: "update", at: NOW - 10 * MIN }, "ForeverWowCraft's routes need a newer WoWDeck"],
    [{ kind: "unusable", at: NOW - 10 * MIN }, "Couldn't use what ForeverWowCraft's site sent"],
  ];
  for (const [problem, label] of problems) {
    test(`the last problem, ${problem.kind}, shows with the routes that stay`, async () => {
      await show(
        "forever",
        withRoutes({
          lookedAt: NOW - 60 * MIN,
          houses: [
            {
              key: "eupve--alliance",
              realm: "EU PvE",
              faction: "Alliance",
              fetchedAt: NOW - 60 * MIN,
              generated: null,
            },
          ],
          problem,
        }),
      );
      expect(warnings()).toEqual([
        `${label}10 minutes ago. Your last routes stay in the game.${
          problem.kind === "update"
            ? " Update WoWDeck to get new ones."
            : " WoWDeck tries again on its own."
        }`,
      ]);
      // The routes kept from before stay listed, no longer marked current.
      expect(lines()).toEqual([{ mark: "quiet", text: "EU PvE Alliance1 hour ago" }]);
    });
  }

  test("no routes row before the scanner is installed", async () => {
    await show("forever", {
      ...withRoutes({ lookedAt: null, houses: [], problem: null }),
      scanner: null,
    });
    expect(text()).not.toContain("Routes");
  });
});

describe("the scans in the Scanner view", () => {
  const NOW = Date.UTC(2026, 11, 15, 12);
  const MIN = 60_000;
  beforeEach(() => setSystemTime(new Date(NOW)));
  afterEach(() => setSystemTime());
  const withScans = (scans: ForeverWowCraftScans): ForeverWowCraftState => ({
    consented: true,
    client: "forever",
    scanner: scanner(),
    oldScanner: null,
    routes: { lookedAt: null, houses: [], problem: null },
    scans,
    identity: true,
  });

  test("each auction house with when its last scan went and what came of it", async () => {
    await show(
      "forever",
      withScans({
        houses: [
          {
            realm: "CAMWOWEU4Realm1PvE",
            faction: "Alliance",
            at: NOW - 30 * MIN,
            outcome: "taken",
          },
          {
            realm: "CAMWOWEU4Realm1PvE",
            faction: "Horde",
            at: NOW - 5 * MIN,
            outcome: "notNeeded",
          },
          { realm: "USPvE", faction: "", at: NOW - 120 * MIN, outcome: "refused" },
        ],
        waiting: null,
        shared: NONE_SHARED,
      }),
    );
    // One row: the totals, then the houses under them; no second row repeats them.
    expect(rows().filter((r) => r?.includes("shared"))).toEqual(["What you've shared"]);
    expect(lines()).toEqual([
      { mark: "done", text: "CAMWOWEU4Realm1PvE Alliance30 minutes ago" },
      { mark: "quiet", text: "CAMWOWEU4Realm1PvE HordeNot needed" },
      { mark: "failed", text: "USPvENot taken" },
    ]);
    expect(warnings()).toEqual([]);
  });

  test("before the first scan, says how to share one, with no house lines", async () => {
    await show("forever", withScans({ houses: [], waiting: null, shared: NONE_SHARED }));
    expect(text()).toContain(
      "What you've sharedNothing yet. Click Save Prices at the auction house to share your first scan.",
    );
    expect(lines()).toEqual([]);
  });

  const waits: [NonNullable<ForeverWowCraftScans["waiting"]>["reason"], string, string][] = [
    [
      "unreachable",
      "Couldn't reach ForeverWowCraft",
      "Your scan waits. WoWDeck tries again on its own.",
    ],
    ["refused", "ForeverWowCraft didn't take a scan", "WoWDeck tries again on its own."],
    [
      "tooSoon",
      "ForeverWowCraft asked WoWDeck to wait",
      "Your scan goes with your next save in game.",
    ],
  ];
  for (const [reason, label, next] of waits) {
    test(`a scan waiting to be retried shows as a problem: ${reason}`, async () => {
      await show(
        "forever",
        withScans({
          houses: [],
          waiting: { reason, since: NOW - 10 * MIN, retryAt: NOW + 20 * MIN },
          shared: NONE_SHARED,
        }),
      );
      expect(warnings()).toEqual([`${label}10 minutes ago. ${next}`]);
    });
  }

  test("no scans or shared row before the scanner is installed", async () => {
    await show("forever", {
      ...withScans({ houses: [], waiting: null, shared: NONE_SHARED }),
      scanner: null,
    });
    expect(text()).not.toContain("What you've shared");
  });

  const shares: [ForeverWowCraftScans["shared"], string][] = [
    [NONE_SHARED, "Nothing yet. Click Save Prices at the auction house to share your first scan."],
    [
      { scans: 1, prices: 1, places: 0 },
      "1 auction house scan with 1 item price. Every player's routes are priced from scans like yours.",
    ],
    [
      { scans: 12, prices: 3450, places: 41 },
      "12 auction house scans with 3,450 item prices, and 41 merchants and trainers. Every player's routes are priced from scans like yours.",
    ],
    [
      { scans: 0, prices: 0, places: 1 },
      "1 merchant or trainer. Every player's routes are priced from scans like yours.",
    ],
  ];
  for (const [shared, says] of shares) {
    test(`what you've shared: ${says.split(".")[0]}`, async () => {
      await show("forever", withScans({ houses: [], waiting: null, shared }));
      expect(text()).toContain(`What you've shared${says}`);
    });
  }
});

describe("how to use the scanner in game", () => {
  test("says /fwc shows the routes and Save Prices shares prices, installed or not", async () => {
    for (const installed of [null, scanner()]) {
      await show("forever", {
        consented: true,
        client: "forever",
        scanner: installed,
        oldScanner: null,
        routes: null,
        scans: null,
        identity: false,
      });
      expect(text()).toContain("In gameType /fwc for the cheapest route to level each profession");
      expect(text()).toContain("Save Prices");
      expect(text()).toContain("log out to the character screen and back in");
    }
  });

  test("not shown for another client's installation", async () => {
    await show("retail", {
      consented: true,
      client: "otherClient",
      scanner: null,
      oldScanner: null,
      routes: null,
      scans: null,
      identity: false,
    });
    expect(text()).not.toContain("In game");
  });
});
