/**
 * The sightings a saved file holds, as the pipe takes them (project-owned,
 * adapted from ForeverWowCraft-Helper v1.8.12, fwchelper/scan.py: vendors,
 * trainers, recipes, colours, and fwchelper/pipe.py: vendors_document,
 * check_colours, drop_bad_colours, check_vendors, mark_vendors, MIT). See
 * docs/foreverwowcraft-provenance.md.
 *
 *   FWCS_DB.__vendors[creature id]  a merchant whose window the player opened, and its wares
 *   FWCS_DB.__trainers[creature id] a trainer, its profession and the skill each service asks for
 *   FWCS_DB.__recipes[item id]      a recipe scroll looked at: the level it asks for
 *   FWCS_DB.__colours[spell id]     the skills a known recipe showed orange, yellow, green, grey at
 *
 * One fwc-vendors/1 document holds them all, with one "already sent" mark:
 * the first 32 hex characters of the SHA-256 of [vendors, trainers, recipes,
 * colours] as Python's json.dumps writes it. Everything here is pure: the
 * sender (Sender.ts) reads the file and talks to the pipe. The document and
 * its mark come out byte for byte as upstream's.
 *
 * Changes from upstream: the shared SavedVariables reader keeps every key as
 * a string, so an id is a key of ASCII digits, and it has one number type, so
 * a Lua `5.0` reads as the whole number 5. Python's int(), float(), str() and
 * truthiness are spelled out where upstream relies on them.
 */
import type { LuaTable, LuaValue } from "../tsm/SavedVariables";
import { FACTIONS, isTable, listOf, tableOf } from "./savedFile";
import { PyFloat, pythonJson, truthy } from "./scan";

export const SIGHTINGS_FORMAT = "fwc-vendors/1";
/** The key of the sightings' mark among an installation's sent marks (upstream's). */
export const SIGHTINGS_SENT = "__vendors";
/** Recipe colours: orange, yellow, green, grey, from the lowest skill to the highest. */
const COLOUR_KEYS = ["o", "y", "g", "x"] as const;
/** The highest skill a colour pair may name. */
const COLOUR_MAX_SKILL = 450;
/** Rows of recipe colours at most. */
const MAX_COLOURED = 3000;
/** "Requires Level" lines kept of one scroll's tooltip. */
const MAX_TIP_LINES = 4;
const MAX_TIME = 2 ** 32 - 1;

type Doc = Record<string, any>;

export interface SightingsDoc {
  format: typeof SIGHTINGS_FORMAT;
  helper: string;
  vendors: Record<string, Doc>;
  trainers: Record<string, Doc>;
  recipes: Record<string, Doc>;
  colours?: Record<string, Doc>;
}

/** An id as the reader keeps it: a key of ASCII digits (upstream: an int key). */
const isId = (key: string): boolean => /^[0-9]{1,15}$/.test(key);
/** Python's `type(x) is int` of a value the file holds. */
const isInt = (x: LuaValue | undefined): x is number => typeof x === "number" && Number.isInteger(x);
/** Python's `isinstance(x, (int, float))`: a bool is an int there. */
const numeric = (x: LuaValue | undefined): number | null => (typeof x === "number" ? x : typeof x === "boolean" ? Number(x) : null);

