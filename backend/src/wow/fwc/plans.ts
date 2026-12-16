/**
 * The routes, in game (project-owned, adapted from ForeverWowCraft-Helper
 * v1.8.12, fwchelper/plans.py, MIT): the site's documents checked, the
 * houses whose routes to fetch chosen, and Plans.lua written for the addon.
 * See docs/foreverwowcraft-provenance.md and THIRD_PARTY_NOTICES.md.
 *
 *   <site>/data/houses.json                          every auction house, and how often to look
 *   <site>/data/<key>/ingame.json                    fwc-plans/1: one house's routes
 *   <site>/data/<key>/prices.json                    fwc-prices/1: its lowest listed prices
 *   <site>/data/<key>/extra/cooking-fishing.ingame.json   the fishing route, one per faction
 *
 * Plans.lua is code the game runs: every document is checked first
 * (checkPlans, checkPrices, checkRoute) and every value written through the
 * Lua writer (lua.ts). Everything here is pure; the helper (Helper.ts)
 * fetches and writes.
 *
 * Changes from upstream are listed in the provenance document: the header
 * comment names WoWDeck, times come from the engine's clock, and a number a
 * document holds that Lua can't write is "unusable", not a crash.
 */
import { isDigits, lua } from "./lua";
import { FACTIONS, characters, datasets, knownRealms, realmIds as savedRealmIds, type Character } from "./savedFile";
import type { LuaTable } from "../tsm/SavedVariables";

/** The helper release WoWDeck's port follows; compared with a document's `needs_helper`. */
export const PORTED_FROM = "1.8.12";

export const PLANS_FORMAT = "fwc-plans/1";
export const PRICES_FORMAT = "fwc-prices/1";
const PLANS_GLOBAL = "FWCS_PLANS";
const SITE_GLOBAL = "FWCS_SITE";
const PROBLEM_GLOBAL = "FWCS_PLANS_PROBLEM";
const ROUTES_GLOBAL = "FWCS_ROUTES";
const PRICES_GLOBAL = "FWCS_PRICES";
const REALM_IDS_GLOBAL = "FWCS_REALM_IDS";
export const FISHING_FILE = "extra/cooking-fishing.ingame.json";
export const PRICES_FILE = "prices.json";
const MAX_REALM_IDS = 2000;
const MAX_REALM_ID = 9_999_999_999;
export const MAX_PRICE_BYTES = 2 * 1024 * 1024;
const MAX_PRICE_ITEMS = 20000;
const MAX_COPPER = 99_999_999_999;
/** Of a document, unpacked. */
export const MAX_BYTES = 32 * 1024 * 1024;
const MAX_CONVERT_ROWS = 64;
const MAX_CONVERT_UNITS = 20;
/** With no character seen yet, the houses fetched when there are at most this many. */
const UNASKED_HOUSES = 8;
/** Seconds between looks when the site says nothing (settings.PLANS_EVERY), and the bounds of what it may say. */
export const PLANS_EVERY = 600;
const INTERVAL_RANGE: [number, number] = [60, 86400];

export type PlansProblem = "reach" | "update" | "unusable";

/**
 * The site couldn't be read, or what it has isn't usable. `kind` is what the
 * addon's window is told (FWCS_PLANS_PROBLEM): "reach" (not reachable, an
 * HTTP error, too large, not JSON), "update" (the routes need a newer
 * helper), "unusable" (anything else).
 */
export class PlansError extends Error {
  constructor(message: string, readonly kind: PlansProblem = "unusable") {
    super(message);
    this.name = "PlansError";
  }
}

type Doc = Record<string, any>;
export interface House extends Doc {
  key: string;
  rules: unknown[];
}

const plain = (x: unknown): x is Doc => typeof x === "object" && x !== null && !Array.isArray(x);
const int = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x);
const num = (x: unknown): x is number => typeof x === "number";
const intIn = (x: unknown, low: number, high: number): boolean => int(x) && x >= low && x <= high;
/** A time from a document: the number when it is one, else 0. */
export const whole = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? Math.trunc(x) : 0);
const show = (x: unknown) => JSON.stringify(x) ?? String(x);
/** Python's `doc.get(key, fallback)`: a key present with null stays null. */
const get = (doc: Doc, key: string, fallback: unknown): any => (Object.hasOwn(doc, key) ? doc[key] : fallback);

