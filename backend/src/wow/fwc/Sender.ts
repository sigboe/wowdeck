/**
 * WoWDeck sending the player's scans to the pipe (project-owned, adapted
 * from ForeverWowCraft-Helper v1.8.12, fwchelper/cli.py: watch, send_once,
 * _send_each, retry_wait, and fwchelper/fresh.py: write, known, learn, MIT).
 * See docs/foreverwowcraft-provenance.md.
 *
 * While the ForeverWowCraft source is on, every Forever installation's saved
 * files are watched (the TradeSkillMaster Ledger's folder watch, waiting
 * 1.5 s after a save settles). Then each reachable installation with the
 * scanner has its newest saved file read, and every auction house in it not
 * sent already (upstream's mark, kept in sent.json) goes up, unless the pipe
 * would find it not needed (Fresh.lua). Turning the source on sends what
 * the file holds and wasn't sent (the backlog). Turning it off stops the
 * watches and timers at once.
 *
 * A refused scan or a pipe out of reach is tried again after 30 s, then
 * twice as long each time up to 15 minutes. A 429 is waited out for its
 * Retry-After, and the scan goes with the next save after that.
 *
 * Changes from upstream: a folder watch instead of a 2 s poll; every Forever
 * installation, each with its own sent marks and Fresh.lua under one
 * identity; a 429 stops the round, so nothing else is sent during the wait;
 * a document the pipe's validator would refuse isn't sent.
 */
import { join } from "node:path";
import type { ForeverWowCraftScans, ForeverWowCraftScansHouse } from "../../api/contracts";
import { readFile } from "../fs/disk";
import { isDirectory, writeFileAtomic } from "../fs/safe-fs";
import { getAddonsPath } from "../installation/InstallationDetector";
import type { WowInstallation } from "../models";
import { watchSavedFiles, type LedgerWatchOptions, type SavedFileWatch } from "../tsm/LedgerWatch";
import { SavedVariablesReader, savedVariables } from "../tsm/SavedVariables";
import type { Clock } from "../utils/clock";
import { FRESH_GLOBAL, freshText, freshWindow, known, learn, notNeeded, type FreshTold } from "./fresh";
import { NotNeeded, NotSent, PipeError, TooSoon, type Pipe } from "./pipe";
import { FWC_PLANS_FOLDER, keptDir } from "./plansLibrary";
import { savedDb, savedFiles } from "./savedFile";
import { attributedRealm, checkScan, datasetName, datasetsByNewest, mark, scanDocument } from "./scan";

/** Seconds before the first retry, and the most a retry waits (settings.RETRY_FIRST, RETRY_MAX). */
const RETRY_FIRST = 30;
const RETRY_MAX = 900;
/** The global a test fixture's saved file holds: its scans never go to the project's pipe. */
const FIXTURE_GLOBAL = "WOWDECK_FIXTURE";

/** The scanner's saved files, a game's save settled after 1.5 s (upstream's pause before reading). */
export const SCANNER_WATCH: SavedFileWatch = {
  files: (name) => name === "ForeverWowCraftScanner.lua" || name === "ForeverCraftScanner.lua",
  quietMs: 1500,
  component: "foreverwowcraft-watch",
};

const NO_SCANS: ForeverWowCraftScans = { houses: [], waiting: null };

export interface SenderDeps {
  pipe: Pipe;
  /** What the documents say sent them: "WoWDeck <version> (Steam Deck)". */
  helper: string;
  /** The kept files' root, `<plugin data>/foreverwowcraft`. */
  root: string;
  clock: Clock;
  /** Epoch milliseconds. */
  now: () => number;
  /** Whether the ForeverWowCraft source is usable (on, with consent). */
  on: () => boolean;
  /** Every Forever installation: each one's saved files are watched. */
  forever: () => WowInstallation[];
  /** The installations to send from now: reachable, with the scanner. */
  served: () => Promise<WowInstallation[]>;
  reachable: (installation: WowInstallation) => Promise<boolean>;
  /** Something the Scanner view shows moved. */
  changed: () => void;
  savedVariables?: SavedVariablesReader;
  /** The watch's folder subscriptions and game check (tests); its clock is `clock`. */
  watch?: Omit<LedgerWatchOptions, "clock" | "reachable">;
}

type Outcome =
  | { result: "clean" }
  | { result: "stopped" }
  | { result: "failed"; reason: "unreachable" | "refused" }
  | { result: "tooSoon"; reason: "tooSoon" };

