/**
 * The card module as Install WoW asks it (ADR 0025, #442): the card
 * module's (Cards) answers, with the card a WoW folder is on
 * (WowFolders.card) and an install run's adopt (CardAdopt) beside them, so
 * InstallWow asks every card question through one dependency.
 */

import type { Cards, MountedCard } from "../cards/Cards";
import type { CardAdopt } from "./CardAdopt";
import type { WowFolders } from "./WowFolders";

export interface InstallCards
  extends Pick<Cards, "of" | "out" | "inserted" | "folderThere" | "filesystemOf" | "onFilesystem" | "anotherDriveAt" | "mark" | "brand" | "battleNetOn" | "ready" | "adoptableAt"> {
  /** The card WoW folder `folder` is on, any folder on a card formatted for Linux (WowFolders.card); null for any other folder. */
  cardAt(folder: string): Promise<MountedCard | null>;
  /** Adopt the card whose WoW folder is `folder` into shortcut `appId` (CardAdopt.adopt with findWow), as an install run's setup. */
  adopt(appId: number, folder: string): Promise<void>;
}

/** Install WoW's view of `cards`, finding the card a WoW folder is on through `wowFolders` and adopting through `cardAdopt`. */
export function installCards(
  cards: Cards,
  wowFolders: Pick<WowFolders, "card">,
  cardAdopt: Pick<CardAdopt, "adopt">,
): InstallCards {
  return {
    of: (appId) => cards.of(appId),
    out: (appId) => cards.out(appId),
    inserted: (appId) => cards.inserted(appId),
    folderThere: (appId, folder) => cards.folderThere(appId, folder),
    filesystemOf: (appId, folder) => cards.filesystemOf(appId, folder),
    onFilesystem: (appId, folder, filesystem) => cards.onFilesystem(appId, folder, filesystem),
    anotherDriveAt: (appId, folder, filesystem) => cards.anotherDriveAt(appId, folder, filesystem),
    mark: (appId, card, wowFolder, branding) => cards.mark(appId, card, wowFolder, branding),
    brand: (appId, branding) => cards.brand(appId, branding),
    battleNetOn: (card) => cards.battleNetOn(card),
    ready: (appId) => cards.ready(appId),
    adoptableAt: (folder, findWow) => cards.adoptableAt(folder, findWow),
    cardAt: (folder) => wowFolders.card(folder),
    adopt: async (appId, folder) => void (await cardAdopt.adopt(appId, folder, true)),
  };
}