// ---- the documents -----------------------------------------------------------------------------

function pairs(rows: unknown, what: string): string | null {
  return Array.isArray(rows) && rows.every((r) => Array.isArray(r) && r.length === 2 && int(r[0]) && int(r[1]) && r[1] > 0)
    ? null
    : `${what} is not [[item, units], ...]`;
}

function convertOk(convert: unknown, known: (item: unknown) => boolean): boolean {
  if (!plain(convert) || Object.keys(convert).length > MAX_CONVERT_ROWS) return false;
  return Object.entries(convert).every(
    ([made, row]) =>
      isDigits(made) &&
      known(Number(made)) &&
      Array.isArray(row) &&
      row.length === 4 &&
      row.every(int) &&
      known(row[0]) &&
      row[0] !== Number(made) &&
      row[1] >= 1 && row[1] <= MAX_CONVERT_UNITS &&
      row[2] >= 1 && row[2] <= MAX_CONVERT_UNITS &&
      isDigits(row[3]),
  );
}

/**
 * Why this is not a fwc-plans/1 document, or null when it is one. A plan's
 * "convert" that isn't usable is taken out of the document, the routes kept.
 */
export function checkPlans(doc: unknown): string | null {
  if (!plain(doc) || doc.format !== PLANS_FORMAT) return `not a ${PLANS_FORMAT} document`;
  if (typeof doc.house !== "string" || !doc.house) return "no house";
  if (![...FACTIONS, ""].includes(get(doc, "faction", ""))) return `faction ${show(doc.faction)} is not one of ${FACTIONS.join(", ")}`;
  if (!Array.isArray(doc.realms) || doc.realms.some((r: unknown) => typeof r !== "string")) return "no realms";
  const items = doc.items;
  if (!plain(items) || Object.entries(items).some(([k, v]) => !isDigits(k) || typeof v !== "string")) return "items is not {item id: name}";
  if (!plain(doc.plans)) return "no plans";
  if (!plain(get(doc, "also", {}))) return "also is not {key: plan}";
  const known = (item: unknown) => int(item) && Object.hasOwn(items, String(item));
  for (const [key, plan] of [...Object.entries(doc.plans), ...Object.entries(get(doc, "also", {}) as Doc)]) {
    if (!plain(plan) || typeof plan.profession !== "string" || !Array.isArray(plan.steps)) return `plan ${show(key)} is not a plan`;
    if ("companions" in plan && (!Array.isArray(plan.companions) || plan.companions.some((c: unknown) => typeof c !== "string"))) {
      return `plan ${show(key)}: companions is not a list of professions`;
    }
    for (const step of plan.steps as unknown[]) {
      const name = `plan ${show(key)}, step ${plain(step) ? String(step.recipe) : show(step)}`;
      if (!plain(step) || !["from", "to", "crafts"].every((k) => int(step[k])) || typeof step.recipe !== "string" || step.to <= step.from) {
        return `${name} is not a step`;
      }
      const problem = pairs(step.uses, `${name}: uses`);
      if (problem) return problem;
      if ("makes" in step && pairs([step.makes], "makes")) return `${name}: makes is not [item, units]`;
      const per = step.per;
      if (!Array.isArray(per) || per.length !== step.to - step.from || per.some((x) => !num(x) || x < 0)) {
        return `${name}: per is not a number for each skill point`;
      }
      const used = [
        ...(step.uses as number[][]).map((row) => row[0]),
        ...("makes" in step ? [step.makes[0]] : []),
        ...listed(step.buy),
        ...listed(step.craft),
      ];
      if (!used.every(known)) return `${name} names an item that items does not`;
    }
    for (const [item, how] of Object.entries((plan.made || {}) as Doc)) {
      if (!(isDigits(item) && Array.isArray(how) && [2, 3].includes(how.length) && int(how[0]) && how[0] > 0 && pairs(how[1], "") === null && (how.length === 2 || int(how[2])))) {
        return `plan ${show(key)}: made[${item}] is not [units, [[item, units], ...], spell]`;
      }
    }
    for (const [item, row] of Object.entries((plan.buy || {}) as Doc)) {
      if (!(isDigits(item) && Array.isArray(row) && [2, 3].includes(row.length) && num(row[0]) && (row.length === 2 || num(row[2])))) {
        return `plan ${show(key)}: buy[${item}] is not [copper, source]`;
      }
    }
    for (const [item, each] of Object.entries((plan.sell || {}) as Doc)) {
      if (!(isDigits(item) && num(each))) return `plan ${show(key)}: sell[${item}] is not copper`;
    }
    // An enchanter's essence conversions: one that isn't usable is left out, the route kept.
    if ("convert" in plan && !convertOk(plan.convert, known)) delete plan.convert;
  }
  return null;
}
/** A list the document may leave out (`list(step.get("buy") or [])`). */
const listed = (x: unknown): unknown[] => (Array.isArray(x) ? x : x ? Object.keys(x as object) : []);

