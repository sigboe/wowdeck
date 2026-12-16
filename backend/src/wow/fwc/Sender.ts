/**
 * WoWDeck sending the player's scans and sightings to the pipe, and writing
 * the lists it serves into Queue.lua (project-owned, adapted from
 * ForeverWowCraft-Helper v1.8.12, fwchelper/cli.py: watch, send_once,
 * _send_each, retry_wait, send_vendors_once, lists, daily_lists, and
 * fwchelper/fresh.py: write, known, learn, MIT).
 * See docs/foreverwowcraft-provenance.md.
 *
 * While the ForeverWowCraft source is on, every Forever installation's saved
 * files are watched (the TradeSkillMaster Ledger's folder watch, waiting
 * 1.5 s after a save settles). Then each reachable installation with the
 * scanner has its newest saved file read, and every auction house in it not
 * sent already (upstream's mark, kept in sent.json) goes up, unless the pipe
 * would find it not needed (Fresh.lua). Turning the source on sends what
 * the file holds and wasn't sent (the backlog). Every 600 s the sightings
 * (sightings.ts) go up when they changed, and once a day the lists to scan
 * (lists.ts) are fetched into Queue.lua. Turning the source off stops the
 * watches and timers at once.
 *
 * A refused scan or sighting, or a pipe out of reach, is tried again after
 * 30 s, then twice as long each time up to 15 minutes. A 429 is waited out
 * for its Retry-After, and the scan goes with the next save after that.
 *
 * Changes from upstream: a folder watch instead of a 2 s poll; every Forever
 * installation, each with its own sent marks, Fresh.lua and Queue.lua under
 * one identity; a 429 stops the round, so nothing else is sent during the
 * wait; a document the pipe's validator would refuse isn't sent; the lists
 * are read with the identity an upload got and never register, and are
 * fetched once a day while the source is on rather than when the helper
 * starts; a failed sighting or lists fetch waits as a failed scan does.
 */
import { join } from "node:path";
import type { ForeverWowCraftScans, ForeverWowCraftScansHouse, ForeverWowCraftShared } from "../../api/contracts";
import { isDirectory, writeFileAtomic } from "../fs/safe-fs";
import { getAddonsPath } from "../installation/InstallationDetector";
import type { WowInstallation } from "../models";
import { watchSavedFiles, type LedgerWatchOptions, type SavedFileWatch } from "../tsm/LedgerWatch";
import { SavedVariablesReader, savedVariables } from "../tsm/SavedVariables";
import type { Clock } from "../utils/clock";
import { FRESH_GLOBAL, freshText, freshWindow, known, learn, notNeeded, type FreshTold } from "./fresh";
import { NotNeeded, NotSent, PipeError, TooSoon, type Pipe } from "./pipe";
import { FWC_PLANS_FOLDER, keptDir } from "./plansLibrary";
import { checkLists, queueOf, queueText } from "./lists";
import { savedDb, savedFiles } from "./savedFile";
import { attributedRealm, checkScan, datasetName, datasetsByNewest, mark, scanDocument } from "./scan";
import { SIGHTINGS_SENT, checkSightings, markSightings, sightingsDocument } from "./sightings";
import { log, readJson } from "./kept";

/** Seconds before the first retry, and the most a retry waits (settings.RETRY_FIRST, RETRY_MAX). */
const RETRY_FIRST = 30;
const RETRY_MAX = 900;
/** Seconds between looks at the sightings (settings.VENDORS_EVERY). */
const CHECK_EVERY = 600;
/** Seconds the lists are kept before they are fetched again (settings.LISTS_EVERY). */
const LISTS_EVERY = 86_400;
/** The global a test fixture's saved file holds: its scans never go to the project's pipe. */
const FIXTURE_GLOBAL = "WOWDECK_FIXTURE";

/** The scanner's saved files, a game's save settled after 1.5 s (upstream's pause before reading). */
export const SCANNER_WATCH: SavedFileWatch = {
  files: (name) => name === "ForeverWowCraftScanner.lua" || name === "ForeverCraftScanner.lua",
  quietMs: 1500,
  component: "foreverwowcraft-watch",
};

