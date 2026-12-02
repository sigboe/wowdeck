/**
 * The addon gate: AddonService's serialized change queue (replaces WowUp's
 * rxjs install queue), and the only holder of the writable records: a
 * change gets them by running a turn, so no record changes outside one.
 *
 * A turn names the installation it works in. The gate resolves it when the
 * turn comes (one removed since the request is NotFoundError) and applies
 * two guards before the turn's work runs, answering with the turn's
 * read-only fallback instead when it has one:
 *
 * - an unavailable installation (its folder can't be reached, GLOSSARY) is
 *   refused with InstallationUnavailableError. It goes first: while the
 *   folder is out, its recovery waits too (ADR 0006).
 * - a recovery-required installation (ADR 0006) is refused with
 *   RecoveryRequiredError.
 *
 * The way out of recovery (`recover`) is the one turn neither guard
 * touches; removing an installation (`remove`) skips the recovery guard
 * of an unavailable one.
 */

import type { WowInstallation } from "../models";
import type { InstallationService } from "../installation/InstallationService";
import type { AddonRecord, AddonRecordReader, AddonRecords } from "./AddonRecords";
import type { InstallationRecovery } from "./InstallationRecovery";

type Step<T> = T | Promise<T>;

export class AddonGate {
  #chain: Promise<unknown> = Promise.resolve();

  constructor(
    private records: AddonRecords,
    private installations: Pick<InstallationService, "require" | "availabilityOf" | "requireAvailable">,
    private recovery: Pick<InstallationRecovery, "require" | "required">,
  ) {}

  /**
   * A turn that changes one installation. `readOnly`, when given, answers
   * instead for an unavailable or recovery-required installation, with the
   * records it may only read (the list's stored records, a skipped follow-up).
   */
  change<T>(
    installationId: string,
    fn: (records: AddonRecords, installation: WowInstallation) => Step<T>,
    readOnly?: (records: AddonRecordReader, installation: WowInstallation) => Step<T>,
  ): Promise<T> {
    return this.#turn(async () => {
      const installation = this.installations.require(installationId);
      if (readOnly && (!(await this.#reachable(installation)) || this.recovery.required(installation.id))) {
        return readOnly(this.records, installation);
      }
      await this.installations.requireAvailable(installation);
      this.recovery.require(installation);
      return fn(this.records, installation);
    });
  }

  /** A turn that changes one addon: its record and its installation, guarded as `change`. */
  changeAddon<T>(
    addonId: string,
    fn: (records: AddonRecords, addon: AddonRecord, installation: WowInstallation) => Step<T>,
  ): Promise<T> {
    return this.#turn(async () => {
      const addon = this.records.require(addonId);
      const installation = this.installations.require(addon.installationId);
      await this.installations.requireAvailable(installation);
      this.recovery.require(installation);
      return fn(this.records, addon, installation);
    });
  }

  /**
   * Removing an installation: refused while it is recovery required, unless
   * it is unavailable. Then only WoWDeck's records go, and any recovery
   * information stays as it is (ADR 0006).
   */
  remove<T>(installationId: string, fn: (records: AddonRecords, installation: WowInstallation) => Step<T>): Promise<T> {
    return this.#turn(async () => {
      const installation = this.installations.require(installationId);
      if (await this.#reachable(installation)) {
        this.recovery.require(installation);
      }
      return fn(this.records, installation);
    });
  }

  /**
   * Retry recovery and Verify recovery: the turns that act on a
   * recovery-required installation. Refused while its folder can't be
   * reached, before anything reads the folder (whose checks don't time out
   * on a dead mount); the recovery information stays for when it's back.
   */
  recover<T>(installationId: string, fn: (records: AddonRecords, installation: WowInstallation) => Step<T>): Promise<T> {
    return this.#turn(async () => {
      const installation = this.installations.require(installationId);
      await this.installations.requireAvailable(installation);
      return fn(this.records, installation);
    });
  }

  /** Whether the installation's folder can be reached now. */
  async #reachable(installation: WowInstallation): Promise<boolean> {
    return (await this.installations.availabilityOf(installation)) === "available";
  }

  #turn<T>(fn: () => Step<T>): Promise<T> {
    const next = this.#chain.then(fn, fn);
    this.#chain = next.catch(() => {});
    return next;
  }
}