/** Python's int(x) of a value the file holds; `fallback` where Python would raise. */
function pyInt(x: LuaValue | undefined, fallback: number): number {
  if (typeof x === "boolean") return Number(x);
  if (typeof x === "number") return Number.isFinite(x) ? Math.trunc(x) : fallback;
  if (typeof x === "string" && /^\s*[+-]?\d+\s*$/.test(x)) return Number(x);
  return fallback;
}
/** Python's `int(x or fallback)`. */
const intOr = (x: LuaValue | undefined, fallback: number): number => (truthy(x) ? pyInt(x, fallback) : fallback);
/** Python's `float(x or 0)`. */
function floatOr(x: LuaValue | undefined): PyFloat {
  if (!truthy(x)) return new PyFloat(0);
  const n = typeof x === "string" ? Number(x) : numeric(x);
  return new PyFloat(n !== null && Number.isFinite(n) ? n : 0);
}
/** Python's `str(x or "")`. */
function strOr(x: LuaValue | undefined): string {
  if (!truthy(x)) return "";
  if (typeof x === "string") return x;
  if (typeof x === "boolean") return "True";
  return typeof x === "number" ? (Number.isInteger(x) ? String(x) : pythonJson(new PyFloat(x))) : "";
}
/** A value passed on as it is (upstream: `v.get("build")`), null when absent. */
const asIs = (x: LuaValue | undefined): unknown => (x === undefined ? null : isTable(x) ? (listOf(x) ?? x) : x);

/** The merchants the addon has seen (upstream `scan.vendors`). */
function vendors(db: LuaTable): Record<string, Doc> {
  const out: Record<string, Doc> = {};
  for (const [vid, v] of Object.entries(tableOf(db.__vendors))) {
    if (!isTable(v) || !isTable(v.items)) continue;
    const items: Record<string, Doc> = {};
    for (const [iid, row] of Object.entries(v.items)) {
      if (!isId(iid) || !isTable(row)) continue;
      const item: Doc = {
        price: intOr(row.price, 0),
        stack: intOr(row.stack, 1),
        n: row.n === undefined ? -1 : pyInt(row.n, -1),
        usable: truthy(row.usable),
        t: intOr(row.t, 0),
      };
      if (isTable(row.cost)) {
        item.cost = new Map(Object.entries(row.cost).filter(([k]) => isId(k)).map(([k, c]) => [Number(k), pyInt(c, 0)]));
      }
      items[iid] = item;
    }
    out[vid] = {
      name: strOr(v.name),
      map: intOr(v.map, 0),
      x: floatOr(v.x),
      y: floatOr(v.y),
      t: intOr(v.t, 0),
      faction: strOr(v.faction),
      build: asIs(v.build),
      items,
    };
  }
  return out;
}

/** The trainers the addon has seen (upstream `scan.trainers`). */
function trainers(db: LuaTable): Record<string, Doc> {
  const out: Record<string, Doc> = {};
  for (const [tid, t] of Object.entries(tableOf(db.__trainers))) {
    if (!isTable(t) || !isTable(t.teaches) || !truthy(t.skill)) continue;
    const teaches: Record<string, number> = {};
    for (const [name, level] of Object.entries(t.teaches)) {
      const n = numeric(level);
      if (n !== null) teaches[name] = pyInt(n, 0);
    }
    out[tid] = {
      name: strOr(t.name),
      map: intOr(t.map, 0),
      x: floatOr(t.x),
      y: floatOr(t.y),
      t: intOr(t.t, 0),
      faction: strOr(t.faction),
      build: asIs(t.build),
      skill: strOr(t.skill),
      teaches,
    };
  }
  return out;
}

/** The recipe scrolls the addon looked at (upstream `scan.recipes`, as vendors_document has them). */
function recipes(db: LuaTable): Record<string, Doc> {
  const out: Record<string, Doc> = {};
  for (const [iid, row] of Object.entries(tableOf(db.__recipes))) {
    if (!isId(iid) || !isTable(row)) continue;
    const level = numeric(row.l);
    if (level === null || level < 1 || level > 100) continue;
    const recipe: Doc = { level: pyInt(level, 0), t: intOr(row.t, 0) };
    const tip = listOf(row.tip);
    if (tip && tip.length > 0 && tip.length <= 2 * MAX_TIP_LINES && tip.length % 2 === 0 && tip.every((n) => isInt(n) && n > 0 && n <= 100)) {
      recipe.tip = tip;
    }
    if (isInt(row.made) && row.made > 0) {
      recipe.made = row.made;
      if (isInt(row.madel) && row.madel >= 0 && row.madel <= 100) recipe.made_level = row.madel;
    }
    out[iid] = recipe;
  }
  return out;
}

