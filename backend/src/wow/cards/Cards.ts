/**
 * The card module (GLOSSARY: Card, WoWDeck's marker, Adopt; ADR 0021,
 * 0025): everything WoWDeck knows about a card, asked by everything else.
 * It owns this machine's card records (StateStore installWowCards), whether
 * a recorded card is in, the paths of a card's Battle.net (CardBattleNet),
 * getting an adopted card ready, and following a card to a new mount path.
 *
 * **Is the card in.** One answer: the marker on the card's recorded mount
 * carries the recorded card id and names the card's own prefix. A record
 * from before card ids (unreleased builds) names no card to find, so its
 * card is never in. What is mounted now, and which card it is, comes from
 * Presence, which also bounds every read of a drive.
 *
 * **Adopt.** A card with the marker whose card id this machine hasn't
 * recorded is adoptable. With `findWow`, so is a recorded one whose every
 * recorded shortcut is gone from Steam; its new shortcut replaces those
 * records (#424). Right after recording an adopted card, its Battle.net
 * gets ready in the background.
 *
 * **Getting ready** (#422). On a machine that never ran the card's prefix,
 * Proton and Wine re-sync it at its first start (12 minutes on a USB
 * stick). Right after adopt, Proton's own prefix setup runs in the card's
 * prefix, so the wait happens where the player sees why. A setup that
 * fails leaves the shortcut as it is: the first Play then re-syncs as Steam
 * would. A setup still going when the engine stops runs again at the next
 * start while the card is in, and is dropped while it is out.
 *
 * **A move** (#423, #430). A relabel, or another mount order, brings a
 * recorded card back at another path. WoWDeck knows it by the card id in
 * its marker: the record takes the new mount and name, and every record
 * holder (moveListeners: the WoW folders, the installations, the client
 * download) hears which WoW folder moved where. A card id at two mounts at
 * once (a copied card) moves neither. The shortcut is the frontend's to
 * rewrite (Steam's client API): `moved` names each card shortcut whose
 * saved exe, start folder or launch option's prefix part doesn't point into
 * its card's prefix at the card's mount. What the player added to the
 * launch option stays.
 *
 * **Its Battle.net** (#442). A card's WoW folder installs through the
 * card's own Battle.net: the one this machine knows (`own`), one WoWDeck's
 * marker shows but this machine has no shortcut for (`found`, adopted into
 * the new shortcut), or a new one (`new`). `battleNetOn` finds which, with
 * the clients its Agent has (CardChoice turns that into the answer).
 *
 * Record changes (adopt, a move) run one at a time, so neither writes back
 * a record the other replaced meanwhile. Nothing here logs a path, a card
 * id or the marker (AGENTS.md rule 8).
 */

import { access, constants } from "../fs/disk";
import { join, relative } from "node:path";
import type { AdoptableCard, CardGettingReady, CardOut, MovedCard, SavedShortcut, ShortcutBranding } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { log } from "../install/InstallCommon";
import type { PrefixRunner, RunOutcome } from "../install/PrefixRunner";
import type { InstallWowCard, StateStore } from "../storage/StateStore";
import { installableWowClient } from "../clients";
import { installedProducts } from "../launch/BattleNetInstalls";
import { CardBattleNet } from "./CardBattleNet";
import type { CardBattleNetFacts } from "./CardChoice";
import { findCardMarker, newCardId, updateCardMarkerBranding, writeCardMarker } from "./CardMarker";
import { type Filesystem, otherFilesystem, sameFilesystem } from "./Filesystem";
import type { FolderMove } from "./FolderMove";
import type { Presence } from "./Presence";

/** A card shortcut's card, as this machine recorded it. */
export interface ShortcutCard {
  /** The name WoWDeck showed for the card when it was recorded; null for a record from before names. */
  name: string | null;
  /** The card's Battle.net at the recorded mount. */
  battleNet: CardBattleNet;
}

/** A drive mounted now, and the card Battle.net that is or would be on it. */
export interface MountedCard {
  /** The name WoWDeck shows for it (GLOSSARY: Card). */
  name: string;
  battleNet: CardBattleNet;
}