const NO_SHARED: ForeverWowCraftShared = { scans: 0, prices: 0, places: 0 };
const NO_SCANS: ForeverWowCraftScans = { houses: [], waiting: null, shared: NO_SHARED };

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
/** How the look at the sightings and lists went. */
type Checked = "clean" | "stopped" | "failed" | "tooSoon";


export class ScanSender {
  readonly #watches = new Map<string, { location: string; close: () => void }>();
  #timer: unknown;
  /** Epoch ms the timer is set for. */
  #timerAt = 0;
  #sending: Promise<void> | null = null;
  /** A save, the backlog or a retry asks for the scans to be sent at the next round. */
  #wantScans = false;
  /** Epoch ms from which the next look at the sightings and lists is due (0: at the next round). */
  #checkDue = 0;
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
      this.#wantScans = false;
      this.#checkDue = 0;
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
    const kept = await readJson<Partial<ForeverWowCraftScans>>(this.#scansFile(installationId));
    // A file from before the totals were counted has none: they start at 0.
    return kept ? { ...NO_SCANS, ...kept, shared: { ...NO_SHARED, ...kept.shared } } : NO_SCANS;
  }

  /**
   * The scanner came: send what isn't sent yet and look at the sightings and
   * lists, now or once a wait the pipe asked for is over.
   */
  soon(): void {
    this.#checkDue = 0;
    this.#soon();
  }

  /** Send soon: now, or once a wait the pipe asked for is over. */
  #soon(): void {
    if (!this.deps.on()) return;
    this.#wantScans = true;
    if (!this.#sending) this.#wake(Math.max(this.deps.now(), this.#holdUntil));
  }

  /** Have a round run at `at` (epoch ms), unless one is set to run sooner. */
  #wake(at: number): void {
    if (this.#timer !== undefined) {
      if (this.#timerAt <= at) return;
      this.deps.clock.clearTimeout(this.#timer);
    }
    const ms = Math.max(0, at - this.deps.now());
    this.#timerAt = this.deps.now() + ms;
    this.#timer = this.deps.clock.setTimeout(() => this.#run(), ms);
  }

  async #run(): Promise<void> {
    this.#timer = undefined;
    const round = this.#round(this.#generation).catch((err) => log({ send: "failed", error: String(err) }));
    this.#sending = round;
    await round;
    this.#sending = null;
    if (!this.deps.on()) return;
    // Scans asked for (a save meanwhile, a retry) go as soon as the pipe may be asked; else the next look.
    this.#wake(Math.max(this.#wantScans ? this.deps.now() : this.#checkDue, this.#holdUntil));
  }

