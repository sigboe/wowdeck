/**
 * WoWDeck in the ForeverWowCraft helper's part (project-owned, adapted from
 * ForeverWowCraft-Helper v1.8.12, fwchelper/plans.py: refresh, held, write,
 * touch, note_problem, routes_for, prices_for, and the watch's cadence in
 * fwchelper/app.py, MIT). See docs/foreverwowcraft-provenance.md.
 *
 * While the ForeverWowCraft source is on, it looks at the site every
 * `plans_every` seconds (houses.json says; 600 when it doesn't) and, for each
 * reachable Forever installation with the scanner, fetches the routes and
 * prices of the player's auction houses and writes Plans.lua: WoWDeck's kept
 * copy in plugin data, and the Plans library's when the library is there. A
 * look that finds nothing new moves the written-at stamp alone. A look that
 * fails keeps the last good routes and records the problem for the addon
 * (FWCS_PLANS_PROBLEM) and the Scanner view. Turning the source off stops
 * the looks and leaves the files as they are. The scans go up through the
 * sender (Sender.ts), which this helper starts and stops with the source.
 *
 * Changes from upstream: every Forever installation is served, each with its
 * own kept files; a house whose `generated` didn't move isn't fetched again
 * when another house's did (WoWDeck keeps what it fetched, checked, in plugin
 * data); a document holding a number Lua can't write is "unusable".
 */
import { join } from "node:path";
import type { ForeverWowCraftProblem, ForeverWowCraftRoutes, ForeverWowCraftRoutesHouse, ForeverWowCraftScans } from "../../api/contracts";
import { readFile } from "../fs/disk";
import { isDirectory, pathExists, writeFileAtomic } from "../fs/safe-fs";
import { getAddonsPath } from "../installation/InstallationDetector";
import type { WowInstallation } from "../models";
import { SavedVariablesReader, savedVariables, type LuaTable } from "../tsm/SavedVariables";
import { WowClientType } from "../types";
import type { Clock } from "../utils/clock";
import { NotFiniteError } from "./lua";
import {
  FISHING_FILE,
  MAX_PRICE_BYTES,
  PLANS_EVERY,
  PRICES_FILE,
  PlansError,
  byRule,
  checkHouse,
  checkPrices,
  checkRoute,
  choose,
  plansText,
  portal,
  pricesForAddon,
  readHouses,
  retouch,
  siteList,
  stamped,
  wanted,
  whole,
  type SiteHouses,
} from "./plans";
import { FWC_PLANS_FOLDER, FWC_SCANNER_FOLDER, keptDir } from "./plansLibrary";
import { FACTIONS, isTable, savedDb, savedFiles } from "./savedFile";
import type { Site } from "./site";
import type { Pipe } from "./pipe";
import { ScanSender, type SenderDeps } from "./Sender";

export interface HelperDeps {
  site: Site;
  /** The kept files' root, `<plugin data>/foreverwowcraft`. */
  root: string;
  clock: Clock;
  /** Epoch milliseconds. */
  now: () => number;
  /** Whether the ForeverWowCraft source is usable (on, with consent). */
  on: () => boolean;
  installations: () => WowInstallation[];
  /** Whether an installation's folder can be reached now (a card can be out). */
  reachable: (installation: WowInstallation) => Promise<boolean>;
  /** A look ended: the engine emits foreverwowcraft.changed. */
  changed: () => void;
  /** The scanner's saved files are read through the engine's shared reader. */
  savedVariables?: SavedVariablesReader;
  /** The pipe scans go up to (one identity for every installation). */
  pipe: Pipe;
  /** What the documents sent to the pipe say sent them: "WoWDeck <version> (Steam Deck)". */
  helper: string;
  /** The saved-file watch's folder subscriptions and game check (tests). */
  watch?: SenderDeps["watch"];
}