/** A card with WoWDeck's marker this machine may adopt, with its Battle.net. */
export interface FoundCard extends AdoptableCard {
  battleNet: CardBattleNet;
}

/** A card just adopted. */
export interface AdoptedCard extends FoundCard {
  /** The shortcuts this machine had recorded for the card, removed in Steam: the new one takes their place. */
  replaces: number[];
}

/** The Battle.net a card's WoW folder installs through (CardBattleNetFacts), with what using it takes. */
export type CardBattleNetOn =
  | (Extract<CardBattleNetFacts, { kind: "own" }> & { battleNet: CardBattleNet })
  | (Extract<CardBattleNetFacts, { kind: "found" }> & { card: FoundCard })
  | (Extract<CardBattleNetFacts, { kind: "new" }> & { battleNet: CardBattleNet });

export interface CardsDeps {
  /** The card records and the shortcuts whose card is getting ready, in the engine's state file. */
  store: Pick<
    StateStore,
    | "installWowCards"
    | "installWowCard"
    | "addInstallWowCard"
    | "removeInstallWowCard"
    | "installWowCardsGettingReady"
    | "setInstallWowCardGettingReady"
  >;
  /** What is mounted now, and which card it is. */
  presence: Pick<Presence, "cardOn" | "cards" | "drives" | "exists" | "filesystem" | "folder">;
  /** The name WoWDeck shows for the card mounted at `mount` (CardName). */
  cardName(mount: string): Promise<string>;
  /** Proton's prefix setup for a card getting ready (PrefixRunner). */
  runner: Pick<PrefixRunner, "run">;
  /** The shortcut read-back (ShortcutReadBack). */
  shortcuts: { find(appId: number): Promise<SavedShortcut | null> };
  /** The clients a cleanup removed from the card shortcut `appId`'s Battle.net that its Agent may still list (LeftClients.held, #445). */
  heldClients(appId: number): readonly string[];
  /** The cards getting ready changed (the `install.cardsGettingReady` event). */
  gettingReadyChanged(cards: CardGettingReady[]): void;
}

export class Cards {
  /** Every record holder of a path on a card: told of each move, the moves all at once. */
  readonly moveListeners = new Set<(moves: readonly FolderMove[]) => void>();
  /** Told when a card that had no marker gets one: what is known of the card with no marker at `mount` is this card's now. */
  readonly markListeners = new Set<(card: { mount: string; cardId: string }) => void>();
  /** Card record changes, one at a time. */
  #serial = new Serial();
  /** The setups getting a card ready that this engine runs now: the shortcut and its card's name. */
  #running = new Map<number, string>();
  /** Each running setup's end, by shortcut. */
  #readyAt = new Map<number, Promise<void>>();

  constructor(private deps: CardsDeps) {}

  /**
   * Engine start: a card relabelled while no engine ran is followed before
   * anything reads its records, then each setup an earlier engine left
   * going runs again while its card is in. Never throws.
   */
  async start(): Promise<void> {
    await this.follow().catch(() => log({ cardMove: "failed" }));
    await this.#resumeGettingReady().catch(() => log({ cardReady: "resume_failed" }));
  }

  /** The card shortcut `appId` belongs to, as recorded; null for any other shortcut. */
  of(appId: number): ShortcutCard | null {
    const record = this.deps.store.installWowCard(appId);
    return record ? { name: record.name ?? null, battleNet: new CardBattleNet(record.mount) } : null;
  }

  /** The card shortcut `appId` belongs to while it is in, with its WoW folder; null while it is out, and for any other shortcut. */
  async inserted(appId: number): Promise<{ wowFolder: string } | null> {
    const record = this.deps.store.installWowCard(appId);
    return record ? this.#in(record) : null;
  }

  /**
   * Whether `folder`, a WoW folder shortcut `appId`'s Battle.net installs
   * into, is there now. For a card's shortcut only while its own card is
   * in: another card at the same path may have a folder there too.
   */
  async folderThere(appId: number, folder: string): Promise<boolean> {
    // A shortcut with no card record installs into no card WoWDeck set up.
    const own = this.deps.store.installWowCard(appId) ? (await this.inserted(appId)) !== null : (await this.deps.presence.cardOn(folder)) === null;
    return own && (await this.deps.presence.folder(folder)) === "available";
  }

