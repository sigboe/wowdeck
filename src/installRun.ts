/**
 * Install WoW's run after Start (GLOSSARY: Install WoW): set up a new
 * Battle.net (battleNetSetup), start the Agent helper in its prefix, read
 * the client's install form for the WoW folder, then start the client
 * download (`install.download`). Once the engine took the download, the
 * engine follows it; the run is done.
 *
 * The run lives in module scope, outside the modal, so closing the modal
 * doesn't stop it (G4, P6). Each step is one engine call or job; nothing
 * here waits on its own (A10).
 */

import type { InstallDownload } from "../backend/src/api/contracts";
import { NEW_SHORTCUT_NAME, type BattleNetSetup, type BattleNetSetupView } from "./battleNetSetup";
import { backendErrorMessage } from "./errors";
import type { Rpc } from "./services/envelope";

/**
 * The language Battle.net and the client get until Install WoW infers it
 * from Steam's (#406).
 */
export const RUN_LANGUAGE = "enUS";

/** The run's steps in order; "battleNet" is the setup job's own steps (InstallStep). */
export type RunStep = "battleNet" | "agent" | "form" | "download";

export type InstallRunView =
  | { phase: "idle" }
  | { phase: "running"; step: RunStep }
  /** The engine took the download and follows it now. */
  | { phase: "started"; download: InstallDownload }
  | { phase: "failed"; title: string; reason: string };

export interface RunRequest {
  /** The client's version UID (InstallableClient). */
  versionUid: string;
  /** The WoW folder, an absolute host path; the engine creates it when it isn't there yet. */
  folder: string;
}

export interface InstallRunDeps {
  rpc: Rpc;
  setup: BattleNetSetup;
}

/** A Settled answer's error, kept whole so its code can pick the player's words (#405). */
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

  async function run({ versionUid, folder }: RunRequest): Promise<void> {
    set({ phase: "running", step: "battleNet" });
    await setup.start({ name: NEW_SHORTCUT_NAME, lang: RUN_LANGUAGE });
    const ended = await setupEnded();
    if (ended.phase === "failed") {
      set({ phase: "failed", title: "Couldn't set up Battle.net", reason: ended.reason });
      return;
    }
    if (ended.phase !== "ready") return;
    const { appId } = ended;
    try {
      set({ phase: "running", step: "agent" });
      settled(await rpc("install.agentStart", { appId }));
      set({ phase: "running", step: "form" });
      settled(await rpc("install.form", { versionUid, folder }));
      set({ phase: "running", step: "download" });
      const { download } = settled(
        await rpc("install.download", { versionUid, folder, language: RUN_LANGUAGE }),
      );
      set({ phase: "started", download });
    } catch (e) {
      // #405 words each failure and offers the handoff.
      set({
        phase: "failed",
        title: "Couldn't start the download",
        reason: backendErrorMessage(e),
      });
    }
  }

  return {
    get: (): InstallRunView => view,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Start: the whole run, step by step; ignored while one runs. */
    async start(request: RunRequest): Promise<void> {
      if (view.phase === "running") return;
      await run(request);
    },

    /** Forget a run that ended; one that runs carries on. */
    reset(): void {
      if (view.phase === "running") return;
      set({ phase: "idle" });
    },
  };
}

export type InstallRun = ReturnType<typeof createInstallRun>;
