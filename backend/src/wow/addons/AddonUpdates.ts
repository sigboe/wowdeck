/**
 * The addon updates module: the one update check (owner decision
 * 2026-10-20) and the update policy around it. Checking an installation
 * rescans its AddOns folder, asks the providers, then rewrites its in-game
 * companion data. Checking every installation runs that for each, then
 * automatic updates when they are on. It also decides which addons have an
 * update on offer (eligibility), and runs Update all and the update summary.
 *
 * My Addons' refresh, installation discovery, the daily check behind the
 * update toast, the Steam page's "Check for updates" and "Update all
 * installations" all go through it. Checks share one pass: a caller that
 * arrives while a pass is running joins it, and checks afterwards only the
 * installations that pass left out.
 *
 * A source that stops answering in a check, or in the updates run after
 * it, isn't asked again there (silentSources.ts, #543).
 *
 * The addon module (AddonService) keeps the gate turns: the scan, the
 * provider metadata sync and updating one addon.
 */

import type { Addon, AutoUpdateResult, EventMap, OperationResult, SourceCheckFailure, UpdateAllProgress, UpdateSummaryEntry } from "../../api/contracts";

export type { UpdateSummaryEntry };
import { InstallationUnavailableError } from "../errors";
import type { WowInstallation } from "../models";
import { rememberSilentSources } from "../net/silentSources";
import { CompanionSyncCoordinator } from "../notifications/CompanionSync";
import type { ProviderRegistry } from "../providers/provider-registry";
import type { StateStore } from "../storage/StateStore";
import { SingleFlight } from "../utils/SingleFlight";
import { detectGameRunning, type GameRunning } from "../wtf/GameProcessGuard";
import type { AddonRecord } from "./AddonRecords";
import type { AddonService } from "./AddonService";
import { isAutoUpdatePaused, updateStatus } from "./addonStatus";
import { count, secondsText } from "./sourceCall";

export interface AddonUpdatesEvents {
  /** An automatic update ran (WF-02). */
  autoUpdated?: (result: AutoUpdateResult) => void;
  /** How far an Update all run has got (addons.updateAllProgress). */
  updateAllProgress?: (progress: UpdateAllProgress) => void;
  /** A check pass started or ended (addons.checking, #399). */
  checking?: (state: EventMap["addons.checking"]) => void;
  /** Where the running pass is: an installation, a source's call (addons.checkProgress, #398). */
  checkProgress?: (progress: EventMap["addons.checkProgress"]) => void;
}

export interface CheckOptions {
  /** Run automatic updates after the check (default true). */
  autoUpdate?: boolean;
  /** Explicit manual checks include quiet installations. */
  manual?: boolean;
}

/** How checking one installation went: what the providers answered, or why it failed. */
type CheckOutcome = CheckCounts | { error: unknown };

/** What the sources answered for one installation: `failures` names each source that failed and why. */
type CheckCounts = { updated: number; failed: number; failures: SourceCheckFailure[] };

/** The failures across a check's outcomes. */
function failuresOf(outcomes: Map<string, CheckOutcome>): SourceCheckFailure[] {
  return [...outcomes.values()].flatMap((outcome) => ("failures" in outcome ? outcome.failures : []));
}

/** A check that skipped its installation because the folder couldn't be reached. */
function skippedUnavailable(outcome: CheckOutcome): boolean {
  return "error" in outcome && outcome.error instanceof InstallationUnavailableError;
}

export class AddonUpdates {
  /** The in-game companion data, rewritten after each check and from eligibility here. */
  readonly companion: CompanionSyncCoordinator;
  /** One pass of checks at a time; its answer is each checked installation's outcome. */
  readonly #checking = new SingleFlight<Map<string, CheckOutcome>>();
  /** One automatic update run at a time. */
  readonly #autoUpdating = new SingleFlight<AutoUpdateResult | null>();

  constructor(
    private service: AddonService,
    private registry: ProviderRegistry,
    private store: Pick<StateStore, "settings" | "updateSettings">,
    private events: AddonUpdatesEvents = {},
    /** Milliseconds from a fixed start, for the pass's running time (#398); tests pass a fake. */
    private clock: () => number = () => performance.now(),
  ) {
    this.companion = new CompanionSyncCoordinator(service, this);
  }

