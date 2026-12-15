import type { Rpc } from "./services/envelope";
import { sourcesStore } from "./sourcesStore";
import { backendErrorMessage } from "./errors";
import { systemClock, type Clock } from "./clock";
import { engine } from "./engineLink";
import { createKeyedResource } from "./keyedResource";
import { createStore } from "./store";
import { useResource } from "./useResource";
import type { ForeverWowCraftState } from "../backend/src/api/contracts";

/**
 * What the ForeverWowCraft source's UI reads and changes: its destination's
 * state per installation (foreverwowcraft.state, keyed by installation id,
 * "" for none), the consent that turns it on, and the Scanner view's
 * install in progress. Module scope: the consent dialog and Steam's
 * modals unmount the panel (guide G4, P6).
 */
export function createFwcModule(deps: {
  rpc: Rpc;
  clock: Clock;
  reloadSources: () => Promise<void>;
}) {
  const state = createKeyedResource<ForeverWowCraftState>({
    read: (installationId) =>
      deps.rpc("foreverwowcraft.state", installationId ? { installationId } : {}),
    errorText: (e) => {
      backendErrorMessage(e);
      return "Couldn't read the scanner's state";
    },
    clock: deps.clock,
  });
  return {
    state,
    /** The engine's ForeverWowCraft state moved, or an addon changed: read again. */
    changed() {
      state.invalidate();
    },
    /** Whether the player has accepted the consent dialog, asked of the engine. */
    async consented(): Promise<boolean> {
      const answer = await deps.rpc("foreverwowcraft.state", {});
      state.put("", answer);
      return answer.consented;
    },
    /** Forget WoWDeck's identity at the pipe (X on the ForeverWowCraft row). */
    async forgetIdentity(): Promise<void> {
      await deps.rpc("foreverwowcraft.forgetIdentity");
      state.invalidate();
    },
    /** Accept the consent dialog: the engine stores it and turns the source on. */
    async acceptConsent(): Promise<void> {
      await deps.rpc("foreverwowcraft.acceptConsent");
      state.invalidate();
      await deps.reloadSources();
    },
  };
}

export const fwcModule = createFwcModule({
  rpc: engine.rpc,
  clock: systemClock,
  reloadSources: () => sourcesStore.load(),
});
engine.events.on("foreverwowcraft.changed", fwcModule.changed);
engine.events.on("addons.changed", fwcModule.changed);

/** The ForeverWowCraft destination's state for an installation (null: none). */
export const useFwcState = (installationId: string | null) =>
  useResource(fwcModule.state, installationId ?? "");

/** The Scanner view's install or update in progress and its failure, per installation. */
interface ScannerWork {
  busy: boolean;
  error?: string;
}
const scannerWork = new Map<string, ReturnType<typeof createStore<ScannerWork>>>();
export function fwcScannerWork(installationId: string) {
  let work = scannerWork.get(installationId);
  if (!work) {
    work = createStore<ScannerWork>({ busy: false });
    scannerWork.set(installationId, work);
  }
  return work;
}
/** Forget every installation's scanner work (tests). */
export function resetFwcScannerWork(): void {
  scannerWork.clear();
}
