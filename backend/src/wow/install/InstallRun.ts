/**
 * WoWDeck's install run, engine side (GLOSSARY: Install run): Install
 * WoW's Start with an existing Battle.net as one engine operation
 * (install.run). It registers the Battle.net, starts the Agent helper,
 * reads the client's install form, picks the client's language and starts
 * the client download, in that order, publishing its state at every step
 * (`install.run`), so a reopened wizard or a reloaded frontend reads where
 * it stands (install.runState). Once the download started, the client
 * download is the state.
 *
 * A step that fails ends the run in the client download's handoff (ADR
 * 0022), the one every view shows: the helper is stopped first when the
 * failure left it running, then the download is handed off, unless the
 * download's own start already did. The run is saved while it runs, so
 * an engine restarted mid-run (a plugin reload) carries it on at its start
 * from the Agent step; its Agent start stops the helper the earlier engine
 * left (#433). One that reached the download is over: the restored client
 * download carries on.
 *
 * The steps are InstallWow's own (RunSteps): the run sequences them and
 * owns no Agent state.
 */

import type {
  BlizzardRegion,
  InstallDownload,
  InstallForm,
  InstallRunEnd,
  InstallRunRequest,
  InstallRunState,
  InstallRunStep,
  PlayOwner,
} from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { preselectedBranding } from "./Brandings";
import { clientLanguage } from "./ClientLanguage";
import { asEngineError, installableClient, log, refuseOnDroidDeck } from "./InstallCommon";
import { isBlizzardRegion, isFolder, isRecord, isShortcutAppId, LOCALE } from "./Shapes";

/** A client download the run asks for: the client, the WoW folder, the Battle.net. */
export interface RunDownload {
  appId: number;
  versionUid: string;
  folder: string;
}

/** InstallWow's steps the run takes, each as its own method does it. */
export interface RunSteps {
  useBattleNet(appId: number): Promise<unknown>;
  agentStart(appId: number): Promise<unknown>;
  form(versionUid: string, folder: string, region: BlizzardRegion): Promise<{ form: InstallForm }>;
  download(versionUid: string, folder: string, language: string): Promise<{ download: InstallDownload }>;
  /** Stop the Agent helper; refused while a download runs through it. */
  agentStop(): Promise<unknown>;
  /** The client download running now, if any. */
  runningDownload(): InstallDownload | null;
  /** A mark of the client download as it is now, for `handOffUnstarted`. */
  downloadMark(): unknown;
  /** The handoff of `start`, a download that never started; nothing when the download changed since `mark`. */
  handOffUnstarted(start: RunDownload, error: EngineError, mark: unknown): void;
}

export interface InstallRunDeps {
  playOwner: PlayOwner;
  /** The run changed (`install.run`). */
  publish: (run: InstallRunState) => void;
  /** Whether the Battle.net of shortcut `appId` is a card's own (ADR 0025). */
  onCard: (appId: number) => boolean;
  /**
   * The run under way, saved in the engine's state file (StateStore
   * `installWowRun`) from its start until it ends, so an engine restart
   * carries it on. Absent: kept in memory only.
   */
  saved?: { load(): InstallRunRequest | null; save(run: InstallRunRequest | null): void };
}

export class InstallRun {
  /** The run under way, or the last one to end; null before the first. */
  #run: InstallRunState | null = null;

  constructor(
    private steps: RunSteps,
    private deps: InstallRunDeps,
  ) {}