  /**
   * What tells the drive a download of `appId`'s Battle.net into `folder`
   * goes to (Filesystem), for `onFilesystem` later. Undefined for a card's
   * shortcut: its card id tells it.
   */
  async filesystemOf(appId: number, folder: string): Promise<Filesystem | undefined> {
    return this.deps.store.installWowCard(appId) ? undefined : this.deps.presence.filesystem(folder);
  }

  /**
   * Whether what is at `folder` now is on the filesystem a download of
   * `appId`'s Battle.net went to, so it may be deleted (#532). `filesystem`
   * is what filesystemOf answered then; undefined for a download saved
   * before WoWDeck kept it. A card's shortcut needs none: folderThere tells
   * its card, and its Agent runs on it and knows it as `W:`. Doesn't say
   * that the folder is there (folderThere).
   */
  async onFilesystem(appId: number, folder: string, filesystem: Filesystem | undefined): Promise<boolean> {
    return this.deps.store.installWowCard(appId) ? true : sameFilesystem(filesystem, await this.deps.presence.filesystem(folder));
  }

  /**
   * Whether the drive at `folder` now is surely another than the one a
   * download of `appId`'s Battle.net went to. Not the opposite of
   * folderThere and onFilesystem, which ask before anything is deleted:
   * a drive that doesn't answer, or can't be told apart, isn't another.
   */
  async anotherDriveAt(appId: number, folder: string, filesystem: Filesystem | undefined): Promise<boolean> {
    const record = this.deps.store.installWowCard(appId);
    const card = await this.deps.presence.cardOn(folder);
    if (card === undefined) return false;
    if (record) return record.cardId !== undefined && card?.marker.cardId !== record.cardId;
    return card !== null || otherFilesystem(filesystem, await this.deps.presence.filesystem(folder));
  }