/** Why this is not the fishing route's plan, or null when it is. */
export function checkRoute(plan: unknown): string | null {
  if (!plain(plan) || plan.kind !== "fishing") return "not a fishing route";
  const names = plan.names;
  if (!plain(names) || Object.entries(names).some(([k, v]) => !isDigits(k) || typeof v !== "string")) return "names is not {item id: name}";
  const problem = checkPlans({ format: PLANS_FORMAT, house: "fishing", realms: [], items: names, plans: { "cooking-fishing": plan } });
  if (problem) return problem;
  const { catch: caught, sold_by: sold, notes } = plan;
  if (!plain(caught) || Object.entries(caught).some(([k, v]) => !isDigits(k) || !Array.isArray(v) || v.some((z) => !(Array.isArray(z) && z.length === 2 && typeof z[0] === "string" && num(z[1]))))) {
    return "catch is not {fish: [[zone, chance], ...]}";
  }
  if (!plain(sold) || Object.entries(sold).some(([k, v]) => !isDigits(k) || typeof v !== "string")) return "sold_by is not {scroll: where}";
  if (!Array.isArray(notes) || notes.some((n) => !(Array.isArray(n) && [2, 3].includes(n.length) && int(n[0]) && typeof n[1] === "string" && (n.length === 2 || typeof n[2] === "string")))) {
    return "notes is not [[skill, text, kind], ...]";
  }
  return null;
}

/** Why this is not the fwc-prices/1 document of the house `key`, or null when it is. */
export function checkPrices(doc: unknown, key: string): string | null {
  if (!plain(doc) || doc.format !== PRICES_FORMAT) return `not a ${PRICES_FORMAT} document`;
  if (doc.house !== key) return "another house's prices";
  const { at, prices } = doc;
  const seen = get(doc, "seen", {});
  if (!intIn(at, 0, 2 ** 32)) return "at is not a time";
  if (!plain(prices) || Object.keys(prices).length > MAX_PRICE_ITEMS) return `prices is not {item id: copper} of at most ${MAX_PRICE_ITEMS} items`;
  if (Object.entries(prices).some(([k, v]) => !isDigits(k) || !intIn(v, 1, MAX_COPPER))) return `prices is not {item id: copper from 1 to ${MAX_COPPER}}`;
  if (!plain(seen) || Object.entries(seen).some(([k, v]) => !Object.hasOwn(prices, k) || !intIn(v, 0, at))) return "seen is not {item id of prices: a time not after at}";
  return null;
}

/** A house's price list as the addon takes it: {at, prices, seen}. */
export function pricesForAddon(doc: Doc): Doc {
  return { at: doc.at, prices: doc.prices, seen: doc.seen || {} };
}

// ---- which houses ------------------------------------------------------------------------------

/** A realm's name however it is spelt: 'Classic Beta PvE 2' and 'ClassicBetaPvE2' are 'classicbetapve2'. */
export const spelt = (realm: string): string => realm.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** A wanted house: "<realm as spelt or shown>\u0000<faction>". */
const wantKey = (realm: string, faction: string) => `${realm}\u0000${faction}`;
const unwant = (key: string): [string, string] => key.split("\u0000") as [string, string];