  /**
   * The updates on offer in an installation (updateStatus): what Update
   * all updates and what the toast, the update summary and the in-game
   * companion data count.
   */
  eligibleFor(installation: WowInstallation): AddonRecord[] {
    return this.service.addonsFor(installation.id).filter((addon) => updateStatus(addon, this.registry).canUpdate);
  }

  /**
   * Check the installation, then list it (addons.refresh). With
   * `everyInstallation` (My Addons' Check for updates, #399): every
   * installation, this one first, then automatic updates, as the Steam
   * page's check runs them. Without it (Options' Rescan): this one only.
   * `updated` and `failed` count this installation's addons; `failures`
   * names the sources that failed in every installation checked.
   */
  refresh(installation: WowInstallation, everyInstallation = false): Promise<{ addons: Addon[] } & CheckCounts> {
    return rememberSilentSources(() => this.#refresh(installation, everyInstallation));
  }

  async #refresh(installation: WowInstallation, everyInstallation: boolean): Promise<{ addons: Addon[] } & CheckCounts> {
    const others = everyInstallation ? this.service.installations.list().filter((i) => i.id !== installation.id) : [];
    const outcomes = await this.#check([installation, ...others]);
    const outcome = outcomes.get(installation.id)!;
    if (everyInstallation) {
      await this.autoUpdate();
    }
    if ("error" in outcome) {
      throw outcome.error;
    }
    // The counts are this installation's; the failed sources, every installation's it checked (#398).
    return { addons: await this.service.listAddons(installation), ...outcome, failures: failuresOf(outcomes) };
  }

  /**
   * Check every installation (manual: quiet ones too), then run automatic
   * updates unless asked not to. Each caller asks for automatic updates
   * itself; concurrent callers share that run as well. Answers the sources
   * that failed, and why.
   */
  checkAll(options: CheckOptions = {}): Promise<SourceCheckFailure[]> {
    return rememberSilentSources(() => this.#checkAll(options));
  }

  async #checkAll(options: CheckOptions): Promise<SourceCheckFailure[]> {
    const installations = options.manual === true ? this.service.installations.list() : this.service.installations.automatic();
    const outcomes = await this.#check(installations);
    if (options.autoUpdate !== false) {
      await this.autoUpdate();
    }
    return failuresOf(outcomes);
  }

  /**
   * The installations a check skipped because their folders
   * couldn't be reached, and that no check has reached since: each is
   * checked once when its folder is back (resume).
   */
  readonly #missed = new Set<string>();

