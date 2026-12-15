/**
 * The scans a saved file holds, as the pipe takes them (project-owned,
 * adapted from ForeverWowCraft-Helper v1.8.12, fwchelper/scan.py: datasets,
 * load_scan, attributed_realm, realm_id_of, kind_realm_id, and
 * fwchelper/pipe.py: scan_document, check_scan, pack, mark, MIT). See
 * docs/foreverwowcraft-provenance.md.
 *
 *   FWCS_DB["<realm>|<faction>"][itemID] = { name, t, complete, full,
 *       l = { {unit price, quantity, time left band}, ... } }    one row per auction
 *
 * Everything here is pure: the sender (Sender.ts) reads the file and talks
 * to the pipe. A document and its "already sent" mark come out byte for byte
 * as upstream's (compact JSON, keys sorted by code point, non-ASCII as is),
 * so WoWDeck and the official helper recognise each other's scans.
 *
 * Changes from upstream: the shared SavedVariables reader keeps every key as
 * a string, so an item id is a key of ASCII digits; Python's truthiness is
 * spelled out where upstream relies on it.
 */
import type { LuaTable, LuaValue } from "../tsm/SavedVariables";
import { houseOf, isTable, knownRealms, listOf, named, realmIds, splitKey, tableOf } from "./savedFile";

export const SCAN_FORMAT = "fwc-scan/1";
const FACTION_KEYS = ["Alliance", "Horde", ""];

/** An item id as the reader keeps it: a key of digits (upstream: an int key). */
const isId = (key: string): boolean => /^[0-9]{1,15}$/.test(key);
/** Python's `int(x or 0)` of a number the file holds. */
const int = (x: LuaValue | undefined): number => (typeof x === "number" && Number.isFinite(x) ? Math.trunc(x) : 0);
/** Python's truthiness of a value the file holds. */
export function truthy(x: LuaValue | undefined): boolean {
  if (x === undefined || x === false || x === 0 || x === "") return false;
  return typeof x !== "object" || Object.keys(x).length > 0;
}

/** The auction houses a saved file holds, by the addon's key (upstream `_datasets`). */
function held(db: LuaTable): Map<string, LuaTable> {
  const out = new Map<string, LuaTable>();
  for (const [key, value] of Object.entries(db)) {
    if (!key.startsWith("__") && isTable(value) && FACTION_KEYS.includes(splitKey(key)[1])) out.set(key, value);
  }
  return out;
}

function newestOf(dataset: LuaTable): number {
  let newest = 0;
  for (const [id, record] of Object.entries(dataset)) if (isId(id) && isTable(record)) newest = Math.max(newest, int(record.t));
  return newest;
}

/** The datasets a saved file holds as [realm, faction], the most recently scanned first (upstream `datasets`). */
export function datasetsByNewest(db: LuaTable): [realm: string, faction: string][] {
  return [...held(db)]
    .map(([key, value]) => ({ key, newest: newestOf(value), items: Object.keys(value).filter(isId).length }))
    .sort((a, b) => b.newest - a.newest || b.items - a.items)
    .map(({ key }) => splitKey(key));
}

/** "Stonespine (Horde)", or the realm alone when the faction isn't known (upstream `dataset_name`). */
export const datasetName = (realm: string, faction: string): string => (faction ? `${realm} (${faction})` : realm);

/**
 * The realm a dataset saved with no realm is of, when the file says so with
 * certainty; else null (upstream `attributed_realm`). Certain: the addon
 * paired realm ids, every name and id in the file is of one realm, and every
 * character saved with no realm is the namesake of one saved under it.
 */
export function attributedRealm(db: LuaTable): string | null {
  const { real, inferred } = realmIds(db);
  const known = knownRealms(db);
  if ((!real.size && !inferred.size) || known.size !== 1 || new Set([...real.keys(), ...inferred.keys()]).size > 1) {
    return null;
  }
  const [house, name] = [...known][0]!;
  const chars = Object.values(tableOf(db.__chars)).filter(isTable);
  for (const c of chars) {
    if (named(c.realm)) continue;
    const namesake = chars.some(
      (o) => o.name === c.name && o.faction === c.faction && named(o.realm) && houseOf(db, o.realm as string) === house,
    );
    if (!namesake) return null;
  }
  return house in tableOf(db.__groups) ? house : name;
}

