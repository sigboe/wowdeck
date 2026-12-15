/**
 * What the ForeverWowCraft modules share (project-owned): their structured
 * log line on stderr, and reading WoWDeck's kept files.
 */
import { readFile } from "../fs/disk";

/** A structured log line under `component` (AGENTS.md: logging). Never a token or a keyed URL. */
export const logger =
  (component: string) =>
  (fields: Record<string, unknown>): void =>
    console.error(JSON.stringify({ component, ...fields }));

/** The ForeverWowCraft helper's log line. */
export const log = logger("foreverwowcraft");

/** A file's text, or null when it can't be read. */
export const readText = (path: string): Promise<string | null> => readFile(path, "utf8").then((text) => text, () => null);

/** A JSON file's value, or null when it can't be read or isn't JSON. */
export async function readJson<T>(path: string): Promise<T | null> {
  const text = await readText(path);
  try {
    return text === null ? null : (JSON.parse(text) as T);
  } catch {
    return null;
  }
}
