/**
 * Install WoW's run after Start (GLOSSARY: Install WoW): set up a new
 * Battle.net (battleNetSetup), or register the player's existing one
 * (`install.useBattleNet`), start the Agent helper in its prefix, read the
 * client's install form for the WoW folder, then start the client download
 * (`install.download`). Once the engine took the download, the engine
 * follows it; the run is done. An existing Battle.net's shortcut is left as
 * the player made it (ADR 0021): no Steam call touches it.
 *
 * The run lives in module scope, outside the modal, so closing the modal
 * doesn't stop it (G4, P6). Each step is one engine call or job; nothing
 * here waits on its own (A10). A reopened wizard reads where things are
 * from the engine (`install.downloadState`, `install.setupJob`), never
 * from a copy of its own.
 */

import {
  AGENT_HANDOFF_CODES,
  type BlizzardRegion,
  type InstallDownload,
  type SetupDownload,
} from "../backend/src/api/contracts";
import { NEW_SHORTCUT_NAME, type BattleNetSetup, type BattleNetSetupView } from "./battleNetSetup";
import { clientLanguage, ENGLISH } from "./blizzardLocale";
import type { Rpc } from "./services/envelope";

/** The run's steps in order; "battleNet" is the setup job's own steps (InstallStep). */
export type RunStep = "battleNet" | "agent" | "form" | "download";

export type InstallRunView =
  | { phase: "idle" }
  /** Reading the engine's state as the wizard opens: a run or a download may be under way. */
  | { phase: "checking" }
  /**
   * The run is on `step`, for the client `versionUid` (null: a re-attached
   * setup with no download to go on with). `newBattleNet`: the run sets up
   * a new Battle.net, rather than using one already here.
   */
  | { phase: "running"; step: RunStep; versionUid: string | null; newBattleNet: boolean }
  /** The engine downloads `versionUid` and follows it now. */
  | { phase: "started"; versionUid: string }
  /**
   * Battle.net's setup failed, with the setup's reason. The setup already
   * removed its prefix and shortcut; Try again starts the same run over.
   */
  | { phase: "setupFailed"; reason: string }
  /**
   * The Agent helper, the form or the download handed off (ADR 0022):
   * Battle.net in shortcut `appId` stays, for the player to install WoW in.
   */
  | { phase: "handoff"; appId: number }
  /** Another WoWDeck download, of `versionUid`, already runs: Start started nothing. */
  | { phase: "refused"; versionUid: string };

/**
 * What a run sets up and downloads: the client download (the client's
 * version UID and the WoW folder, which the engine creates when it isn't
 * there yet; null for a re-attached setup started without one), and the
 * locale and region Battle.net and the client get (blizzardLocale.ts). The
 * client downloads in English when its install form doesn't offer the
 * locale. `battleNet`: the appid of the existing Battle.net to download
 * through, which keeps its own language and region; null sets up a new one.
 */
export interface RunRequest {
  download: SetupDownload | null;
  lang: string;
  region: BlizzardRegion | null;
  battleNet: number | null;
}

export interface InstallRunDeps {
  rpc: Rpc;
  setup: BattleNetSetup;
}

/** The phases in which WoWDeck's client download is still under way (InstallDownloadPhase). */
export function downloadInProgress(download: InstallDownload | null): download is InstallDownload {
  return (
    download !== null &&
    download.phase !== "finished" &&
    download.phase !== "handoff" &&
    download.phase !== "cancelled"
  );
}

/** A Settled answer's error, kept whole so its code picks what the run shows. */
class RunRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The answer of a Settled call: its result, or a RunRefusal. */
function settled<T>({
  result,
  error,
}: {
  result: T | null;
  error: { code: string; message: string } | null;
}): T {
  if (error) throw new RunRefusal(error.code, error.message);
  if (!result) throw new Error("No answer");
  return result;
}

