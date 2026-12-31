import { engine } from "./engineLink";
import type { Rpc } from "./services/envelope";
import { pluginToast, toastError } from "./toast";
import { autoUpdateText, shouldAutoCheck, updateSummaryText } from "./steamLibrary";
import { settingsStore } from "./settings";
import { createStore } from "./store";
import { checkFailureToast } from "./text";

/**
 * The addon-update summary shown on Steam's own pages (BEYOND-05): the
 * linked game's page band and its home-tile badge read the same store, so
 * one check updates both. Module scope: both render while our QAM is closed.
 */
export type Summary = { installationId: string; displayName: string; updates: number }[];

export interface SteamUpdatesState {
  summary: Summary | null;
  /** A check is running: one of ours, or an engine pass any surface started (#399). */
  checking: boolean;
  /**
   * When the last check this session finished, whichever surface started
   * it; null before one (the game-page box's "Checked …").
   */
  checkedAt: number | null;
}

export interface SteamUpdatesDeps {
  rpc: Rpc;
  toast: (title: string, body?: string) => void;
  toastError: (title: string, error: unknown) => void;
  /** The steamAutoCheck option, read when a surface appears. */
  autoCheckOn: () => boolean;
  now: () => number;
}

export interface SteamUpdates {
  get(): SteamUpdatesState;
  subscribe(listener: () => void): () => void;
  /**
   * The last known counts, no network (cheap; for when the page or tile
   * appears). An answer older than the one shown is dropped.
   */
  loadSummary(): Promise<void>;
  /** The engine's addons.changed: read the counts again, if they were ever asked for. */
  addonsChanged(): void;
  /** Ask the providers for every installation; one check at a time. */
  checkNow(opts: { toast: boolean }): Promise<void>;
  /**
   * The engine's addons.checking: a check pass started or ended, whichever
   * surface asked for it (the QAM's My Addons refresh, the daily check).
   * Its end reads the new counts. It counts as a check only when it covered
   * every installation the box lists: a card back checks only its own.
   */
  checkingChanged(state: { running: boolean; installationIds: readonly string[] }): void;
  /**
   * The engine died: a pass it ran never reports its end, and found nothing
   * to show. A check of ours ends with its own request.
   */
  engineExited(): void;
  /**
   * What the band and the badge call when they appear: show the last known
   * counts at once, and check in the background when the option is on and the
   * last check is older than 15 minutes (shouldAutoCheck; owner, 2026-10-16). Silent:
   * the band and badge themselves show the result.
   */
  onSurfaceShown(): void;
}

export function createSteamUpdates(deps: SteamUpdatesDeps): SteamUpdates {
  const { rpc, toast, toastError } = deps;
  const store = createStore<SteamUpdatesState>({
    summary: null,
    checking: false,
    checkedAt: null,
  });
  let lastCheckAt = 0;
  let inFlight: Promise<void> | null = null;
  let engineChecking = false;
  const patch = store.patch;
  /** Counts reads are numbered as they are sent: the newest sent, and the one shown. */
  let sent = 0;
  let shown = 0;

  async function loadSummary(): Promise<void> {
    const read = ++sent;
    try {
      const { installations } = await rpc("addons.updateSummary", { refresh: false });
      if (read > shown) {
        shown = read;
        patch({ summary: installations });
      }
    } catch {
      // Keep what is shown.
    }
  }

  function checkNow(opts: { toast: boolean }): Promise<void> {
    if (inFlight) {
      return inFlight;
    }
    lastCheckAt = deps.now();
    patch({ checking: true });
    inFlight = (async () => {
      try {
        const { installations, failures } = await rpc("addons.updateSummary", {
          refresh: true,
          manual: opts.toast,
        });
        patch({ summary: installations, checkedAt: deps.now() });
        if (opts.toast) {
          // A source that failed is what needs saying (#398); the box shows the counts.
          if (failures.length > 0) {
            const found = installations.some((i) => i.updates > 0)
              ? updateSummaryText(installations)
              : undefined;
            toast(...checkFailureToast(failures, found));
          } else {
            toast("Checked for addon updates", updateSummaryText(installations));
          }
        }
      } catch (e) {
        if (opts.toast) {
          toastError("Couldn't check for updates", e);
        }
      } finally {
        inFlight = null;
        patch({ checking: engineChecking });
      }
    })();
    return inFlight;
  }

  return {
    get: store.get,
    subscribe: store.subscribe,
    loadSummary,
    addonsChanged() {
      if (sent > 0) void loadSummary();
    },
    checkNow,
    checkingChanged({ running, installationIds }) {
      engineChecking = running;
      if (running) {
        patch({ checking: true });
        return;
      }
      const endedAt = deps.now();
      patch({ checking: inFlight !== null });
      void loadSummary().then(() => {
        const { summary } = store.get();
        if (summary?.every((entry) => installationIds.includes(entry.installationId))) {
          lastCheckAt = Math.max(lastCheckAt, endedAt);
          patch({ checkedAt: endedAt });
        }
      });
    },
    engineExited() {
      engineChecking = false;
      patch({ checking: inFlight !== null });
    },
    onSurfaceShown() {
      void loadSummary();
      if (shouldAutoCheck(deps.autoCheckOn(), lastCheckAt, deps.now())) {
        void checkNow({ toast: false });
      }
    },
  };
}

/** The one Steam-pages update summary, wired to the engine. */
export const steamUpdates = createSteamUpdates({
  rpc: engine.rpc,
  toast: pluginToast,
  toastError,
  autoCheckOn: () => settingsStore.get().settings.steamAutoCheck,
  now: () => Date.now(),
});

// An automatic update runs in the engine while nothing of ours may be open
// (WF-02): say what it did, and refresh the Steam band and badge.
engine.events.on("addons.autoUpdated", ({ result }) => {
  const text = autoUpdateText(result);
  if (text) {
    pluginToast(text.title, text.body);
  }
  void steamUpdates.loadSummary();
});
// An addon updated, removed or ignored anywhere: the band and badge count it.
engine.events.on("addons.changed", steamUpdates.addonsChanged);
// A check any surface started, the QAM's included: the band and badge follow it (#399).
engine.events.on("addons.checking", steamUpdates.checkingChanged);
engine.events.on("engine_exited", steamUpdates.engineExited);
