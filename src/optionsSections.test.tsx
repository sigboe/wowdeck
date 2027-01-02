import { expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";
import type { InstallationsSession } from "./components/settings/InstallationsSection";
import type { ProviderInfo } from "./types";

mock.module("@decky/api", () => ({
  FileSelectionType: { FILE: 0, FOLDER: 1 },
  toaster: { toast: () => {} },
  openFilePicker: async () => null,
}));
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: { Decky: 999 },
  NavEntryPositionPreferences: { MAINTAIN_X: 1 },
}));
const sessionState = {
  installations: [],
  installationList: "read",
  stateFile: { status: "readable" },
};
mock.module("./session", () => ({
  activeInstallationId: () => "",
  addonSession: { get: () => sessionState, subscribe: () => () => {} },
}));
// The engine answers only the source list (the Helpers section lists
// TradeSkillMaster from it); every other call never answers, and Options
// must still show every section.
const tsm: ProviderInfo = {
  id: "TradeSkillMaster",
  name: "TradeSkillMaster",
  enabled: false,
  available: false,
  requiresApiKey: false,
  configured: true,
  allowEdit: true,
  catalogSearch: false,
  discovers: false,
};
connectEngine(createFakeEngine({ "providers.list": { providers: [tsm] } }));
const { SettingsView } = await import("./components/SettingsView");
const session = {
  get: () => sessionState,
  subscribe: () => () => {},
} as unknown as InstallationsSession;

test("Options has exactly nine sections in the player's navigation order", async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const old = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () =>
      root.render(
        <SettingsView installations={[]} selectedId={null} session={session} restoreRows={false} />,
      ),
    );
    expect([...dom.window.document.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
      "WoW installations",
      "Addon list",
      "Settings backup",
      "Addon sources",
      "Helpers",
      "Updates",
      "Steam library",
      "Notifications",
      "About",
    ]);
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, old);
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    dom.window.close();
  }
});