const log = (fields: Record<string, unknown>) => console.error(JSON.stringify({ component: "foreverwowcraft", ...fields }));
async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export class ScanSender {
  readonly #watches = new Map<string, { location: string; close: () => void }>();
  #timer: unknown;
  #sending: Promise<void> | null = null;
  #again = false;
  /** Bumped when the source goes off: a round of an older generation stops before its next request. */
  #generation = 0;
  /** Refusals or failures in a row, for the retry's wait. */
  #failures = 0;
  /** Epoch ms before which nothing goes to the pipe (a backoff or a 429's Retry-After). */
  #holdUntil = 0;
  /** Reads WoWDeck's own Fresh.lua, apart from the shared reader's cache. */
  readonly #freshReader = new SavedVariablesReader({ entries: 4 });

  constructor(private deps: SenderDeps) {}

  /** Follow the source: on, watch every Forever installation and send the backlog; off, stop everything. */
  sync(): void {
    if (!this.deps.on()) {
      this.#generation++;
      for (const watch of this.#watches.values()) watch.close();
      this.#watches.clear();
      if (this.#timer !== undefined) this.deps.clock.clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#failures = 0;
      return;
    }
    const forever = this.deps.forever();
    for (const [id, watch] of this.#watches) {
      if (!forever.some((i) => i.id === id && i.location === watch.location)) {
        watch.close();
        this.#watches.delete(id);
      }
    }
    for (const installation of forever) {
      if (this.#watches.has(installation.id)) continue;
      const close = watchSavedFiles(installation, () => this.#soon(), SCANNER_WATCH, {
        ...this.deps.watch,
        clock: this.deps.clock,
        reachable: () => this.deps.reachable(installation),
      });
      this.#watches.set(installation.id, { location: installation.location, close });
    }
    this.#soon();
  }

  /** Resolves once no round is sending. */
  async settled(): Promise<void> {
    while (this.#sending) await this.#sending;
  }

  /** An installation's scans, as the Scanner view and diagnostics show them. */
  async scans(installationId: string): Promise<ForeverWowCraftScans> {
    return (await readJson<ForeverWowCraftScans>(this.#scansFile(installationId))) ?? NO_SCANS;
  }

  /** Send what isn't sent yet: now, or once a wait the pipe asked for is over. */
  soon(): void {
    this.#soon();
  }

  /** Send soon: now, or once a wait the pipe asked for is over. */
  #soon(): void {
    if (!this.deps.on()) return;
    if (this.#sending) {
      this.#again = true;
      return;
    }
    if (this.#timer === undefined) this.#schedule(Math.max(0, this.#holdUntil - this.deps.now()));
  }

  #schedule(ms: number): void {
    if (this.#timer !== undefined) this.deps.clock.clearTimeout(this.#timer);
    this.#timer = this.deps.clock.setTimeout(() => this.#run(), ms);
  }

  async #run(): Promise<void> {
    this.#timer = undefined;
    this.#again = false;
    const round = this.#round(this.#generation).catch((err) => log({ send: "failed", error: String(err) }));
    this.#sending = round;
    await round;
    this.#sending = null;
    if (this.#again && this.deps.on() && this.#timer === undefined) {
      this.#schedule(Math.max(0, this.#holdUntil - this.deps.now()));
    }
    this.#again = false;
  }

  async #round(generation: number): Promise<void> {
    const stopped = () => generation !== this.#generation || !this.deps.on();
    if (this.deps.now() < this.#holdUntil) return;
    const waiting: [WowInstallation, "unreachable" | "refused" | "tooSoon"][] = [];
    const clean: WowInstallation[] = [];
    let failed = false;
    try {
      for (const installation of await this.deps.served()) {
        if (stopped()) return;
        const outcome = await this.#sendFor(installation, stopped);
        if (outcome.result === "stopped") return;
        if (outcome.result === "clean") {
          clean.push(installation);
          continue;
        }
        waiting.push([installation, outcome.reason]);
        if (outcome.result === "failed") failed = true;
        // A wait the pipe asked for, or a pipe out of reach: nothing more this round.
        if (outcome.result === "tooSoon" || outcome.reason === "unreachable") break;
      }
      let retryAt = this.#holdUntil;
      if (failed) {
        this.#failures++;
        const wait = Math.min(RETRY_FIRST * 2 ** (this.#failures - 1), RETRY_MAX) * 1000;
        retryAt = this.#holdUntil = this.deps.now() + wait;
        log({ send: "retry", inSeconds: wait / 1000 });
        this.#schedule(wait);
      } else if (!waiting.length) {
        this.#failures = 0;
      }
      for (const installation of clean) await this.#saveScans(installation.id, (s) => (s.waiting ? { ...s, waiting: null } : s));
      for (const [installation, reason] of waiting) {
        await this.#saveScans(installation.id, (s) => ({ ...s, waiting: { reason, since: s.waiting?.since ?? this.deps.now(), retryAt } }));
      }
    } finally {
      this.deps.changed();
    }
  }

  /** Send what one installation's newest saved file holds and wasn't sent. */
  async #sendFor(installation: WowInstallation, stopped: () => boolean): Promise<Outcome> {
    const [path] = await savedFiles(installation);
    if (!path) return { result: "clean" };
    const reader = this.deps.savedVariables ?? savedVariables;
    const read = reader.read(path);
    if (read.status !== "ok") return { result: "clean" };
    const fixture = FIXTURE_GLOBAL in read.globals;
    const db = savedDb(path, reader);
    const held = datasetsByNewest(db);
    const whose = held.some(([realm]) => !realm) ? attributedRealm(db) : null;
    const kept = keptDir(this.deps.root, installation.id);
    const sentFile = join(kept, "sent.json");
    const sent = (await readJson<Record<string, string>>(sentFile)) ?? {};
    const seconds = () => Math.floor(this.deps.now() / 1000);
    let fresh = this.#known(installation);
    let outcome: Outcome = { result: "clean" };
    const note = async (key: string, value: string) => {
      sent[key] = value;
      await writeFileAtomic(sentFile, JSON.stringify(sent));
    };
    const learnt = async (realm: string, faction: string, newest: unknown, window: number | null) => {
      const told = learn(fresh, realm, faction, newest, window, seconds());
      if (told) {
        fresh = told;
        await this.#writeFresh(installation, told);
      }
    };

    for (const [realm, faction] of held) {
      if (!realm && !whose) {
        // Saved while the game named no realm, and the file can't say whose: the addon files it later.
        continue;
      }
      const doc = scanDocument(db, realm, faction, this.deps.helper, realm ? null : whose);
      if (!doc || !Object.keys(doc.items).length) continue;
      const digest = mark(doc);
      const key = datasetName(doc.realm, doc.faction) + (realm ? "" : " [saved with no realm]");
      if (sent[key] === digest) continue;
      const problem = checkScan(doc);
      if (problem) {
        log({ installationId: installation.id, scan: "unusable", reason: problem });
        await this.#house(installation.id, doc.realm, doc.faction, "refused");
        continue;
      }
      // The freshness gate: a house the pipe holds a fresh scan of needs none.
      if (notNeeded(fresh, doc.realm, doc.faction, doc.scanned_at)) {
        await note(key, digest);
        await this.#house(installation.id, doc.realm, doc.faction, "notNeeded");
        continue;
      }
      if (stopped()) return { result: "stopped" };
      try {
        const answer = await this.deps.pipe.sendScan(doc, fixture);
        await note(key, digest);
        if (typeof answer.new === "boolean") await learnt(doc.realm, doc.faction, Math.min(doc.scanned_at, seconds()), null);
        await this.#house(installation.id, doc.realm, doc.faction, "taken");
        log({ installationId: installation.id, scan: "taken", items: Object.keys(doc.items).length });
      } catch (err) {
        if (err instanceof NotSent) {
          log({ installationId: installation.id, scan: "not sent", reason: err.message });
          return { result: "stopped" };
        }
        if (err instanceof TooSoon) {
          this.#holdUntil = this.deps.now() + err.wait * 1000;
          log({ installationId: installation.id, scan: "too soon", waitSeconds: err.wait });
          return { result: "tooSoon", reason: "tooSoon" };
        }
        if (err instanceof NotNeeded) {
          await learnt(doc.realm, doc.faction, err.newest, freshWindow(err.newest, err.wantedFrom));
          await note(key, digest);
          await this.#house(installation.id, doc.realm, doc.faction, "notNeeded");
          continue;
        }
        if (!(err instanceof PipeError)) throw err;
        log({ installationId: installation.id, scan: err.kind, reason: err.message });
        if (err.kind === "refused") await this.#house(installation.id, doc.realm, doc.faction, "refused");
        // Out of reach: the other houses would be too, so the round stops here.
        if (err.kind === "unreachable") return { result: "failed", reason: "unreachable" };
        outcome = { result: "failed", reason: err.kind };
      }
    }
    return outcome;
  }

  /** What this installation's kept Fresh.lua says. */
  #known(installation: WowInstallation): FreshTold | null {
    const read = this.#freshReader.read(join(keptDir(this.deps.root, installation.id), "Fresh.lua"));
    return read.status === "ok" ? known(read.globals[FRESH_GLOBAL], Math.floor(this.deps.now() / 1000)) : null;
  }

  /** Fresh.lua: WoWDeck's kept copy, and the Plans library's when it is there. */
  async #writeFresh(installation: WowInstallation, told: FreshTold): Promise<void> {
    const text = freshText(told, Math.floor(this.deps.now() / 1000));
    await writeFileAtomic(join(keptDir(this.deps.root, installation.id), "Fresh.lua"), text);
    const library = join(getAddonsPath(installation), FWC_PLANS_FOLDER);
    if (await isDirectory(library)) await writeFileAtomic(join(library, "Fresh.lua"), text);
  }

  async #house(installationId: string, realm: string, faction: string, outcome: ForeverWowCraftScansHouse["outcome"]): Promise<void> {
    const at = this.deps.now();
    await this.#saveScans(installationId, (s) => ({
      ...s,
      houses: [...s.houses.filter((h) => h.realm !== realm || h.faction !== faction), { realm, faction, at, outcome }],
    }));
  }

  #scansFile(installationId: string): string {
    return join(keptDir(this.deps.root, installationId), "scans.json");
  }

  async #saveScans(installationId: string, change: (scans: ForeverWowCraftScans) => ForeverWowCraftScans): Promise<void> {
    const before = await this.scans(installationId);
    const after = change(before);
    if (after !== before) await writeFileAtomic(this.#scansFile(installationId), JSON.stringify(after));
  }
}