  /**
   * One round: the scans when asked for, then, every 600 s, the sightings and
   * the lists. A refusal or failure of either waits 30 s, then twice as long
   * each time up to 15 minutes.
   */
  async #round(generation: number): Promise<void> {
    const stopped = () => generation !== this.#generation || !this.deps.on();
    if (this.deps.now() < this.#holdUntil) return;
    const scans = this.#wantScans;
    this.#wantScans = false;
    const waiting: [WowInstallation, "unreachable" | "refused" | "tooSoon"][] = [];
    const clean: WowInstallation[] = [];
    let failed = false;
    let halted = false;
    try {
      for (const installation of scans ? await this.deps.served() : []) {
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
        if (outcome.result === "tooSoon" || outcome.reason === "unreachable") {
          halted = true;
          break;
        }
      }
      // Scans that failed go again with the retry.
      if (failed) this.#wantScans = true;
      let checked: Checked | null = null;
      if (!halted && this.deps.now() >= this.#checkDue) {
        checked = await this.#check(stopped);
        if (checked === "stopped") return;
        if (checked === "failed") failed = true;
        // A look that failed or must wait stays due: it goes again with the retry, or once the wait is over.
        if (checked === "clean") this.#checkDue = this.deps.now() + CHECK_EVERY * 1000;
      }
      let retryAt = this.#holdUntil;
      if (failed) {
        this.#failures++;
        const wait = Math.min(RETRY_FIRST * 2 ** (this.#failures - 1), RETRY_MAX) * 1000;
        retryAt = this.#holdUntil = this.deps.now() + wait;
        log({ send: "retry", inSeconds: wait / 1000 });
      } else if (!waiting.length && checked !== "tooSoon") {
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

  /**
   * The look every 600 s: each installation's sightings, sent when they
   * changed, then the lists when a day has passed since they were fetched.
   */
  async #check(stopped: () => boolean): Promise<Checked> {
    const served = await this.deps.served();
    let outcome: Checked = "clean";
    for (const installation of served) {
      if (stopped()) return "stopped";
      const sent = await this.#sightingsFor(installation, stopped);
      if (sent === "stopped" || sent === "tooSoon") return sent;
      // Out of reach: the lists would be too.
      if (sent === "unreachable") return "failed";
      if (sent === "refused") outcome = "failed";
    }
    if (stopped()) return "stopped";
    const fetched = await this.#lists(served);
    if (fetched === "tooSoon") return fetched;
    return fetched === "clean" ? outcome : "failed";
  }

  /** Send one installation's sightings when they changed since they were last sent (upstream `send_vendors_once`). */
  async #sightingsFor(
    installation: WowInstallation,
    stopped: () => boolean,
  ): Promise<"clean" | "stopped" | "tooSoon" | "unreachable" | "refused"> {
    const [path] = await savedFiles(installation);
    if (!path) return "clean";
    const reader = this.deps.savedVariables ?? savedVariables;
    const read = reader.read(path);
    if (read.status !== "ok") return "clean";
    // Recipe colours alone are no document at the pipe: they wait, unsaid.
    const made = sightingsDocument(savedDb(path, reader), this.deps.helper);
    if (!made) return "clean";
    const sentFile = join(keptDir(this.deps.root, installation.id), "sent.json");
    const digest = markSightings(made.doc);
    if ((await readJson<Record<string, string>>(sentFile))?.[SIGHTINGS_SENT] === digest) return "clean";
    const problem = checkSightings(made.doc);
    if (problem) {
      log({ installationId: installation.id, sightings: "unusable", reason: problem });
      return "clean";
    }
    if (made.dropped) log({ installationId: installation.id, sightings: "recipe colours left out", reason: made.dropped });
    if (stopped()) return "stopped";
    try {
      await this.deps.pipe.sendSightings(made.doc, FIXTURE_GLOBAL in read.globals);
    } catch (err) {
      const why = this.#notThrough(err, "sightings", { installationId: installation.id });
      // The guard said no: they wait for the next look, as the lists do (no round at once, again and again).
      return why === "notSent" ? "clean" : why;
    }
    const sent = (await readJson<Record<string, string>>(sentFile)) ?? {};
    await writeFileAtomic(sentFile, JSON.stringify({ ...sent, [SIGHTINGS_SENT]: digest }));
    const places = Object.keys(made.doc.vendors).length + Object.keys(made.doc.trainers).length;
    await this.#saveScans(installation.id, (s) => ({ ...s, shared: { ...s.shared, places } }));
    log({ installationId: installation.id, sightings: "sent", vendors: Object.keys(made.doc.vendors).length });
    return "clean";
  }

  /**
   * The lists to scan, at most once a day, into each installation's Queue.lua
   * (upstream `daily_lists`). Read with the identity an upload got: without
   * one they wait. A 404 (no lists set) or a document that isn't lists leaves
   * Queue.lua as it is.
   */
  async #lists(served: WowInstallation[]): Promise<"clean" | "tooSoon" | "failed"> {
    if (!served.length || !this.deps.pipe.hasIdentity()) return "clean";
    const lookedFile = join(this.deps.root, "looked.json");
    const looked = (await readJson<Record<string, unknown>>(lookedFile)) ?? {};
    const seconds = Math.floor(this.deps.now() / 1000);
    const since = seconds - (typeof looked.lists === "number" ? looked.lists : 0);
    // A time ahead of the clock (the clock was set back) is no reason to wait.
    if (since >= 0 && since < LISTS_EVERY) return "clean";
    let doc: unknown;
    try {
      doc = await this.deps.pipe.lists();
    } catch (err) {
      const why = this.#notThrough(err, "lists");
      return why === "notSent" ? "clean" : why === "tooSoon" ? why : "failed";
    }
    await writeFileAtomic(lookedFile, JSON.stringify({ ...looked, lists: seconds }));
    if (doc === null) {
      log({ lists: "none set" });
      return "clean";
    }
    const problem = checkLists(doc);
    if (problem) {
      log({ lists: "unusable", reason: problem });
      return "clean";
    }
    const text = queueText(queueOf(doc));
    for (const installation of served) {
      await writeFileAtomic(join(keptDir(this.deps.root, installation.id), "Queue.lua"), text);
      const library = join(getAddonsPath(installation), FWC_PLANS_FOLDER);
      if (await isDirectory(library)) await writeFileAtomic(join(library, "Queue.lua"), text);
    }
    log({ lists: "written", count: Object.keys(queueOf(doc)).length });
    return "clean";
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
        await this.#house(installation.id, doc.realm, doc.faction, "taken", Object.keys(doc.items).length);
        log({ installationId: installation.id, scan: "taken", items: Object.keys(doc.items).length });
      } catch (err) {
        if (err instanceof NotNeeded) {
          await learnt(doc.realm, doc.faction, err.newest, freshWindow(err.newest, err.wantedFrom));
          await note(key, digest);
          await this.#house(installation.id, doc.realm, doc.faction, "notNeeded");
          continue;
        }
        const why = this.#notThrough(err, "scan", { installationId: installation.id });
        if (why === "notSent") return { result: "stopped" };
        if (why === "tooSoon") return { result: "tooSoon", reason: why };
        if (why === "refused") await this.#house(installation.id, doc.realm, doc.faction, "refused");
        // Out of reach: the other houses would be too, so the round stops here.
        if (why === "unreachable") return { result: "failed", reason: why };
        outcome = { result: "failed", reason: why };
      }
    }
    return outcome;
  }

