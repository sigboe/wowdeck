/**
 * WoWDeck's install run, engine side (GLOSSARY: Install run): Install
 * WoW's Start as one engine operation (install.run). For a new Battle.net
 * it first sets Battle.net up in the shortcut the frontend created; then it
 * registers the Battle.net, starts the Agent helper, reads the client's
 * install form, picks the client's language and starts the client
 * download, in that order, publishing its state at every step
 * (`install.run`), so a reopened wizard or a reloaded frontend reads where
 * it stands (install.runState). Once the download started, the client
 * download is the state.
 *
 * Before anything runs, the steps decide the run's Battle.net (RunSteps
 * decide, #442): a WoW folder on a card goes through the card's own, and
 * a client the Battle.net already has is refused. A card's own Battle.net
 * that this machine has no shortcut for is adopted into the new shortcut
 * in place of a setup (`adopts`).
 *
 * A failed setup ends the run "setupFailed": the setup removed its prefix,
 * and there is no Battle.net to hand off to. An Agent step whose Agent
 * still holds a client it was asked to forget ends it "unstarted"
 * ("forget_held", #447): the next Start asks again. So does one that must
 * not start the Agent while another drive is where a given-up download went
 * ("another_drive", #532). A step after it that fails
 * ends the run in the client download's handoff (ADR 0022), the one every
 * view shows: the helper is stopped first when the failure left it
 * running, then the download is handed off, unless the download's own
 * start already did. An unexpected answer of the Agent's has the connection
 * checked before the handoff (#577); a cancel meanwhile ends the run
 * "cancelled". The run is saved while it runs (SavedRun), so an
 * engine restarted mid-run (a plugin reload) carries it on: mid-setup, the
 * setup starts again over what the earlier one left; past it, from the
 * Agent step, whose start stops the helper the earlier engine left (#433).
 * One that reached the download is over: the restored client download
 * carries on.
 *
 * The steps are InstallWow's own (RunSteps): the run sequences them and
 * owns no Agent state.
 */

import type {
  BlizzardRegion,
  InstallDownload,
  InstallRunEnd,
  InstallRunRequest,
  InstallRunState,
  InstallRunStep,
  InstallStep,
  NewBattleNet,
  PlayOwner,
  SetupProgress,
} from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { isShortcutBranding } from "./Brandings";
import type { DownloadMark, DownloadStart } from "./ClientDownload";
import { clientLanguage } from "./ClientLanguage";
import { ANOTHER_DRIVE_CODE, asEngineError, DownloadCancelled, installableClient, log, refuseOnDroidDeck } from "./InstallCommon";
import type { InstallForm } from "./InstallForm";
import { isBlizzardRegion, isFolder, isRecord, isShortcutAppId, LOCALE } from "./Shapes";

/**
 * The run under way as the engine's state file keeps it (StateStore
 * `installWowRun`): its request, `adopts` when its setup adopts a card's
 * own Battle.net, and `setUp` once its new Battle.net's setup finished, so
 * a restart goes on from the Agent step rather than setting it up again.
 */
export type SavedRun = InstallRunRequest & { setUp?: true; adopts?: true };

/** A new Battle.net's setup as the run asks for it (RunSteps.setUp). */
export interface RunSetup extends NewBattleNet {
  lang: string;
  region: BlizzardRegion;
  /** An earlier engine's setup of it was cut short: stop what it left running and remove its prefix first. */
  again: boolean;
}

/** InstallWow's steps the run takes. */
export interface RunSteps {
  /**
   * Before anything runs: throws the refusal of a run whose Battle.net
   * isn't the one its WoW folder installs through, or already has the
   * client; answers whether its setup adopts a card's own Battle.net.
   */
  decide(request: InstallRunRequest): Promise<{ adopts: boolean }>;
  /**
   * Set up a new Battle.net in shortcut `appId`'s prefix, or adopt a
   * card's own into it, reporting each setup step to `onStep`; throws the
   * failed step's error once the setup removed its prefix.
   */
  /** `onProgress` hears Battle.net's install progress during the "setup" step (SetupProgress). */
  setUp(
    appId: number,
    setup: RunSetup,
    onStep: (step: InstallStep) => void,
    onProgress?: (progress: SetupProgress) => void,
  ): Promise<void>;
  /** Register the Battle.net of shortcut `appId` for the Agent helper (ADR 0020); throws "no_battle_net" when its prefix holds none. */
  register(appId: number): Promise<void>;
  /** Start the Agent helper in the registered prefix. */
  agentStart(appId: number): Promise<void>;
  /** Read the client's install form for the WoW folder through the running helper. */
  form(versionUid: string, folder: string, region: BlizzardRegion): Promise<{ form: InstallForm }>;
  /** Start the client download of the form just read (ClientDownloadRunner.download); its own failure hands off. */
  download(versionUid: string, folder: string, language: string): Promise<{ download: InstallDownload }>;
  /** Stop the Agent helper; refused while a download runs through it. */
  agentStop(): Promise<void>;
  /** The client download running now, if any. */
  runningDownload(): InstallDownload | null;
  /** A mark of the client download as it is now, for `handOffUnstarted`. */
  downloadMark(): DownloadMark;
  /**
   * The handoff of `start`, a download that never started; nothing when the
   * download changed since `mark` (its start handed off itself). Answers the
   * handoff's error: `error`, or the connection's (#577); DownloadCancelled
   * when the player cancelled while the connection was checked.
   */
  handOffUnstarted(start: DownloadStart, error: EngineError, mark: DownloadMark): Promise<EngineError>;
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
  saved?: { load(): SavedRun | null; save(run: SavedRun | null): void };
}