/** The id the addon paired with this realm, and whether it was inferred (upstream `realm_id_of`). */
function realmIdOf(db: LuaTable, realm: string): [number | null, boolean] {
  const house = houseOf(db, realm);
  const { real, inferred } = realmIds(db);
  for (const [ids, guessed] of [[real, false], [inferred, true]] as const) {
    const found = [...ids].filter(([, n]) => houseOf(db, n) === house).map(([id]) => id);
    if (found.length === 1) return [found[0]!, guessed];
    if (found.length) return [null, false];
  }
  return [null, false];
}

const HOUSE_OWN_NAME = /^(?:US|EU|KR|TW)(?:PvE|PvP|RPPvP|RP)$/;
const KIND_OF_NAME: Record<string, string> = { PvE: "PvE", PvP: "PvP", RP: "RP", RPPvP: "RP PvP" };

function idsOfKind(table: LuaValue | undefined, kind: string): Set<number> {
  const out = new Set<number>();
  for (const [key, k] of Object.entries(tableOf(table))) {
    if (/^[0-9]+$/.test(key) && Number(key) > 0 && k === kind) out.add(Number(key));
  }
  return out;
}

/** The id a scan under a house's own name ("USPvE") carries, and whether the game's rules gave it (upstream `kind_realm_id`). */
function kindRealmId(db: LuaTable, realm: string): [number | null, boolean] {
  if (!HOUSE_OWN_NAME.test(realm)) return [null, false];
  const kind = KIND_OF_NAME[realm.slice(2)]!;
  const byRules = idsOfKind(db.__realmrules, kind);
  const ids = new Set([...byRules, ...idsOfKind(db.__realmkinds, kind)]);
  if (ids.size !== 1) return [null, false];
  const only = [...ids][0]!;
  return [only, byRules.has(only)];
}

interface Rung {
  price: number;
  stack: number;
  band: number;
}

export interface ScanDoc {
  format: typeof SCAN_FORMAT;
  realm: string;
  faction: string;
  scanned_at: number;
  helper: string;
  items: Record<string, { t: number; l: number[][]; name?: string; full?: 1 }>;
  realm_names?: Record<string, string>;
  connected?: string[];
  realm_id?: number;
  realm_id_inferred?: true;
  realm_id_said?: true;
  realm_id_rules?: true;
}

/**
 * The fwc-scan/1 document of one dataset (upstream `load_scan` then
 * `scan_document`): only items the addon finished, each auction a rung of a
 * ladder grouped with its equals. `asRealm` is the realm of a dataset saved
 * with none (attributedRealm). Null when the file has no such dataset.
 */
