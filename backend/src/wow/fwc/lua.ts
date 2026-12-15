/**
 * The Lua writer for the files the game runs (project-owned, adapted from
 * ForeverWowCraft-Helper v1.8.12, fwchelper/plans.py: `lua` and `_digits`,
 * MIT). See docs/foreverwowcraft-provenance.md and THIRD_PARTY_NOTICES.md.
 *
 * Plans.lua, Fresh.lua and Queue.lua are written from downloaded JSON and
 * loaded by the game as code, so this writer is the security boundary: every
 * string is a quoted literal whatever is in it, control characters (but the
 * newline, escaped) and lone surrogates are dropped, a number that isn't
 * finite is refused, and `|` is written `||`, which the game's UI shows as
 * `|` instead of reading a colour code or link. The escaping is upstream's,
 * character for character.
 *
 * Changes from upstream: JavaScript has one number type, so a whole number
 * written with a decimal point in the JSON (`2.0`) is written as `2`, the
 * same Lua value.
 */

/** A number Lua has no literal for (NaN, an infinity): the document is refused. */
export class NotFiniteError extends Error {
  constructor() {
    super("a number that is not finite");
    this.name = "NotFiniteError";
  }
}

/** Whether a key is an id: one to ten ASCII digits (upstream `_digits`). */
export const isDigits = (key: unknown): boolean => /^[0-9]{1,10}$/.test(String(key));

/** A non-whole number rounded to four places, as Python's `repr(round(x, 4))` reads in Lua. */
function decimal(value: number): string {
  const rounded = Number(value.toFixed(4));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/** A string as a quoted Lua literal (upstream's `lua` for a `str`). */
export function luaString(value: string): string {
  let clean = "";
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if ((code >= 0x20 || ch === "\n") && !(code >= 0xd800 && code <= 0xdfff)) {
      clean += ch;
    }
  }
  return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\|/g, "||")}"`;
}

/**
 * A JSON-like value as a Lua literal for the game to load. An object's keys
 * that are ids become number keys. Throws NotFiniteError on NaN or an
 * infinity, and TypeError on anything JSON can't hold.
 */
export function lua(value: unknown, indent = 0): string {
  if (value === null || value === undefined) {
    return "nil";
  }
  if (value === true || value === false) {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new NotFiniteError();
    }
    return Number.isInteger(value) ? String(value) : decimal(value);
  }
  if (typeof value === "string") {
    return luaString(value);
  }
  if (Array.isArray(value)) {
    return `{${value.map((v) => lua(v, indent)).join(",")}}`;
  }
  if (typeof value === "object") {
    const pad = " ".repeat(indent + 1);
    const rows = Object.entries(value as Record<string, unknown>).map(([k, v]) => {
      const key = isDigits(k) ? `[${Number(k)}]` : `[${luaString(k)}]`;
      return `${pad}${key}=${lua(v, indent + 1)},`;
    });
    return rows.length ? `{\n${rows.join("\n")}\n${" ".repeat(indent)}}` : "{}";
  }
  throw new TypeError(`no Lua for ${typeof value}`);
}
