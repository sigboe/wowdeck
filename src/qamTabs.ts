import { leaveBrowseSession } from "./browseSessionState";
import { requestFocus } from "./focusMemory";
import { INSTALL_WOW_ROW, MY_ADDONS_FIRST_ROW, QAM_VIEW, qamState, type QamTab } from "./qamState";
import type { ListRead } from "./addonSession";
import type { Store } from "./store";

/**
 * The QAM tab bar's tabs (#426): Set up and Options while WoWDeck lists no
 * installation, My Addons, Get Addons and Options once it lists one, and
 * also until the engine has said (`hasInstallation` null, #539). L1/R1 step
 * through these only.
 */
export function shownTabs(hasInstallation: boolean | null): QamTab[] {
  return hasInstallation === false ? ["setup", "settings"] : ["installed", "browse", "settings"];
}

/**
 * The tab the panel opens for `tab`: itself while the bar shows it,
 * otherwise the shown tab that replaces it (Set up for My Addons and Get
 * Addons, My Addons for Set up). Never a tab the bar doesn't show.
 */
export function shownTab(tab: QamTab, hasInstallation: boolean | null): QamTab {
  if (shownTabs(hasInstallation).includes(tab)) return tab;
  return hasInstallation === false ? "setup" : "installed";
}

/**
 * The tab L1 (-1) or R1 (+1) opens from `tab`: the neighbour on the bar
 * shown, clamped at its ends like Steam's friends nav (no wrap, S15).
 */
export function steppedTab(
  tab: QamTab,
  hasInstallation: boolean | null,
  direction: -1 | 1,
): QamTab {
  const bar = shownTabs(hasInstallation);
  const i = bar.indexOf(shownTab(tab, hasInstallation));
  return bar[Math.min(Math.max(i + direction, 0), bar.length - 1)]!;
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
  session: Pick<
    Store<{ installations: readonly unknown[]; installationList: ListRead }>,
    "get" | "subscribe"
  >,
): () => void {
  // Unknown (null) until the engine's first list: that first read is no switch.
  const listed = () => {
    const { installations, installationList } = session.get();
    return installationList === "read" ? installations.length > 0 : null;
  };
  let had = listed();
  return session.subscribe(() => {
    const { installations } = session.get();
    const has = listed();
    if (has === null) return;
    if (had === null) {
      had = has;
      return;
    }
    if (has === had) return;
    had = has;
    if (has) {
      if (shownTab(qamState.tab, false) !== "setup") return;
      selectQamTab("installed");
      requestFocus(
        QAM_VIEW.installed,
        installations.length > 1 ? MY_ADDONS_FIRST_ROW.picker : MY_ADDONS_FIRST_ROW.refresh,
      );
    } else {
      selectQamTab("setup");
      requestFocus(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key);
    }
  });
}