/** The colours each known recipe showed (upstream `scan.colours`): a pair out of bounds is left out, a row left with none passed over. */
function colours(db: LuaTable): Record<string, Doc> {
  const out: Record<string, Doc> = {};
  let rows = 0;
  for (const [spell, row] of Object.entries(tableOf(db.__colours))) {
    if (!isId(spell) || Number(spell) <= 0 || !isTable(row)) continue;
    const pairs: Doc = {};
    for (const k of COLOUR_KEYS) {
      const pair = listOf(row[k]);
      if (pair?.length === 2 && isInt(pair[0]) && isInt(pair[1]) && 1 <= pair[0] && pair[0] <= pair[1] && pair[1] <= COLOUR_MAX_SKILL) {
        pairs[k] = [pair[0], pair[1]];
      }
    }
    if (Object.keys(pairs).length && rows < MAX_COLOURED) {
      out[spell] = { ...pairs, t: typeof row.t === "number" ? pyInt(row.t, 0) : 0 };
      rows++;
    }
  }
  return out;
}

const whole = (x: unknown, lo = 0, hi = MAX_TIME): x is number => typeof x === "number" && Number.isInteger(x) && x >= lo && x <= hi;

/** Why a document's colours are not what they should be, or null (upstream `check_colours`). */
function checkColours(colours: Record<string, Doc>): string | null {
  const rows = Object.entries(colours);
  if (rows.length > MAX_COLOURED) return "too many recipe colours";
  for (const [spell, row] of rows) {
    const keys = Object.keys(row);
    if (!/^[0-9]{1,10}$/.test(spell) || !whole(row.t) || keys.length < 2 || !keys.every((k) => k === "t" || (COLOUR_KEYS as readonly string[]).includes(k))) {
      return `recipe colour ${spell.slice(0, 20)} is not a row`;
    }
    for (const c of COLOUR_KEYS) {
      const pair = row[c] ?? [1, 1];
      if (!(Array.isArray(pair) && pair.length === 2 && whole(pair[0], 1, COLOUR_MAX_SKILL) && whole(pair[1], pair[0], COLOUR_MAX_SKILL))) {
        return `recipe colour ${spell}: ${c} is not [lowest, highest skill]`;
      }
    }
  }
  return null;
}

/**
 * The fwc-vendors/1 document of a saved file's sightings, and why its recipe
 * colours were left out when they were (upstream `vendors_document` then
 * `drop_bad_colours`). Null when the file holds no merchant, trainer or
 * recipe scroll: colours alone are no document at the pipe.
 */
export function sightingsDocument(db: LuaTable, helper: string): { doc: SightingsDoc; dropped: string | null } | null {
  const doc: SightingsDoc = { format: SIGHTINGS_FORMAT, helper, vendors: vendors(db), trainers: trainers(db), recipes: recipes(db) };
  if (!Object.keys(doc.vendors).length && !Object.keys(doc.trainers).length && !Object.keys(doc.recipes).length) return null;
  const coloured = colours(db);
  let dropped: string | null = null;
  if (Object.keys(coloured).length) {
    dropped = checkColours(coloured);
    if (!dropped) doc.colours = coloured;
  }
  return { doc, dropped };
}

/** The sightings' mark: what they say, less the helper's version (upstream `mark_vendors`). */
export function markSightings(doc: SightingsDoc): string {
  const said: unknown[] = [doc.vendors, doc.trainers, doc.recipes, ...(doc.colours && Object.keys(doc.colours).length ? [doc.colours] : [])];
  return new Bun.CryptoHasher("sha256").update(pythonJson(said, true)).digest("hex").slice(0, 32);
}

