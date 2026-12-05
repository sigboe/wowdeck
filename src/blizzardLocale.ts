/**
 * Install WoW asks no language or region question (#406): it sets up
 * Battle.net and downloads the client in the locale Steam's UI language
 * maps to, and in the region Steam's country maps to. Pure mappings;
 * steamLocale.ts reads what Steam says.
 */

import type { BlizzardRegion } from "../backend/src/api/contracts";

/** Blizzard's locale when nothing better is known; every client offers it. */
export const ENGLISH = "enUS";

/**
 * Steam's UI languages (their API names) that WoW has a client language
 * for. Steam's other languages (Japanese, Polish, Dutch, …) have none in
 * any WoW client's install form, so they set up in English: Battle.net
 * gets the same locale as the client, and only locales WoW offers are
 * known to work with Blizzard's installer.
 */
const STEAM_TO_BLIZZARD: Record<string, string> = {
  english: "enUS",
  german: "deDE",
  french: "frFR",
  italian: "itIT",
  spanish: "esES",
  latam: "esMX",
  // WoW's one Portuguese is Brazil's.
  portuguese: "ptBR",
  brazilian: "ptBR",
  russian: "ruRU",
  koreana: "koKR",
  schinese: "zhCN",
  tchinese: "zhTW",
};

/** A locale's name where Install WoW shows it (C02: the UI's own language, English). */
const LOCALE_NAMES: Record<string, string> = {
  enUS: "English",
  deDE: "German",
  frFR: "French",
  itIT: "Italian",
  esES: "Spanish (Spain)",
  esMX: "Spanish (Latin America)",
  ptBR: "Portuguese (Brazil)",
  ruRU: "Russian",
  koKR: "Korean",
  zhCN: "Chinese (Simplified)",
  zhTW: "Chinese (Traditional)",
};

/**
 * Countries (ISO 3166-1 alpha-2, as Steam's GetIPCountry answers) that
 * play in region eu: Europe, Russia and its neighbours, the Middle East and
 * Africa, whose players are nearest Blizzard's European realms.
 */
const EU = new Set(
  (
    "AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GL GR HR HU IE IM IS IT JE LI LT LU LV " +
    "MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK " +
    "AM AZ GE KG KZ TJ TM UZ " +
    "AE BH IL IQ IR JO KW LB OM PS QA SA SY TR YE " +
    "AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU " +
    "MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW"
  ).split(" "),
);

/**
 * Countries outside region eu with a region of their own. There is no
 * China region (#372): Install WoW downloads through Blizzard's global
 * patch service, and China's own Battle.net is run apart from it. A
 * Chinese country gets region tw, the nearest one that serves Chinese
 * players (Taiwan, Hong Kong, Macau) and offers Chinese clients.
 */
const ASIA: Record<string, BlizzardRegion> = {
  KR: "kr",
  TW: "tw",
  HK: "tw",
  MO: "tw",
  CN: "tw",
};

/** Blizzard's locale for Steam's UI language (`german` → `deDE`); English for anything else. */
export function blizzardLocale(steamLanguage: string | null): string {
  return (steamLanguage && STEAM_TO_BLIZZARD[steamLanguage]) || ENGLISH;
}

/**
 * Blizzard's region for Steam's country (`NO` → `eu`): eu, kr or tw where
 * the country plays there, us for the Americas, Oceania, the rest of Asia
 * and a country Steam didn't name.
 */
export function blizzardRegion(country: string | null): BlizzardRegion {
  if (!country) return "us";
  return ASIA[country] ?? (EU.has(country) ? "eu" : "us");
}

/** The client's language: the locale when its install form offers it, else English. */
export function clientLanguage(locale: string, offered: readonly string[]): string {
  return offered.includes(locale) ? locale : ENGLISH;
}

/** A locale's name for the player (`deDE` → German). */
export function localeName(locale: string): string {
  return LOCALE_NAMES[locale] ?? locale;
}
