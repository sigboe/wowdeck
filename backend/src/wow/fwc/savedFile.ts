/**
 * What the scanner saved (project-owned, adapted from ForeverWowCraft-Helper
 * v1.8.12, fwchelper/scan.py: find_saved_variables, saved_db, _datasets,
 * realm_ids, house_of, known_realms, split_key, and fwchelper/plans.py:
 * characters, MIT). See docs/foreverwowcraft-provenance.md.
 *
 *   FWCS_DB["<realm>|<faction>"][itemID]   a scanned auction house
 *   FWCS_DB.__chars                        the characters the addon has seen: read to know whose
 *                                          routes to fetch, never sent
 *   FWCS_DB.__realms, __groups, __realmids, __realmids_inferred   realm names and ids
 *
 * The client writes the file on /reload or logout. It is read through the
 * engine's shared SavedVariables reader, as data, never as Lua code.
 *
 * Changes from upstream: the shared reader keeps every key as a string, so
 * a number key (`[2589]`) and a string of digits (`["2589"]`) read alike, and
 * a Lua list reads as a table keyed 1..n. The readers here take both.
 */
import { join } from "node:path";
import { listDirectory } from "../fs/safe-fs";
import { stat } from "../fs/disk";
import type { WowInstallation } from "../models";
import { savedVariables, type LuaTable, type LuaValue, type SavedVariablesReader } from "../tsm/SavedVariables";

export const FACTIONS = ["Alliance", "Horde"] as const;
const SAVED_FILES = ["ForeverWowCraftScanner.lua", "ForeverCraftScanner.lua"];
const SAVED = "FWCS_DB";
const OLD_SAVED = "FCS_DB";

export const isTable = (value: LuaValue | undefined): value is LuaTable => typeof value === "object" && value !== null;
export const tableOf = (value: LuaValue | undefined): LuaTable => (isTable(value) ? value : {});
/** A Lua list's items in order, or null when `value` is no list (keys 1..n). */
export function listOf(value: LuaValue | undefined): LuaValue[] | null {
  if (!isTable(value)) return null;
  const keys = Object.keys(value);
  return keys.every((k, i) => k === String(i + 1)) ? keys.map((k) => value[k]!) : null;
}
export const named = (x: LuaValue | undefined): string | null => (typeof x === "string" && x.trim() && x !== "?" ? x : null);
const text = (x: LuaValue | undefined): string => (x === undefined || x === "" || x === false || x === 0 ? "" : String(x));
/** A positive whole id, from a key that is one. */
const idOf = (key: string): number | null => (/^[0-9]+$/.test(key) && Number(key) > 0 ? Number(key) : null);

/** The addon's key of a dataset as [realm, faction]. */
export const splitKey = (key: string): [string, string] => {
  const at = key.indexOf("|");
  return at < 0 ? [key, ""] : [key.slice(0, at), key.slice(at + 1)];
};

/** A realm's name as the addon's ShortName spells it: without spaces, hyphens or apostrophes. */
const short = (name: string): string => name.replace(/[\s\-']/g, "");

/** Every saved file of the scanner (its old name's too) under the installation's WoW accounts, newest first. */
export async function savedFiles(installation: WowInstallation): Promise<string[]> {
  const found: { path: string; mtime: number }[] = [];
  for (const account of await listDirectory(join(installation.location, "WTF", "Account"))) {
    if (!account.isDirectory) continue;
    for (const name of SAVED_FILES) {
      const path = join(account.path, "SavedVariables", name);
      const mtime = await stat(path).then((s) => (s.isFile() ? s.mtimeMs : null), () => null);
      if (mtime !== null) found.push({ path, mtime });
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).map((f) => f.path);
}

/** FWCS_DB of a saved file (FCS_DB under the old name): {} without the file or a readable table. */
export function savedDb(path: string, reader: SavedVariablesReader = savedVariables): LuaTable {
  const read = reader.read(path);
  if (read.status !== "ok") return {};
  for (const name of [SAVED, OLD_SAVED]) {
    const db = read.globals[name];
    if (isTable(db) && Object.keys(db).length) return db;
  }
  return {};
}

/** The auction houses a saved file holds, by the addon's key. One of the house both factions share is passed over. */
export function datasets(db: LuaTable): [realm: string, faction: string][] {
  return Object.entries(db)
    .filter(([key, value]) => !key.startsWith("__") && isTable(value) && ["Alliance", "Horde", ""].includes(splitKey(key)[1]))
    .map(([key]) => splitKey(key));
}

export interface Character {
  name: string;
  realm: string;
  house: string;
  faction: string;
  t: number;
}

/** The characters the addon has seen, the most recent first. */
export function characters(db: LuaTable): Character[] {
  return Object.entries(tableOf(db.__chars))
    .filter((entry): entry is [string, LuaTable] => isTable(entry[1]))
    .map(([key, c]) => ({
      name: text(c.name) || key,
      realm: text(c.realm),
      house: text(c.house),
      faction: text(c.faction),
      t: typeof c.t === "number" ? Math.trunc(c.t) : 0,
    }))
    .sort((a, b) => b.t - a.t);
}

/** The realm ids the addon paired with names: those the game gave, and those it worked out. */
export function realmIds(db: LuaTable): { real: Map<number, string>; inferred: Map<number, string> } {
  const read = (t: LuaValue | undefined) => {
    const out = new Map<number, string>();
    for (const [key, name] of Object.entries(tableOf(t))) {
      const id = idOf(key);
      const value = named(name);
      if (id !== null && value) out.set(id, value);
    }
    return out;
  };
  return { real: read(db.__realmids), inferred: read(db.__realmids_inferred) };
}

/** The key a realm's scans are kept under: its connected group's, else its name without spaces. */
export function houseOf(db: LuaTable, name: string): string {
  const spelt = short(name);
  for (const [key, group] of Object.entries(tableOf(db.__groups))) {
    if (listOf(group)?.includes(spelt)) return key;
  }
  return spelt;
}

/** {house key: a name of it as shown} of every realm the saved file names. */
export function knownRealms(db: LuaTable): Map<string, string> {
  const found = new Map<string, string>();
  const names = tableOf(db.__realms);
  const { real, inferred } = realmIds(db);
  const every: LuaValue[] = [
    ...Object.values(tableOf(db.__chars)).map((c) => (isTable(c) ? c.realm : undefined)).filter((r): r is LuaValue => r !== undefined),
    ...Object.values(names),
    ...real.values(),
    ...inferred.values(),
    ...datasets(db).map(([realm]) => names[realm] ?? realm),
  ];
  for (const name of every) {
    const value = named(name);
    if (value && !found.has(houseOf(db, value))) found.set(houseOf(db, value), value);
  }
  return found;
}
