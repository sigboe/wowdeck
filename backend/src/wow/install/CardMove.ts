/**
 * A card at a new mount path (GLOSSARY: Card; ADR 0025, #423). A relabel,
 * or another mount order, brings a card this machine recorded back at
 * another path. WoWDeck knows it by the card id in its marker, and moves
 * what it keeps about the card to the new path: the card's record (mount
 * and name), the WoW folder linked to its shortcut, the installations in
 * that folder, which keep their ids, addon records and links, and the
 * client download into it (#430). Nothing is
 * added beside them, so no unavailable duplicate is left at the old path.
 *
 * The shortcut is the frontend's to rewrite (Steam's client API): this
 * module lists each card shortcut whose saved exe, start folder or launch
 * option doesn't point into its card's prefix at the card's mount, with
 * what they should be. Of the launch option only the prefix part
 * (`STEAM_COMPAT_DATA_PATH="…"`) is compared and rewritten: options the
 * player added stay. A card moved back to a machine that already adopted
 * it takes the same path.
 *
 * Only cards with WoWDeck's marker move, and only by their card id. A card
 * id found at two mounts at once (a copied card) moves neither.
 */

import { join, relative } from "node:path";
import type { MovedCard, SavedShortcut } from "../../api/contracts";
import { cardLauncher, findCardMarker, withCardPrefix } from "./CardMarker";
import { log, type Serial } from "./InstallCommon";
import { mediaMounts } from "./WowFolders";

/** A folder that moved, and where to. */
export interface FolderMove {
  from: string;
  to: string;
}

export interface CardMoveDeps {
  /** Where removable drives mount (/run/media). */
  mediaRoot: string;
  homeDir: string;
  /** The name WoWDeck shows for the card mounted at `mount` (CardName). */
  cardName(mount: string): Promise<string>;
  /** This machine's records of cards and their shortcuts (StateStore installWowCards). */
  cards: {
    list(): { appId: number; mount: string; cardId?: string; name?: string }[];
    add(appId: number, mount: string, cardId: string, name: string): void;
  };
  /** Move the WoW folders linked to shortcuts (StateStore installWowFolders). */
  folders: { move(moves: FolderMove[]): void };
  /** Move the installations in these folders, keeping their ids (InstallationService). */
  installations: { move(moves: FolderMove[]): void };
  /** Move the client download into one of these folders: saved, paused or waiting for its folder (InstallWow, #430). */
  download: { move(moves: FolderMove[]): void };
  /** The shortcut read-back (ShortcutReadBack). */
  shortcuts: { find(appId: number): Promise<SavedShortcut | null> };
  /** Card record changes, one at a time; shared with CardAdopt. */
  serial: Serial;
}

export class CardMove {
  constructor(private deps: CardMoveDeps) {}

  /**
   * Move what this machine keeps about each recorded card that is in now at
   * another mount path. Answers whether anything moved. One at a time, also
   * with adopt's record changes: an unmount and a mount that settle
   * together move a card once, and a record adopt replaced meanwhile isn't
   * written back.
   */
  follow(): Promise<boolean> {
    return this.deps.serial.run(() => this.#follow());
  }

  async #follow(): Promise<boolean> {
    const records = this.deps.cards.list();
    const known = new Set(records.map((record) => record.cardId).filter((id) => id !== undefined));
    if (known.size === 0) return false;
    // Each recorded card id in now, by where it is, with its WoW folder there.
    const at = new Map<string, { mount: string; wowFolder: string }[]>();
    for (const mount of await mediaMounts(this.deps.mediaRoot, this.deps.homeDir)) {
      const found = await findCardMarker(mount);
      const cardId = found?.marker.cardId;
      if (found && cardId && known.has(cardId)) at.set(cardId, [...(at.get(cardId) ?? []), { mount, wowFolder: found.wowFolder }]);
    }
    const moves: FolderMove[] = [];
    for (const record of records) {
      const found = record.cardId ? at.get(record.cardId) : undefined;
      // Not in, still where it was, or in twice: nothing to follow.
      if (!record.cardId || found?.length !== 1 || found[0]!.mount === record.mount) continue;
      const { mount, wowFolder } = found[0]!;
      this.deps.cards.add(record.appId, mount, record.cardId, await this.deps.cardName(mount));
      // The WoW folder sits at the same place on the card, wherever the card mounts.
      const from = join(record.mount, relative(mount, wowFolder));
      if (!moves.some((move) => move.from === from)) moves.push({ from, to: wowFolder });
      log({ card: "moved", appId: record.appId });
    }
    if (moves.length === 0) return false;
    this.deps.folders.move(moves);
    this.deps.installations.move(moves);
    this.deps.download.move(moves);
    return true;
  }

  /** install.cardsMoved (contracts.ts). */
  async moved(): Promise<{ cards: MovedCard[] }> {
    const cards: MovedCard[] = [];
    for (const record of this.deps.cards.list()) {
      if (!record.cardId || (await this.#cardIdAt(record.mount)) !== record.cardId) continue;
      const saved = await this.deps.shortcuts.find(record.appId);
      // A shortcut the player removed stays removed.
      if (!saved) continue;
      // Only the prefix part of the launch option follows the card; what the player added stays.
      const target = { ...cardLauncher(record.mount), launchOptions: withCardPrefix(saved.launchOptions, record.mount) };
      if (unquoted(saved.exe) === target.exe && unquoted(saved.startDir) === target.startDir && saved.launchOptions === target.launchOptions) continue;
      cards.push({ appId: record.appId, name: record.name ?? (await this.deps.cardName(record.mount)), ...target });
    }
    return { cards };
  }

  /** The card id in the marker of the card mounted at `mount`; null when it has none. */
  async #cardIdAt(mount: string): Promise<string | null> {
    return (await findCardMarker(mount))?.marker.cardId ?? null;
  }
}

/** A path as Steam saves it in `shortcuts.vdf`, without its quotes. */
function unquoted(path: string): string {
  return path.trim().replace(/^"(.*)"$/, "$1");
}