export function scanDocument(db: LuaTable, realm: string, faction: string, helper: string, asRealm: string | null = null): ScanDoc | null {
  const dataset = held(db).get(`${realm}|${faction}`) ?? (faction ? undefined : held(db).get(realm));
  if (!dataset) return null;
  const items: ScanDoc["items"] = {};
  let scannedAt = 0;
  const ids = Object.keys(dataset).filter(isId).map(Number).sort((a, b) => a - b);
  for (const id of ids) {
    const record = dataset[String(id)];
    if (!isTable(record) || !truthy(record.complete)) continue;
    const rows: Rung[] = [];
    for (const row of listOf(record.l) ?? []) {
      const r = listOf(row);
      if (!r || r.length < 2) continue;
      const third = r[2];
      const band = typeof third === "number" && Number.isInteger(third) && third >= 1 && third <= 4 ? third : 0;
      rows.push({ price: int(r[0]), stack: int(r[1]), band });
    }
    const banded = rows.some((r) => r.band);
    // Under a copper a unit is a copper.
    const kinds = new Map<string, Rung & { count: number }>();
    for (const r of rows) {
      const rung = { price: Math.max(1, r.price), stack: r.stack, band: banded ? r.band : 0 };
      const key = `${rung.price}/${rung.stack}/${rung.band}`;
      const had = kinds.get(key);
      if (had) had.count++;
      else kinds.set(key, { ...rung, count: 1 });
    }
    const ladder = [...kinds.values()]
      .sort((a, b) => a.price - b.price || a.stack - b.stack || a.band - b.band || a.count - b.count)
      .map((k) => (k.band ? [k.price, k.stack, k.count, k.band] : [k.price, k.stack, k.count]));
    const t = int(record.t);
    const row: ScanDoc["items"][string] = { t, l: ladder };
    if (typeof record.name === "string" && record.name) row.name = record.name;
    if (truthy(record.full)) row.full = 1;
    items[String(id)] = row;
    scannedAt = Math.max(scannedAt, t);
  }

  const shown = !realm && asRealm ? asRealm : realm;
  const doc: ScanDoc = { format: SCAN_FORMAT, realm: shown, faction, scanned_at: scannedAt, helper, items };
  const names = Object.entries(tableOf(db.__realms)).filter((e): e is [string, string] => typeof e[1] === "string");
  if (names.length) doc.realm_names = Object.fromEntries(names);
  const group = listOf(tableOf(db.__groups)[shown]);
  if (group?.length) doc.connected = group.map(String);
  if (shown) {
    let [id, inferred] = realmIdOf(db, shown);
    let said = false;
    let rules = false;
    if (id === null) {
      [id, rules] = kindRealmId(db, shown);
      said = id !== null && !rules;
      inferred = false;
    }
    if (id !== null) {
      doc.realm_id = id;
      if (inferred) doc.realm_id_inferred = true;
      if (said) doc.realm_id_said = true;
      if (rules) doc.realm_id_rules = true;
    }
  }
  return doc;
}

// ---- Python's JSON, for the bytes and the marks --------------------------------------------------
const HEX = "0123456789abcdef";
const u4 = (code: number) => `\\u${HEX[(code >> 12) & 15]}${HEX[(code >> 8) & 15]}${HEX[(code >> 4) & 15]}${HEX[code & 15]}`;

/**
 * A number Python holds as a float (upstream's `float(...)`): JSON writes it
 * as Python's repr does, `1.0` and `1.234e-05` where JavaScript writes `1`
 * and `0.00001234`.
 */
export class PyFloat {
  constructor(readonly value: number) {}
}

/** Python's repr of a float. */
function floatRepr(x: number): string {
  if (!Number.isFinite(x)) throw new Error("a number that is not finite");
  if (Object.is(x, -0)) return "-0.0";
  const [digits, exp] = x.toExponential().split("e") as [string, string];
  const power = Number(exp);
  if (power < -4 || power >= 16) return `${digits}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  return Number.isInteger(x) ? `${x}.0` : String(x);
}

/**
 * A string as json.dumps writes it: non-ASCII as is, or with `ascii`
 * (ensure_ascii=True) everything past `~` as a \u escape, a character past
 * the Basic Multilingual Plane as its surrogate pair.
 */
function pyString(s: string, ascii: boolean): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const code = s.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || (ascii && code > 0x7e)) out += u4(code);
    else out += ch;
  }
  return `${out}"`;
}