const value = (x: unknown): unknown => (x instanceof PyFloat ? x.value : x);
const onMap = (place: Doc): boolean => ["x", "y"].every((k) => typeof value(place[k]) === "number" && (value(place[k]) as number) >= 0 && (value(place[k]) as number) <= 1);
const placed = (place: Doc): boolean =>
  Number.isInteger(place.map) && Number.isInteger(place.t) && ["", ...FACTIONS].includes(place.faction ?? "");
/** Python's len() of a string: code points, not UTF-16 units. */
const chars = (s: string): number => [...s].length;
const named = (id: string, place: unknown): place is Doc =>
  chars(id) > 0 && chars(id) <= 80 && isDoc(place) && typeof place.name === "string" && chars(place.name) <= 80;
const isDoc = (x: unknown): x is Doc => typeof x === "object" && x !== null && !Array.isArray(x) && !(x instanceof Map);

/** Whether a recipe row's tip, made and made_level, those it has, are what they should be. */
function recipeExtras(row: Doc): boolean {
  const tip = row.tip ?? [2, 2];
  if (!(Array.isArray(tip) && tip.length > 0 && tip.length <= 8 && tip.length % 2 === 0 && tip.every((n) => whole(n, 1, 100)))) return false;
  if ("made" in row && !whole(row.made, 1, 10 ** 10)) return false;
  return !("made_level" in row) || ("made" in row && whole(row.made_level, 0, 100));
}

/** Why the pipe would refuse this document, or null when it takes it (upstream `check_vendors`). */
export function checkSightings(doc: SightingsDoc): string | null {
  const { vendors, trainers, recipes } = doc;
  if (!Object.keys(vendors).length && !Object.keys(trainers).length && !Object.keys(recipes).length) return "no vendors";
  if (Object.keys(vendors).length > 2000) return "too many vendors";
  if (Object.keys(trainers).length > 500) return "too many trainers";
  if (Object.keys(recipes).length > 3000) return "too many recipes";
  for (const [iid, row] of Object.entries(recipes)) {
    if (!/^[0-9]{1,10}$/.test(iid) || !Number.isInteger(row.level) || row.level < 1 || row.level > 100 || !Number.isInteger(row.t)) {
      return `recipe ${iid.slice(0, 20)}: not a level`;
    }
    if (!recipeExtras(row)) return `recipe ${iid.slice(0, 20)}: its tip, made or made_level is not what it should be`;
  }
  for (const [tid, t] of Object.entries(trainers)) {
    const id = tid.slice(0, 40);
    if (!named(tid, t)) return `trainer ${id} is not a trainer`;
    if (!placed(t)) return `trainer ${id}: no map, time or faction`;
    if (!onMap(t)) return `trainer ${id}: not on its map`;
    if (typeof t.skill !== "string" || !t.skill || chars(t.skill) > 40) return `trainer ${id}: no skill`;
    if (!isDoc(t.teaches) || Object.keys(t.teaches).length > 400) return `trainer ${id}: no services, or too many`;
    for (const [name, level] of Object.entries(t.teaches)) {
      if (chars(name) > 80 || !Number.isInteger(level) || (level as number) < 0) return `trainer ${id}: ${name.slice(0, 40)} is not a service`;
    }
  }
  for (const [vid, v] of Object.entries(vendors)) {
    const id = vid.slice(0, 40);
    if (!named(vid, v)) return `vendor ${id} is not a vendor`;
    if (!placed(v)) return `vendor ${id}: no map, time or faction`;
    if (!onMap(v)) return `vendor ${id}: not on its map`;
    if (!isDoc(v.items) || Object.keys(v.items).length > 400) return `vendor ${id}: no items, or too many`;
    for (const [iid, row] of Object.entries(v.items as Record<string, unknown>)) {
      if (!/^[0-9]{1,10}$/.test(iid) || !isDoc(row) || !["price", "stack", "n", "t"].every((k) => Number.isInteger(row[k]))) {
        return `vendor ${id}: item ${iid.slice(0, 20)} is not a ware`;
      }
    }
  }
  return null;
}
