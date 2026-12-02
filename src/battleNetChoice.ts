/**
 * Install WoW: which Battle.net to use (GLOSSARY: Battle.net). A player who
 * already has one gets it offered first, preselected, so Install WoW
 * doesn't make a second launcher; "Set up a new Battle.net" starts the
 * new-setup flow (battleNetSetup). With none on the machine there is no
 * choice to make: the new-setup path is the choice.
 *
 * The list and the pick live in module scope, so they survive the panel
 * unmounting under a modal (G4, P6); the wizard (#372) reads `current`.
 */

import type { ExistingBattleNet } from "../backend/src/api/contracts";
import { battleNetSetup, NEW_SHORTCUT_NAME, type BattleNetSetup } from "./battleNetSetup";
import { systemClock, type Clock } from "./clock";
import { engine } from "./engineLink";
import { createKeyedResource, type KeyedResource } from "./keyedResource";
import type { Rpc } from "./services/envelope";

/** The Battle.net Install WoW goes on with: one already here, or a new one. */
export type BattleNetChoice = { kind: "existing"; appId: number } | { kind: "new" };

/** The engine's answer: the Battle.nets here, or "unavailable" on DroidDeck. */
export type BattleNetListing = ExistingBattleNet[] | "unavailable";

/** The one key of the listing: there is one machine. */
export const LISTING_KEY = "all";

export interface BattleNetChoiceDeps {
  rpc: Rpc;
  clock: Clock;
  setup: Pick<BattleNetSetup, "start">;
}

export function createBattleNetChoice({ rpc, clock, setup }: BattleNetChoiceDeps) {
  const listing: KeyedResource<BattleNetListing> = createKeyedResource<BattleNetListing>({
    async read() {
      const { result, error } = await rpc("install.battleNets", {});
      if (error?.code === "not_on_droiddeck") return "unavailable";
      if (error || !result) throw new Error(error?.message ?? "No answer");
      return result.battleNets;
    },
    errorText: () => "Couldn't look for Battle.net",
    clock,
    // Battle.nets come and go only in Desktop Mode or through Install WoW itself.
    revalidateOnReturn: false,
  });
  /** The player's pick: an appid, the new one, or nothing yet (the first is preselected). */
  let picked: number | "new" | null = null;
  const listeners = new Set<() => void>();

  function pick(next: number | "new" | null): void {
    picked = next;
    listeners.forEach((listener) => listener());
  }

  return {
    listing,

    /** The pick as the view reads it (`useSyncExternalStore`). */
    picked: (): number | "new" | null => picked,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /**
     * What Install WoW goes on with, or null while the listing isn't known
     * (loading, failed, or DroidDeck). An existing Battle.net that went away
     * hands the choice back to the first one listed.
     */
    current(): BattleNetChoice | null {
      const data = listing.get(LISTING_KEY).data;
      if (!data || data === "unavailable") return null;
      if (picked === "new" || data.length === 0) return { kind: "new" };
      const chosen = data.find((battleNet) => battleNet.appId === picked) ?? data[0]!;
      return { kind: "existing", appId: chosen.appId };
    },

    /**
     * Use this existing Battle.net. Only the pick is kept here: nothing
     * registers its prefix yet. The #372 wizard must register the confirmed
     * choice's prefix before its first Agent run (ADR 0020: the engine runs
     * Blizzard's programs only in a prefix it made or the player chose).
     */
    choose(appId: number): void {
      pick(appId);
    },

    /** Set up a new Battle.net: the choice's own row, or the wizard when there is no choice. */
    async startNew(): Promise<void> {
      pick("new");
      await setup.start({ name: NEW_SHORTCUT_NAME });
    },

    /** Forget the pick and the listing, so the next view looks again. */
    reset(): void {
      listing.forget(LISTING_KEY);
      pick(null);
    },
  };
}

export type BattleNetChoiceStore = ReturnType<typeof createBattleNetChoice>;

export const battleNetChoice = createBattleNetChoice({
  rpc: engine.rpc,
  clock: systemClock,
  setup: battleNetSetup,
});

/**
 * Whether Install WoW is offered on this machine: never on DroidDeck. A
 * failed read hides it too, since nothing could be set up then.
 */
export async function readInstallWowAvailable(rpc: Rpc): Promise<boolean> {
  try {
    return (await rpc("install.available", {})).available;
  } catch {
    return false;
  }
}
