/// <reference types="bun-types" />
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from "react";
import type { Root } from "react-dom/client";
import { deckyUiStub } from "./deckyUiStub";
import type { CurseForgeAuthStatus, ProviderInfo } from "./types";
import type {
  ForeverWowCraftState,
  TradeSkillMasterAuthStatus,
} from "../backend/src/api/contracts";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";

/**
 * Options' Helpers section (#472), right under Addon sources: it holds
 * TradeSkillMaster's source row with all its behaviour (sign-in on turning
 * on, Sign out on X, the signed-out dot, Sign in and Cancel sign-in), and an
 * Options jump marks and focuses rows in it as in Addon sources.
 * ForeverWowCraft's row there forgets its identity at the pipe on X (#477).
 */

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  openFilePicker: () => {},
  FileSelectionType: { FILE: 0, FOLDER: 1 },
}));

const opened: string[] = [];
type Actions = { onSecondaryButton?: () => void; onSecondaryActionDescription?: string };
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  QuickAccessTab: { Decky: 999 },
  Navigation: {
    NavigateToExternalWeb: (url: string) => opened.push(url),
    NavigateBack: () => {},
  },
  // A row group: its class and style (the jump's blink), and its footer's X
  // action as a hidden test handle.
  Focusable: ({
    children,
    ref,
    className,
    style,
    onSecondaryButton,
    onSecondaryActionDescription,
  }: Actions & {
    children: ReactNode;
    ref: Ref<HTMLDivElement>;
    className?: string;
    style?: CSSProperties;
  }) => (
    <div ref={ref} className={className} style={style} data-x={onSecondaryActionDescription}>
      {onSecondaryButton && (
        <button data-x-button="" onClick={onSecondaryButton} hidden>
          {onSecondaryActionDescription}
        </button>
      )}
      {children}
    </div>
  ),
  ToggleField: ({
    label,
    description,
    checked,
    onChange,
  }: {
    label?: ReactNode;
    description?: ReactNode;
    checked?: boolean;
    onChange?: (on: boolean) => void;
  }) => (
    <button
      role="switch"
      className="Focusable"
      aria-checked={checked ?? false}
      onClick={() => onChange?.(!checked)}
    >
      {label}
      <small>{description}</small>
    </button>
  ),
}));

const source = (id: string, o: Partial<ProviderInfo> = {}): ProviderInfo => ({
  id,
  name: id,
  enabled: true,
  available: true,
  requiresApiKey: false,
  configured: true,
  allowEdit: true,
  catalogSearch: true,
  discovers: true,
  ...o,
});
const builtIn: CurseForgeAuthStatus = {
  activeSource: "bundled",
  bundledPresent: true,
  bundledStatus: "valid",
  userConfigured: false,
  userStatus: "unvalidated",
};

let engineProviders: ProviderInfo[] = [];
const off: TradeSkillMasterAuthStatus = { state: "off", account: null };
let engineTsm = off;
let fwcIdentity = false;
const fwcState = (): ForeverWowCraftState => ({
  consented: true,
  client: "noForever",
  scanner: null,
  oldScanner: null,
  routes: null,
  scans: null,
  identity: fwcIdentity,
});
const fake = createFakeEngine({
  "foreverwowcraft.state": fwcState,
  "foreverwowcraft.forgetIdentity": () => {
    const forgotten = fwcIdentity;
    fwcIdentity = false;
    return { forgotten };
  },
  "providers.list": () => ({ providers: engineProviders }),
  "providers.setEnabled": ({ providerId, enabled }) => {
    engineProviders = engineProviders.map((p) => (p.id === providerId ? { ...p, enabled } : p));
    return { providers: engineProviders };
  },
  "curseforge.authStatus": () => builtIn,
  "tradeskillmaster.status": () => engineTsm,
  "tradeskillmaster.signIn": { authorizeUrl: "https://example.invalid/authorize" },
  "tradeskillmaster.cancel": () => (engineTsm = off),
  "tradeskillmaster.signOut": () => (engineTsm = off),
});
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
const { SourcesSection } = await import("./components/settings/SourcesSection");
const { HelpersSection } = await import("./components/settings/HelpersSection");
const { sourcesStore } = await import("./sourcesStore");
const { tsmStatus } = await import("./tsmReads");
const { fwcModule } = await import("./fwcReads");
const { resetFocusMemory, restoreFocus } = await import("./focusMemory");
const { QAM_VIEW } = await import("./qamState");
const { clearSourceJump, sourceJump, startSourceJump } = await import("./optionsJump");

