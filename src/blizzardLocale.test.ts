import { describe, expect, test } from "bun:test";
import type { BlizzardRegion } from "../backend/src/api/contracts";
import { blizzardLocale, blizzardRegion, clientLanguage, localeName } from "./blizzardLocale";

/**
 * Every UI language Steam offers, as `SteamClient.Settings
 * .GetAvailableLanguages()` named them on kaptan (DEVICE 2026-12-03, Steam
 * client of that day), and Blizzard's locale Install WoW sets up in. A
 * language WoW has no client for gets English.
 */
const STEAM_LANGUAGES: [string, string][] = [
  ["english", "enUS"],
  ["german", "deDE"],
  ["french", "frFR"],
  ["italian", "itIT"],
  ["spanish", "esES"],
  ["latam", "esMX"],
  ["portuguese", "ptBR"],
  ["brazilian", "ptBR"],
  ["russian", "ruRU"],
  ["koreana", "koKR"],
  ["schinese", "zhCN"],
  ["tchinese", "zhTW"],
  ["japanese", "enUS"],
  ["thai", "enUS"],
  ["indonesian", "enUS"],
  ["malay", "enUS"],
  ["bulgarian", "enUS"],
  ["czech", "enUS"],
  ["danish", "enUS"],
  ["greek", "enUS"],
  ["hungarian", "enUS"],
  ["dutch", "enUS"],
  ["norwegian", "enUS"],
  ["polish", "enUS"],
  ["romanian", "enUS"],
  ["finnish", "enUS"],
  ["swedish", "enUS"],
  ["turkish", "enUS"],
  ["vietnamese", "enUS"],
  ["ukrainian", "enUS"],
];

describe("Blizzard's locale from Steam's UI language", () => {
  test("covers the thirty languages Steam offers", () => {
    expect(STEAM_LANGUAGES).toHaveLength(30);
  });

  test.each(STEAM_LANGUAGES)("Steam in %s sets up in %s", (steam, locale) => {
    expect(blizzardLocale(steam)).toBe(locale);
  });

  test.each([[null], [""], ["klingon"], ["German"]])(
    "a language Steam didn't name, or one it doesn't use (%p), is English",
    (steam) => {
      expect(blizzardLocale(steam)).toBe("enUS");
    },
  );
});

describe("Blizzard's region from Steam's country", () => {
  test.each<[string, BlizzardRegion]>([
    ["US", "us"],
    ["CA", "us"],
    ["MX", "us"],
    ["BR", "us"],
    ["AU", "us"],
    ["NZ", "us"],
    ["SG", "us"],
    ["JP", "us"],
    ["NO", "eu"],
    ["DE", "eu"],
    ["GB", "eu"],
    ["FR", "eu"],
    ["ES", "eu"],
    ["PL", "eu"],
    ["RU", "eu"],
    ["UA", "eu"],
    ["TR", "eu"],
    ["IL", "eu"],
    ["SA", "eu"],
    ["ZA", "eu"],
    ["EG", "eu"],
    ["KR", "kr"],
    ["TW", "tw"],
    ["HK", "tw"],
    ["MO", "tw"],
    // No China region (#406): the nearest one that serves Chinese, Taiwan's.
    ["CN", "tw"],
  ])("%s plays in region %s", (country, region) => {
    expect(blizzardRegion(country)).toBe(region);
  });

  test.each([[null], [""], ["XX"], ["no"]])(
    "a country Steam didn't name, or one it can't be (%p), is region us",
    (country) => {
      expect(blizzardRegion(country)).toBe("us");
    },
  );
});

describe("the client's language", () => {
  // Classic Era's form on kaptan (spike #366): no Italian.
  const CLASSIC_ERA = [
    "enUS",
    "esMX",
    "ptBR",
    "deDE",
    "esES",
    "frFR",
    "ruRU",
    "koKR",
    "zhTW",
    "zhCN",
  ];

  test("is the locale when the client's form offers it", () => {
    expect(clientLanguage("deDE", CLASSIC_ERA)).toBe("deDE");
  });

  test("falls back to English when the form doesn't offer it", () => {
    expect(clientLanguage("itIT", CLASSIC_ERA)).toBe("enUS");
  });
});

describe("a locale's name on the start page", () => {
  test.each([
    ["enUS", "English"],
    ["deDE", "German"],
    ["esMX", "Spanish (Latin America)"],
    ["esES", "Spanish (Spain)"],
    ["ptBR", "Portuguese (Brazil)"],
    ["zhCN", "Chinese (Simplified)"],
    ["zhTW", "Chinese (Traditional)"],
  ])("%s reads %s", (locale, name) => {
    expect(localeName(locale)).toBe(name);
  });
});