type Doc = Record<string, any>;
/** What the helper last fetched of one document, checked, by the houses.json stamp it was fetched under. */
interface Fetched {
  generated: number;
  doc: Doc;
}
/** routes.json beside the kept copy: what the Scanner view and diagnostics show. */
const NO_ROUTES: ForeverWowCraftRoutes = { lookedAt: null, houses: [], problem: null };

interface Paths {
  /** WoWDeck's kept copy of Plans.lua. */
  keptPlans: string;
  /** What WoWDeck last fetched, checked: `<house>.ingame.json`, `<house>.prices.json`, `fishing-<faction>.json`. */
  fetched: string;
  /** The Plans library's folder, and its Plans.lua. */
  library: string;
  installedPlans: string;
}

/** The look was stopped: the source went off while it ran. */
class Stopped extends Error {}

const log = (fields: Record<string, unknown>) => console.error(JSON.stringify({ component: "foreverwowcraft", ...fields }));
const readText = (path: string) => readFile(path, "utf8").then((text) => text, () => null);
async function readJson<T>(path: string): Promise<T | null> {
  const text = await readText(path);
  try {
    return text === null ? null : (JSON.parse(text) as T);
  } catch {
    return null;
  }
}

export class ForeverWowCraftHelper {
  #timer: unknown;
  #looking: Promise<void> | null = null;
  /** Bumped when the source goes off: a look of an older generation stops. */
  #generation = 0;
  /** Look again as soon as the current look ends. */
  #again = false;
  #plansEvery = PLANS_EVERY;
  /** Per installation, "<house>|<generated>" of price lists left out: not asked for again until they change. */
  readonly #refused = new Map<string, Set<string>>();
  /** Reads WoWDeck's own Plans.lua (held), apart from the shared reader's cache. */
  readonly #plansReader = new SavedVariablesReader({ entries: 2 });

  /** The scans' half: watching the saved files and sending to the pipe. */
  readonly #sender: ScanSender;