export class InstallRun {
  /** The run under way, or the last one to end; null before the first. */
  #run: InstallRunState | null = null;
  /** A start's checks (RunSteps.decide) are under way: the slot is taken, so of two starts sent together the first one wins (#446). */
  #deciding = false;

  constructor(
    private steps: RunSteps,
    private deps: InstallRunDeps,
  ) {}

  /** install.runState (contracts.ts). */
  state(): { run: InstallRunState | null } {
    return { run: this.#run && { ...this.#run, branding: this.#run.branding && { ...this.#run.branding } } };
  }

  /** install.run (contracts.ts): checks the request, answers with the run's first state, and runs the steps in the background. */
  async start(request: unknown): Promise<{ run: InstallRunState }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    const checked = runRequest(request);
    installableClient(checked.versionUid);
    this.#refuseBusy();
    this.#deciding = true;
    let adopts: boolean;
    try {
      ({ adopts } = await this.steps.decide(checked));
    } finally {
      this.#deciding = false;
    }
    this.#refuseBusy();
    this.#run = newRun(checked, this.deps.onCard(checked.battleNet), adopts);
    if (this.steps.runningDownload()) {
      log({ run: "refused", reason: "download_running" });
      this.#end("refused");
    } else {
      this.deps.saved?.save(adopts ? { ...checked, adopts } : checked);
      this.#publish();
      void this.#carry(checked, false);
    }
    return this.state() as { run: InstallRunState };
  }

  #refuseBusy(): void {
    if (this.#deciding || (this.#run && this.#run.ended === null)) throw new EngineError("busy", "An install run is under way");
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
    const setUp = saved.setUp === true;
    this.#run = newRun(saved, this.deps.onCard(saved.battleNet) || saved.setup?.card !== undefined, saved.adopts === true);
    if (setUp) this.#run = runAt(this.#run, "agent");
    log({ run: "restore", outcome: "carried_on", setUp });
    this.#publish();
    void this.#carry(saved, saved.setup !== undefined && !setUp);
  }

