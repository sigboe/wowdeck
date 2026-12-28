/**
 * The adopted cards whose Battle.net WoWDeck is getting ready (GLOSSARY:
 * Adopt; ADR 0025, #422), as the Find WoW widget shows them. Right after
 * adopt, the engine runs Proton's prefix setup in the card's prefix; on a
 * new machine that can take minutes. Play reads the same through
 * `launch.state`.
 *
 * It reads `install.cardsGettingReady` once, then follows the event of the
 * same name, registered at module scope so it arrives while no panel is
 * mounted (G4, A10). A read that fails leaves the list empty and is read
 * again by the next `load`: the widget then shows what it always does.
 */

import type { CardGettingReady } from "../backend/src/api/contracts";
import { engine, type EventRouter } from "./engineLink";
import type { Rpc } from "./services/envelope";

export interface CardsGettingReadyDeps {
  rpc: Rpc;
  events: Pick<EventRouter, "on">;
}

export function createCardsGettingReady({ rpc, events }: CardsGettingReadyDeps) {
  let cards: CardGettingReady[] = [];
  let read: "idle" | "loading" | "ready" = "idle";
  /** Counts events: an answer that went out before one is older than it. */
  let heard = 0;
  const listeners = new Set<() => void>();

  function set(next: CardGettingReady[]): void {
    cards = next;
    listeners.forEach((listener) => listener());
  }

  events.on("install.cardsGettingReady", ({ cards: next }) => {
    heard++;
    read = "ready";
    set(next);
  });
  // The setups ended with the engine; the next `load` asks the new one.
  events.on("engine_exited", () => {
    heard++;
    read = "idle";
    set([]);
  });

  return {
    get: (): CardGettingReady[] => cards,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Read the engine's list, unless it was read already or is being read. */
    async load(): Promise<void> {
      if (read !== "idle") return;
      read = "loading";
      const before = heard;
      try {
        const { cards: next } = await rpc("install.cardsGettingReady", {});
        if (heard === before) set(next);
        read = "ready";
      } catch {
        if (heard === before) read = "idle";
      }
    },
  };
}

export type CardsGettingReadyStore = ReturnType<typeof createCardsGettingReady>;

/** The plugin's one store, on the engine link. */
export const cardsGettingReady = createCardsGettingReady({
  rpc: engine.rpc,
  events: engine.events,
});
