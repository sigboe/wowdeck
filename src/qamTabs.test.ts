import { beforeEach, describe, expect, test } from "bun:test";
import { rememberedFocus, resetFocusMemory } from "./focusMemory";
import { QAM_VIEW, qamState, type QamTab } from "./qamState";
import {
  selectQamTab,
  shownTab,
  shownTabs,
  startQamTabSwitching,
  subscribeQamTab,
} from "./qamTabs";
import { createStore } from "./store";

describe("the QAM tab bar's two shapes (#426)", () => {
  test("with no installation: Set up and Options", () => {
    expect(shownTabs(false)).toEqual(["setup", "settings"]);
  });

  test("with an installation: My Addons, Get Addons and Options", () => {
    expect(shownTabs(true)).toEqual(["installed", "browse", "settings"]);
  });
});

describe("a remembered tab the bar doesn't show (#426)", () => {
  test.each([
    ["installed", false, "setup"],
    ["browse", false, "setup"],
    ["setup", true, "installed"],
  ] as const)("%s with installation=%p opens %s", (remembered, hasInstallation, opens) => {
    expect(shownTab(remembered, hasInstallation)).toBe(opens);
  });

  test.each([
    ["settings", false],
    ["settings", true],
    ["setup", false],
    ["installed", true],
    ["browse", true],
  ] as const)("%s with installation=%p opens itself", (remembered, hasInstallation) => {
    expect(shownTab(remembered, hasInstallation)).toBe(remembered);
  });
});

describe("the panel moving between Set up and My Addons (#426)", () => {
  const installation = (id: string) => ({ id });
  let session: ReturnType<typeof createStore<{ installations: { id: string }[] }>>;
  let stop: () => void;
  const start = (tab: QamTab, installations: { id: string }[]) => {
    stop?.();
    qamState.tab = tab;
    session = createStore({ installations });
    stop = startQamTabSwitching(session);
  };

  beforeEach(() => resetFocusMemory());

  test("the first installation listed moves Set up to My Addons, focus on its first row", () => {
    start("setup", []);
    session.set({ installations: [installation("retail")] });

    expect(qamState.tab).toBe("installed");
    expect(rememberedFocus(QAM_VIEW.installed)).toBe("refresh");
  });

  test("several found at once land on My Addons' Installation picker", () => {
    start("setup", []);
    session.set({ installations: [installation("retail"), installation("classic")] });

    expect(qamState.tab).toBe("installed");
    expect(rememberedFocus(QAM_VIEW.installed)).toBe("installation");
  });

  test("a remembered My Addons shown as Set up moves the same way", () => {
    start("installed", []);
    session.set({ installations: [installation("retail")] });

    expect(qamState.tab).toBe("installed");
    expect(rememberedFocus(QAM_VIEW.installed)).toBe("refresh");
  });

  test("Options stays when Options' own rows find the first installation", () => {
    start("settings", []);
    session.set({ installations: [installation("retail")] });

    expect(qamState.tab).toBe("settings");
    expect(rememberedFocus(QAM_VIEW.installed)).toBeUndefined();
  });

  test.each(["settings", "installed", "browse"] as const)(
    "removing the last installation from %s moves the panel to Set up, focus on Install WoW",
    (tab) => {
      start(tab, [installation("retail")]);
      session.set({ installations: [] });

      expect(qamState.tab).toBe("setup");
      expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
    },
  );

  test("a second installation or one of two removed moves nothing", () => {
    start("browse", [installation("retail")]);
    session.set({ installations: [installation("retail"), installation("classic")] });
    session.set({ installations: [installation("classic")] });

    expect(qamState.tab).toBe("browse");
  });

  test("the panel hears every move, its own and the switches'", () => {
    start("setup", []);
    const heard: QamTab[] = [];
    const unsubscribe = subscribeQamTab(() => heard.push(qamState.tab));
    session.set({ installations: [installation("retail")] });
    selectQamTab("browse");
    selectQamTab("browse");
    unsubscribe();

    expect(heard).toEqual(["installed", "browse"]);
  });
});
