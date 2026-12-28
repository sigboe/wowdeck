import type { EventMap } from "../backend/src/api/contracts";
import { providerDisplayName } from "../backend/src/api/providers";
import { systemClock, type Clock } from "./clock";
import { engine } from "./engineLink";
import { createStore } from "./store";
import { elapsedText } from "./text";

/**
 * Where a running update check is (#398 option B): the installation, the
 * source once its call starts, and how long the check has run. My Addons'
 * refresh row and the Steam game page box both show it, whichever surface
 * started the check, so it follows the engine's events rather than a call.
 * Module scope: the box renders while our QAM is closed, and the QAM
 * unmounts for every modal (G4).
 *
 * The running time is the engine's (`elapsedMs`), so a check the QAM joins
 * while a wider pass runs shows the whole wait (#399). Nothing shows for
 * the first 2 seconds: a normal check is over by then and keeps only its
 * spinner.
 */

/** What the line says: the installation, the source (null between calls) and the running time, m:ss. */
export interface CheckProgressLine {
  installation: string;
  source: string | null;
  elapsed: string;
}

export interface CheckProgressState {
  /** Null while no check runs, and for a check's first 2 seconds. */
  line: CheckProgressLine | null;
}

export interface CheckProgress {
  get(): CheckProgressState;
  subscribe(listener: () => void): () => void;
  /** The engine's addons.checkProgress. */
  progressed(event: EventMap["addons.checkProgress"]): void;
  /** The engine's addons.checking: the line goes when a pass ends. */
  checkingChanged(state: { running: boolean }): void;
  /** The engine died: a check it ran never reports its end. */
  engineExited(): void;
}

/** How long a check runs before the line shows. */
export const SHOW_AFTER_MS = 2000;

export function createCheckProgress(deps: { clock: Clock; now: () => number }): CheckProgress {
  const store = createStore<CheckProgressState>({ line: null });
  /** The last event and when it arrived: the running time counts on from there. */
  let last: { event: EventMap["addons.checkProgress"]; at: number } | null = null;
  let timer: unknown = null;

  const lineNow = (): CheckProgressLine | null => {
    if (!last) {
      return null;
    }
    const elapsedMs = last.event.elapsedMs + (deps.now() - last.at);
    const { displayName, providerId } = last.event;
    return elapsedMs < SHOW_AFTER_MS
      ? null
      : {
          installation: displayName,
          source: providerId ? providerDisplayName(providerId) : null,
          elapsed: elapsedText(elapsedMs / 1000),
        };
  };

  const render = () => {
    const line = lineNow();
    // Subscribers hear only a change: nothing for the first 2 seconds' ticks.
    if (line !== null || store.get().line !== null) {
      store.set({ line });
    }
  };

  const stop = () => {
    if (timer !== null) {
      deps.clock.clearInterval(timer);
      timer = null;
    }
  };

  const end = () => {
    last = null;
    stop();
    render();
  };

  return {
    get: store.get,
    subscribe: store.subscribe,
    progressed(event) {
      last = { event, at: deps.now() };
      timer ??= deps.clock.setInterval(render, 1000);
      render();
    },
    checkingChanged({ running }) {
      if (!running) {
        end();
      }
    },
    engineExited: end,
  };
}

/** The one check progress, wired to the engine. */
export const checkProgress = createCheckProgress({ clock: systemClock, now: () => Date.now() });
engine.events.on("addons.checkProgress", (event) => checkProgress.progressed(event));
engine.events.on("addons.checking", (state) => checkProgress.checkingChanged(state));
engine.events.on("engine_exited", () => checkProgress.engineExited());
