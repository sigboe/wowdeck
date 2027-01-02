import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Installation } from "./types";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";
import { createSteamFocus, type SteamFocus } from "./testSupport/steamFocus";

/*
 * What WoWDeck opens over its dialogs starts with focus (#568): its own
 * menus and dialogs, the menus of Steam's dropdowns in them, and Decky's
 * file picker. Every one opens here as on the device, with an entry picked
 * and Steam's window inactive.
 */

let steam: SteamFocus;
/** Steam or Decky opens something over the dialog in front. */
function steamOpens() {
  steam.open(
    "ModalDialogOverlay_Modal_6",
    `<div class="Focusable" tabindex="-1"></div><div id="picked" class="Focusable" tabindex="-1"></div>`,
    "#picked",
  );
  steam.setActive(false);
}

let dialog: ReactElement | null = null;
const dropdowns = new Map<string, () => void>();
const rows = new Map<string, () => void>();
mock.module("@decky/api", () => ({
  FileSelectionType: { FILE: 0, FOLDER: 1 },
  toaster: { toast: () => {} },
  openFilePicker: () => {
    steamOpens();
    return Promise.reject(new Error("cancel"));
  },
}));
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  getFocusNavController: () => steam.controller,
  showModal: (element: ReactElement) => {
    dialog = element;
    steamOpens();
    return { Close: () => {} };
  },
  showContextMenu: steamOpens,
  // Steam's dropdown asks its owner, then opens its menu.
  DropdownItem: (p: { label: string; onMenuWillOpen?: (show: () => void) => unknown }) => {
    dropdowns.set(p.label, () => {
      if (p.onMenuWillOpen?.(steamOpens) !== false) steamOpens();
    });
    return null;
  },
  Field: ({
    label,
    children,
    onClick,
  }: {
    label?: string;
    children?: ReactNode;
    onClick?: () => void;
  }) => {
    if (label && onClick) rows.set(label, onClick);
    return <div>{children}</div>;
  },
}));
mock.module("./settings", () => {
  const stored = { loaded: true, settings: { wtfBackupDir: null, wtfKeepSnapshots: 3 } };
  return { settingsStore: { get: () => stored, subscribe: () => () => {} } };
});
mock.module("./wtfSession", () => {
  const source = { flavor: "_classic_", displayName: "Classic", isDefault: true, backups: [] };
  return {
    useWtfOperation: () => ({ activity: null, job: null, errors: {}, notices: {} }),
    useBackupList: () => ({ data: null, loading: false, refresh: async () => {} }),
    useCopySources: () => ({ data: { sources: [source], dirAvailable: true } }),
    wtfLifecycle: {},
  };
});
connectEngine(
  createFakeEngine({
    "addons.export": {
      payload: "code",
      collectionName: "a",
      exportedCount: 1,
      ignoredCount: 0,
      unsupported: [],
    },
  }),
);

const { openAddInstallationModal } = await import("./components/AddInstallationModal");
const { openAddonPortabilityModal } = await import("./components/AddonPortabilityModal");
const { openBackupSettingsModal } = await import("./components/BackupSettingsModal");
const { openFolderPicker } = await import("./components/addWowFolderUi");
const { openWtfBackupModal } = await import("./components/WtfBackupModal");
const { openWtfCopyModal } = await import("./components/WtfCopyModal");
const { showChoiceMenu } = await import("./components/choiceMenu");

const installations = ["a", "b"].map(
  (id) => ({ id, displayName: id, path: `/games/${id}`, availability: "available" }) as never,
) as Installation[];
const openAdd = () =>
  openAddInstallationModal(
    { path: "/games/a", displayName: "a", gameType: null },
    async () => true,
  );
const openPortability = (mode: "export" | "import") => () =>
  openAddonPortabilityModal({ mode, installations, selectedInstallationId: "a" });

const env = globalThis as Record<string, unknown>;
const old = { window: env.window, document: env.document };
let dom: JSDOM;
let root: Root;
beforeEach(() => {
  dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.assign(env, { window: dom.window, document: dom.window.document });
  env.IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(dom.window.document.getElementById("root")!);
  steam = createSteamFocus(dom.window.document);
  steam.open(
    "ModalDialogOverlay_Modal_5",
    `<div id="under" class="Focusable" tabindex="0"></div>`,
    "#under",
  );
  jest.useFakeTimers();
});
afterEach(async () => {
  jest.advanceTimersByTime(10_000);
  jest.useRealTimers();
  await act(async () => root.unmount());
  dropdowns.clear();
  rows.clear();
  Object.assign(env, old);
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});

const ringAfter = (open: () => unknown) => {
  void open();
  expect(steam.ring()).toBeNull();
  jest.advanceTimersByTime(500);
  return steam.ring()?.id;
};
/** Show the dialog `open` opens, as the one in front with focus. */
async function show(open: () => void) {
  open();
  await act(async () => root.render(dialog));
  jest.advanceTimersByTime(10_000);
  steam.close();
  steam.setActive(true);
}

test("the release channel menu and the name dialog", () => {
  expect(ringAfter(() => showChoiceMenu("Release channel", [], undefined, () => {}))).toBe(
    "picked",
  );
  steam.close();
  expect(ringAfter(openAdd)).toBe("picked");
});

describe("a dropdown's menu in a dialog", () => {
  const cases: [string, () => void][] = [
    ["Installation", openPortability("export")],
    ["Game version", openAdd],
    ["Safety backups to keep", () => openBackupSettingsModal(installations[0]!)],
    ["Copy from", () => openWtfCopyModal(installations[0]!)],
  ];
  test.each(cases)("%s", async (label, open) => {
    await show(open);
    expect([...dropdowns.keys()]).toContain(label);
    expect(ringAfter(dropdowns.get(label)!)).toBe("picked");
  });
});

describe("the file picker over a dialog", () => {
  test("Custom folder in Install WoW", () => {
    expect(ringAfter(openFolderPicker)).toBe("picked");
  });
  test("Save to file", async () => {
    await show(openPortability("export"));
    await act(async () => rows.get("Create export code")!());
    expect(ringAfter(rows.get("Save to file")!)).toBe("picked");
  });
  const cases: [string, () => void][] = [
    ["Load from file", openPortability("import")],
    ["Import from file…", () => openWtfBackupModal(installations[0]!)],
    ["Backup folder", () => openBackupSettingsModal(installations[0]!)],
  ];
  test.each(cases)("%s", async (label, open) => {
    await show(open);
    expect([...rows.keys()]).toContain(label);
    expect(ringAfter(rows.get(label)!)).toBe("picked");
  });
});