/** The realms a character saved with no realm may be on, by what the file still knows. */
function noRealmWanted(db: LuaTable, chars: Character[]): Set<string> {
  const lost = chars.filter((c) => !c.realm && (c.faction === "Alliance" || c.faction === "Horde"));
  if (!lost.length) return new Set();
  const { real, inferred } = savedRealmIds(db);
  const known = knownRealms(db);
  const out = new Set<string>();
  for (const c of lost) {
    const realms = new Set(chars.filter((o) => o.realm && o.name === c.name && o.faction === c.faction).map((o) => o.realm));
    for (const r of [...real.values(), ...inferred.values(), ...(known.size === 1 ? known.values() : [])]) realms.add(r);
    for (const r of realms) {
      out.add(wantKey(r, c.faction));
      out.add(wantKey(spelt(r), c.faction));
    }
  }
  return out;
}

/**
 * Whose routes to fetch, from the saved files' FWCS_DB: every character the
 * addon has seen and every auction house it scanned, each realm both as spelt
 * and as the game shows it. A character's own house, never the shared one.
 */
export function wanted(dbs: LuaTable[]): Set<string> {
  const out = new Set<string>();
  for (const db of dbs) {
    const chars = characters(db);
    const found = new Set<string>();
    for (const c of chars) {
      for (const r of [c.realm, c.house]) if (r) found.add(wantKey(spelt(r), c.faction));
      if (c.realm) found.add(wantKey(c.realm, c.faction));
    }
    for (const key of noRealmWanted(db, chars)) found.add(key);
    for (const [realm, faction] of datasets(db)) for (const r of [spelt(realm), realm]) found.add(wantKey(r, faction));
    for (const key of found) {
      const [r, f] = unwant(key);
      if (r && (f === "Alliance" || f === "Horde")) out.add(key);
    }
  }
  return out;
}

/** The auction house a realm's name is of by the site's rules ([pattern, name] pairs), or null. */
export function ruled(realm: string, rules: unknown): string | null {
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!(Array.isArray(rule) && rule.length === 2 && rule.every((x) => typeof x === "string"))) continue;
    try {
      if (new RegExp(`^(?:${rule[0]})$`, "u").test(realm)) {
        // Python's re.sub replacement: `\1` is a group, anything else as written.
        const replacement = (rule[1] as string).replace(/\$/g, "$$$$").replace(/\\(\d{1,2})/g, "$$$1");
        return realm.replace(new RegExp(rule[0], "u"), replacement);
      }
    } catch {
      // A rule that is not a pattern: skipped.
    }
  }
  return null;
}

/** The wanted realms that are of this house by the site's rules though its list doesn't have them. */
export function byRule(house: House, want: Set<string>): string[] {
  const { rules, realm: name } = house;
  if (!Array.isArray(rules) || !rules.length || !name) return [];
  const faction = house.faction ?? "";
  return [...want].map(unwant).filter(([r, f]) => f === faction && ruled(r, rules) === name).map(([r]) => r).sort();
}

/** Whether a house of houses.json is one of the wanted. */
export function isOf(house: House, want: Set<string>): boolean {
  const names = new Set(
    [house.realm || "", String(house.key || "").split("--")[0], ...(Array.isArray(house.realms) ? house.realms : [])].map((r) => spelt(String(r))),
  );
  return [...names].some((n) => n && want.has(wantKey(n, house.faction ?? ""))) || byRule(house, want).length > 0;
}

/**
 * The houses to fetch: those of the characters seen. With none seen yet, the
 * houses of the client's region when there are at most UNASKED_HOUSES, or all
 * of them when there are that few.
 */
export function choose(houses: House[], want: Set<string>, region: string | null): House[] {
  const listed = houses.filter((h) => h.ingame);
  if (want.size) return listed.filter((h) => isOf(h, want));
  if (region) {
    const mine = listed.filter((h) => String(h.realm || "").toUpperCase().startsWith(`${region.toUpperCase()} `));
    if (mine.length > 0 && mine.length <= UNASKED_HOUSES) return mine;
  }
  return listed.length <= UNASKED_HOUSES ? listed : [];
}

