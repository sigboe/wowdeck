/**
 * Extracted and adapted from WowUp (GPL-3.0).
 * Upstream: wowup/wowup-lib/src/utils/toc.utils.ts
 * Commit: 89a0981ad00290d40368bf2a9f60209a40198502
 * Modified: yes — getTocForGameType/getTocForGameType2 verbatim with
 *   removeExtension inlined; isLoadConditionMet takes a client type, reads
 *   [AllowLoadTextLocale ...] too and tells a line without a condition
 *   apart. Upstream's per-game-type titles are left out: TocParser reads
 *   every field for the client.
 * See docs/wowup-provenance.md.
 */

import type { AddonFolder, } from "../models";
import type { Toc } from "../toc/toc";
import { WowClientType } from "../types";
import { WowGameType, getWowGameType } from "./gametype";

/** The TOC game type and family names of each of our game types: https://warcraft.wiki.gg/wiki/TOC_format */
const TOC_GAME_TYPE_NAMES: Record<WowGameType, readonly string[]> = {
  [WowGameType.Retail]: ["standard", "mainline"],
  [WowGameType.Forever]: ["forever", "camelot", "mainline"],
  [WowGameType.Classic]: ["vanilla", "classic"],
  [WowGameType.BurningCrusade]: ["tbc", "classic"],
  [WowGameType.WOTLK]: ["wrath", "classic"],
  [WowGameType.Cata]: ["cata", "classic"],
  [WowGameType.Mists]: ["mists", "classic"],
};
const KNOWN_TOC_GAME_TYPE_NAMES = new Set([...Object.values(TOC_GAME_TYPE_NAMES).flat(), "plunderstorm", "wowhack"]);
/** WoWDeck shows addon texts in English, whatever language the game runs in. */
const TEXT_LOCALE = "enus";

/** Remove WoW's load conditions: "Title [AllowLoadGameType wrath][ExcludeLoadGameType classic]" -> "Title". Other brackets stay. */
export function stripLoadConditions(text: string): string {
  return text.includes("[") ? text.replace(/\s*\[(Allow|Exclude)Load[^\]]*\]/gi, "").trim() : text;
}

/**
 * Whether the conditions on a TOC line ([AllowLoadGameType ...],
 * [ExcludeLoadGameType ...], [AllowLoadTextLocale ...]) all hold for the
 * client; undefined when it has none. Like the game, an allow list made up
 * only of game types we don't know holds.
 */
export function isLoadConditionMet(line: string, clientType: WowClientType): boolean | undefined {
  const conditions = [...line.matchAll(/\[(Allow|Exclude)Load(GameType|TextLocale)\s+([^\]]*)\]/gi)];
  if (conditions.length === 0) {
    return undefined;
  }
  const gameTypes = TOC_GAME_TYPE_NAMES[getWowGameType(clientType)];
  return conditions.every(([, kind, subject, list]) => {
    const names = list!.split(",").map((name) => name.trim().toLowerCase());
    const allow = kind!.toLowerCase() === "allow";
    if (subject!.toLowerCase() === "textlocale") {
      return names.includes(TEXT_LOCALE) === allow;
    }
    const known = names.filter((name) => KNOWN_TOC_GAME_TYPE_NAMES.has(name));
    return (allow && known.length === 0) || known.some((name) => gameTypes.includes(name)) === allow;
  });
}

/**
 * Given a list of toc file names, select the one that goes with the given client type
 * Use a similar priority switch as the actual wow client, if a targeted one exists use that, if not check for a base toc and try that
 */
export function getTocForGameType(tocFileNames: string[], clientType: WowClientType): string {
  let matchedToc = "";

  switch (clientType) {
    case WowClientType.Beta:
    case WowClientType.Retail:
    case WowClientType.RetailPtr:
    case WowClientType.RetailXPtr:
      matchedToc = tocFileNames.find((tfn) => /.*[-_]mainline\.toc$/gi.test(tfn)) || "";
      break;
    case WowClientType.ClassicEra:
    case WowClientType.ClassicEraPtr:
      matchedToc = tocFileNames.find((tfn) => /.*[-_](classic|vanilla)\.toc$/gi.test(tfn)) || "";
      break;
    case WowClientType.Classic:
    case WowClientType.ClassicPtr:
      matchedToc = tocFileNames.find((tfn) => /.*[-_](mists)\.toc$/gi.test(tfn)) || "";
      break;
    case WowClientType.Anniversary:
      matchedToc = tocFileNames.find((tfn) => /.*[-_](tbc|bcc)\.toc$/gi.test(tfn)) || "";
      break;
    case WowClientType.Forever:
    case WowClientType.ClassicBeta:
      matchedToc = tocFileNames.find((tfn) => /.*[-_](forever|camelot)\.toc$/gi.test(tfn)) || "";
      break;
    default:
      break;
  }

  return (
    matchedToc ||
    tocFileNames.find((tfn) =>
      /.*(?<![-_](classic|vanilla|bcc|tbc|mainline|wrath|wotlkc|cata|mists|forever|camelot))\.toc$/gi.test(tfn),
    ) ||
    ""
  );
}

export function getTocForGameType2(addonFolder: AddonFolder, clientType: WowClientType): Toc | undefined {
  let matchedToc = "";

  const tocs = addonFolder.tocs;
  const tocFileNames = tocs.map((toc) => toc.fileName);
  matchedToc = getTocForGameType(tocFileNames, clientType);

  // If we still have no match, we need to return the toc that matches the folder name if it exists
  // Example: All the things for TBC (ATT-Classic)
  if (matchedToc === "") {
    return tocs.find(
      (toc) => toc.fileName.replace(/\.[^./]*$/, "").toLowerCase() === addonFolder.name.toLowerCase(),
    );
  }

  return tocs.find((toc) => toc.fileName === matchedToc);
}
