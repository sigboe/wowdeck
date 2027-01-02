import { stopTsmSignIn } from "./tsmSignIn";
import { onTsmSessionEnded } from "./tsmReads";
import { tsmSession, tsmActionRequired } from "./tsmSession";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Field,
  Focusable,
  GamepadButton,
  getFocusNavController,
  PanelSection,
  PanelSectionRow,
} from "@decky/ui";
import { definePlugin } from "@decky/api";
import { FaBoxOpen, FaDiceD6, FaSearch, FaCog, FaTools } from "react-icons/fa";
import { deckyEngineLink } from "./services/backend";
import { connectEngine, engine } from "./engineLink";
import { FindWowWidget } from "./components/FindWowWidget";
import { InstalledView } from "./components/InstalledView";
import { GetAddonsTab as GetAddonsBrowseTab } from "./components/GetAddonsTab";
import { SettingsView } from "./components/SettingsView";
import { TopNav, type NavTab } from "./components/TopNav";
import { SelfUpdatePanel } from "./components/SelfUpdatePanel";
import { wowdeckSharedStyleCss } from "./sharedStyles";
import { leaveBrowseSession, subscribeWidening, widening } from "./browseSessionState";
import {
  selectQamTab,
  shownTab,
  shownTabs,
  startQamTabSwitching,
  steppedTab,
  subscribeQamTab,
} from "./qamTabs";
import { pluginToast } from "./toast";
import { selfUpdateStore } from "./selfUpdate";
import { pluginUpdateDot } from "./pluginUpdate";
import { addonSession } from "./session";
import { InstallationSelect } from "./components/InstallationSelect";
import { askUntilAnswered } from "./askUntilAnswered";
import { MY_ADDONS_FIRST_ROW, QAM_VIEW, qamState, type QamTab } from "./qamState";
import { CURSE_KEY_ROW, startSourceJump, startInstallationJump } from "./optionsJump";
import { FocusRow } from "./components/FocusSlot";
import { RecoveryNotice } from "./components/RecoveryNotice";
import { InstallationsGate } from "./components/InstallationsGate";
import { RecoveryScreen } from "./components/RecoverySection";
import { UnavailableNotice, useUnavailableSwapFocus } from "./components/UnavailableNotice";
import { installationsKnown, listRefreshing, unavailableActive } from "./addonSession";
import { QAM_DROPDOWN_BELOW_VALUE } from "./components/dropdownValue";
import { STEAM_NO_TRANSFORM_SCROLL, useScrollBuffer } from "./components/ScrollBuffer";
// Stores that hear engine events register with the router on import.
import "./wtfSession";
import "./steamUpdates";
import "./checkProgress";
import "./engineChanges";
import { patchGamePage } from "./steamGamePage";
import { steamLaunch } from "./steamLaunchActions";
import { settingsStore } from "./settings";
import { linkedGamesStore } from "./linkedGames";
import { startHomeBadge } from "./steamDom/homeBadge";
import { startPluginExitWatch, startQamVisibilityWatch } from "./steamDom/qamVisibility";
import { setQamExpander, stopQamWidening } from "./steamDom/qamWidening";
import { QamExpandHook } from "./steamDom/qamExpandHook";
import { createPanelShoulderNavigation } from "./shoulderNav";
// Decky's plugin name (plugin.json); Decky's state identifies the active plugin by it.
import { name as PLUGIN_NAME } from "../plugin.json";
import type { StatusInfo } from "./types";
import { rememberEngineHome } from "./pickerStart";
import { readGameplay, type SteamGameplayReach, startGameplayReport } from "./gameplayReport";
import { systemClock } from "./clock";
import { installDownload } from "./installDownload";
import { cardAdopt } from "./cardAdopt";
import { createStartupReads } from "./startupReads";

type Tab = QamTab;

const readForSteamPages = createStartupReads({
  settings: settingsStore,
  linkedGames: linkedGamesStore,
  installDownload,
});