  constructor(private deps: HelperDeps) {
    this.#sender = new ScanSender({
      pipe: deps.pipe,
      helper: deps.helper,
      root: deps.root,
      clock: deps.clock,
      now: deps.now,
      on: deps.on,
      forever: () => deps.installations().filter((i) => i.clientType === WowClientType.Forever),
      served: () => this.#served(),
      reachable: deps.reachable,
      changed: deps.changed,
      savedVariables: deps.savedVariables,
      watch: deps.watch,
    });
  }

  /**
   * Follow the source and the installations: on, look for routes now and
   * every plans_every seconds, and watch and send the scans; off, stop both.
   */
  sync(): void {
    this.#sender.sync();
    if (!this.deps.on()) {
      this.#generation++;
      this.#clear();
      return;
    }
    if (this.#looking) {
      this.#again = true;
    } else if (this.#timer === undefined) {
      this.#schedule(0);
    }
  }

  /** Look now (the Plans library was just installed), when the source is on. */
  soon(): void {
    if (!this.deps.on()) return;
    // The scanner came with the library: what its saved file holds goes up now.
    this.#sender.soon();
    if (this.#looking) {
      this.#again = true;
      return;
    }
    this.#clear();
    this.#schedule(0);
  }

  /** An installation's scans, as the Scanner view and diagnostics show them. */
  scans(installationId: string): Promise<ForeverWowCraftScans> {
    return this.#sender.scans(installationId);
  }

  /** Whether WoWDeck has an identity at the pipe. */
  hasIdentity(): boolean {
    return this.deps.pipe.hasIdentity();
  }

  /** Forget the identity at the pipe: the next upload registers anew. */
  forgetIdentity(): boolean {
    return this.deps.pipe.forget();
  }

  /** Resolves once no scan is being sent (tests). */
  settled(): Promise<void> {
    return this.#sender.settled();
  }

  /** An installation's routes, as the Scanner view and diagnostics show them. */
  async routes(installationId: string): Promise<ForeverWowCraftRoutes> {
    return (await readJson<ForeverWowCraftRoutes>(this.#routesFile(installationId))) ?? NO_ROUTES;
  }

  #clear(): void {
    if (this.#timer !== undefined) this.deps.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(ms: number): void {
    this.#timer = this.deps.clock.setTimeout(() => this.#run(), ms);
  }

  async #run(): Promise<void> {
    this.#timer = undefined;
    this.#again = false;
    const look = this.#look(this.#generation).catch((err) => log({ look: "failed", error: String(err) }));
    this.#looking = look;
    await look;
    this.#looking = null;
    if (this.deps.on() && this.#timer === undefined) {
      this.#schedule(this.#again ? 0 : this.#plansEvery * 1000);
    }
    this.#again = false;
  }

  /** The Forever installations to serve: reachable, with the scanner installed. */
  async #served(): Promise<WowInstallation[]> {
    const served: WowInstallation[] = [];
    for (const installation of this.deps.installations()) {
      if (installation.clientType !== WowClientType.Forever) continue;
      if (!(await this.deps.reachable(installation))) continue;
      if (await isDirectory(join(getAddonsPath(installation), FWC_SCANNER_FOLDER))) served.push(installation);
    }
    return served;
  }

  async #look(generation: number): Promise<void> {
    const served = await this.#served();
    if (!served.length) return;
    const stopped = () => generation !== this.#generation || !this.deps.on();
    // One look asks for each document once, whichever installations want it.
    const asked = new Map<string, Promise<unknown>>();
    const fetch = async (path: string, limit?: number): Promise<any> => {
      if (stopped()) throw new Stopped();
      if (!asked.has(path)) asked.set(path, this.deps.site.get(path, limit));
      return structuredClone(await asked.get(path));
    };
    try {
      let site: SiteHouses;
      try {
        site = readHouses(await fetch("data/houses.json"));
        this.#plansEvery = site.plansEvery;
      } catch (err) {
        if (!(err instanceof PlansError)) throw err;
        for (const installation of served) await this.#problem(installation, err);
        return;
      }
      for (const installation of served) {
        try {
          await this.#refresh(installation, site, fetch);
        } catch (err) {
          if (err instanceof Stopped) throw err;
          if (err instanceof PlansError) await this.#problem(installation, err);
          else if (err instanceof NotFiniteError) await this.#problem(installation, new PlansError(err.message));
          else log({ installationId: installation.id, refresh: "failed", error: String(err) });
        }
      }
    } catch (err) {
      if (!(err instanceof Stopped)) throw err;
    } finally {
      this.deps.changed();
    }
  }

  #paths(installation: WowInstallation): Paths {
    const kept = keptDir(this.deps.root, installation.id);
    const library = join(getAddonsPath(installation), FWC_PLANS_FOLDER);
    return { keptPlans: join(kept, "Plans.lua"), fetched: join(kept, "site"), library, installedPlans: join(library, "Plans.lua") };
  }

  #routesFile(installationId: string): string {
    return join(keptDir(this.deps.root, installationId), "routes.json");
  }

  #seconds(): number {
    return Math.floor(this.deps.now() / 1000);
  }

  /** (houses' stamps, factions with a fishing route, houses with prices) of WoWDeck's kept Plans.lua. */
  #held(path: string): { stamps: Map<string, number>; routes: Set<string>; priced: Set<string> } {
    const read = this.#plansReader.read(path);
    const globals = read.status === "ok" ? read.globals : {};
    const tables = (name: string) => Object.entries(isTable(globals[name]) ? (globals[name] as LuaTable) : {}).filter(([, v]) => isTable(v));
    return {
      stamps: new Map(tables("FWCS_PLANS").map(([k, v]) => [k, whole((v as LuaTable).generated)])),
      routes: new Set(tables("FWCS_ROUTES").map(([k]) => k)),
      priced: new Set(tables("FWCS_PRICES").map(([k]) => k)),
    };
  }

  /** Fetch what moved for one installation and write Plans.lua, or move its stamp when nothing did. */
  async #refresh(installation: WowInstallation, site: SiteHouses, fetch: (path: string, limit?: number) => Promise<any>): Promise<void> {
    const paths = this.#paths(installation);
    const dbs = (await savedFiles(installation)).map((path) => savedDb(path, this.deps.savedVariables ?? savedVariables));
    const want = wanted(dbs);
    const region = want.size ? null : portal((await readText(join(installation.location, "WTF", "Config.wtf"))) ?? "");
    const chosen = choose(site.houses, want, region);
    const held = this.#held(paths.keptPlans);
    const current = new Map(chosen.map((h) => [h.key, whole(h.generated)]));
    const hasLibrary = await isDirectory(paths.library);
    const missing = hasLibrary && !(await pathExists(paths.installedPlans));
    const fishing = new Set(chosen.filter((h) => h.fishing === true).map((h) => h.faction).filter((f) => (FACTIONS as readonly string[]).includes(f)));
    const refused = this.#refused.get(installation.id) ?? new Set<string>();
    this.#refused.set(installation.id, refused);
    const lacks = chosen.some((h) => h.prices === true && !refused.has(`${h.key}|${current.get(h.key)}`) && !held.priced.has(h.key));
    const seen = siteList(site.houses);
    const same = current.size === held.stamps.size && [...current].every(([k, g]) => held.stamps.get(k) === g);
    if (!missing && same && [...fishing].every((f) => held.routes.has(f)) && !lacks) {
      await this.#touch(paths, hasLibrary, seen, site.realmIds);
      await this.#saveRoutes(installation.id, (routes) => ({ ...routes, lookedAt: this.deps.now(), problem: null }));
      return;
    }

    // What is fetched now goes to plugin data only once Plans.lua is written from it.
    const pending: [string, Fetched][] = [];
    const kept = async (name: string, generated: number) => {
      const found = await readJson<Fetched>(join(paths.fetched, name));
      return found && found.generated === generated && typeof found.doc === "object" && found.doc !== null ? found.doc : null;
    };
    const fetched = new Set<string>();
    const docs: Doc[] = [];
    for (const h of chosen) {
      const generated = current.get(h.key)!;
      let doc = await kept(`${h.key}.ingame.json`, generated);
      if (!doc) {
        doc = checkHouse(await fetch(`data/${h.key}/ingame.json`), h.key);
        pending.push([`${h.key}.ingame.json`, { generated, doc: structuredClone(doc) }]);
        fetched.add(h.key);
      }
      docs.push(doc);
    }
    docs.forEach((d, i) => {
      const h = chosen[i]!;
      d.generated = whole(h.generated) || whole(d.generated);
      const mine = byRule(h, want);
      if (mine.length) d.realms = [...new Set([...(Array.isArray(d.realms) ? d.realms : []), ...mine])].sort();
    });

    const routes: Doc = {};
    for (const h of chosen) {
      const faction = h.faction ?? "";
      if (h.fishing !== true || !(FACTIONS as readonly string[]).includes(faction) || faction in routes) continue;
      const name = `fishing-${faction}.json`;
      const have = await readJson<Fetched>(join(paths.fetched, name));
      if (have && !fetched.has(h.key)) {
        routes[faction] = have.doc;
        continue;
      }
      try {
        const plan = await fetch(`data/${h.key}/${FISHING_FILE}`);
        const problem = checkRoute(plan);
        if (problem) throw new PlansError(`${h.key}: the fishing route is not usable: ${problem}`);
        routes[faction] = plan;
        pending.push([name, { generated: current.get(h.key)!, doc: structuredClone(plan) }]);
      } catch (err) {
        if (!(err instanceof PlansError)) throw err;
        if (have) routes[faction] = have.doc;
      }
    }

    const prices: Doc = {};
    for (const h of chosen) {
      if (h.prices !== true) continue;
      const generated = current.get(h.key)!;
      const name = `${h.key}.prices.json`;
      const have = fetched.has(h.key) ? null : await kept(name, generated);
      if (have) {
        prices[h.key] = have;
        continue;
      }
      if (refused.has(`${h.key}|${generated}`)) continue;
      try {
        const doc = await fetch(`data/${h.key}/${PRICES_FILE}`, MAX_PRICE_BYTES);
        const problem = checkPrices(doc, h.key);
        if (problem) throw new PlansError(`${h.key}: the prices are not usable: ${problem}`);
        prices[h.key] = pricesForAddon(doc);
        pending.push([name, { generated, doc: structuredClone(prices[h.key]) }]);
      } catch (err) {
        if (!(err instanceof PlansError)) throw err;
        // A bad price list is left out, said once; the routes are written all the same.
        log({ installationId: installation.id, prices: "left out", reason: err.message });
        refused.add(`${h.key}|${generated}`);
      }
    }

    const text = plansText(docs, this.deps.site.base, {
      written: this.#seconds(),
      routes,
      siteHouses: seen,
      prices,
      realmIds: site.realmIds,
    });
    await writeFileAtomic(paths.keptPlans, text);
    if (hasLibrary) await writeFileAtomic(paths.installedPlans, text);
    for (const [name, value] of pending) await writeFileAtomic(join(paths.fetched, name), JSON.stringify(value));

    const now = this.deps.now();
    await this.#saveRoutes(installation.id, (before) => ({
      lookedAt: now,
      problem: null,
      houses: chosen.map((h, i): ForeverWowCraftRoutesHouse => ({
        key: h.key,
        realm: String(h.realm ?? ""),
        faction: String(h.faction ?? ""),
        fetchedAt: fetched.has(h.key) ? now : (before.houses.find((b) => b.key === h.key)?.fetchedAt ?? null),
        generated: whole(docs[i]!.generated) ? whole(docs[i]!.generated) * 1000 : null,
      })),
    }));
  }

  /** Move the stamp of the Plans.lua files to now, the routes as they are; the problem goes. */
  async #touch(paths: Paths, hasLibrary: boolean, seen: string[][], realmIds: Map<number, string>): Promise<void> {
    for (const target of [paths.keptPlans, ...(hasLibrary ? [paths.installedPlans] : [])]) {
      const text = await readText(target);
      if (text !== null && stamped(text)) await writeFileAtomic(target, retouch(text, this.#seconds(), null, seen, realmIds));
    }
  }

  /**
   * Record that the last look failed: the problem line in the kept Plans.lua
   * and the library's, the stamp moved, the routes as they are. With no kept
   * Plans.lua yet, a minimal one. Nothing else of the error is written.
   */
  async #problem(installation: WowInstallation, err: PlansError): Promise<void> {
    log({ installationId: installation.id, problem: err.kind, reason: err.message });
    const paths = this.#paths(installation);
    const targets = [paths.keptPlans, ...((await isDirectory(paths.library)) ? [paths.installedPlans] : [])];
    for (const target of targets) {
      const text = (await readText(target)) ?? plansText([], this.deps.site.base, { written: this.#seconds() });
      if (stamped(text)) await writeFileAtomic(target, retouch(text, this.#seconds(), err.kind));
    }
    const kind: ForeverWowCraftProblem = err.kind;
    await this.#saveRoutes(installation.id, (routes) => ({ ...routes, problem: { kind, at: this.deps.now() } }));
  }

  async #saveRoutes(installationId: string, change: (routes: ForeverWowCraftRoutes) => ForeverWowCraftRoutes): Promise<void> {
    await writeFileAtomic(this.#routesFile(installationId), JSON.stringify(change(await this.routes(installationId))));
  }
}

