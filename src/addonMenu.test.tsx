import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { Addon, SearchResult } from "./types";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";

/**
 * The installed addon's menu, opened from a Get Addons result (#483): Menu on
 * the row opens it, its modals open, and none of the hides they cause ends the
 * browse session, so focus can go back to the row (S36, PC-09).
 */

type MenuElement = ReactElement<{ label: string; children: ReactNode }>;
type ItemProps = { children: string; onClick?: () => void };
type RowProps = { onMenuButton?: () => void; onMenuActionDescription?: string };

let menus: MenuElement[] = [];
let modals: ReactElement[] = [];
let row: RowProps = {};

mock.module("@decky/api", () => ({ toaster: { toast: () => {} }, openFilePicker: () => {} }));
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  Field: (props: RowProps) => {
    row = props;
    return null;
  },
  showContextMenu: (menu: MenuElement) => void menus.push(menu),
  showModal: (modal: ReactElement) => {
    modals.push(modal);
    return { Close: () => {} };
  },
}));

const addon = {
  id: "a1",
  installationId: "i1",
  name: "Details!",
  folderName: "Details",
  providerId: "Curse",
  externalId: "61284",
  channel: "stable",
  canChangeChannel: true,
  canReinstall: true,
  leavesUnneeded: [],
  dependencies: [],
} as unknown as Addon;
const result = { providerId: "Curse", externalId: "61284", name: "Details!" } as SearchResult;

const fake = createFakeEngine({
  "installations.list": { installations: [{ id: "i1", selected: true } as never] },
  "installations.recoveryStatus": { installations: [], stateFile: { status: "readable" } },
  "addons.list": { addons: [addon] },
});
connectEngine(fake);

const { ResultList } = await import("./components/browseTabs");
const { addonSession } = await import("./session");
const { showAddonMenu, runAddonAction } = await import("./components/addonMenu");
const { addonActions } = await import("./addonRow");
const { browseZone, enterBrowsePane, leaveBrowseSession, qamHidden, qamShown, widening } =
  await import("./browseSessionState");

const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
const env = globalThis as {
  window?: unknown;
  document?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const old = { window: env.window, document: env.document };
beforeAll(() => {
  env.window = dom.window;
  env.document = dom.window.document;
  env.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  Object.assign(env, old);
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});
beforeEach(() => {
  menus = [];
  modals = [];
  enterBrowsePane();
});
afterEach(() => {
  qamShown();
  leaveBrowseSession();
});

/** Mount an element; the result unmounts it. */
async function mount(element: ReactElement): Promise<() => Promise<void>> {
  const root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => root.render(element));
  return () => act(async () => root.unmount());
}

/** The menu's items by label (separators and empty slots left out). */
function items(menu: MenuElement): { label: string; pick: () => void }[] {
  return ([menu.props.children] as unknown[])
    .flat(3)
    .filter((c): c is ReactElement<ItemProps> => !!(c as ReactElement<ItemProps> | null)?.props)
    .filter((c) => c.props.children !== undefined)
    .map((c) => ({ label: c.props.children, pick: () => c.props.onClick?.() }));
}

const inSession = () => widening.wide && browseZone.zone === "pane";

describe("Menu on an installed Get Addons result", () => {
  test("opens the My Addons menu, and the hide it causes keeps the browse session", async () => {
    await addonSession.reloadInstallations();
    await addonSession.reloadAddons();
    const unmount = await mount(<ResultList results={[result]} onFindInstallations={() => {}} />);
    expect(row.onMenuActionDescription).toBe("Options");
    row.onMenuButton!();
    expect(menus[0]!.props.label).toBe("Details!");
    expect(items(menus[0]!).map((i) => i.label)).toEqual([
      "Details",
      "Reinstall",
      "Release channel: Stable",
      "Ignore updates",
      "Change source…",
      "Folders…",
      "Remove…",
    ]);
    qamHidden();
    expect(inSession()).toBe(true);
    await unmount();
  });

  test("its channel item opens the follow menu, which keeps the session too", () => {
    showAddonMenu(addon, addonActions(addon, false), null, { fromBrowse: true });
    qamHidden();
    qamShown();
    items(menus[0]!)
      .find((i) => i.label.startsWith("Release channel"))!
      .pick();
    expect(items(menus[1]!).map((i) => i.label)).toEqual(["Stable", "Beta", "Alpha"]);
    qamHidden();
    expect(inSession()).toBe(true);
  });

  for (const action of ["folders", "changeSource", "remove", "details"] as const) {
    test(`${action}: the session outlives its modal, and only that`, async () => {
      runAddonAction(addon, action, { fromBrowse: true });
      qamHidden();
      expect(inSession()).toBe(true);
      const close = await mount(modals[0]!);
      await close();
      // Nothing holds the session any more: closing the QAM ends it.
      qamHidden();
      expect(inSession()).toBe(false);
    });
  }

  test("Details of the Plans library has no Changelog page; another addon's has (#510)", async () => {
    runAddonAction(
      { ...addon, providerId: "ForeverWowCraft", externalId: "ForeverWowCraftPlans" } as Addon,
      "details",
    );
    runAddonAction(addon, "details");
    expect(modals.map((m) => (m.props as { withoutChangelog?: boolean }).withoutChangelog)).toEqual(
      [true, undefined],
    );
    // Closing each releases its hold on the browse session.
    for (const modal of modals) await (await mount(modal))();
  });

  test("from My Addons no hold is taken", () => {
    showAddonMenu(addon, addonActions(addon, false));
    runAddonAction(addon, "folders");
    qamHidden();
    expect(inSession()).toBe(false);
  });
});
