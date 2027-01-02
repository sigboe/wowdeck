import { beforeEach, describe, expect, test } from "bun:test";
import { rememberedFocus, resetFocusMemory } from "./focusMemory";
import { QAM_VIEW, qamState, type QamTab } from "./qamState";
import {
  selectQamTab,
  shownTab,
  shownTabs,
  startQamTabSwitching,
  steppedTab,
  subscribeQamTab,
} from "./qamTabs";
import type { ListRead } from "./addonSession";
import { createStore } from "./store";

describe("the QAM tab bar's two shapes (#426)", () => {
  test("with no installation: Set up and Options", () => {
    expect(shownTabs(false)).toEqual(["setup", "settings"]);
  });

  test("with an installation: My Addons, Get Addons and Options", () => {
    expect(shownTabs(true)).toEqual(["installed", "browse", "settings"]);
  });

  test("before the engine has said: the same as with an installation (#539)", () => {
    expect(shownTabs(null)).toEqual(["installed", "browse", "settings"]);
  });
});

describe("a remembered tab the bar doesn't show (#426)", () => {
  test.each([
    ["installed", false, "setup"],
    ["browse", false, "setup"],
    ["setup", true, "installed"],
    ["setup", null, "installed"],
  ] as const)("%s with installation=%p opens %s", (remembered, hasInstallation, opens) => {
    expect(shownTab(remembered, hasInstallation)).toBe(opens);
  });

  test.each([
    ["settings", false],
    ["settings", true],
    ["setup", false],
    ["installed", true],
    ["browse", true],
    // Not read yet: every tab a player can have left the panel on stays (#539).
    ["installed", null],
    ["browse", null],
    ["settings", null],
  ] as const)("%s with installation=%p opens itself", (remembered, hasInstallation) => {
    expect(shownTab(remembered, hasInstallation)).toBe(remembered);
  });
});

describe("L1/R1 through the tabs shown (#426)", () => {
  test.each([
    ["setup", false, 1, "settings"],
    ["settings", false, -1, "setup"],
    ["setup", false, -1, "setup"],
    ["settings", false, 1, "settings"],
    ["installed", true, 1, "browse"],
    ["browse", true, 1, "settings"],
    ["settings", true, -1, "browse"],
    ["installed", true, -1, "installed"],
    ["settings", true, 1, "settings"],
    // A remembered hidden tab steps from the tab that replaces it.
    ["browse", false, 1, "settings"],
  ] as const)("%s with installation=%p, %p opens %s", (tab, hasInstallation, direction, opens) => {
    expect(steppedTab(tab, hasInstallation, direction)).toBe(opens);
  });
});

describe("the panel moving between Set up and My Addons (#426)", () => {
  type Listed = { installations: { id: string }[]; installationList: ListRead };
  const installation = (id: string) => ({ id });
  const listed = (...ids: string[]) => ({
    installations: ids.map(installation),
    installationList: "read" as const,
  });
  let session: ReturnType<typeof createStore<Listed>>;
  let stop: () => void;
  const start = (tab: QamTab, state: Listed) => {
    stop?.();
    qamState.tab = tab;
    session = createStore(state);
    stop = startQamTabSwitching(session);
  };

  beforeEach(() => resetFocusMemory());

  test("the first installation listed moves Set up to My Addons, focus on its first row", () => {
    start("setup", listed());
    session.set(listed("retail"));

    expect(qamState.tab).toBe("installed");
    expect(rememberedFocus(QAM_VIEW.installed)).toBe("refresh");
  });

  test("several found at once land on My Addons' Installation picker", () => {
    start("setup", listed());
    session.set(listed("retail", "classic"));

    expect(qamState.tab).toBe("installed");
    expect(rememberedFocus(QAM_VIEW.installed)).toBe("installation");
  });

  test("a remembered My Addons shown as Set up moves the same way", () => {
    start("installed", listed());
    session.set(listed("retail"));

    expect(qamState.tab).toBe("installed");
    expect(rememberedFocus(QAM_VIEW.installed)).toBe("refresh");
  });

  test("Options stays when Options' own rows find the first installation", () => {
    start("settings", listed());
    session.set(listed("retail"));

    expect(qamState.tab).toBe("settings");
    expect(rememberedFocus(QAM_VIEW.installed)).toBeUndefined();
  });

  test.each(["settings", "installed", "browse"] as const)(
    "removing the last installation from %s moves the panel to Set up, focus on Install WoW",
    (tab) => {
      start(tab, listed("retail"));
      session.set(listed());

      expect(qamState.tab).toBe("setup");
      expect(rememberedFocus(QAM_VIEW.setup)).toBe("installWow");
    },
  );

  test("the engine's first list moves nothing: before it, no installation means not read yet", () => {
    start("setup", { installations: [], installationList: "waiting" });
    session.set(listed("retail"));
    expect(qamState.tab).toBe("setup");
    expect(rememberedFocus(QAM_VIEW.installed)).toBeUndefined();

    start("settings", { installations: [], installationList: "waiting" });
    session.set(listed());
    expect(qamState.tab).toBe("settings");
  });

  test("a second installation or one of two removed moves nothing", () => {
    start("browse", listed("retail"));
    session.set(listed("retail", "classic"));
    session.set(listed("classic"));

    expect(qamState.tab).toBe("browse");
  });

  test("the panel hears every move, its own and the switches'", () => {
    start("setup", listed());
    const heard: QamTab[] = [];
    const unsubscribe = subscribeQamTab(() => heard.push(qamState.tab));
    session.set(listed("retail"));
    selectQamTab("browse");
    selectQamTab("browse");
    unsubscribe();

    expect(heard).toEqual(["installed", "browse"]);
  });
});
