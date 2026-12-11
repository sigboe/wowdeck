/**
 * Adopt, frontend side (GLOSSARY: Adopt; ADR 0021, amended by ADR 0025):
 * a card Install WoW set up on another machine gets its Steam shortcut
 * here, by itself. The engine says which cards are adoptable
 * (install.adoptable, at plugin load and after each mount); this module
 * creates each one's shortcut under the marker's branding, in the card's
 * prefix (battleNetShortcut), has the engine record it (install.adopt),
 * sets the art of the marker's set (shortcutArtwork) and shows one toast.
 *
 * A card this machine knows that turned up at a new mount path keeps its
 * shortcut: each run first points the shortcuts the engine names
 * (install.cardsMoved) at their card's new path, with no toast.
 *
 * A card whose shortcut the player removed in Steam stays removed: the
 * engine doesn't name it again. Find WoW installations asks for it
 * (findWow) and gets its shortcut back, as a removed installation comes
 * back; Find WoW's own toast says so, so adopt shows none (#424).
 *
 * Runs one at a time: a plugin load and a mount that ask at once never
 * make two shortcuts for one card, since each run reads the engine's list
 * again, and a card it recorded is never listed again.
 */

import type { AdoptableCard, MovedCard, ShortcutBranding } from "../backend/src/api/contracts";
import { brandingName } from "../backend/src/wow/install/Brandings";
import { battleNetShortcut, type ShortcutResult } from "./battleNetShortcut";
import { engine, type EventRouter } from "./engineLink";
import { errorText } from "./errors";
import type { Rpc } from "./services/envelope";
import { shortcutArtwork } from "./shortcutArtwork";
import { pluginToast } from "./toast";

export interface CardAdoptDeps {
  rpc: Rpc;
  events: Pick<EventRouter, "on">;
  /** The shortcut's creation and removal (battleNetShortcut). */
  shortcut: {
    create(request: {
      name: string;
      card: { folder: string; name: string };
    }): Promise<ShortcutResult>;
    remove(appId: number): void;
    /** Point a card's shortcut at its card's new path (battleNetShortcut.retarget). */
    retarget(
      appId: number,
      target: { exe: string; startDir: string; launchOptions: string },
    ): Promise<boolean>;
  };
  /** The art of a branding's set (shortcutArtwork); a slot that fails keeps Steam's default. */
  artwork: { fill(appId: number, branding: ShortcutBranding): Promise<unknown> };
  toast(title: string, body?: string): void;
}

export function createCardAdopt({ rpc, events, shortcut, artwork, toast }: CardAdoptDeps) {
  /** The run going on now; a later ask waits for it, then reads the list again. */
  let running: Promise<void> = Promise.resolve();
  /** Cards already told about this insert: unwritable or failed, so a later mount doesn't repeat the toast. */
  const told = new Set<string>();

  const couldnt = (card: AdoptableCard, body?: string) => {
    if (told.has(card.cardId)) return;
    told.add(card.cardId);
    toast(`Couldn't add WoW from ${card.name}`, body);
  };

  /** Adopt `card`; answers its shortcut's name, or null when it got none. `findWow`: Find WoW asked, and toasts. */
  async function adoptOne(card: AdoptableCard, findWow = false): Promise<string | null> {
    if (!card.writable) {
      // WoWDeck never changes who owns a card's files.
      couldnt(card, "Its files belong to another user.");
      return null;
    }
    const created = await shortcut.create({
      name: brandingName(card.branding),
      card: { folder: card.folder, name: card.name },
    });
    if (!created.ok) {
      couldnt(card);
      return null;
    }
    const { appId, name } = created.shortcut;
    /** Why the engine didn't record it, in the player's words (A5b); null once it did. */
    let refusal: string | null;
    try {
      const params = findWow ? { appId, card: card.folder, findWow } : { appId, card: card.folder };
      const { error } = await rpc("install.adopt", params);
      refusal = error ? errorText(error.message) : null;
    } catch (e) {
      refusal = errorText(e);
    }
    if (refusal !== null) {
      console.warn("wowdeck: the engine didn't record the adopted card's shortcut");
      shortcut.remove(appId);
      couldnt(card, refusal);
      return null;
    }
    told.delete(card.cardId);
    if (!findWow) toast(`Added ${name} to your library`, `From ${card.name}`);
    await artwork.fill(appId, card.branding).catch(() => undefined);
    return name;
  }

  /** Point each moved card's shortcut at its new path; one Steam refuses is named again on the next run. */
  async function retargetAll(): Promise<void> {
    let moved: MovedCard[];
    try {
      ({ cards: moved } = await rpc("install.cardsMoved"));
    } catch {
      return;
    }
    for (const card of moved) {
      if (!(await shortcut.retarget(card.appId, card))) {
        console.warn("wowdeck: couldn't point a card's shortcut at its new path");
      }
    }
  }

  async function adoptAll(): Promise<void> {
    await retargetAll();
    let cards: AdoptableCard[];
    try {
      ({ cards } = await rpc("install.adoptable"));
    } catch {
      return;
    }
    // A card that went out is told about again on its next insert.
    for (const id of [...told]) if (!cards.some((card) => card.cardId === id)) told.delete(id);
    for (const card of cards) await adoptOne(card);
  }

  /** Find WoW installations: adopt every card, also one whose shortcut the player removed; the names added. */
  async function findAll(): Promise<string[]> {
    await retargetAll();
    let cards: AdoptableCard[];
    try {
      ({ cards } = await rpc("install.adoptable", { findWow: true }));
    } catch {
      return [];
    }
    const added: string[] = [];
    for (const card of cards) {
      const name = await adoptOne(card, true);
      if (name !== null) added.push(name);
    }
    return added;
  }

  /** Adopt every adoptable card, after any run going on now. Never throws. */
  function run(): Promise<void> {
    running = running.then(adoptAll, adoptAll).catch(() => undefined);
    return running;
  }

  /**
   * Find WoW installations: adopt every card, a removed shortcut's too,
   * after any run going on now, with no toast of adopt's own. Answers the
   * names of the shortcuts added, for Find WoW's toast. Never throws.
   */
  function findWow(): Promise<string[]> {
    const found = running.then(findAll, findAll).catch(() => []);
    running = found.then(() => undefined);
    return found;
  }

  return {
    run,
    findWow,
    /** Adopt now, and whenever the engine says an adoptable or a moved card came in; returns the stop. */
    start(): () => void {
      void run();
      const stops = [
        events.on("install.adoptable", () => void run()),
        events.on("install.cardsMoved", () => void run()),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

export const cardAdopt = createCardAdopt({
  rpc: engine.rpc,
  events: engine.events,
  shortcut: battleNetShortcut,
  artwork: shortcutArtwork,
  toast: pluginToast,
});
