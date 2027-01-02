/**
 * Quick Access Menu panel state that must outlive the panel component: the
 * panel unmounts whenever a modal, a dropdown menu or the file picker opens
 * (guide G4). Reset only by a plugin reload. Which tabs the bar shows, and
 * the tab moves on the first and last installation: qamTabs.ts.
 */

/** `setup`: Set up WoW, shown in place of My Addons and Get Addons while WoWDeck lists no installation (#426). */
export type QamTab = "setup" | "installed" | "browse" | "settings";

export const qamState: { tab: QamTab } = { tab: "installed" };

/** Focus-memory view names (focusMemory.ts), one per QAM tab. */
export const QAM_VIEW: Record<QamTab, string> = {
  setup: "qam.setup",
  installed: "qam.installed",
  browse: "qam.browse",
  settings: "qam.settings",
};

/** My Addons' first row: the Installation picker with several installations, else Check for updates. */
export const MY_ADDONS_FIRST_ROW = { picker: "installation", refresh: "refresh" } as const;

/** Options' first row: the Active installation picker, or Find WoW installations with none. */
export const OPTIONS_FIRST_ROW = { picker: "activeInstallation", findWow: "detect" } as const;

/**
 * Install WoW's button on Set up (FindWowWidget), the row its wizard returns
 * focus to and the one Set up opens on; the client download's rows take
 * focus keys under it.
 */
export const INSTALL_WOW_ROW = { view: QAM_VIEW.setup, key: "installWow" } as const;
