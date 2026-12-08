/**
 * The language a WoW client downloads in (#406, ADR 0023): the player's
 * locale from Steam when the client's install form offers it, else
 * English (Classic Era's form has no Italian). The install run picks it
 * (InstallRun); the wizard's new-Battle.net path still picks it itself
 * until that path runs through the engine too.
 *
 * Pure: the frontend imports it as it is.
 */

/** Blizzard's locale when nothing better is known; every client offers it. */
export const ENGLISH = "enUS";

/** The client's language: `locale` when its install form offers it, else English. */
export function clientLanguage(locale: string, offered: readonly string[]): string {
  return offered.includes(locale) ? locale : ENGLISH;
}
