/**
 * Queue.lua: the lists of items the scanner scans at the auction house
 * (project-owned, adapted from ForeverWowCraft-Helper v1.8.12,
 * fwchelper/pipe.py: check_lists, and fwchelper/scan.py: write_queue, MIT).
 * See docs/foreverwowcraft-provenance.md.
 *
 *   fwc-lists/1   {"format": "fwc-lists/1", "generated": <time>, "queue": {"<list name>": [[item id, "name"], ...]}}
 *   Queue.lua     FWCS_QUEUE = { ["list name"] = { {itemID, "item name"}, ... }, ... }
 *
 * The scanner ships with the lists the project generated once; the lists the
 * pipe serves replace them. The file is loaded by the game as code, so every
 * name goes through the ported Lua writer (lua.ts) and the document is
 * checked first. Pure: the sender (Sender.ts) fetches and writes.
 *
 * Changes from upstream: the first comment line names WoWDeck; an item id
 * must be a whole number JavaScript holds exactly (upstream takes any int, a
 * JSON `true` among them).
 */
import { luaString } from "./lua";

export const LISTS_FORMAT = "fwc-lists/1";
/** Characters of a list's name or a row's name. */
const MAX_LIST_NAME = 80;

export type Queue = Record<string, [number, string][]>;

/** Python's `isinstance(x, str) and len(x) <= most`: code points, not UTF-16 units. */
const text = (x: unknown, most = MAX_LIST_NAME): boolean => typeof x === "string" && [...x].length <= most;

/** What is wrong with a fwc-lists/1 document, or null when it is usable (upstream `check_lists`). */
export function checkLists(doc: unknown): string | null {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc) || (doc as Record<string, unknown>).format !== LISTS_FORMAT) {
    return `not a ${LISTS_FORMAT} document`;
  }
  const queue = (doc as Record<string, unknown>).queue;
  if (typeof queue !== "object" || queue === null || Array.isArray(queue)) return "no queue";
  for (const [name, rows] of Object.entries(queue)) {
    if (!text(name)) return `list ${name.slice(0, 40)}: its name is not text of at most ${MAX_LIST_NAME} characters`;
    const usable = (r: unknown) => Array.isArray(r) && r.length === 2 && Number.isSafeInteger(r[0]) && text(r[1]);
    if (!Array.isArray(rows) || !rows.every(usable)) {
      return `list ${name.slice(0, 40)} is not [[item id, name], ...] with names of at most ${MAX_LIST_NAME} characters`;
    }
  }
  return null;
}

/** The lists of a checked document. */
export const queueOf = (doc: unknown): Queue => (doc as { queue: Queue }).queue;

/** Queue.lua's text (upstream `write_queue`, replacing every list). */
export function queueText(queue: Queue): string {
  const lines = [
    "-- Written by WoWDeck from the lists the pipe serves; do not edit by hand.",
    '-- FWCS_QUEUE = { ["list name"] = { {itemID, "item name"}, ... }, ... }',
    "FWCS_QUEUE = {",
  ];
  for (const [name, items] of Object.entries(queue)) {
    lines.push(`  [${luaString(name)}] = {`);
    for (const [id, itemName] of items) lines.push(`    {${id}, ${luaString(itemName)}},`);
    lines.push("  },");
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}