function Content() {
  // Module scope (qamState.ts): the panel unmounts for every modal, dropdown
  // menu and file picker (G4), and must come back on the same tab. The tab
  // also moves by itself when the first installation comes or the last goes
  // (qamTabs.ts).
  const tab = useSyncExternalStore(subscribeQamTab, () => qamState.tab);
  // Like Steam's Tabs: switching with L1/R1 (or coming back after a modal)
  // returns focus to the row last used on that tab, or puts it on the first
  // one while there is none (firstFocus.ts); picking a tab on the tab bar
  // itself leaves focus on the tab bar. A move the panel didn't make (Set up
  // giving way to My Addons) lands on the row qamTabs.ts asked for.
  const [restoreRows, setRestoreRows] = useState(true);
  const ownMove = useRef(false);
  useEffect(
    () =>
      subscribeQamTab(() => {
        if (!ownMove.current) setRestoreRows(true);
      }),
    [],
  );
  const setTab = (next: Tab) => {
    ownMove.current = true;
    try {
      selectQamTab(next);
    } finally {
      ownMove.current = false;
    }
  };
  // Get Addons entered by L1/R1 lands on its Installation row (PC-04), also
  // when the panel still loads at that press, unless the player went on to
  // something else meanwhile; entered from the tab bar, focus stays on the bar.
  // A remount (modal round-trip) starts false, so it never pulls focus away
  // from where the user was.
  const bumperEntry = useRef<false | "now" | "ifOnNothing">(false);
  // A player waiting on the loading line starts on the tab's first row, also
  // after picking the tab on the bar: that line goes when the list comes.
  const onLoadingFocus = () => {
    setRestoreRows(true);
    bumperEntry.current = "ifOnNothing";
  };
  // Widened mode (Get Addons) is module state owned by the widening service;
  // the tab bar mirrors it to stay at its collapsed width instead of
  // stretching across the widened panel.
  const tsm = useSyncExternalStore(tsmSession.subscribe, tsmSession.get);
  const [wide, setWide] = useState(widening.wide);
  useEffect(() => subscribeWidening(setWide), []);
  // Valve's scroll buffer below Decky's sticky title, re-measured on every
  // focus move (guide S21).
  const rootRef = useRef<HTMLDivElement>(null);
  const selectedTabRef = useRef<HTMLDivElement>(null);
  const remeasureScroll = useScrollBuffer(rootRef, { attach: true });
  // Module scope (addonSession.ts): the panel unmounts for every menu (G4).
  const sessionState = useSyncExternalStore(addonSession.subscribe, addonSession.get);
  const { addons, installations, selectedId, findingWow, findWowResult } = sessionState;
  // Set up in place of My Addons and Get Addons while there is no WoW (#426);
  // a remembered tab the bar doesn't show opens the one that replaces it.
  // Null until the engine has said whether there is one (#539).
  const known = installationsKnown(sessionState);
  const hasInstallation = known === "some" ? true : known === "none" ? false : null;
  const visibleTab = shownTab(tab, hasInstallation);
  // The active installation when its folder is out of reach (GLOSSARY: Unavailable installation).
  const unavailable = unavailableActive(sessionState);
  // After a card swap the list doesn't pull focus back to its row: the hook moved it only if it was lost.
  const listRestores = useUnavailableSwapFocus(QAM_VIEW.installed, rootRef, !!unavailable);
  const [engineOk, setEngineOk] = useState<boolean | null>(null);
  // Set when the bridge reports this machine has no engine at all: no
  // amount of retrying helps, so the panel says so instead (no Retry).
  const [unsupported, setUnsupported] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      let status: StatusInfo;
      try {
        // A panel opened while Decky reloads the plugin asks the old Python
        // side, which never answers (askUntilAnswered.ts).
        status = await askUntilAnswered(() => engine.bridge("get_status"), {
          timeoutMs: 5000,
          attempts: 3,
        });
      } catch {
        // Show the "couldn't start" retry state, not a blank panel.
        setEngineOk(false);
        return;
      }
      if (status.ok) {
        rememberEngineHome(status.homeDir);
        setEngineOk(true);
        readForSteamPages();
        await addonSession.reloadAll();
        return;
      }
      if (status.code === "unsupported_architecture") {
        // The bridge's message already names the machine (e.g. "WoWDeck
        // doesn't run on riscv64 devices.").
        setUnsupported(status.message || "WoWDeck doesn't run on this device.");
        return;
      }
      setEngineOk(false);
    })();
  }, []);

  // Terminology and icons match WowUp's own sidebar nav (wowup-electron
  // VerticalTabsComponent: My Addons = fas:dice-d6, Get Addons =
  // fas:magnifying-glass, Options = fas:gear) rather than guessed
  // glyphs — measured pre-rework (see git history).
  // L1/R1 the way Steam's own tab bars take them (guide S15): as gamepad
  // button events through the focus tree, so they only act while focus is in
  // this panel. Plugin tab navigation clamps (UI-02 ticket 04, spec story
  // 8: "both clamp") like the friends nav does — no wrap past the edges.
  const stepTab = (direction: -1 | 1) => {
    setRestoreRows(true);
    bumperEntry.current = hasInstallation === null ? "ifOnNothing" : "now";
    setTab(steppedTab(qamState.tab, hasInstallation, direction));
  };
  const stepTabRef = useRef(stepTab);
  stepTabRef.current = stepTab;
  const [shoulderNav] = useState(() =>
    createPanelShoulderNavigation({
      getRoot: () => rootRef.current,
      step: (direction) => stepTabRef.current(direction),
      buttons: { left: GamepadButton.BUMPER_LEFT, right: GamepadButton.BUMPER_RIGHT },
      activeTreeId: () => getFocusNavController()?.GetActiveNavTree?.()?.m_ID,
    }),
  );
  useEffect(() => shoulderNav.subscribe(), [shoulderNav]);

  // Options carries the update dot while a WoWDeck release is available,
  // like the panel's Update button it leads to (same shared state).
  const selfUpdate = useSyncExternalStore(selfUpdateStore.subscribe, selfUpdateStore.get);
  const allTabs: Record<QamTab, NavTab> = {
    // FaTools reads as setting something up; the owner confirms the glyph on device (#426).
    setup: { id: "setup", label: "Set up", icon: <FaTools /> },
    installed: { id: "installed", label: "My Addons", icon: <FaDiceD6 /> },
    browse: { id: "browse", label: "Get Addons", icon: <FaSearch /> },
    settings: {
      id: "settings",
      label: "Options",
      icon: <FaCog />,
      dot: tsmActionRequired(tsm) ? "action" : pluginUpdateDot(selfUpdate.info),
    },
  };
  const tabs = shownTabs(hasInstallation).map((id) => allTabs[id]);

  if (unsupported !== null) {
    // A device WoWDeck has no engine for: retrying cannot help, so there is
    // no Retry button — just the message naming why (the architecture).
    return (
      <PanelSection>
        <PanelSectionRow>
          <Field label="This device isn't supported" description={unsupported} />
        </PanelSectionRow>
      </PanelSection>
    );
  }

  if (engineOk === false) {
    return <RecoveryScreen />;
  }

  return (
    <Focusable
      ref={rootRef}
      className="wowdeck-root wowdeck-scroll-buffer"
      onButtonDown={shoulderNav.onButtonDown}
      onGamepadFocus={remeasureScroll}
      {...STEAM_NO_TRANSFORM_SCROLL}
    >
      <style>{wowdeckSharedStyleCss()}</style>
      {/* The tab bar and view-wide pickers float under Decky's title while the
          list scrolls under them (guide S24); the scroll buffer counts them. */}
      <div className="wowdeck-float-pane">
        <TopNav
          tabs={tabs}
          activeId={visibleTab}
          compact={wide}
          selectedRef={selectedTabRef}
          onSelect={(id) => {
            setRestoreRows(false);
            bumperEntry.current = false;
            setTab(id as Tab);
          }}
        />
        {visibleTab === "installed" && installations.length > 1 && (
          // A QAM row needs Steam's row context (PanelSectionRow via FocusRow):
          // it sets --field-negative-horizontal-margin, which keeps the label
          // and the dropdown 16 px inside the row's focus highlight. In a plain
          // div both touched the highlight's edges (guide S27; DEVICE audit).
          <div style={{ padding: "0 16px 8px" }}>
            <FocusRow view={QAM_VIEW.installed} id={MY_ADDONS_FIRST_ROW.picker}>
              <InstallationSelect
                session={addonSession}
                // No label: the button is the whole row (owner, 2026-10-23).
                menuLabel="Installation"
                childrenContainerWidth="max"
                renderButtonValue={QAM_DROPDOWN_BELOW_VALUE}
                bottomSeparator="none"
              />
            </FocusRow>
          </div>
        )}
        {visibleTab === "settings" && <SelfUpdatePanel />}
      </div>

      {/* One recovery notice for every tab, from the module session (#107). */}
      <RecoveryNotice view={QAM_VIEW[visibleTab]} />

      {/* Options works without the installations; the other tabs wait for them. */}
      {visibleTab !== "settings" && (
        <InstallationsGate
          state={sessionState}
          asked={engineOk === true}
          onLoadingFocus={onLoadingFocus}
        >
          {(visibleTab === "setup" || visibleTab === "installed") && (
            // Set up WoW on Set up; above My Addons only the cards getting ready (#422).
            <FindWowWidget
              // A fresh mount per tab: Set up opens on its own rows (useOpeningFocus).
              key={visibleTab}
              installationCount={installations.length}
              detecting={findingWow}
              result={findWowResult}
              onDetect={() => void addonSession.findWow()}
              session={addonSession}
              restoreRows={restoreRows}
            />
          )}
          {visibleTab === "installed" && (
            <>
              {/* An active installation that's out of reach explains itself in place of the list. */}
              {installations.length > 0 && unavailable && (
                <UnavailableNotice
                  view={QAM_VIEW.installed}
                  installation={unavailable}
                  restoreRows={restoreRows}
                  onCheckAgain={() => void addonSession.reloadAll()}
                />
              )}
              {installations.length > 0 && !unavailable && (
                <InstalledView
                  addons={addons}
                  loading={listRefreshing(sessionState)}
                  restoreRows={restoreRows && listRestores}
                  multipleInstallations={installations.length > 1}
                />
              )}
            </>
          )}
          {visibleTab === "browse" && (
            <GetAddonsBrowseTab
              installations={installations}
              selectedId={selectedId}
              landOnInstallation={bumperEntry.current}
              onExitToNav={() => selectedTabRef.current?.focus()}
              onOpenSources={(providers, marked) => {
                // The zero-capability screen's button: Options opens on the first
                // marked source row that can take focus. A source that still needs
                // setup has no toggle to press, so its `>` key row is the fallback
                // (optionsJump.ts).
                // Nothing is enabled here. With nothing compatible to mark, Options
                // still opens (sources are turned on there) through the normal
                // focus restore.
                if (marked.length > 0) {
                  const needsSetup = providers.some(
                    (p) => marked.includes(p.id) && p.requiresApiKey && !p.configured,
                  );
                  startSourceJump(marked, providers, needsSetup ? CURSE_KEY_ROW : undefined);
                }
                setRestoreRows(true);
                bumperEntry.current = false;
                setTab("settings");
              }}
              onOpenInstallations={() => {
                startInstallationJump();
                setRestoreRows(true);
                bumperEntry.current = false;
                setTab("settings");
              }}
            />
          )}
        </InstallationsGate>
      )}
      {visibleTab === "settings" && (
        <SettingsView
          installations={installations}
          selectedId={selectedId}
          session={addonSession}
          restoreRows={restoreRows}
          onLoadingFocus={onLoadingFocus}
        />
      )}
    </Focusable>
  );
}

