/**
 * Startup recovery of each installation's WTF folder (project-owned): what
 * an interrupted backup or restore left behind (WtfBackupService.recover)
 * is healed once per engine start, in every installation whose folder can
 * be reached. One whose folder is out (GLOSSARY: Unavailable installation)
 * is healed when it's back, before a WTF job can act on it.
 */

import type { WowInstallation } from "../models";

export interface WtfStartupRecoveryDeps {
  /** Heal one installation's WTF folder; false when a WTF job held the slot and nothing was done. */
  recover(installation: WowInstallation): Promise<boolean>;
  /** The ones of these installations whose folders can be reached now. */
  reachable(installations: WowInstallation[]): Promise<WowInstallation[]>;
  /** Whether a WTF job holds the slot now; one that does refuses any other job. */
  busy(): boolean;
}

export class WtfStartupRecovery {
  /**
   * Installations whose startup recovery hasn't run yet: their folder was
   * out, or another installation's WTF job held the slot when it was tried.
   */
  readonly #waiting = new Map<string, WowInstallation>();
  readonly #running = new Map<string, Promise<boolean>>();

  constructor(private deps: WtfStartupRecoveryDeps) {}

  /** At startup: heal every installation that can be reached; the rest wait for their folder. */
  async atStartup(installations: WowInstallation[]): Promise<void> {
    const reachable = new Set(await this.deps.reachable(installations));
    for (const installation of installations) {
      if (reachable.has(installation)) {
        await this.#run(installation);
      } else {
        this.#waiting.set(installation.id, installation);
      }
    }
  }

  /**
   * The installation's folder is back: its startup recovery, when it
   * waited for it. Starts in the same step as the call, so a WTF job that
   * asks `ready` afterwards waits for it.
   */
  resume(installation: WowInstallation): Promise<void> {
    return this.#waiting.delete(installation.id)
      ? this.#run(installation).then(() => {})
      : this.#settled(installation.id);
  }

  /**
   * Before a WTF job acts on the installation's folder, which the caller
   * found reachable: its recovery when one runs, or the one still owed.
   * Resolves once it's done, or while a job holds the slot (that job
   * refuses the caller's); an attempt held off by a job that has ended
   * since is tried again.
   */
  async ready(installationId: string): Promise<void> {
    for (;;) {
      await this.#settled(installationId);
      const waiting = this.#waiting.get(installationId);
      if (!waiting) return;
      this.#waiting.delete(installationId);
      if (!(await this.#run(waiting)) && this.deps.busy()) return;
    }
  }

  /**
   * A WTF job ended: the recoveries it held off run now, in the
   * installations whose folders can still be reached. Waits for attempts
   * still running first: one the job held off is owed again only after.
   */
  async jobEnded(): Promise<void> {
    await Promise.all([...this.#running.keys()].map((id) => this.#settled(id)));
    const held = [...this.#waiting.values()];
    if (held.length === 0) return;
    for (const installation of await this.deps.reachable(held)) {
      if (this.#waiting.delete(installation.id)) {
        await this.#run(installation);
      }
    }
  }

  async #settled(installationId: string): Promise<void> {
    for (let run = this.#running.get(installationId); run; run = this.#running.get(installationId)) {
      await run.catch(() => false);
    }
  }

  /** One attempt; false when a job held the slot, and the recovery is owed again. */
  #run(installation: WowInstallation): Promise<boolean> {
    const run = this.deps
      .recover(installation)
      .then((done) => {
        if (!done) this.#waiting.set(installation.id, installation);
        return done;
      })
      .finally(() => this.#running.delete(installation.id));
    this.#running.set(installation.id, run);
    return run;
  }
}