const reloadProviders = () => sourcesStore.load();
/** The two sections as Options renders them, one under the other. */
function Sections() {
  const { providers } = useSyncExternalStore(sourcesStore.subscribe, sourcesStore.get);
  return (
    <>
      <SourcesSection
        providers={providers}
        reloadProviders={reloadProviders}
        curseForgeAuth={builtIn}
        onCurseForgeKeyChanged={async () => {}}
      />
      <HelpersSection providers={providers} />
    </>
  );
}

let root: Root;
afterAll(() => {
  env.window = old.window;
  env.document = old.document;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});
beforeEach(() => {
  fake.calls.length = 0;
  fwcIdentity = false;
  fwcModule.state.invalidate();
  opened.length = 0;
  clearSourceJump();
  resetFocusMemory(() => 0);
  sourcesStore.reset();
  root = createRoot(doc.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

const tsm = (o: Partial<ProviderInfo> = {}) =>
  source("TradeSkillMaster", { enabled: false, catalogSearch: false, discovers: false, ...o });

async function show(providers: ProviderInfo[], status: TradeSkillMasterAuthStatus) {
  engineProviders = providers;
  engineTsm = status;
  tsmStatus.put("account", status);
  await sourcesStore.load();
  await act(async () => root.render(<Sections />));
}

const section = (title: string) =>
  [...doc.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === title) ??
  null;
const toggles = (title: string) =>
  [...(section(title)?.querySelectorAll<HTMLElement>('[role="switch"]') ?? [])].map(
    (t) => t.firstChild?.textContent,
  );
const tsmToggle = () =>
  [...doc.querySelectorAll<HTMLElement>('[role="switch"]')].find((t) =>
    t.textContent?.startsWith("TradeSkillMaster"),
  )!;
const tsmRow = () => tsmToggle().closest<HTMLElement>("[data-x]") ?? tsmToggle().parentElement!;
const button = (text: string) =>
  [...(section("Helpers")?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text) ??
  null;

describe("the Helpers section", () => {
  test("sits right under Addon sources and holds TradeSkillMaster, which Addon sources no longer lists", async () => {
    await show([source("WowUpHub"), source("Curse"), tsm()], { state: "off", account: null });
    expect([...doc.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
      "Addon sources",
      "Helpers",
    ]);
    expect(toggles("Addon sources")).toEqual(["WowUp Hub", "CurseForge"]);
    expect(toggles("Helpers")).toEqual(["TradeSkillMaster"]);
  });

  test("is not shown while no helper can be listed", async () => {
    await show([source("WowUpHub")], { state: "off", account: null });
    expect(section("Helpers")).toBeNull();
  });

  test("turning TradeSkillMaster on with no account starts sign-in", async () => {
    await show([tsm()], { state: "off", account: null });
    await act(async () => tsmToggle().click());
    expect(fake.calls.map((c) => c.method)).toContain("tradeskillmaster.signIn");
    expect(fake.calls.map((c) => c.method)).not.toContain("providers.setEnabled");
    expect(opened).toEqual(["https://example.invalid/authorize"]);
    expect(button("Cancel sign-in")).not.toBeNull();
  });

  test("Cancel sign-in cancels it", async () => {
    await show([tsm()], { state: "signingIn", account: null });
    await act(async () => button("Cancel sign-in")!.click());
    expect(fake.calls.map((c) => c.method)).toContain("tradeskillmaster.cancel");
  });

  test("off with an account stays signed in, and X signs out", async () => {
    await show([tsm()], { state: "off", account: "player" });
    expect(tsmToggle().textContent).toContain(
      "Your account stays signed in while off. X signs out.",
    );
    expect(tsmRow().getAttribute("data-x")).toBe("Sign out");
    await act(async () => tsmRow().querySelector<HTMLElement>("[data-x-button]")!.click());
    expect(fake.calls.map((c) => c.method)).toContain("tradeskillmaster.signOut");
  });

  test("on with an account names it and turns off without signing out", async () => {
    await show([tsm({ enabled: true })], { state: "signedIn", account: "player" });
    expect(tsmToggle().textContent).toContain("Signed in as player");
    await act(async () => tsmToggle().click());
    expect(fake.paramsOf("providers.setEnabled")).toEqual([
      { providerId: "TradeSkillMaster", enabled: false },
    ]);
  });

  test("a revoked account shows the signed-out dot and Sign in, without claiming it stays signed in", async () => {
    await show([tsm()], { state: "signedOut", account: null });
    expect(section("Helpers")!.querySelector('div[style*="border-radius: 50%"]')).not.toBe(null);
    expect(button("Sign in")).not.toBeNull();
    expect(doc.body.textContent).not.toContain("stays signed in");
    expect(doc.body.textContent).not.toContain("X signs out");
    await act(async () => button("Sign in")!.click());
    expect(fake.calls.map((c) => c.method)).toContain("tradeskillmaster.signIn");
  });
});

describe("an Options jump into Helpers", () => {
  test("marking TradeSkillMaster blinks its row in Helpers and focuses it", async () => {
    const providers = [source("WowUpHub"), tsm()];
    startSourceJump(["TradeSkillMaster"], providers);
    // The panel remounting on Options replays the remembered row (SettingsView).
    restoreFocus(QAM_VIEW.settings);
    await show(providers, { state: "off", account: null });
    expect(tsmRow().className).toContain("wowdeck-source-jump");
    expect(doc.activeElement).toBe(tsmToggle());
  });

  test("marking rows in both sections marks both and focuses the first on screen", async () => {
    // The engine lists TradeSkillMaster first; on screen Addon sources comes first.
    const providers = [tsm(), source("WowUpHub")];
    startSourceJump(["TradeSkillMaster", "WowUpHub"], providers);
    restoreFocus(QAM_VIEW.settings);
    await show(providers, { state: "off", account: null });
    const hubToggle = section("Addon sources")!.querySelector<HTMLElement>('[role="switch"]')!;
    expect(hubToggle.parentElement!.className).toContain("wowdeck-source-jump");
    expect(tsmRow().className).toContain("wowdeck-source-jump");
    expect(doc.activeElement).toBe(hubToggle);
  });

  test("Helpers leaving ends the highlight", async () => {
    const providers = [tsm()];
    startSourceJump(["TradeSkillMaster"], providers);
    await show(providers, { state: "off", account: null });
    await act(async () => root.unmount());
    expect(sourceJump()).toBeNull();
    root = createRoot(doc.getElementById("root")!);
  });
});

describe("ForeverWowCraft's row", () => {
  const fwc = (o: Partial<ProviderInfo> = {}) =>
    source("ForeverWowCraft", { enabled: false, catalogSearch: false, discovers: false, ...o });
  const fwcToggle = () =>
    [...doc.querySelectorAll<HTMLElement>('[role="switch"]')].find((t) =>
      t.textContent?.startsWith("ForeverWowCraft"),
    )!;
  const fwcRow = () => fwcToggle().closest<HTMLElement>("[data-x]") ?? fwcToggle().parentElement!;
  const showFwc = async (provider: ProviderInfo) => {
    await show([provider], off);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  };

  test("off with an identity at the pipe keeps it, and X forgets it", async () => {
    fwcIdentity = true;
    await showFwc(fwc());
    expect(fwcToggle().textContent).toContain(
      "Your identity at ForeverWowCraft stays while off. X forgets it.",
    );
    expect(fwcRow().getAttribute("data-x")).toBe("Forget identity");
    await act(async () => fwcRow().querySelector<HTMLElement>("[data-x-button]")!.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(fake.calls.map((c) => c.method)).toContain("foreverwowcraft.forgetIdentity");
    expect(fwcToggle().textContent).not.toContain("X forgets it");
    expect(fwcRow().getAttribute("data-x")).toBeNull();
  });

  test("on with an identity, X still forgets it", async () => {
    fwcIdentity = true;
    await showFwc(fwc({ enabled: true }));
    expect(fwcToggle().textContent).not.toContain("X forgets it");
    expect(fwcRow().getAttribute("data-x")).toBe("Forget identity");
  });

  test("with no identity there is nothing to forget", async () => {
    await showFwc(fwc());
    expect(fwcToggle().textContent).not.toContain("X forgets it");
    expect(fwcRow().getAttribute("data-x")).toBeNull();
  });
});
