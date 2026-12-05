/**
 * Install WoW: setting up a new Battle.net once the player confirmed
 * (GLOSSARY: Battle.net). The frontend creates the Steam shortcut
 * (battleNetShortcut), then the engine runs the rest as its setup job
 * (install.setupBattleNet), reporting each step as an event (A10).
 *
 * The state lives in module scope, fed by events registered once, so it
 * survives the panel unmounting under a modal (G4, P6); a view reads it.
 */

import type {
  BlizzardRegion,
  InstallSetupCompletion,
  InstallSetupJob,
  InstallStep,
  SetupCard,
  SetupDownload,
  ShortcutBranding,
} from "../backend/src/api/contracts";
import { brandingName, preselectedBranding } from "../backend/src/wow/install/Brandings";
import { battleNetShortcut, type ShortcutRequest, type ShortcutResult } from "./battleNetShortcut";
import { engine, type EventRouter } from "./engineLink";
import { backendErrorMessage } from "./errors";
import type { Rpc } from "./services/envelope";

export type BattleNetSetupView =
  | { phase: "idle" }
  | { phase: "running"; step: InstallStep }
  | { phase: "failed"; reason: string }
  | { phase: "ready"; appId: number };

export interface BattleNetSetupRequest {
  /**
   * The branding the shortcut is created under: it takes the branding's
   * name. The engine keeps it on its setup job, so a re-attached view's Try
   * again creates the shortcut under the same one.
   */
  branding: ShortcutBranding;
  /** Blizzard's locale for the installer (`enUS`); the engine's default when absent. */
  lang?: string;
  /** Blizzard's region for the installer; Blizzard's default when absent. */
  region?: BlizzardRegion;
  /** The client download Install WoW goes on with; the engine keeps it on its setup job. */
  download?: SetupDownload;
  /** The card the Battle.net goes on (ADR 0025); absent for internal storage. The engine keeps it on its setup job. */
  card?: SetupCard;
}

export interface BattleNetSetupDeps {
  rpc: Rpc;
  events: Pick<EventRouter, "on">;
  shortcut: {
    create(request: ShortcutRequest): Promise<ShortcutResult>;
    remove(appId: number): void;
  };
}

/** What a failed step's code means to a player (C01, C05, C06). */
const REASONS: Record<string, string> = {
  shortcut_missing: "Steam didn't keep the Battle.net shortcut.",
  busy: "Another Battle.net setup is already running.",
  steam_missing: "Couldn't find Steam's folder.",
  prefix_exists: "Steam already has files for this shortcut.",
  runtime_missing:
    "Steam Linux Runtime 4 isn't installed. Install it from your Steam library, then try again.",
  proton_missing:
    "Proton Experimental isn't installed. Install it from your Steam library, then try again.",
  prefix_failed: "Couldn't prepare Windows files for Battle.net.",
  installer_failed: "Couldn't download Blizzard's installer. Check your connection and try again.",
  installer_refused: "Blizzard's installer wasn't offered from Blizzard's own site.",
  gamescope_missing: "Couldn't find gamescope to run Blizzard's installer in.",
  setup_failed: "Blizzard's installer didn't finish.",
  setup_timeout: "Blizzard's installer didn't finish.",
  stop_failed: "Battle.net didn't close after setup.",
};

function reasonFor(error: { code: string; message: string }): string {
  return REASONS[error.code] ?? backendErrorMessage(error.message);
}

export function createBattleNetSetup({ rpc, events, shortcut }: BattleNetSetupDeps) {
  let view: BattleNetSetupView = { phase: "idle" };
  /** The shortcut the running setup works in. */
  let appId: number | null = null;
  let last: BattleNetSetupRequest | null = null;
  /**
   * The newest completion of a setup this view wasn't following: one that
   * ended while `attach` waited for the engine's job, whose snapshot then
   * still shows it running.
   */
  let unfollowed: InstallSetupCompletion | null = null;
  const listeners = new Set<() => void>();

  function set(next: BattleNetSetupView): void {
    view = next;
    listeners.forEach((listener) => listener());
  }

  function fail(reason: string): void {
    if (appId !== null) shortcut.remove(appId);
    appId = null;
    set({ phase: "failed", reason });
  }

  events.on("install.progress", (event) => {
    if (event.appId !== appId || view.phase !== "running") return;
    if (event.status !== "failed") set({ phase: "running", step: event.step });
  });

  function finish(event: InstallSetupCompletion): void {
    if (event.error) {
      fail(reasonFor(event.error));
      return;
    }
    appId = null;
    set({ phase: "ready", appId: event.appId });
  }

  events.on("install.setupCompleted", (event) => {
    if (event.appId !== appId) {
      unfollowed = event;
      return;
    }
    finish(event);
  });

  return {
    get: (): BattleNetSetupView => view,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Create the shortcut and start the engine's setup; ignored while one runs. */
    async start(request: BattleNetSetupRequest): Promise<void> {
      if (view.phase === "running") return;
      last = request;
      set({ phase: "running", step: "shortcut" });
      const created = await shortcut.create({
        name: brandingName(request.branding),
        ...(request.card ? { card: request.card } : {}),
      });
      if (!created.ok) {
        fail(REASONS.shortcut_missing!);
        return;
      }
      appId = created.shortcut.appId;
      try {
        const { error } = await rpc("install.setupBattleNet", {
          appId,
          ...(request.lang ? { lang: request.lang } : {}),
          ...(request.region ? { region: request.region } : {}),
          ...(request.download ? { download: request.download } : {}),
          branding: request.branding,
          ...(request.card ? { card: request.card.folder } : {}),
        });
        if (error) fail(reasonFor(error));
      } catch (e) {
        fail(backendErrorMessage(e));
      }
    },

    /** Try again: the same request from the start. */
    async retry(): Promise<void> {
      if (last) await this.start(last);
    },

    /**
     * Take the engine's view of a setup that runs, after a reload or a
     * reopened view. Answers the job this view now follows; null when none
     * runs, the read failed, or this view already runs one.
     */
    async attach(): Promise<InstallSetupJob | null> {
      if (view.phase === "running") return null;
      try {
        const { job } = await rpc("install.setupJob", {});
        // A start while the call was out owns the view now.
        if (!job || (view as BattleNetSetupView).phase === "running") return null;
        appId = job.appId;
        last = {
          // A job started without one: the branding its client preselects.
          branding: job.branding ?? preselectedBranding(job.download?.versionUid ?? null),
          lang: job.lang,
          ...(job.region ? { region: job.region } : {}),
          ...(job.download ? { download: job.download } : {}),
          ...(job.card ? { card: job.card } : {}),
        };
        set({ phase: "running", step: job.step });
        // The job may have ended while its snapshot was on the way.
        if (unfollowed?.appId === job.appId) finish(unfollowed);
        return job;
      } catch {
        // Nothing to re-attach to; the view stays as it was.
        return null;
      }
    },

    reset(): void {
      if (view.phase === "running") return;
      appId = null;
      last = null;
      set({ phase: "idle" });
    },
  };
}

export type BattleNetSetup = ReturnType<typeof createBattleNetSetup>;

export const battleNetSetup = createBattleNetSetup({
  rpc: engine.rpc,
  events: engine.events,
  shortcut: battleNetShortcut,
});
