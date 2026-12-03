/**
 * Install WoW's wizard (GLOSSARY: Install WoW): whether it is offered here,
 * the WoW clients it can download, and where the player is in it.
 *
 * Everything lives in module scope, so it survives the QAM panel unmounting
 * under the modal (G4, P6); the modal and the Find WoW widget read it.
 */

import type { InstallableClient } from "../backend/src/api/contracts";
import { readInstallWowAvailable } from "./battleNetChoice";
import { systemClock, type Clock } from "./clock";
import { engine } from "./engineLink";
import { backendErrorMessage } from "./errors";
import { createKeyedResource, type KeyedResource } from "./keyedResource";
import type { Rpc } from "./services/envelope";

/** The one key of each read here: there is one machine. */
export const MACHINE_KEY = "machine";

/**
 * The wizard's pages before Start, in order; the step counter ("1 of 3")
 * counts these. Pages after Start (branding, first Play) come after them
 * and aren't counted.
 */
export const WIZARD_STEPS = ["client", "location", "start"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export interface WizardState {
  step: WizardStep;
  /** The client the player chose (its version UID); null keeps the first listed. */
  client: string | null;
}

const FIRST_PAGE: WizardState = { step: "client", client: null };

/** Why the client list couldn't be read, in a player's words (C05, C06). */
const CLIENT_LIST_REASONS: Record<string, string> = {
  versions_unreachable: "Blizzard's servers didn't answer. Check your connection and try again.",
};

class ClientListError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface InstallWowDeps {
  rpc: Rpc;
  clock: Clock;
}

export function createInstallWow({ rpc, clock }: InstallWowDeps) {
  /** Never on DroidDeck; a failed read reads as not offered. */
  const availability: KeyedResource<boolean> = createKeyedResource<boolean>({
    read: () => readInstallWowAvailable(rpc),
    errorText: () => "",
    clock,
    // The machine doesn't change while the plugin runs.
    revalidateOnReturn: false,
  });

  /** The clients still live on Blizzard's patch service, in the engine's order. */
  const clients: KeyedResource<InstallableClient[]> = createKeyedResource<InstallableClient[]>({
    async read() {
      const { result, error } = await rpc("install.clients", {});
      if (error) throw new ClientListError(error.code, error.message);
      if (!result) throw new Error("No answer");
      return result.clients;
    },
    errorText: (e) =>
      (e instanceof ClientListError && CLIENT_LIST_REASONS[e.code]) || backendErrorMessage(e),
    clock,
    // Read once per wizard: `reset` forgets the list, so the next one reads it again.
    revalidateOnReturn: false,
  });

  let state: WizardState = FIRST_PAGE;
  const listeners = new Set<() => void>();
  function set(next: WizardState): void {
    state = next;
    listeners.forEach((listener) => listener());
  }

  return {
    availability,
    clients,

    /** Where the player is (`useSyncExternalStore`). */
    get: (): WizardState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /**
     * The client the wizard goes on with: the player's choice, or the
     * first listed (also when the chosen one left the list). Null while
     * the list isn't known or is empty.
     */
    client(): InstallableClient | null {
      const listed = clients.get(MACHINE_KEY).data;
      if (!listed?.length) return null;
      return listed.find((c) => c.versionUid === state.client) ?? listed[0]!;
    },

    /** A on a client: choose it and go on to the next page. */
    chooseClient(versionUid: string): void {
      set({ step: WIZARD_STEPS[1], client: versionUid });
    },

    /**
     * B: one page back. False on the first page, where B leaves the wizard
     * (the caller closes it).
     */
    back(): boolean {
      const at = WIZARD_STEPS.indexOf(state.step);
      if (at <= 0) return false;
      set({ ...state, step: WIZARD_STEPS[at - 1]! });
      return true;
    },

    /** Leave the wizard: the next one starts on the first page and reads the list again. */
    reset(): void {
      clients.forget(MACHINE_KEY);
      set(FIRST_PAGE);
    },
  };
}

export type InstallWowStore = ReturnType<typeof createInstallWow>;

export const installWow = createInstallWow({ rpc: engine.rpc, clock: systemClock });