/** The client's region ("US", "EU", ...) from its Config.wtf text (`SET portal`). */
export function portal(configWtf: string): string | null {
  return /^SET portal "([A-Za-z]{2,4})"/m.exec(configWtf)?.[1]?.toUpperCase() ?? null;
}

// ---- houses.json -------------------------------------------------------------------------------

export interface SiteHouses {
  houses: House[];
  /** Seconds between looks, as the site said (bounded), or PLANS_EVERY. */
  plansEvery: number;
  realmIds: Map<number, string>;
}

function realmIdsOf(doc: Doc): Map<number, string> {
  const given = doc.realm_ids;
  const rules = Array.isArray(doc.rules) ? doc.rules : [];
  if (!plain(given) || Object.keys(given).length > MAX_REALM_IDS) return new Map();
  const listedHouses = Array.isArray(doc.houses) ? doc.houses : [];
  const own = new Set(listedHouses.filter((h: unknown) => plain(h) && typeof h.realm === "string").map((h: Doc) => (h.realm as string).replace(/\s+/g, "")));
  const out = new Map<number, string>();
  for (const [key, name] of Object.entries(given)) {
    if (isDigits(key) && Number(key) >= 1 && Number(key) <= MAX_REALM_ID && typeof name === "string" && name.length > 0 && name.length <= 80 && (ruled(name, rules) || own.has(name))) {
      out.set(Number(key), name);
    }
  }
  return new Map([...out].sort((a, b) => a[0] - b[0]));
}

/** What the site has: its auction houses, each with the document's `rules`, how often to look, and the realms' ids. */
export function readHouses(doc: unknown): SiteHouses {
  const listedHouses = plain(doc) ? doc.houses : undefined;
  if (!plain(doc) || !Array.isArray(listedHouses)) throw new PlansError("the site lists no auction houses");
  const every = plain(doc.helper) ? doc.helper.plans_every : undefined;
  const rules = Array.isArray(doc.rules) ? doc.rules : [];
  return {
    houses: listedHouses
      .filter((h) => plain(h) && typeof h.key === "string" && /^[a-z0-9-]+$/.test(h.key) && typeof get(h, "faction", "") === "string")
      .map((h) => ({ ...h, rules })),
    plansEvery: int(every) ? Math.min(Math.max(every, INTERVAL_RANGE[0]), INTERVAL_RANGE[1]) : PLANS_EVERY,
    realmIds: realmIdsOf(doc),
  };
}