  /**
   * An installation's folder is back: the automatic check it missed while
   * it was out, then automatic updates, as that check would have run them.
   * Nothing when it missed none or a check has reached it since; at most
   * once per check missed.
   */
  resume(installationId: string): Promise<void> {
    return rememberSilentSources(() => this.#resume(installationId));
  }

  async #resume(installationId: string): Promise<void> {
    if (!this.#missed.has(installationId)) {
      return;
    }
    // A pass of its own once the running one ends: that one may have
    // skipped it before the folder came back, or reached it since.
    const pass = await this.#checking.runAfterPending(async () => {
      const installation = this.service.installations.automatic().find((i) => i.id === installationId);
      if (!this.#missed.delete(installationId) || !installation) {
        return new Map<string, CheckOutcome>();
      }
      return this.#pass([installation]);
    });
    const outcome = pass.get(installationId);
    if (!outcome) {
      return;
    }
    if (skippedUnavailable(outcome)) {
      // Out again before its turn came: it waits for the next return.
      this.#missed.add(installationId);
      return;
    }
    await this.autoUpdate();
  }

  /**
   * Check these installations, joining a pass already running: what it
   * checks counts, and a pass of our own then checks what it left out.
   */
  async #check(installations: WowInstallation[]): Promise<Map<string, CheckOutcome>> {
    const outcomes = new Map<string, CheckOutcome>();
    let missing = installations;
    while (missing.length > 0) {
      const wanted = missing;
      const pass = await this.#checking.run(() => this.#pass(wanted));
      for (const installation of wanted) {
        const outcome = pass.get(installation.id);
        if (outcome) {
          outcomes.set(installation.id, outcome);
        }
      }
      missing = missing.filter((installation) => !outcomes.has(installation.id));
    }
    return outcomes;
  }

  /**
   * One pass. Serially: one installation's provider calls never overlap
   * another's. A failing installation keeps its last known state; the rest
   * go on.
   */
  async #pass(installations: WowInstallation[]): Promise<Map<string, CheckOutcome>> {
    // Every surface follows the pass, whichever one started it (#399).
    const installationIds = installations.map((i) => i.id);
    this.events.checking?.({ running: true, installationIds });
    const started = this.clock();
    try {
      return await this.#checkEach(installations, started);
    } finally {
      this.events.checking?.({ running: false, installationIds });
    }
  }

  /** The pass's checks, one installation after another. */
  async #checkEach(installations: WowInstallation[], started: number): Promise<Map<string, CheckOutcome>> {
    const outcomes = new Map<string, CheckOutcome>();
    for (const installation of installations) {
      try {
        // An unavailable one is skipped, not failed: the installations module logs it once.
        await this.service.installations.requireAvailable(installation);
      } catch (error) {
        outcomes.set(installation.id, { error });
        // Recorded now, not when the pass ends: its card may come back
        // while a later installation is being checked (resume).
        if (error instanceof InstallationUnavailableError) {
          this.#missed.add(installation.id);
        }
        continue;
      }
      try {
        // Reached: a check it missed while out is made up by this one.
        this.#missed.delete(installation.id);
        outcomes.set(installation.id, await this.#checkInstallation(installation, started));
      } catch (error) {
        console.error(`[check] update check failed for ${installation.displayName}: ${String(error)}`);
        outcomes.set(installation.id, { error });
      }
    }
    return outcomes;
  }

  /**
   * Check one installation. Its companion data is rewritten even when the
   * check fails: the addons it already knows still count. Its progress
   * goes out as it starts and as each source's call starts and ends
   * (`passStarted` gives the pass's running time); one log line gives its
   * total.
   */
  async #checkInstallation(installation: WowInstallation, passStarted: number): Promise<CheckCounts> {
    // Sends where the pass is, and answers the clock's reading it sent.
    const reportProgress = (providerId: string | null): number => {
      const now = this.clock();
      this.events.checkProgress?.({
        installationId: installation.id,
        displayName: installation.displayName,
        providerId,
        elapsedMs: Math.max(0, Math.round(now - passStarted)),
      });
      return now;
    };
    const started = reportProgress(null);
    try {
      await this.service.scanInstallation(installation);
      const counts = await this.service.refreshMetadata(installation, reportProgress);
      console.error(
        `[check] ${installation.displayName}: checked ${count(counts.updated + counts.failed, "addon")} ` +
          `in ${secondsText(this.clock() - started)}, ${counts.failed} failed`,
      );
      return counts;
    } finally {
      await this.companion.regenerate([installation.id]);
    }
  }

  /** Update all in one installation, from what the last check found. Refused while its folder can't be reached. */
  updateAll(installation: WowInstallation): Promise<OperationResult[]> {
    return rememberSilentSources(() => this.#updateAll(installation));
  }

  async #updateAll(installation: WowInstallation): Promise<OperationResult[]> {
    const pausedBefore = this.#pausedIn([installation]);
    await this.service.installations.requireAvailable(installation);
    return this.#updateCandidates(this.eligibleFor(installation), pausedBefore);
  }

  /**
   * Update all, across every installation (WF-13; upstream's "Update All
   * Clients"): each is checked first, since only the selected one is
   * refreshed when its list is shown and another one's metadata may be
   * days old. No automatic update in the check: everything is updated
   * right after, as one run with one total. An unavailable installation is
   * skipped, not failed: its addons wait until its folder is back.
   */
  updateAllInstallations(): Promise<OperationResult[]> {
    return rememberSilentSources(() => this.#updateAllInstallations());
  }

  async #updateAllInstallations(): Promise<OperationResult[]> {
    // The run starts with its check, which can take minutes: a pause set during it counts.
    const pausedBefore = this.#pausedIn(this.service.installations.list());
    await this.#checkAll({ autoUpdate: false, manual: true });
    const reachable = await this.service.installations.reachable(this.service.installations.list());
    return this.#updateCandidates(reachable.flatMap((installation) => this.eligibleFor(installation)), pausedBefore);
  }

  /** The ids of these installations' addons whose automatic updates are paused now. */
  #pausedIn(installations: WowInstallation[]): Set<string> {
    return new Set(installations.flatMap((i) => this.service.addonsFor(i.id).filter(isAutoUpdatePaused).map((a) => a.id)));
  }

  /**
   * Update each candidate that still qualifies when its turn comes, as one
   * run. One paused since the run started is skipped (#576); one already
   * paused then (`pausedBefore`) is updated, like Update on its row.
   * Progress (addons.updateAllProgress) reports the total once, then a step
   * as each turn ends, whatever its outcome. A failed update never stops the
   * others.
   */
  async #updateCandidates(candidates: AddonRecord[], pausedBefore: ReadonlySet<string>): Promise<OperationResult[]> {
    const operations: OperationResult[] = [];
    const total = candidates.length;
    const report = (done: number) => {
      if (total === 0) {
        return;
      }
      this.events.updateAllProgress?.({
        done,
        total,
        failed: operations.filter((o) => o.status === "failed").length,
        addonName: candidates[done]?.name ?? null,
      });
    };
    report(0);
    for (const [index, candidate] of candidates.entries()) {
      const operation = await this.service.updateIfStill(
        candidate.id,
        (a) => updateStatus(a, this.registry).canUpdate && (!isAutoUpdatePaused(a) || pausedBefore.has(a.id)),
      );
      if (operation) {
        operations.push({ ...operation, addonName: candidate.name });
      }
      report(index + 1);
    }
    return operations;
  }

  /**
   * Updates waiting per installation that takes part in automatic checks
   * (Steam game-page section, BEYOND-05; the update toast), counted like
   * Update all (eligibleFor). Checked first when asked; otherwise from what
   * the last check found. An unavailable installation is left out: its
   * updates can't run until its folder is back. `failures`: the sources
   * the check couldn't ask (#398), empty without `refresh`.
   */
  async updateSummary(
    refresh = false,
    manual = false,
  ): Promise<{ installations: UpdateSummaryEntry[]; failures: SourceCheckFailure[] }> {
    const failures = refresh ? await this.checkAll({ manual }) : [];
    const reachable = await this.service.installations.reachable(this.service.installations.automatic());
    const installations = reachable.map((installation) => ({
      installationId: installation.id,
      displayName: installation.displayName,
      updates: this.eligibleFor(installation).length,
    }));
    return { installations, failures };
  }

  /**
   * Automatic update (WF-02): with the option on, update every candidate
   * (updateStatus.canAutoUpdate) in every installation that takes part in
   * automatic checks, one failure never stopping the rest. Runs after a
   * check, never on its own timer. Not while WoW is running (same /proc
   * check as the WTF restore): the files would change under a running
   * client. Records the outcome for Options and emits it for a toast.
   * Concurrent callers share one run. Null when off or when nothing was
   * waiting.
   */
  autoUpdate(detect: () => Promise<GameRunning> = detectGameRunning): Promise<AutoUpdateResult | null> {
    if (!this.store.settings.autoUpdate) {
      return Promise.resolve(null);
    }
    return this.#autoUpdating.run(() => this.#runAutoUpdate(detect));
  }

  async #runAutoUpdate(detect: () => Promise<GameRunning>): Promise<AutoUpdateResult | null> {
    const automatic = (installationId: string) => this.service.installations.automatic().some((i) => i.id === installationId);
    // An unavailable or recovery-required installation is refused (its addons are not candidates).
    const candidates = (await this.service.installations.reachable(this.service.installations.automatic()))
      .filter((i) => !this.service.recovery.required(i.id))
      .flatMap((installation) => this.service.addonsFor(installation.id).filter((a) => updateStatus(a, this.registry).canAutoUpdate));
    if (candidates.length === 0) {
      return null;
    }
    const result: AutoUpdateResult = { at: Date.now(), updated: [], failed: [], skipped: null };
    if ((await detect().catch(() => "unknown" as const)) === "running") {
      result.skipped = "WoW was running";
    } else {
      for (const addon of candidates) {
        const operation = await this.service.updateIfStill(
          addon.id,
          (a) => automatic(a.installationId) && updateStatus(a, this.registry).canAutoUpdate,
        );
        if (operation?.status === "updated") {
          result.updated.push(addon.name);
        } else if (operation?.status === "failed") {
          result.failed.push(addon.name);
        }
      }
    }
    this.store.updateSettings({ lastAutoUpdate: result });
    this.events.autoUpdated?.(result);
    return result;
  }
}
