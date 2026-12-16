/**
 * When each auction house was last scanned by anyone (project-owned, adapted
 * from ForeverWowCraft-Helper v1.8.12, fwchelper/fresh.py, MIT). See
 * docs/foreverwowcraft-provenance.md.
 *
 *     FWCS_FRESH = { written = <time>, fresh = <seconds a scan stays fresh>,
 *                    houses = { ["<realm>"] = { ["<faction>"] = { newest = <time> } } } }
 *
 * The pipe takes one scan of a house per `fresh` seconds. WoWDeck learns each
 * house's newest scan from the pipe's answers to what it sends (a 201 or 200:
 * the scan it sent; a 409: the newest the pipe holds and when it wants one
 * again), skips a scan the pipe would refuse, and writes what it learned into
 * Fresh.lua, so the addon offers a scan only when one is wanted. Pure: the
 * sender (Sender.ts) reads and writes the files.
 */
import { lua } from "./lua";
import type { LuaTable } from "../tsm/SavedVariables";
import { FACTIONS, isTable } from "./savedFile";

/** Seconds a scan stays fresh when nothing better is known (the pipe's own, as of 2026). */
const DEFAULT_FRESH = 600;
/** A `fresh` outside these seconds is no value the pipe would give. */
const FRESH_RANGE: [number, number] = [60, 86400];
/** Seconds a time the pipe gives may be ahead of this clock. */
const CLOCK_AHEAD = 600;
export const FRESH_GLOBAL = "FWCS_FRESH";

/** What WoWDeck learned: houses by "<realm>|<faction>". */
export interface FreshTold {
  fresh: number;
  houses: Record<string, { newest: number }>;
}

const isWhole = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x);
const seconds = (x: unknown): number | null => (isWhole(x) && x >= FRESH_RANGE[0] && x <= FRESH_RANGE[1] ? x : null);

/** Whether `x` can be a house's newest scan: whole, after 0, not far ahead of `now` (seconds). */
export const aTime = (x: unknown, now: number): x is number => isWhole(x) && x > 0 && x <= now + CLOCK_AHEAD;

/** How long a scan stays fresh by a 409's `newest` and `wanted_from`; null when they don't say. */
export function freshWindow(newest: unknown, wantedFrom: unknown): number | null {
  return isWhole(newest) && isWhole(wantedFrom) ? seconds(wantedFrom - newest) : null;
}

/**
 * The newest scan the pipe holds of this house when one is fresh enough that
 * it would refuse another taken at `scannedAt`; null when it would take one.
 */
export function notNeeded(told: FreshTold | null, realm: string, faction: string, scannedAt: number): number | null {
  if (!told) return null;
  const newest = told.houses[`${realm}|${faction}`]?.newest ?? 0;
  return newest && scannedAt - newest < (told.fresh || DEFAULT_FRESH) ? newest : null;
}

/** What Fresh.lua says, from its FWCS_FRESH global; null when it says nothing usable. */
export function known(global: unknown, now: number): FreshTold | null {
  if (!isTable(global as LuaTable) || !isTable((global as LuaTable).houses)) return null;
  const held = global as LuaTable;
  const houses: FreshTold["houses"] = {};
  for (const [realm, byFaction] of Object.entries(held.houses as LuaTable)) {
    if (!isTable(byFaction)) continue;
    for (const [faction, house] of Object.entries(byFaction)) {
      if (isTable(house) && aTime(house.newest, now)) houses[`${realm}|${faction}`] = { newest: house.newest };
    }
  }
  return { fresh: seconds(held.fresh) ?? DEFAULT_FRESH, houses };
}

/**
 * What to know once the pipe said the house has a scan from `newest`, keeping
 * the other houses while they are fresh (upstream `learn`); null when the
 * answer says nothing to trust. `fresh` is the window a 409 gave.
 */
export function learn(
  before: FreshTold | null,
  realm: string,
  faction: string,
  newest: unknown,
  fresh: number | null,
  now: number,
): FreshTold | null {
  if (!realm.trim() || realm.includes("|") || ![...FACTIONS, ""].includes(faction) || !aTime(newest, now)) return null;
  const keeps = seconds(fresh) ?? seconds(before?.fresh) ?? DEFAULT_FRESH;
  const key = `${realm}|${faction}`;
  const houses = { ...before?.houses, [key]: { newest: Math.max(newest, before?.houses[key]?.newest ?? 0) } };
  return { fresh: keeps, houses: Object.fromEntries(Object.entries(houses).filter(([, h]) => h.newest + keeps > now)) };
}

/** Fresh.lua's text: a header, then the FWCS_FRESH table the addon reads. */
export function freshText(told: FreshTold, now: number): string {
  const houses: Record<string, Record<string, { newest: number }>> = {};
  for (const [key, house] of Object.entries(told.houses)) {
    const at = key.indexOf("|");
    (houses[key.slice(0, at)] ??= {})[key.slice(at + 1)] = { newest: house.newest };
  }
  return [
    "-- Written by WoWDeck from the pipe's answers to the scans it sends; do not edit by hand.",
    "-- When each auction house was last scanned by anyone. See fwchelper/fresh.py.",
    `${FRESH_GLOBAL} = ${lua({ written: now, fresh: told.fresh, houses })}`,
    "",
  ].join("\n");
}
