import { Menu, MenuItem, MenuSeparator } from "@decky/ui";
import { showContextMenu } from "../popupFocus";
import type { Addon, DetailsResult } from "../types";
import { detailsExtras } from "../detailsExtras";
import type { AddonAction, AddonActionId } from "../addonRow";
import { popupOpening } from "../browseSessionState";
import { installedDetails } from "../installedDetails";
import { installedActions, type InstalledActionsDeps } from "../resultActions";
import { addonSession } from "../session";
import { openAddonDetailsModal } from "./AddonDetailsModal";
import { showChoiceMenu } from "./choiceMenu";
import { confirmRemoveAddon } from "./confirmRemove";
import { openFindSourceModal } from "./FindSourceModal";
import { openFoldersModal } from "./FoldersModal";

/** Where an installed addon's menu was opened from. */
export interface AddonMenuOrigin {
  /**
   * Opened from Get Addons: menus and modals hide the QAM, and that hide must
   * not end the browse session (PC-09), or focus can't return to the result.
   */
  fromBrowse?: boolean;
}

/** What Details and the channel item of an installed addon act on, read live from the session. */
const installedDeps = ({ fromBrowse }: AddonMenuOrigin): InstalledActionsDeps => ({
  actions: addonSession.actions,
  showChannelMenu: (choices, current, pick) => {
    if (fromBrowse) {
      popupOpening();
    }
    showChoiceMenu("Release channel", choices, current, pick);
  },
});

/**
 * Details of an installed addon, in its installation: the Get Addons
 * Details view, where Install means Update. What the modal shows beyond the
 * addon (TradeSkillMaster's news, no Changelog for the Plans library) is
 * read first (detailsExtras).
 */
export function openInstalledDetails(addon: Addon, origin: AddonMenuOrigin = {}): void {
  openAddonDetailsModal(
    {
      ...installedDetails(addon),
      live: (state) => installedActions(state, addon, installedDeps(origin)),
    },
    detailsExtras(
      { providerId: addon.providerId ?? "", externalId: addon.externalId ?? "" },
      addon.installationId,
    ),
  );
}

/**
 * Details from a destination view (the Auction data view, the Scanner
 * view): the installed addon's when it is installed, else `result`, the
 * addon as its source names it, with no actions (the view installs it).
 */
export function openDestinationDetails(
  installed: Addon | null | undefined,
  result: DetailsResult,
  installationId: string,
): void {
  if (installed) {
    openInstalledDetails(installed);
    return;
  }
  openAddonDetailsModal(
    {
      result,
      live: () => ({ installLabel: null, tags: [], pending: false, onInstall: async () => {} }),
    },
    detailsExtras(result, installationId),
  );
}

/** The addon as Details shows it before it is installed: its source and name only. */
export function sourceDetailsResult(
  providerId: string,
  externalId: string,
  name: string,
): DetailsResult {
  return {
    providerId,
    externalId,
    name,
    author: null,
    downloadCount: null,
    summary: null,
    thumbnailUrl: null,
    websiteUrl: null,
    latestVersion: null,
    gameVersion: null,
    gameVersions: null,
    gameVersionClients: null,
    releasedAt: null,
    channel: null,
    screenshots: [],
  };
}

/**
 * Run one action of an installed addon, from My Addons or Get Addons: the
 * session by id, or what opens something first (Details, Folders, the channel
 * menu, Find source, Remove's confirmation).
 */
export function runAddonAction(
  addon: Addon,
  action: AddonActionId,
  origin: AddonMenuOrigin = {},
): void {
  const { actions } = addonSession;
  const hold = { holdBrowseSession: origin.fromBrowse };
  switch (action) {
    case "details":
      openInstalledDetails(addon, origin);
      return;
    case "folders":
      openFoldersModal(addon, hold);
      return;
    case "channel":
      installedActions(addonSession.get(), addon, installedDeps(origin)).channelMenu?.();
      return;
    case "findSource":
    case "changeSource":
      openFindSourceModal(addon, (source) => void actions.useSource(addon, source), hold);
      return;
    case "remove":
      confirmRemoveAddon(
        addon,
        (removeLibraries) => void actions.remove(addon, removeLibraries),
        hold,
      );
      return;
    default:
      addonSession.run(addon, action);
  }
}

/**
 * Steam's context menu with every action of an installed addon
 * (`addonActions`): the Menu button of its My Addons row and of its Get
 * Addons result (#483).
 */
export function showAddonMenu(
  addon: Addon,
  actions: AddonAction[],
  anchor?: EventTarget | null,
  origin: AddonMenuOrigin = {},
): void {
  const destructiveAt = actions.findIndex((a) => a.tone === "destructive");
  if (origin.fromBrowse) {
    popupOpening();
  }
  showContextMenu(
    <Menu label={addon.name}>
      {actions.map((a, i) => [
        i === destructiveAt && i > 0 ? <MenuSeparator key={`sep-${a.id}`} /> : null,
        <MenuItem
          key={a.id}
          tone={a.tone}
          disabled={a.disabled}
          onClick={() => runAddonAction(addon, a.id, origin)}
        >
          {a.label}
        </MenuItem>,
      ])}
    </Menu>,
    anchor ?? window,
  );
}
