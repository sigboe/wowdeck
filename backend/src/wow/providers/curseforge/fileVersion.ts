/**
 * The version to show for a CurseForge file. CurseForge has no version
 * field: `displayName` is free text, and many authors leave it as the zip's
 * file name ("ControllerForever.zip", "AtlasLootClassic-Continued-12488.zip",
 * "Peggle+ (Flight Minigames) 2.3.1.zip"; 6 of 17 addons in one real install,
 * 2026-10-17). The addon's own name in front of a version is left out
 * ("ControllerForever-4.2.11", #542), with or without its tagline. Any
 * other display name that is not a file name is the author's own version
 * text and stays as it is
 * ("12.1.15-3-gc539b0a", "Details.20261015…" of Details! Damage Meter).
 * From a file name the trailing version is taken; when there is none, the
 * release day is the only honest label ("16 Oct release").
 *
 * It is a label: update checks compare file ids, and the scan learns
 * which file is on disk from its fingerprint (CurseForgeProvider.scan).
 */
const ARCHIVE = /\.(zip|rar|7z|tar\.gz)$/i;
const SUFFIX = String.raw`(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?`;
/** After a separator; a dot after a digit is inside the version, not one. */
const AFTER_SEPARATOR = new RegExp(String.raw`(?:^|[^0-9A-Za-z.]|(?<!\d)\.)[vV]?(\d+(?:\.\d+)*${SUFFIX})$`);
/** Run into the name, only when dotted: "DungeonJournal3.0.15", never the 4 of "Bartender4". */
const AFTER_NAME = new RegExp(String.raw`[A-Za-z](\d+(?:\.\d+)+${SUFFIX})$`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** What may follow the addon's name: one word that starts as a version does ("9.0.1rc1", "r77715-nolib"). */
const VERSION_ONLY = /^(?:[vV]?(?=\d)|(?=r\d+(?:-|$)))([0-9A-Za-z._+-]+)$/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** What follows the addon's name in `text`, or undefined when it doesn't start with it. Case, spaces and punctuation don't count. */
function afterAddonName(text: string, addonName: string): string | undefined {
  const name = [...addonName.toLowerCase()].filter((c) => LETTER_OR_DIGIT.test(c));
  let matched = 0;
  let end = 0;
  for (const char of text) {
    if (matched === name.length) {
      break;
    }
    if (LETTER_OR_DIGIT.test(char)) {
      if (char.toLowerCase() !== name[matched]) {
        return undefined;
      }
      matched += 1;
    }
    end += char.length;
  }
  return matched > 0 && matched === name.length ? text.slice(end) : undefined;
}

/**
 * A dash or bar between spaces, and words after it: the start of a tagline
 * ("Improved Forever - Controller & Gamepad"). A colon starts none: it
 * names another addon ("Improved Forever: Chat"). Nor does a number, which
 * can be the name's own ("LibFoo - 3.0 Media").
 */
const TAGLINE = /\s+[-–—|]\s+(?=[^\p{L}\p{N}]*\p{L})/gu;

/** The addon's whole name, then without its tagline, the longest first. One letter is no name: it can be a version's ("v1.2"). */
function addonNames(addonName: string): string[] {
  const shorter = [...addonName.matchAll(TAGLINE)].map((m) => addonName.slice(0, m.index)).reverse();
  return [addonName, ...shorter.filter((name) => (name.match(/\p{L}/gu)?.length ?? 0) > 1)];
}

/** The version in a text that is the addon's name, with or without its tagline, and a version, or undefined for any other text. */
function versionAfterAddonName(text: string, addonName: string): string | undefined {
  // The longest name the text starts with decides: what follows a shorter one is still the name.
  const rest = addonNames(addonName).map((name) => afterAddonName(text, name)).find((after) => after !== undefined);
  if (rest === undefined) {
    return undefined;
  }
  const afterName = rest.replace(/^[^\p{L}\p{N}]+/u, "");
  const separator = rest.slice(0, rest.length - afterName.length);
  // The name's own number runs on: "Foo 2.1.0" of "Foo 2".
  if (/\d$/.test(text.slice(0, text.length - rest.length)) && (separator === "" || separator === ".")) {
    return undefined;
  }
  const version = VERSION_ONLY.exec(afterName)?.[1];
  // Run into the name, only when dotted, as AFTER_NAME.
  return separator || version?.includes(".") ? version : undefined;
}

/** A version text without the addon's own name in front: "4.2.11" for "ControllerForever-4.2.11". Any other text stays as it is. */
export function withoutAddonName(text: string, addonName: string): string {
  return versionAfterAddonName(text, addonName) ?? text;
}

export function curseForgeFileVersion(displayName: string, fileDate: string, addonName: string): string {
  const name = displayName.trim();
  if (!ARCHIVE.test(name)) {
    return withoutAddonName(name, addonName);
  }
  const base = name.replace(ARCHIVE, "");
  const version = versionAfterAddonName(base, addonName) ?? AFTER_SEPARATOR.exec(base)?.[1] ?? AFTER_NAME.exec(base)?.[1];
  if (version) {
    return version;
  }
  const date = new Date(fileDate);
  return Number.isNaN(date.getTime())
    ? name.replace(ARCHIVE, "")
    : `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} release`;
}
