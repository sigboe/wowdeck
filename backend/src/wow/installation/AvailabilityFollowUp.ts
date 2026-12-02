/**
 * What an installation's availability flip starts (GLOSSARY: Unavailable
 * installation, #377): the list announced (installations.changed) once per
 * change in what it says about availability, however many installations
 * flipped together, and the work a returning folder makes up for.
 */

import type { Installation, InstallationAvailability } from "../../api/contracts";
import type { WowInstallation } from "../models";

export interface AvailabilityFollowUpDeps {
  /** The list as installations.list answers it. */
  listed(): Promise<Installation[]>;
  /** Send the list (installations.changed). */
  announce(installations: Installation[]): void;
  /** The work a folder's return makes up for: what was skipped while it was out. */
  catchUp(installation: WowInstallation): Promise<void>;
}

export class AvailabilityFollowUp {
  #announcing: Promise<void> | undefined;
  #announceAgain = false;
  /** What the last announcement said about availability. */
  #announced = "";
  readonly #catchingUp = new Set<Promise<void>>();

  constructor(private deps: AvailabilityFollowUpDeps) {}

  /** An installation's availability flipped (InstallationService.availabilityListeners). */
  flipped(installation: WowInstallation, availability: InstallationAvailability): void {
    void this.#announce();
    if (availability === "available") {
      const caughtUp: Promise<void> = this.deps.catchUp(installation)
        .catch((err: unknown) => console.error(`[installations] catching up ${installation.displayName} failed: ${String(err)}`))
        .finally(() => this.#catchingUp.delete(caughtUp));
      this.#catchingUp.add(caughtUp);
    }
  }

  /** Wait for what the flips so far started: the announcement and each catch-up. */
  async settled(): Promise<void> {
    await Promise.all([this.#announcing, ...this.#catchingUp]);
  }

  /**
   * Announce what the list says now. A flip while an announcement runs
   * asks it for one more read; the loop clears its slot in the same step
   * that finds no read asked for, so no flip lands in between unread.
   */
  #announce(): Promise<void> {
    this.#announceAgain = true;
    this.#announcing ??= this.#announceLoop();
    return this.#announcing;
  }

  async #announceLoop(): Promise<void> {
    try {
      while (this.#announceAgain) {
        this.#announceAgain = false;
        try {
          const installations = await this.deps.listed();
          const shown = installations.map((i) => `${i.id}:${i.availability}`).join(",");
          if (shown !== this.#announced) {
            this.#announced = shown;
            this.deps.announce(installations);
          }
        } catch (err) {
          console.error(`[installations] couldn't announce an availability change: ${String(err)}`);
        }
      }
    } finally {
      this.#announcing = undefined;
    }
  }
}