  /**
   * Run the steps from where the run is: a new Battle.net's setup first
   * (`again`: an earlier engine's setup was cut short), then the Agent
   * step on.
   */
  async #carry(request: SavedRun, again: boolean): Promise<void> {
    const { lang, region } = request;
    const { appId, versionUid, folder } = this.#run!;
    if (request.setup && !request.setUp && !(await this.#setUp(request, request.setup, again))) return;
    let helperStarted = false;
    /** The download as it was before the run asked for it, once it did. */
    let asked: { mark: DownloadMark } | null = null;
    try {
      this.#step("agent");
      await this.steps.register(appId);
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
      // The Agent still holds a client it was asked to forget, and the start stopped it, or it must not start at all
      // (ANOTHER_DRIVE_CODE): no download, so nothing to hand off.
      if (error.code === "forget_held" || error.code === ANOTHER_DRIVE_CODE) {
        this.#end("unstarted", { code: error.code, message: error.message });
        return;
      }
      const { mark } = asked ?? { mark: this.steps.downloadMark() };
      const reason = await this.steps.handOffUnstarted({ appId, versionUid, folder }, error, mark);
      if (reason instanceof DownloadCancelled) this.#end("cancelled");
      else this.#end("handoff", { code: reason.code, message: reason.message });
    }
  }

  /**
   * The new Battle.net's setup, each of its steps published. Once it is
   * set up, the saved run says so; a setup that fails ends the run
   * "setupFailed" with its error. False when it failed.
   */
  async #setUp(request: SavedRun, setup: NewBattleNet, again: boolean): Promise<boolean> {
    const { lang, region, battleNet } = request;
    try {
      await this.steps.setUp(
        battleNet,
        { ...setup, lang, region, again },
        (step) => this.#step(step),
        (progress) => this.#setupProgress(progress),
      );
    } catch (err) {
      const error = asEngineError(err);
      log({ run: "setupFailed", step: this.#run!.step, code: error.code });
      this.#end("setupFailed", { code: error.code, message: error.message });
      return false;
    }
    this.deps.saved?.save({ ...request, setUp: true });
    return true;
  }

  /**
   * Battle.net's install progress while the setup step runs; published
   * when it changes, so about every poll while it moves.
   */
  #setupProgress(progress: SetupProgress): void {
    const run = this.#run!;
    const was = run.setupProgress;
    if (run.step !== "setup" || run.ended !== null) return;
    if (was && was.percent === progress.percent && was.secondsLeft === progress.secondsLeft) return;
    this.#run = { ...run, setupProgress: progress };
    this.#publish();
  }

  /** The run moved on to `step`; published unless it is there already. */
  #step(step: InstallRunStep): void {
    if (this.#run!.step === step) return;
    this.#run = runAt(this.#run!, step);
    this.#publish();
  }

  #end(ended: InstallRunEnd, error: InstallRunState["error"] = null): void {
    this.#run = runEnded(this.#run!, ended, error);
    this.deps.saved?.save(null);
    log({ run: ended, step: this.#run.step });
    this.#publish();
  }

  #publish(): void {
    this.deps.publish(this.state().run!);
  }
}

/**
 * A run's first state, for an installable client's request: on the
 * setup's first step for a new Battle.net, else on the Agent step, with
 * the client's name and the branding a new Battle.net's shortcut was
 * created under. `onCard`: the Battle.net is a card's own
 * (a new one on a card is). `adopts`: the setup adopts a card's own
 * Battle.net. Pure, so the frontend's tests build the states the engine
 * sends from it.
 */
export function newRun(request: InstallRunRequest, onCard: boolean, adopts = false): InstallRunState {
  const client = installableClient(request.versionUid);
  const { setup } = request;
  return {
    appId: request.battleNet,
    versionUid: request.versionUid,
    clientName: client.shortName,
    folder: request.folder,
    lang: request.lang,
    region: request.region,
    branding: setup ? { ...setup.branding } : null,
    newBattleNet: setup !== undefined,
    card: setup?.card ? { ...setup.card } : null,
    adopts: setup !== undefined && adopts,
    onCard: onCard || setup?.card !== undefined,
    step: setup ? "shortcut" : "agent",
    setupProgress: null,
    ended: null,
    error: null,
  };
}

/** The run moved on to `step`: a new step has no setup progress yet. */
export function runAt(run: InstallRunState, step: InstallRunStep): InstallRunState {
  return { ...run, step, setupProgress: null };
}

/** The run ended (InstallRunEnd), on the step it was on; `error` says why it failed. */
export function runEnded(
  run: InstallRunState,
  ended: InstallRunEnd,
  error: InstallRunState["error"] = null,
): InstallRunState {
  return { ...run, ended, error };
}

/** A saved run as StateStore reads it back; null when anything in it is off. */
export function readSavedRun(stored: unknown): SavedRun | null {
  try {
    const request = runRequest(stored);
    installableClient(request.versionUid);
    const setUp = isRecord(stored) && stored.setUp === true && request.setup !== undefined;
    const adopts = isRecord(stored) && stored.adopts === true && request.setup?.card !== undefined;
    return { ...request, ...(setUp ? { setUp } : {}), ...(adopts ? { adopts } : {}) };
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
  const checked: InstallRunRequest = { versionUid: versionUid as string, folder, lang, region, battleNet };
  if (request.setup !== undefined) checked.setup = newBattleNet(request.setup);
  return checked;
}

/** install.run's `setup`, checked; throws "invalid_request" naming what is off. */
function newBattleNet(setup: unknown): NewBattleNet {
  if (!isRecord(setup) || !isShortcutBranding(setup.branding)) {
    throw new EngineError("invalid_request", "Not a branding and one of its artwork sets");
  }
  const { branding, card } = setup;
  if (card === undefined) return { branding: { branding: branding.branding, set: branding.set } };
  if (!isRecord(card) || !isFolder(card.folder) || typeof card.name !== "string" || card.name === "") {
    throw new EngineError("invalid_request", "Not a card's WoW folder and name");
  }
  return { branding: { branding: branding.branding, set: branding.set }, card: { folder: card.folder, name: card.name } };
}