  /**
   * A request to the pipe that didn't go through, logged under `what`: the
   * guard said no ("notSent"), the pipe asked for a wait (held until it is
   * over: "tooSoon"), or it refused or was out of reach. Anything else is
   * thrown on.
   */
  #notThrough(
    err: unknown,
    what: "scan" | "sightings" | "lists",
    fields: Record<string, unknown> = {},
  ): "notSent" | "tooSoon" | PipeError["kind"] {
    if (err instanceof NotSent) {
      log({ ...fields, [what]: what === "lists" ? "not fetched" : "not sent", reason: err.message });
      return "notSent";
    }
    if (err instanceof TooSoon) {
      this.#holdUntil = this.deps.now() + err.wait * 1000;
      log({ ...fields, [what]: "too soon", waitSeconds: err.wait });
      return "tooSoon";
    }
    if (!(err instanceof PipeError)) throw err;
    log({ ...fields, [what]: err.kind, reason: err.message });
    return err.kind;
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

  /** Record a house's last scan; `prices`, the items in a scan the pipe took, goes into the totals. */
  async #house(
    installationId: string,
    realm: string,
    faction: string,
    outcome: ForeverWowCraftScansHouse["outcome"],
    prices = 0,
  ): Promise<void> {
    const at = this.deps.now();
    await this.#saveScans(installationId, (s) => ({
      ...s,
      houses: [...s.houses.filter((h) => h.realm !== realm || h.faction !== faction), { realm, faction, at, outcome }],
      shared:
        outcome === "taken"
          ? { ...s.shared, scans: s.shared.scans + 1, prices: s.shared.prices + prices }
          : s.shared,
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
