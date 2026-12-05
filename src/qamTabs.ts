import { leaveBrowseSession } from "./browseSessionState";
import { requestFocus } from "./focusMemory";
import { INSTALL_WOW_ROW, QAM_VIEW, qamState, type QamTab } from "./qamState";
import type { Store } from "./store";

/**
 * The QAM tab bar's tabs (#426): Set up and Options while WoWDeck lists no
 * installation, My Addons, Get Addons and Options once it lists one. L1/R1
 * step through these only.
 */
export function shownTabs(hasInstallation: boolean): QamTab[] {
  return hasInstallation ? ["installed", "browse", "settings"] : ["setup", "settings"];
}

/**
 * The tab the panel opens for `tab`: itself while the bar shows it,
 * otherwise the shown tab that replaces it (Set up for My Addons and Get
 * Addons, My Addons for Set up). Never a tab the bar doesn't show.
 */
export function shownTab(tab: QamTab, hasInstallation: boolean): QamTab {
  if (shownTabs(hasInstallation).includes(tab)) return tab;
  return hasInstallation ? "installed" : "setup";
}

const listeners = new Set<() => void>();

/** Hear every change of `qamState.tab`. Returns the unsubscribe. */
export function subscribeQamTab(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Open `next` on the panel, now or when it mounts. Leaving Get Addons (L1/R1
 * bumper or the tab bar, spec story 7) slides the QAM closed: the widened
 * mode collapses on the way out so the next landing is collapsed on the nav
 * bar (spec story 8). Modal round-trips leave the tab alone, so they keep
 * the widened mode (G4).
 */
export function selectQamTab(next: QamTab): void {
  if (qamState.tab === next) return;
  if (qamState.tab === "browse") leaveBrowseSession();
  qamState.tab = next;
  for (const listener of [...listeners]) listener();
}

/**
 * Move the panel when the bar changes shape (#426): the first installation
 * listed (a download registered it, Find WoW installations or Add WoW folder
 * found one, a card was adopted) takes Set up to My Addons, focus on its
 * first row; the last one removed takes the panel to Set up, focus on
 * Install WoW (Set up WoW moves it on to Find WoW installations when Install
 * WoW isn't offered). Another tab the player is on (Options) stays when an
 * installation comes. Runs at plugin scope: the change often lands while the
 * panel is unmounted under a modal or the file picker (G4), and the
 * remembered rows are what the panel opens on.
 */
export function startQamTabSwitching(
  session: Pick<Store<{ installations: readonly unknown[] }>, "get" | "subscribe">,
): () => void {
  let had = session.get().installations.length > 0;
  return session.subscribe(() => {
    const { installations } = session.get();
    const has = installations.length > 0;
    if (has === had) return;
    had = has;
    if (has) {
      if (shownTab(qamState.tab, false) !== "setup") return;
      selectQamTab("installed");
      // My Addons' first row: the Installation picker when there are several, else Check for updates.
      requestFocus(QAM_VIEW.installed, installations.length > 1 ? "installation" : "refresh");
    } else {
      selectQamTab("setup");
      requestFocus(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key);
    }
  });
}
