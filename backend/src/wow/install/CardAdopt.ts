/**
 * Adopt, engine side (GLOSSARY: Adopt; ADR 0021, amended by ADR 0025): a
 * card Install WoW set up on another machine carries WoWDeck's marker, and
 * a machine with no record of its card id gives it a Steam shortcut by
 * itself. The shortcut is the frontend's to create (Steam's client API);
 * this module says which cards are adoptable, then records a card once its
 * shortcut is saved and links the card's WoW folder to it.
 *
 * Right after recording a card, adopt gets its Battle.net ready in the
 * background (CardReady) and registers its prefix for the Agent helper.
 *
 * Only a card with the marker is adopted: a card set up by hand or by
 * another tool is left alone. A card id this machine recorded, through
 * Install WoW or an earlier adopt, is never adopted again. DroidDeck never
 * adopts. WoWDeck never changes a card's file ownership: a prefix the user
 * can't write gets no shortcut.
 *
 * A card whose shortcut the player removed in Steam stays removed: its
 * record stays, so it isn't adoptable again. Find WoW installations asks
 * with `findWow`, and then such a card is adoptable again; its new shortcut
 * replaces the removed one's record (#424). WoWDeck never removes or hides
 * a shortcut itself.
 */

import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { AdoptableCard, PlayOwner, SavedShortcut } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { cardLaunchOptions, findCardMarker } from "./CardMarker";
import { log, refuseOnDroidDeck, type Serial } from "./InstallCommon";
import { isFolder, isShortcutAppId } from "./Shapes";
import { mediaMounts } from "./WowFolders";

export interface CardAdoptDeps {
  playOwner: PlayOwner;
  /** Where removable drives mount (/run/media). */
  mediaRoot: string;
  homeDir: string;
  /** The name WoWDeck shows for the card mounted at `mount` (CardName). */
  cardName(mount: string): Promise<string>;
  /** This machine's records of cards and their shortcuts (StateStore installWowCards). */
  cards: {
    list(): { appId: number; mount: string; cardId?: string }[];
    add(appId: number, mount: string, cardId: string, name: string): void;
    /** Forget shortcut `appId`'s record: the player removed it, and Find WoW made a new one. */
    remove(appId: number): void;
  };
  /** The shortcut read-back (ShortcutReadBack). */
  shortcuts: { find(appId: number): Promise<SavedShortcut | null> };
  /** Link the card's WoW folder to shortcut `appId` and announce the installations (InstallationService). */
  link(appId: number, wowFolder: string): Promise<void>;
  /** Register shortcut `appId`'s prefix, so the Agent helper may run there (ADR 0020; StateStore installWowPrefixes). */
  prefixes: { add(appId: number): void };
  /** Get the card's Battle.net ready in the background (CardReady). */
  ready: { start(appId: number, mount: string, name: string): void };
  /** Card record changes, one at a time; shared with CardMove. */
  serial: Serial;
}

/** An adoptable card, with its mount. */
type Found = AdoptableCard & { mount: string };

export class CardAdopt {
  constructor(private deps: CardAdoptDeps) {}

  /** install.adoptable (contracts.ts); `findWow`: a card whose shortcut the player removed counts too. */
  async adoptable(findWow = false): Promise<{ cards: AdoptableCard[] }> {
    const found = await this.#found(findWow);
    return { cards: found.map(({ mount: _mount, ...card }) => card) };
  }