  /** install.runState (contracts.ts). */
  state(): { run: InstallRunState | null } {
    return { run: this.#run && { ...this.#run, branding: { ...this.#run.branding } } };
  }

  /** install.run (contracts.ts): checks the request, answers with the run's first state, and runs the steps in the background. */
  start(request: unknown): { run: InstallRunState } {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    const checked = runRequest(request);
    const run = newRun(checked, this.deps.onCard(checked.battleNet));
    if (this.#run && this.#run.ended === null) throw new EngineError("busy", "An install run is under way");
    this.#run = run;
    if (this.steps.runningDownload()) {
      log({ run: "refused", reason: "download_running" });
      this.#end("refused");
    } else {
      this.deps.saved?.save(checked);
      this.#publish();
      void this.#carry(checked.lang, checked.region);
    }
    return this.state() as { run: InstallRunState };
  }

  /**
   * Engine start: carry on the run an earlier engine saved, from the Agent
   * step, after the client download was restored. A download running by
   * now means the run reached it, so the run is over. Never throws.
   */
  restore(): void {
    const saved = this.deps.saved?.load() ?? null;
    if (!saved) return;
    if (this.steps.runningDownload()) {
      this.deps.saved?.save(null);
      log({ run: "restore", outcome: "download_running" });
      return;
    }
    this.#run = newRun(saved, this.deps.onCard(saved.battleNet));
    log({ run: "restore", outcome: "carried_on" });
    this.#publish();
    void this.#carry(saved.lang, saved.region);
  }

  async #carry(lang: string, region: BlizzardRegion): Promise<void> {
    const { appId, versionUid, folder } = this.#run!;
    let helperStarted = false;
    /** The download as it was before install.download, once the run asked for it. */
    let asked: { mark: unknown } | null = null;
    try {
      await this.steps.useBattleNet(appId);
      await this.steps.agentStart(appId);
      helperStarted = true;
      this.#step("form");
      const { form } = await this.steps.form(versionUid, folder, region);
      this.#step("download");
      asked = { mark: this.steps.downloadMark() };
      await this.steps.download(versionUid, folder, clientLanguage(lang, form.languages));
      this.#end("started");
    } catch (err) {
      const error = asEngineError(err);
      log({ run: "failed", step: this.#run!.step, code: error.code });
      // A download that handed off stopped the helper already; any other failure leaves it running, and Battle.net's own Agent needs the prefix quiet.
      if (helperStarted) await this.steps.agentStop().catch(() => {});
      if (error.code === "download_running") {
        this.#end("refused");
        return;
      }
      this.steps.handOffUnstarted({ appId, versionUid, folder }, error, (asked ?? { mark: this.steps.downloadMark() }).mark);
      this.#end("handoff");
    }
  }

  #step(step: InstallRunStep): void {
    this.#run = runAt(this.#run!, step);
    this.#publish();
  }

  #end(ended: InstallRunEnd): void {
    this.#run = runEnded(this.#run!, ended);
    this.deps.saved?.save(null);
    log({ run: ended, step: this.#run.step });
    this.#publish();
  }

  #publish(): void {
    this.deps.publish(this.state().run!);
  }
}

/**
 * A run's first state, for an installable client's request: on the Agent
 * step, with the client's name and the branding it preselects. Pure, so
 * the frontend's tests build the states the engine sends from it.
 */
export function newRun(request: InstallRunRequest, onCard: boolean): InstallRunState {
  const client = installableClient(request.versionUid);
  return {
    appId: request.battleNet,
    versionUid: request.versionUid,
    clientName: client.shortName,
    folder: request.folder,
    branding: preselectedBranding(request.versionUid),
    onCard,
    step: "agent",
    ended: null,
  };
}

/** The run moved on to `step`. */
export function runAt(run: InstallRunState, step: InstallRunStep): InstallRunState {
  return { ...run, step };
}

/** The run ended (InstallRunEnd), on the step it was on. */
export function runEnded(run: InstallRunState, ended: InstallRunEnd): InstallRunState {
  return { ...run, ended };
}

/** A saved run's request as StateStore reads it back; null when anything in it is off. */
export function readSavedRun(stored: unknown): InstallRunRequest | null {
  try {
    const request = runRequest(stored);
    installableClient(request.versionUid);
    return request;
  } catch {
    return null;
  }
}

/** install.run's params, checked; throws "invalid_request" naming what is off. */
function runRequest(request: unknown): InstallRunRequest {
  if (!isRecord(request)) throw new EngineError("invalid_request", "Not an install run");
  const { versionUid, folder, lang, region, battleNet } = request;
  if (!isShortcutAppId(battleNet)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
  if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
  if (typeof lang !== "string" || !LOCALE.test(lang)) throw new EngineError("invalid_request", "Not a Blizzard locale");
  if (!isBlizzardRegion(region)) throw new EngineError("invalid_request", "Not a region Install WoW sets up for");
  return { versionUid: versionUid as string, folder, lang, region, battleNet };
}