/**
 * The "updates available" toast is never tied to My Addons' own
 * navigation lifecycle — opening/leaving/returning to My Addons must
 * not re-trigger it. The backend (UpdateToastGate) owns the actual
 * decision — whether the setting is on, whether a day has actually
 * passed, and the toast's words — so this just asks and shows the
 * toast it gets, if any. Safe to call liberally;
 * most calls return `toast: null` immediately without any
 * backend network work at all.
 */
async function checkUpdateToast(): Promise<void> {
  try {
    const { toast } = await engine.rpc("notifications.checkUpdateToast");
    if (toast) {
      pluginToast(toast.title, toast.body);
    }
  } catch {
    // Engine not ready yet, or the RPC failed — silently skip. The next
    // trigger (a later wake-from-sleep, or the next plugin load) tries
    // again; nothing is lost since the backend only records a check as
    // "done" once it actually completes one.
  }
}

export default definePlugin(() => {
  console.log("wowdeck frontend initializing");
  // The one connection to the engine, before anything calls it. Its events
  // go through one router to the stores, which registered at module scope
  // (session.ts, wtfSession.ts, selfUpdate.ts, steamUpdates.ts,
  // engineChanges.ts), so they arrive while no panel is mounted.
  const disconnectEngine = connectEngine(deckyEngineLink());

  // Widened mode has a native half the QAM window cannot reach: Steam moves
  // the QAM view itself while its placeholder carries Steam's `Expanded`
  // class (see steamDom/qamExpandHook.tsx). Patch the QAM renderer once per
  // load and hand the service the hook.
  const qamExpand = new QamExpandHook();
  qamExpand.init();
  setQamExpander(qamExpand);

  // Once per plugin load (Decky startup, reload, update): Content() remounts
  // on every modal and tab switch (guide G4), so the toast is not tied to it.
  void checkUpdateToast();
  // WoWDeck's own release check too — the engine's daily cap decides whether
  // it costs a request, so waking the Deck is a useful trigger as well.
  void selfUpdateStore.refresh({ toast: true, bypassWindow: true });

  // BEYOND-05: the addons section on linked games' pages (the engine's
  // list, linkedGames.ts; nothing shows until it and the settings load).
  const unpatchGamePage = patchGamePage();
  // ...and the badge on its home tile.
  const stopHomeBadge = startHomeBadge();
  // A QAM close must end the browse session, so reopening lands Get Addons
  // collapsed (UI-02 story 33): the module-scope machine alone would carry a
  // widened mode into the reopened QAM. Watched here, at plugin-load scope,
  // because the panel unmounts when the QAM closes (G4) and no component
  // would be there to collapse it.
  const stopQamVisibilityWatch = startQamVisibilityWatch();
  // Leaving our plugin (Decky's title-bar Back, B to the plugin list) ends it
  // too: that unmount looks like a modal round-trip unless Decky's active
  // plugin is checked.
  const stopPluginExitWatch = startPluginExitWatch(PLUGIN_NAME);
  // Install WoW's client download follows Steam's "Allow downloads during
  // gameplay" (#394); only Steam's UI holds the setting and its running apps.
  const stopGameplayReport = startGameplayReport({
    clock: systemClock,
    read: () => readGameplay(window as unknown as SteamGameplayReach),
    send: (report) => engine.rpc("install.gameplay", report),
  });
  readForSteamPages();
  // Adopt (ADR 0021, 0025): a card set up on another machine gets its
  // shortcut by itself, now and whenever such a card is inserted.
  const stopCardAdopt = cardAdopt.start();
  // Set up gives way to My Addons on the first installation, and comes back after the last (#426).
  const stopQamTabSwitching = startQamTabSwitching(addonSession);
  void addonSession.reloadInstallations();

  // Both notifications also run on wake: an engine session can last weeks on
  // a Deck that sleeps, so the daily cap — not the session — decides whether
  // a check actually happens. SteamClient.System (or this method) is missing
  // on some Steam builds, and an unguarded call would throw in definePlugin's
  // factory and nothing would render.
  let resumeRegistration: { unregister(): void } | null = null;
  if (typeof SteamClient?.System?.RegisterForOnResumeFromSuspend === "function") {
    resumeRegistration = SteamClient.System.RegisterForOnResumeFromSuspend(() => {
      void engine.rpc("tradeskillmaster.wake").catch(() => {});
      readForSteamPages();
      void checkUpdateToast();
      void selfUpdateStore.refresh({ toast: true, bypassWindow: true });
    });
  } else {
    console.log(
      "wowdeck: SteamClient.System.RegisterForOnResumeFromSuspend not available on this Steam Client build; update notifications fall back to plugin-load only",
    );
  }

  return {
    name: PLUGIN_NAME,
    // Like Steam's own QAM titles ("Quick Settings", "Notifications"): one
    // short line, never wrapped (guide S25). The plugin list keeps the full
    // name. Decky draws the title bar itself (TitleView: the Title class, the
    // back button, then this) and gives a plugin without a titleView a plain
    // `<div style={{ flex: 0.9 }}>`; this is that same element, only with the
    // short name. A second Title class in here (as before, PC-02) applied the
    // bar's padding and height twice and put the text in the wrong place.
    // flex: 1 instead of Decky's 0.9: the 0.9 slot leaves the last 10% of the
    // bar unused and cut "WoWDeck Manager" by 11 px (DEVICE, CDP, 2026-10-25:
    // 207.5 px of text at 22 px/700 in a 196.2 px slot; at 1 the slot is
    // 218 px and flex: 2 measures the same, so 1 is the widest the bar allows).
    // The text then ends at the bar's 16 px padding — the gap Steam's own QAM
    // titles keep.
    titleView: (
      <div
        style={{
          flex: 1,
          minWidth: 0,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        WoWDeck Manager
      </div>
    ),
    content: <Content />,
    icon: <FaBoxOpen />,
    onDismount() {
      stopTsmSignIn();
      unpatchGamePage();
      steamLaunch.stopWatching();
      stopHomeBadge();
      stopQamVisibilityWatch();
      stopPluginExitWatch();
      stopGameplayReport();
      stopCardAdopt();
      stopQamTabSwitching();
      // The whole plugin is unloading (not a modal round-trip): the next
      // opening of Get Addons must land collapsed on the nav bar.
      leaveBrowseSession();
      // Steam's DOM outlives a plugin reload: a reload mid-widened must leave
      // no widened classes behind for the reloaded world to trip over.
      stopQamWidening();
      qamExpand.deinit();
      resumeRegistration?.unregister();
      disconnectEngine();
      console.log("wowdeck frontend unloading");
    },
  };
});

onTsmSessionEnded(() => pluginToast("TradeSkillMaster session ended", "Sign in again in Options."));