  /**
   * The adoptable card whose WoW folder is `folder`, writable, with its
   * mount and name: install.launcher points its shortcut into the card's
   * prefix. Null for any other folder.
   */
  async card(folder: string): Promise<{ mount: string; name: string } | null> {
    // A card whose shortcut the player removed too: Find WoW gives it a new one.
    const card = (await this.#found(true)).find((found) => found.folder === folder && found.writable);
    return card ? { mount: card.mount, name: card.name } : null;
  }

  /**
   * Whether an adoptable card holds `folder` but its prefix isn't writable:
   * install.launcher refuses it whichever lookup offers the folder. Install
   * WoW offers any folder on a Linux-formatted card (WowFolders.card), so
   * without this a read-only adoptable card would get a shortcut into a
   * prefix Proton can't write (CI's /tmp is a real filesystem; tmpfs hid it).
   */
  async unwritable(folder: string): Promise<boolean> {
    return (await this.#found(true)).some((found) => found.folder === folder && !found.writable);
  }

  /** install.adopt (contracts.ts). */
  async adopt(appId: unknown, folder: unknown, findWow = false): Promise<{ appId: number }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck adds its games itself");
    // The records are read and changed in one turn, so a card's move never writes back one replaced here.
    const card = await this.deps.serial.run(() => this.#record(appId, folder, findWow));
    await this.deps.link(appId, card.folder);
    return { appId };
  }

  /** Record the adoptable card whose WoW folder is `folder` with shortcut `appId`; throws when it can't be. */
  async #record(appId: number, folder: string, findWow: boolean): Promise<Found> {
    const card = (await this.#found(findWow)).find((found) => found.folder === folder);
    if (!card || !card.writable) {
      log({ adopt: "refused", reason: card ? "not_writable" : "not_adoptable" });
      throw new EngineError("not_adoptable", "No card WoWDeck can adopt holds this WoW folder");
    }
    // Without its launch option, Steam would start the card's Battle.net in a prefix of its own.
    const shortcut = await this.deps.shortcuts.find(appId);
    if (shortcut?.launchOptions !== cardLaunchOptions(card.mount)) {
      log({ adopt: "refused", reason: "shortcut_missing" });
      throw new EngineError("shortcut_missing", "Steam didn't save the card's shortcut with its launch option");
    }
    // A card adopted here before, whose shortcut the player removed: the new shortcut takes its place.
    const removed = this.deps.cards.list().filter((record) => record.cardId === card.cardId && record.appId !== appId);
    for (const record of removed) this.deps.cards.remove(record.appId);
    this.deps.cards.add(appId, card.mount, card.cardId, card.name);
    this.deps.prefixes.add(appId);
    log({ adopt: removed.length ? "readopted" : "adopted", appId, branding: card.branding.branding, set: card.branding.set });
    // Before the link's scan, so the first Play already finds the card getting ready. A card
    // adopted here before was made ready here already.
    if (!removed.length) this.deps.ready.start(appId, card.mount, card.name);
    return card;
  }

  /**
   * The adoptable cards in now, by mount path; none on DroidDeck. With
   * `findWow`, a recorded card whose every recorded shortcut is gone from
   * Steam is adoptable too.
   */
  async #found(findWow: boolean): Promise<Found[]> {
    if (this.deps.playOwner === "droiddeck") return [];
    const known = new Set<string>();
    for (const record of this.deps.cards.list()) {
      if (record.cardId === undefined || known.has(record.cardId)) continue;
      if (!findWow || (await this.deps.shortcuts.find(record.appId))) known.add(record.cardId);
    }
    const found: Found[] = [];
    for (const mount of await mediaMounts(this.deps.mediaRoot, this.deps.homeDir)) {
      // Its WoW folder at the top of the card, or where the player picked it on the card.
      const onCard = await findCardMarker(mount);
      if (!onCard || known.has(onCard.marker.cardId)) continue;
      const { marker, wowFolder: folder } = onCard;
      found.push({
        cardId: marker.cardId,
        folder,
        name: await this.deps.cardName(mount),
        branding: { branding: marker.branding, set: marker.artworkSet },
        writable: await writable(marker.prefixPath),
        mount,
      });
    }
    return found;
  }
}

/** Whether the user can write to the card's prefix and its Wine prefix, as Proton must. */
async function writable(prefix: string): Promise<boolean> {
  for (const path of [prefix, join(prefix, "pfx")]) {
    if (!(await access(path, constants.W_OK).then(() => true, () => false))) return false;
  }
  return true;
}
