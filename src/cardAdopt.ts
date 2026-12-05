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
 * Runs one at a time: a plugin load and a mount that ask at once never
 * make two shortcuts for one card, since each run reads the engine's list
 * again, and a card it recorded is never listed again.
 */

import type { AdoptableCard, MovedCard, ShortcutBranding } from "../backend/src/api/contracts";
import { brandingName } from "../backend/src/wow/install/Brandings";
import { battleNetShortcut, type ShortcutResult } from "./battleNetShortcut";
import { engine, type EventRouter } from "./engineLink";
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

  async function adoptOne(card: AdoptableCard): Promise<void> {
    if (!card.writable) {
      // WoWDeck never changes who owns a card's files.
      couldnt(card, "Its files belong to another user.");
      return;
    }
    const created = await shortcut.create({
      name: brandingName(card.branding),
      card: { folder: card.folder, name: card.name },
    });
    if (!created.ok) {
      couldnt(card);
      return;
    }
    const { appId, name } = created.shortcut;
    let recorded = false;
    try {
      recorded = (await rpc("install.adopt", { appId, card: card.folder })).error === null;
    } catch {
      recorded = false;
    }
    if (!recorded) {
      console.warn("wowdeck: the engine didn't record the adopted card's shortcut");
      shortcut.remove(appId);
      couldnt(card);
      return;
    }
    told.delete(card.cardId);
    toast(`Added ${name} to your library`, `From ${card.name}`);
    await artwork.fill(appId, card.branding).catch(() => undefined);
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

  /** Adopt every adoptable card, after any run going on now. Never throws. */
  function run(): Promise<void> {
    running = running.then(adoptAll, adoptAll).catch(() => undefined);
    return running;
  }

  return {
    run,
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