  /** The card shortcut `appId` belongs to while it is out, by name (launch.state's `cardOut`); null otherwise. */
  async out(appId: number): Promise<CardOut | null> {
    const record = this.deps.store.installWowCard(appId);
    if (!record || (await this.#in(record))) return null;
    return { name: await this.#name(record) };
  }

  /** Each drive mounted now that answers, by mount path, with its name and the card Battle.net that is or would be on it. */
  async mounts(): Promise<MountedCard[]> {
    const mounts: MountedCard[] = [];
    for (const mount of (await this.deps.presence.drives()).answering) {
      mounts.push({ name: await this.deps.cardName(mount), battleNet: new CardBattleNet(mount) });
    }
    return mounts;
  }

  /**
   * The Battle.net the WoW folders on `card` install through (#442): the
   * card's own when WoWDeck's marker on it names the card's prefix, as
   * this machine knows it (a record of the marker's card id at this mount
   * whose shortcut Steam still has) or else as one to adopt; otherwise a
   * new one, which WoWDeck can't set up while its prefix folder is there.
   */
  async battleNetOn(card: MountedCard): Promise<CardBattleNetOn> {
    const battleNet = card.battleNet;
    const onCard = await this.deps.presence.cardOn(battleNet.mount);
    if (onCard && onCard.marker.prefixPath === battleNet.prefix) {
      for (const record of this.deps.store.installWowCards()) {
        if (record.cardId !== onCard.marker.cardId || record.mount !== battleNet.mount) continue;
        const shortcut = await this.deps.shortcuts.find(record.appId);
        if (shortcut) {
          // A cancelled client the Agent still lists is not the card's: Start's Agent step forgets it first (LeftClients).
          const held = this.deps.heldClients(record.appId);
          const clients = (await clientsOf(battleNet)).filter((uid) => !held.includes(uid));
          return { kind: "own", appId: record.appId, name: shortcut.name, clients, battleNet };
        }
      }
      const found = (await this.adoptable(true)).find((adoptable) => adoptable.battleNet.mount === battleNet.mount);
      if (found) {
        const { branding, writable } = found;
        return { kind: "found", branding, writable, clients: await clientsOf(battleNet), card: found };
      }
    }
    // A drive that doesn't answer has a prefix WoWDeck can't tell, as one with no marker has.
    return { kind: "new", unknown: (await this.deps.presence.exists(battleNet.prefix)) ?? true, battleNet };
  }

  /** Once the card shortcut `appId`'s Battle.net is ready: at once unless it is getting ready now. Never fails. */
  ready(appId: number): Promise<void> {
    return this.#readyAt.get(appId) ?? Promise.resolve();
  }

  /**
   * A new card Battle.net's setup ended on `card` (Install WoW): its WoW
   * folder gets the marker, with the branding and a card id, and the
   * machine records the card against shortcut `appId`.
   */
  async mark(appId: number, card: MountedCard, wowFolder: string, branding: ShortcutBranding): Promise<void> {
    const mount = card.battleNet.mount;
    // A card set up again keeps its id: its installations and records know it by that. Read with no
    // time limit, as the write below has none: a slow card must not pass for one with no marker.
    const before = await findCardMarker(mount);
    const cardId = before?.marker.cardId ?? newCardId();
    await writeCardMarker(wowFolder, { branding, prefixPath: card.battleNet.prefix, cardId });
    log({ marker: "written" });
    this.deps.store.addInstallWowCard(appId, mount, cardId, card.name);
    if (!before) for (const listener of this.markListeners) listener({ mount, cardId });
  }

  /** Write the branding the player settled on into the card's marker (install.cardBranding). */
  async brand(appId: number, branding: ShortcutBranding): Promise<void> {
    const record = this.deps.store.installWowCard(appId);
    if (!record) throw new EngineError("not_a_card", "This machine set up no card Battle.net for this shortcut");
    const found = await this.#in(record);
    if (!found) throw new EngineError("card_unavailable", "The card isn't in, or isn't the one this shortcut belongs to");
    await updateCardMarkerBranding(record.mount, found.wowFolder, branding);
    log({ marker: "branded", branding: branding.branding, set: branding.set });
  }

  /**
   * The cards in now with WoWDeck's marker this machine hasn't recorded,
   * by mount path (install.adoptable). With `findWow`, a recorded card
   * whose every recorded shortcut is gone from Steam counts too.
   */
  async adoptable(findWow = false): Promise<FoundCard[]> {
    const known = new Set<string>();
    for (const record of this.deps.store.installWowCards()) {
      if (record.cardId === undefined || known.has(record.cardId)) continue;
      if (!findWow || (await this.deps.shortcuts.find(record.appId))) known.add(record.cardId);
    }
    const found: FoundCard[] = [];
    for (const { mount, marker, wowFolder: folder } of await this.deps.presence.cards()) {
      if (known.has(marker.cardId)) continue;
      found.push({
        cardId: marker.cardId,
        folder,
        name: await this.deps.cardName(mount),
        branding: { branding: marker.branding, set: marker.artworkSet },
        writable: await writable(marker.prefixPath),
        battleNet: new CardBattleNet(mount),
      });
    }
    return found;
  }

  /**
   * The adoptable card (adoptable) whose WoW folder is `folder`, when a
   * shortcut may point into its prefix: "not_writable" when the user can't
   * write that prefix (Proton couldn't either, and WoWDeck never changes a
   * card's file ownership); null when no adoptable card has that folder.
   */
  async adoptableAt(folder: string, findWow = true): Promise<FoundCard | "not_writable" | null> {
    const card = (await this.adoptable(findWow)).find((found) => found.folder === folder);
    if (!card) return null;
    return card.writable ? card : "not_writable";
  }

  /**
   * Record the adoptable card whose WoW folder is `folder` against shortcut
   * `appId` (install.adopt), and get its Battle.net ready, unless this
   * machine adopted it before. Throws "not_adoptable" for no such card or
   * one whose prefix the user can't write, and "shortcut_missing" when Steam
   * didn't save the shortcut with the card's launch option. Answers the
   * card, with the removed shortcuts `appId` takes the place of.
   */
  adopt(appId: number, folder: string, findWow = false): Promise<AdoptedCard> {
    // The records are read and changed in one turn, so a card's move never writes back one replaced here.
    return this.#serial.run(async () => {
      const card = await this.adoptableAt(folder, findWow);
      if (card === null || card === "not_writable") {
        log({ adopt: "refused", reason: card ?? "not_adoptable" });
        throw new EngineError("not_adoptable", "No card WoWDeck can adopt holds this WoW folder");
      }
      // Without its launch option, Steam would start the card's Battle.net in a prefix of its own.
      const shortcut = await this.deps.shortcuts.find(appId);
      if (shortcut?.launchOptions !== card.battleNet.launchOptions) {
        log({ adopt: "refused", reason: "shortcut_missing" });
        throw new EngineError("shortcut_missing", "Steam didn't save the card's shortcut with its launch option");
      }
      // A card adopted here before, whose shortcut the player removed: the new shortcut takes its place.
      const store = this.deps.store;
      const removed = store.installWowCards().filter((record) => record.cardId === card.cardId && record.appId !== appId);
      for (const record of removed) store.removeInstallWowCard(record.appId);
      store.addInstallWowCard(appId, card.battleNet.mount, card.cardId, card.name);
      log({ adopt: removed.length ? "readopted" : "adopted", appId, branding: card.branding.branding, set: card.branding.set });
      // A card adopted here before was made ready here already.
      if (!removed.length) {
        store.setInstallWowCardGettingReady(appId, true);
        this.#getReady(appId, card.battleNet, card.name);
      }
      return { ...card, replaces: removed.map((record) => record.appId) };
    });
  }

  /** The adopted cards getting ready now (install.cardsGettingReady; launch.state's `gettingReady`). */
  gettingReady(): CardGettingReady[] {
    return [...this.#running].map(([appId, name]) => ({ appId, name }));
  }

  /**
   * Follow each recorded card in now at another mount path: its records
   * take the new mount and name, and every record holder hears the moves.
   * Answers whether anything moved.
   */
  follow(): Promise<boolean> {
    return this.#serial.run(() => this.#follow());
  }

  /** The card shortcuts in Steam that don't point at their card's mount now (install.cardsMoved). */
  async moved(): Promise<{ cards: MovedCard[] }> {
    const cards: MovedCard[] = [];
    for (const record of this.deps.store.installWowCards()) {
      if (!(await this.#in(record))) continue;
      const saved = await this.deps.shortcuts.find(record.appId);
      // A shortcut the player removed stays removed.
      if (!saved) continue;
      const battleNet = new CardBattleNet(record.mount);
      // Only the prefix part of the launch option follows the card; what the player added stays.
      const target = { ...battleNet.launcher, launchOptions: battleNet.launchOptionsOver(saved.launchOptions) };
      if (unquoted(saved.exe) === target.exe && unquoted(saved.startDir) === target.startDir && saved.launchOptions === target.launchOptions) continue;
      cards.push({ appId: record.appId, name: await this.#name(record), ...target });
    }
    return { cards };
  }

  /** The one answer to whether a recorded card is in: its WoW folder when it is, null when it isn't. */
  async #in(record: InstallWowCard): Promise<{ wowFolder: string } | null> {
    const { cardId, mount } = record;
    if (cardId === undefined) return null;
    const card = await this.deps.presence.cardOn(mount);
    if (card?.marker.cardId !== cardId || card.marker.prefixPath !== new CardBattleNet(mount).prefix) return null;
    return { wowFolder: card.wowFolder };
  }

  /** The recorded card's name; for a record from before names, the one WoWDeck shows for its mount. */
  async #name(record: InstallWowCard): Promise<string> {
    return record.name ?? this.deps.cardName(record.mount);
  }

  async #follow(): Promise<boolean> {
    const store = this.deps.store;
    const records = store.installWowCards();
    const known = new Set(records.map((record) => record.cardId).filter((id) => id !== undefined));
    if (known.size === 0) return false;
    // Each recorded card id in now, by where it is, with its WoW folder there.
    const at = new Map<string, { mount: string; wowFolder: string }[]>();
    for (const { mount, marker, wowFolder } of await this.deps.presence.cards()) {
      if (known.has(marker.cardId)) at.set(marker.cardId, [...(at.get(marker.cardId) ?? []), { mount, wowFolder }]);
    }
    const moves: (FolderMove & { appIds: number[] })[] = [];
    for (const record of records) {
      const found = record.cardId ? at.get(record.cardId) : undefined;
      // Not in, still where it was, or in twice: nothing to follow.
      if (!record.cardId || found?.length !== 1 || found[0]!.mount === record.mount) continue;
      const { mount, wowFolder } = found[0]!;
      store.addInstallWowCard(record.appId, mount, record.cardId, await this.deps.cardName(mount));
      // The WoW folder sits at the same place on the card, wherever the card mounts.
      const from = join(record.mount, relative(mount, wowFolder));
      const move = moves.find((other) => other.cardId === record.cardId && other.from === from);
      if (move) move.appIds.push(record.appId);
      else moves.push({ cardId: record.cardId, appIds: [record.appId], from, to: wowFolder });
      log({ card: "moved", appId: record.appId });
    }
    if (moves.length === 0) return false;
    for (const listener of this.moveListeners) listener(moves);
    return true;
  }

  async #resumeGettingReady(): Promise<void> {
    const store = this.deps.store;
    for (const appId of store.installWowCardsGettingReady()) {
      const record = store.installWowCard(appId);
      if (!record?.name || !(await this.#in(record))) {
        log({ cardReady: "dropped", appId });
        store.setInstallWowCardGettingReady(appId, false);
        continue;
      }
      if (!this.#running.has(appId)) this.#getReady(appId, new CardBattleNet(record.mount), record.name);
    }
  }

  /** Run Proton's prefix setup in the card's prefix, in the background, for shortcut `appId`. */
  #getReady(appId: number, battleNet: CardBattleNet, name: string): void {
    this.#running.set(appId, name);
    log({ cardReady: "started", appId });
    this.deps.gettingReadyChanged(this.gettingReady());
    const ended = this.deps.runner
      // Proton's own prefix setup, as Install WoW runs it for a new prefix: `ver` itself does nothing.
      .run({ compatData: battleNet.prefix, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] })
      .catch((): RunOutcome => ({ status: "exited", code: -1 }))
      .then((outcome) => {
        const ready = outcome.status === "exited" && outcome.code === 0;
        log({ cardReady: ready ? "ready" : "failed", appId, outcome: outcome.status, ...(outcome.status === "exited" ? { code: outcome.code } : {}) });
        // Ended either way: a record that can't be saved must not keep Play waiting on the card.
        try {
          this.deps.store.setInstallWowCardGettingReady(appId, false);
        } catch {
          log({ cardReady: "unsaved", appId });
        }
        this.#running.delete(appId);
        try {
          this.deps.gettingReadyChanged(this.gettingReady());
        } catch {
          log({ cardReady: "unannounced", appId });
        }
      })
      .finally(() => this.#readyAt.delete(appId));
    this.#readyAt.set(appId, ended);
  }
}

/** The installable WoW clients the card's Agent has installed (its product.db); none when it can't be read. */
async function clientsOf(battleNet: CardBattleNet): Promise<string[]> {
  const products = await installedProducts(join(battleNet.prefix, "pfx"));
  return products.filter((uid) => installableWowClient(uid) !== undefined);
}

/** Whether the user can write to the card's prefix and its Wine prefix, as Proton must. */
async function writable(prefix: string): Promise<boolean> {
  for (const path of [prefix, join(prefix, "pfx")]) {
    if (!(await access(path, constants.W_OK).then(() => true, () => false))) return false;
  }
  return true;
}

/** A path as Steam saves it in `shortcuts.vdf`, without its quotes. */
function unquoted(path: string): string {
  return path.trim().replace(/^"(.*)"$/, "$1");
}

/**
 * Work that runs one at a time, in the order it was asked for: a later
 * run waits for the one before it, whether that one succeeded or failed.
 */
class Serial {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work, work);
    this.#tail = next.catch(() => undefined);
    return next;
  }
}
