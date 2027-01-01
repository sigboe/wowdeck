/**
 * Install WoW's client download as every surface shows it (GLOSSARY: Client
 * download): the Find WoW widget, the game page's section, Play's
 * "Installing…" and the home capsule read this one store and keep no copy
 * of their own (P1: components never subscribe to engine events).
 *
 * It reads `install.downloadState` once, then follows the `install.download`
 * event, registered at module scope so it arrives while no panel is mounted
 * (G4, A10). A read that fails is read again by the next `load`. Pause,
 * Resume and Cancel go to the engine; a refusal is kept to show, and the
 * download stays as the engine reports it.
 */

import {
  AGENT_HANDOFF_CODES,
  START_UNREACHABLE_CODE,
  type DownloadAction,
  type InstallDownload,
} from "../backend/src/api/contracts";
import { engine, type EventRouter } from "./engineLink";
import { backendErrorMessage } from "./errors";
import type { Rpc } from "./services/envelope";

export type { DownloadAction };

export interface InstallDownloadState {
  /** The first read: "loading" while it is out, "failed" when it failed (`readError` says why). */
  read: "idle" | "loading" | "ready" | "failed";
  readError: string | null;
  /** The download the engine holds; null when none ever started (or before the read). */
  download: InstallDownload | null;
  /**
   * The action whose call is out, until the engine reports a new phase: the
   * engine emits it before it answers, and the surfaces follow the phase.
   */
  busy: DownloadAction | null;
  /**
   * The last action the engine refused, and why in a player's words, until
   * the download's state changes: its phase, who paused it, its error or
   * the actions the engine takes (a card put back makes Resume work again).
   * Progress alone keeps it.
   */
  refusal: { action: DownloadAction; reason: string } | null;
}

const INITIAL: InstallDownloadState = {
  read: "idle",
  readError: null,
  download: null,
  busy: null,
  refusal: null,
};

/** Why the engine refused an action or paused the download, in a player's words (C05, C06). */
const REASONS: Record<string, string> = {
  ...Object.fromEntries(
    AGENT_HANDOFF_CODES.map((code) => [
      code,
      "Blizzard's downloader stopped unexpectedly. Resume to try again.",
    ]),
  ),
  [START_UNREACHABLE_CODE]: "Blizzard's servers didn't answer. Check your connection, then resume.",
  prefix_busy: "Battle.net is running. Close it, then resume.",
  agent_dat_missing: "Couldn't find Blizzard's downloader in Battle.net.",
  runtime_missing:
    "Steam Linux Runtime 4 isn't installed. Install it from your Steam library, then try again.",
  proton_missing:
    "Proton Experimental isn't installed. Install it from your Steam library, then try again.",
  busy: "Blizzard's downloader runs for another Battle.net. Close it, then try again.",
};

/** An engine error (`{ code, message }`) in a player's words. */
export function downloadReason(error: { code: string; message: string }): string {
  return REASONS[error.code] ?? backendErrorMessage(error.message);
}

/** The engine paused the download because it couldn't go on, not because Blizzard's downloader didn't start: the reason says it all. */
export function stoppedShort(error: { code: string }): boolean {
  return (
    error.code === START_UNREACHABLE_CODE ||
    (AGENT_HANDOFF_CODES as readonly string[]).includes(error.code)
  );
}

/** What a refusal is about: the download's state, not its progress. */
function stateOf(download: InstallDownload | null): string {
  if (!download) return "none";
  const { phase, pausedBy, error, actions } = download;
  return JSON.stringify({ phase, pausedBy, error: error?.code ?? null, actions });
}

export interface InstallDownloadDeps {
  rpc: Rpc;
  events: Pick<EventRouter, "on">;
}

export function createInstallDownload({ rpc, events }: InstallDownloadDeps) {
  let state = INITIAL;
  /** Counts `install.download` events: an answer that went out before one is older than it. */
  let heard = 0;
  /**
   * The call that is out, even once `busy` gave way to the phase: one at a
   * time. Only a cancel goes out beside a pause or resume, and takes its
   * place: the engine stops the one under way.
   */
  let calling: { action: DownloadAction } | null = null;
  const listeners = new Set<() => void>();

  function set(next: Partial<InstallDownloadState>): void {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  }

  /** The engine's download now; a pending action about an earlier phase goes, and a refusal about an earlier state. */
  function take(download: InstallDownload | null): void {
    const moved = download?.phase !== state.download?.phase;
    const changed = stateOf(download) !== stateOf(state.download);
    set({ download, ...(moved ? { busy: null } : {}), ...(changed ? { refusal: null } : {}) });
  }

  events.on("install.download", (download) => {
    heard++;
    take(download);
    if (state.read !== "ready") set({ read: "ready", readError: null });
  });

  async function act(action: DownloadAction): Promise<void> {
    if (calling && (action !== "cancel" || calling.action === "cancel")) return;
    const call = { action };
    calling = call;
    set({ busy: action, refusal: null });
    const before = heard;
    try {
      const method = `install.${action}` as const;
      const { result, error } = await rpc(method, {});
      // A cancel overtook it: the cancel's own answer says what became of the download.
      if (calling !== call) return;
      if (error) set({ refusal: { action, reason: downloadReason(error) } });
      // An event that came meanwhile is at least as new as the answer.
      else if (result && heard === before) take(result.download);
    } catch (e) {
      if (calling === call) set({ refusal: { action, reason: backendErrorMessage(e) } });
    } finally {
      if (calling === call) {
        calling = null;
        if (state.busy) set({ busy: null });
      }
    }
  }

  return {
    get: (): InstallDownloadState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Read the engine's download, unless it was read already or is being read. */
    async load(): Promise<void> {
      if (state.read === "loading" || state.read === "ready") return;
      set({ read: "loading", readError: null });
      const before = heard;
      try {
        const { download } = await rpc("install.downloadState", {});
        if (heard === before) take(download);
        set({ read: "ready" });
      } catch (e) {
        if (heard === before) set({ read: "failed", readError: backendErrorMessage(e) });
      }
    },

    /** install.pause, when the download's `actions` accept it. */
    pause: () => act("pause"),
    /** install.resume, when the download's `actions` accept it. */
    resume: () => act("resume"),
    /** install.cancel, when the download's `actions` accept it. */
    cancel: () => act("cancel"),
  };
}

export type InstallDownloadStore = ReturnType<typeof createInstallDownload>;

/** The plugin's one download store, on the engine link. */
export const installDownload = createInstallDownload({ rpc: engine.rpc, events: engine.events });
