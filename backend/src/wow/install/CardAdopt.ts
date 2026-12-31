/**
 * Adopt, engine side (GLOSSARY: Adopt; ADR 0021, amended by ADR 0025): a
 * card Install WoW set up on another machine carries WoWDeck's marker, and
 * a machine with no record of its card id gives it a Steam shortcut by
 * itself. The shortcut is the frontend's to create (Steam's client API);
 * this module answers install.adoptable and install.adopt. Which cards are
 * adoptable, their records and getting their Battle.net ready are the card
 * module's (Cards); adopt adds the refusals every request starts with,
 * registers the card's prefix for the Agent helper, hands on what was kept
 * for a removed shortcut the new one replaces, and links the card's WoW
 * folder to its new shortcut.
 *
 * Only a card with the marker is adopted: a card set up by hand or by
 * another tool is left alone. DroidDeck never adopts. WoWDeck never
 * changes a card's file ownership: a prefix the user can't write gets no
 * shortcut. A card whose shortcut the player removed in Steam stays
 * removed, until Find WoW installations asks with `findWow` (#424).
 * WoWDeck never removes or hides a shortcut itself.
 */

import type { AdoptableCard, PlayOwner } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import type { Cards } from "../cards/Cards";
import { refuseOnDroidDeck } from "./InstallCommon";
import { isFolder, isShortcutAppId } from "./Shapes";

export interface CardAdoptDeps {
  playOwner: PlayOwner;
  cards: Pick<Cards, "adoptable" | "adopt">;
  /** Link the card's WoW folder to shortcut `appId` and announce the installations (InstallationService). */
  link(appId: number, wowFolder: string): Promise<void>;
  /** Register shortcut `appId`'s prefix, so the Agent helper may run there (ADR 0020; StateStore installWowPrefixes). */
  prefixes: { add(appId: number): void };
  /** Shortcut `to` took the place of the card's removed ones, `from`: what is kept by them is its now (InstallWow.learn). */
  replaced(from: readonly number[], to: number): void;
}

export class CardAdopt {
  constructor(private deps: CardAdoptDeps) {}

  /** install.adoptable (contracts.ts), also the `install.adoptable` event; none on DroidDeck. */
  async adoptable(findWow = false): Promise<{ cards: AdoptableCard[] }> {
    if (this.deps.playOwner === "droiddeck") return { cards: [] };
    const found = await this.deps.cards.adoptable(findWow);
    return { cards: found.map(({ battleNet: _battleNet, ...card }) => card) };
  }

  /** install.adopt (contracts.ts). */
  async adopt(appId: unknown, folder: unknown, findWow = false): Promise<{ appId: number }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck adds its games itself");
    const card = await this.deps.cards.adopt(appId, folder, findWow);
    this.deps.prefixes.add(appId);
    // Once the new prefix is registered: a download waiting for the card may resume on this.
    if (card.replaces.length > 0) this.deps.replaced(card.replaces, appId);
    await this.deps.link(appId, card.folder);
    return { appId };
  }
}