export function createInstallRun({ rpc, setup }: InstallRunDeps) {
  let view: InstallRunView = { phase: "idle" };
  /** The download the last run went for, so Try again starts it over. */
  let last: RunRequest | null = null;
  const listeners = new Set<() => void>();

  function set(next: InstallRunView): void {
    view = next;
    listeners.forEach((listener) => listener());
  }

  /** The setup's end: ready with its shortcut, or failed with the reason it shows. */
  function setupEnded(): Promise<BattleNetSetupView> {
    return new Promise((resolve) => {
      let unsubscribe = () => {};
      const check = () => {
        const now = setup.get();
        if (now.phase !== "ready" && now.phase !== "failed") return;
        unsubscribe();
        resolve(now);
      };
      unsubscribe = setup.subscribe(check);
      check();
    });
  }

  /** The download WoWDeck runs now, read from the engine; null when none runs or the read fails. */
  async function runningDownload(): Promise<InstallDownload | null> {
    try {
      const { download } = await rpc("install.downloadState", {});
      return downloadInProgress(download) ? download : null;
    } catch {
      return null;
    }
  }

  /**
   * Once Battle.net's setup ended: on to the Agent helper, the form and the
   * download. With no request (a setup started without one) Battle.net is
   * ready but nothing downloads, so the player installs WoW there.
   */
  async function afterSetup(request: RunRequest): Promise<void> {
    const ended = await setupEnded();
    if (ended.phase === "failed") {
      set({ phase: "setupFailed", reason: ended.reason });
      return;
    }
    if (ended.phase !== "ready") return;
    const { appId } = ended;
    if (!request.download) {
      set({ phase: "handoff", appId });
      return;
    }
    await downloadThrough(appId, request.download, request);
  }

  /**
   * Download through the Battle.net of shortcut `appId`: its Agent helper,
   * the form, then the download. An existing Battle.net is registered
   * first; whatever fails then ends in the handoff to it.
   */
  async function downloadThrough(
    appId: number,
    wanted: SetupDownload,
    request: RunRequest,
  ): Promise<void> {
    const { versionUid, folder } = wanted;
    const { region } = request;
    const newBattleNet = request.battleNet === null;
    let helperStarted = false;
    let downloadAsked = false;
    try {
      set({ phase: "running", step: "agent", versionUid, newBattleNet });
      if (!newBattleNet) settled(await rpc("install.useBattleNet", { appId }));
      settled(await rpc("install.agentStart", { appId }));
      helperStarted = true;
      set({ phase: "running", step: "form", versionUid, newBattleNet });
      const { form } = settled(
        await rpc("install.form", { versionUid, folder, ...(region ? { region } : {}) }),
      );
      set({ phase: "running", step: "download", versionUid, newBattleNet });
      downloadAsked = true;
      const language = clientLanguage(request.lang, form.languages);
      const started = settled(await rpc("install.download", { versionUid, folder, language }));
      set({ phase: "started", versionUid: started.download.versionUid });
    } catch (e) {
      // A download that handed off stopped its helper already; any other
      // failure leaves it running, and Battle.net's own Agent needs the
      // prefix quiet.
      const handedOff = downloadAsked && e instanceof RunRefusal && isHandoff(e.code);
      if (helperStarted && !handedOff) {
        await rpc("install.agentStop", {}).catch(() => undefined);
      }
      if (e instanceof RunRefusal && e.code === "download_running") {
        const other = await runningDownload();
        set({ phase: "refused", versionUid: other?.versionUid ?? versionUid });
        return;
      }
      // ADR 0022: whatever failed past the setup, Battle.net is there to install WoW in.
      set({ phase: "handoff", appId });
    }
  }

  async function run(request: RunRequest): Promise<void> {
    last = request;
    const versionUid = request.download?.versionUid ?? null;
    const existing = request.battleNet;
    set(
      existing === null
        ? { phase: "running", step: "battleNet", versionUid, newBattleNet: true }
        : { phase: "running", step: "agent", versionUid, newBattleNet: false },
    );
    // One WoWDeck download at a time: with one under way, Start starts nothing.
    const other = await runningDownload();
    if (other) {
      set({ phase: "refused", versionUid: other.versionUid });
      return;
    }
    const { download, lang, region } = request;
    if (existing !== null) {
      // Start always carries a download; with none there is nothing to do in a Battle.net already set up.
      if (download) await downloadThrough(existing, download, request);
      else set({ phase: "handoff", appId: existing });
      return;
    }
    await setup.start({
      name: NEW_SHORTCUT_NAME,
      lang,
      ...(region ? { region } : {}),
      ...(download ? { download } : {}),
    });
    await afterSetup(request);
  }

  return {
    get: (): InstallRunView => view,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Start: the whole run, step by step; ignored while one runs. */
    async start(request: RunRequest): Promise<void> {
      if (view.phase === "running" || view.phase === "checking") return;
      await run(request);
    },

    /** Try again after a failed setup: the same run from the start. */
    async retry(): Promise<void> {
      if (view.phase !== "setupFailed" || !last) return;
      await run(last);
    },

    /**
     * The wizard opens: take up what the engine runs. A client download
     * under way shows the last page; a Battle.net setup under way shows
     * its step, and the run goes on with the download the setup job
     * carries once it is ready. Otherwise the wizard starts afresh. A run
     * this view drives itself is left as it is.
     */
    async attach(): Promise<void> {
      if (view.phase === "running" || view.phase === "checking") return;
      set({ phase: "checking" });
      const download = await runningDownload();
      if (download) {
        set({ phase: "started", versionUid: download.versionUid });
        return;
      }
      const job = await setup.attach();
      if (!job) {
        set({ phase: "idle" });
        return;
      }
      // The language and region the setup was started in, so the run downloads in them.
      last = {
        download: job.download,
        lang: job.lang || ENGLISH,
        region: job.region,
        battleNet: null,
      };
      set({
        phase: "running",
        step: "battleNet",
        versionUid: job.download?.versionUid ?? null,
        newBattleNet: true,
      });
      await afterSetup(last);
    },

    /** Forget a run that ended; one that runs carries on. */
    reset(): void {
      if (view.phase === "running" || view.phase === "checking") return;
      last = null;
      set({ phase: "idle" });
    },
  };
}

function isHandoff(code: string): boolean {
  return (AGENT_HANDOFF_CODES as readonly string[]).includes(code);
}

export type InstallRun = ReturnType<typeof createInstallRun>;
