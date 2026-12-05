/**
 * Getting an adopted card's Battle.net ready (GLOSSARY: Adopt; ADR 0025,
 * #422). On a machine that never ran the card's prefix, Proton and Wine
 * re-sync it at its first start: Proton's install folder in `config_info`,
 * the machine's `wine.inf` mtime in `.update-timestamp`. That took 12
 * minutes on a USB stick. Right after adopt, WoWDeck runs Proton's prefix
 * setup in the card's prefix through the prefix runner, so the wait happens
 * where the player sees why, not on a silent first Play.
 *
 * A setup that fails leaves the shortcut as it is: the first Play then
 * re-syncs as Steam would. A setup still going when the engine stops runs
 * again at the next engine start while the card is in, and is dropped while
 * it is out. The re-sync after a later Proton update is left to Steam.
 */

import type { CardGettingReady } from "../../api/contracts";
import { cardPrefix } from "./CardMarker";
import { log } from "./InstallCommon";
import type { PrefixRunner, RunOutcome } from "./PrefixRunner";

export interface CardReadyDeps {
  runner: Pick<PrefixRunner, "run">;
  /** This machine's records of cards and their shortcuts (StateStore installWowCards). */
  cards: { list(): { appId: number; mount: string; name?: string }[] };
  /** The shortcuts whose card's setup hasn't ended, kept across engine restarts (StateStore). */
  pending: { list(): number[]; set(appId: number, pending: boolean): void };
  /** Whether a folder can be reached now, bounded by a timeout (availabilityProbe). */
  reachable(path: string): Promise<boolean>;
  /** The cards getting ready changed (the `install.cardsGettingReady` event). */
  changed(cards: CardGettingReady[]): void;
}

export class CardReady {
  /** The setups this engine runs now: the shortcut and its card's name. */
  #running = new Map<number, string>();

  constructor(private deps: CardReadyDeps) {}

  /** install.cardsGettingReady (contracts.ts). */
  cards(): CardGettingReady[] {
    return [...this.#running].map(([appId, name]) => ({ appId, name }));
  }

  /** The card shortcut `appId` belongs to while it is getting ready; null otherwise. */
  of(appId: number): { name: string } | null {
    const name = this.#running.get(appId);
    return name === undefined ? null : { name };
  }

  /** Adopt recorded shortcut `appId` for the card at `mount`: get its Battle.net ready in the background. */
  start(appId: number, mount: string, name: string): void {
    if (this.#running.has(appId)) return;
    this.deps.pending.set(appId, true);
    this.#run(appId, mount, name);
  }

  /** Engine start: run again each setup an earlier engine left going, while its card is in. */
  async resume(): Promise<void> {
    for (const appId of this.deps.pending.list()) {
      const record = this.deps.cards.list().find((card) => card.appId === appId);
      if (!record?.name || !(await this.deps.reachable(cardPrefix(record.mount)))) {
        log({ cardReady: "dropped", appId });
        this.deps.pending.set(appId, false);
        continue;
      }
      if (!this.#running.has(appId)) this.#run(appId, record.mount, record.name);
    }
  }

  #run(appId: number, mount: string, name: string): void {
    this.#running.set(appId, name);
    log({ cardReady: "started", appId });
    this.deps.changed(this.cards());
    void this.deps.runner
      // Proton's own prefix setup, as #makePrefix runs it for a new prefix: `ver` itself does nothing.
      .run({ compatData: cardPrefix(mount), verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] })
      .catch((): RunOutcome => ({ status: "exited", code: -1 }))
      .then((outcome) => {
        const ready = outcome.status === "exited" && outcome.code === 0;
        log({ cardReady: ready ? "ready" : "failed", appId, outcome: outcome.status, ...(outcome.status === "exited" ? { code: outcome.code } : {}) });
        // Ended either way: a record that can't be saved must not keep Play waiting on the card.
        try {
          this.deps.pending.set(appId, false);
        } catch {
          log({ cardReady: "unsaved", appId });
        }
        this.#running.delete(appId);
        try {
          this.deps.changed(this.cards());
        } catch {
          log({ cardReady: "unannounced", appId });
        }
      });
  }
}