/** By code point, as Python orders str keys (UTF-16 order differs past the Basic Multilingual Plane). */
function byCodePoint(a: string, b: string): number {
  const x = Array.from(a, (c) => c.codePointAt(0)!);
  const y = Array.from(b, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

/**
 * json.dumps(value, separators=(",", ":"), sort_keys=True, ensure_ascii=`ascii`).
 * A Map stands for a dict keyed by ints: Python sorts those by number
 * before writing them as strings.
 */
export function pythonJson(value: unknown, ascii = false): string {
  const json = (v: unknown) => pythonJson(v, ascii);
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof PyFloat) return floatRepr(value.value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("a number that is not finite");
    return String(value);
  }
  if (typeof value === "string") return pyString(value, ascii);
  if (Array.isArray(value)) return `[${value.map(json).join(",")}]`;
  if (value instanceof Map) {
    return `{${[...(value as Map<number, unknown>)]
      .sort(([a], [b]) => a - b)
      .map(([k, v]) => `"${k}":${json(v)}`)
      .join(",")}}`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort(byCodePoint)
      .map((k) => `${pyString(k, ascii)}:${json(record[k])}`)
      .join(",")}}`;
  }
  throw new Error(`no JSON for ${typeof value}`);
}

/** The document as it travels: compact JSON with sorted keys, gzipped (upstream `pack`). */
export const pack = (doc: unknown): Uint8Array => Bun.gzipSync(new TextEncoder().encode(pythonJson(doc)), { level: 9 });

/**
 * What a scan says, whichever helper sends it: the SHA-256 of its auction
 * house and items alone (upstream `mark`). "Already sent" goes by it.
 */
export const mark = (doc: Pick<ScanDoc, "realm" | "faction" | "items">): string =>
  new Bun.CryptoHasher("sha256").update(pythonJson({ realm: doc.realm, faction: doc.faction, items: doc.items })).digest("hex");

// ---- what the pipe takes: its validator's limits (upstream `check_scan`) ---------------------------
const MAX_ITEMS = 20000;
const MAX_RUNGS = 400000;
const MAX_TIME = 2 ** 32 - 1;
const MAX_NAMES = 1000;
const MAX_TEXT = 200;
const MAX_PRICE = 2 ** 53 - 1;
const MAX_STACK = 1000000;
const MAX_AUCTIONS = 1000000;

const whole = (x: unknown, lo = 0, hi = MAX_TIME): boolean => typeof x === "number" && Number.isInteger(x) && x >= lo && x <= hi;
const text = (x: unknown, most = MAX_TEXT): boolean => typeof x === "string" && x.length <= most;

/** Why the pipe would refuse this document, or null when it takes it. */
export function checkScan(doc: ScanDoc): string | null {
  if (doc.format !== SCAN_FORMAT) return `not a ${SCAN_FORMAT} document`;
  if (!doc.realm.trim() || doc.realm.length > 80) return "no realm";
  if (!FACTION_KEYS.includes(doc.faction)) return "faction is not one of Alliance, Horde";
  if (!whole(doc.scanned_at)) return "scanned_at is not a time";
  if (!text(doc.helper)) return "helper is not a version";
  const names = Object.entries(doc.realm_names ?? {});
  if (names.length > MAX_NAMES || names.some(([k, v]) => !text(k, 80) || !text(v, 80))) return "realm_names is not {realm: name}";
  const group = doc.connected ?? [];
  if (group.length > MAX_NAMES || group.some((g) => !text(g, 80))) return "connected is not a list of realms";
  const items = Object.entries(doc.items);
  if (!items.length) return "no items";
  if (items.length > MAX_ITEMS) return "too many items";
  let rungs = 0;
  for (const [key, row] of items) {
    if (!/^[0-9]{1,10}$/.test(key) || !whole(row.t)) return `item ${key.slice(0, 20)} is not an item`;
    if (!text(row.name ?? "")) return `item ${key}: its name is not what it should be`;
    for (const r of row.l) {
      const ok =
        [3, 4].includes(r.length) &&
        whole(r[0], 0, MAX_PRICE) &&
        whole(r[1], 1, MAX_STACK) &&
        whole(r[2], 1, MAX_AUCTIONS) &&
        (r.length === 3 || whole(r[3], 1, 4));
      if (!ok) return `item ${key}: a rung is not [unit price, stack size, auctions, time left]`;
    }
    rungs += row.l.length;
    if (rungs > MAX_RUNGS) return "too many auctions";
  }
  return null;
}