const versionTuple = (s: string): number[] => (s.match(/\d+/g) ?? []).slice(0, 3).map(Number);
/** Python's tuple order: element by element, a prefix first. */
function compareTuples(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** A house's fwc-plans/1 document checked; one that needs a newer helper than PORTED_FROM is "update". */
export function checkHouse(doc: unknown, key: string): Doc {
  const needs = plain(doc) ? doc.needs_helper : undefined;
  if (typeof needs === "string" && compareTuples(versionTuple(needs), versionTuple(PORTED_FROM)) > 0) {
    throw new PlansError(`${key}: the site's routes need helper ${needs} or newer, and WoWDeck speaks ${PORTED_FROM}`, "update");
  }
  const problem = checkPlans(doc);
  if (problem) throw new PlansError(`${key}: what the site has is not usable: ${problem}`);
  return doc as Doc;
}

// ---- Plans.lua ---------------------------------------------------------------------------------

/** A document as the addon holds it: the same, with realms as the addon compares them. */
export function forAddon(doc: Doc): Doc {
  const { format: _format, ...out } = doc;
  const realms = new Set([...(doc.realms as unknown[]), doc.realm || ""].map((r) => spelt(String(r))));
  realms.delete("");
  return { ...out, realms: [...realms].sort() };
}

/** The houses the site lists with routes for the addon, as the addon compares them: [[spelt realm, faction], ...]. */
export function siteList(houses: House[]): string[][] {
  const found = new Set<string>();
  for (const h of houses) if (h.ingame && (FACTIONS as readonly string[]).includes(h.faction)) found.add(wantKey(spelt(String(h.realm || "")), h.faction));
  return [...found].map(unwant).filter(([r]) => r).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
}

const siteLine = (houses: string[][], at: number) => `${SITE_GLOBAL} = { at = ${at}, houses = ${lua(houses)} }`;
const realmIdsLine = (ids: Map<number, string>) => `${REALM_IDS_GLOBAL} = { ${[...ids].sort((a, b) => a[0] - b[0]).map(([i, n]) => `[${i}]=${lua(n)}`).join(", ")} }`;
const problemLine = (kind: PlansProblem, at: number) => `${PROBLEM_GLOBAL} = { at = ${at}, kind = ${lua(kind)} }`;

export interface PlansText {
  /** Unix seconds: FWCS_PLANS_WRITTEN. */
  written: number;
  /** {faction: the fishing route} (FWCS_ROUTES). */
  routes?: Doc;
  /** siteList (FWCS_SITE). */
  siteHouses?: string[][];
  /** {house: its price list} (FWCS_PRICES). */
  prices?: Doc;
  /** The site's realm ids (FWCS_REALM_IDS). */
  realmIds?: Map<number, string>;
}

/**
 * Plans.lua for these documents: the routes and when they were written,
 * then the fishing routes, the prices, the realm ids and the site's houses,
 * each only when there are some. Throws NotFiniteError for a number Lua
 * can't hold.
 */
export function plansText(docs: Doc[], site: string, options: PlansText): string {
  const { written, routes, siteHouses, prices, realmIds } = options;
  return [
    `-- Written by WoWDeck from ${site}; do not edit by hand.`,
    "-- The routes of your characters' auction houses, for the /fwc window. See fwchelper/plans.py.",
    `${PLANS_GLOBAL}_WRITTEN = ${written}`,
    `${PLANS_GLOBAL} = ${lua(Object.fromEntries(docs.map((d) => [d.house, forAddon(d)])))}`,
    ...(routes && Object.keys(routes).length ? [`${ROUTES_GLOBAL} = ${lua(routes)}`] : []),
    ...(prices && Object.keys(prices).length ? [`${PRICES_GLOBAL} = ${lua(prices)}`] : []),
    ...(realmIds?.size ? [realmIdsLine(realmIds)] : []),
    ...(siteHouses !== undefined ? [siteLine(siteHouses, written)] : []),
    "",
  ].join("\n");
}

const STAMP = /^FWCS_PLANS_WRITTEN = \d+$/m;
const SITE_LINE = /^FWCS_SITE = .*\n?/gm;
const PROBLEM_LINE = /^FWCS_PLANS_PROBLEM = .*\n?/gm;
const REALM_IDS_LINE = /^FWCS_REALM_IDS = .*\n?/gm;

/** Whether a Plans.lua carries the written-at stamp: one without (an older helper's, a stub) is not edited. */
export const stamped = (text: string): boolean => STAMP.test(text);

/**
 * The text with the stamp at `now`, the problem line as `kind` says (null:
 * none), FWCS_SITE and FWCS_REALM_IDS as given (undefined: as they are). The
 * one-line globals come last; the routes are left as they are.
 */
export function retouch(
  text: string,
  now: number,
  kind: PlansProblem | null,
  siteHouses?: string[][],
  realmIds?: Map<number, string>,
): string {
  const kept = text.match(new RegExp(SITE_LINE.source, "m"))?.[0];
  const keptIds = text.match(new RegExp(REALM_IDS_LINE.source, "m"))?.[0];
  let body = text.replace(STAMP, `${PLANS_GLOBAL}_WRITTEN = ${now}`);
  body = body.replace(REALM_IDS_LINE, "").replace(SITE_LINE, "").replace(PROBLEM_LINE, "");
  if (!body.endsWith("\n")) body += "\n";
  const ids = realmIds !== undefined ? (realmIds.size ? [realmIdsLine(realmIds)] : []) : keptIds ? [keptIds.replace(/\n$/, "")] : [];
  const tail = siteHouses !== undefined ? [siteLine(siteHouses, now)] : kept ? [kept.replace(/\n$/, "")] : [];
  return body + [...ids, ...tail, ...(kind ? [problemLine(kind, now)] : [])].map((line) => `${line}\n`).join("");
}
