/**
 * The version to show for a CurseForge file. CurseForge has no version
 * field: `displayName` is free text, and many authors leave it as the zip's
 * file name ("ControllerForever.zip", "AtlasLootClassic-Continued-12488.zip",
 * "Peggle+ (Flight Minigames) 2.3.1.zip"; 6 of 17 addons in one real install,
 * 2026-10-17). A display name that is not a file name is the author's own
 * version text and stays as it is ("12.1.15-3-gc539b0a", "Details.20261015…"),
 * unless it is the addon's name and then a version ("Improved Forever: Chat
 * 0.7.0", #497): that is the version.
 * From a file name the trailing version is taken; when there is none, the
 * release day is the only honest label ("16 Oct release").
 *
 * The version starts after a separator; a dot right after a digit is part
 * of the version, not one. With no separator, it may follow a letter, but
 * only a dotted one: "DungeonJournal3.0.15" gives 3.0.15 (#497), while the
 * 4 of "Bartender4" stays the name's.
 */
const ARCHIVE = /\.(zip|rar|7z|tar\.gz)$/i;
const SUFFIX = String.raw`(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?`;
const AFTER_SEPARATOR = new RegExp(String.raw`(?:^|[^0-9A-Za-z.]|(?<!\d)\.)[vV]?(\d+(?:\.\d+)*${SUFFIX})$`);
const AFTER_LETTER = new RegExp(String.raw`[A-Za-z](\d+(?:\.\d+)+${SUFFIX})$`);
const AFTER_NAME = new RegExp(String.raw`^[\s:_-]+[vV]?(\d+(?:\.\d+)*${SUFFIX})$`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function curseForgeFileVersion(displayName: string, fileDate: string, addonName = ""): string {
  const name = displayName.trim();
  if (!ARCHIVE.test(name)) {
    return versionAfterName(name, addonName.trim()) ?? name;
  }
  const base = name.replace(ARCHIVE, "");
  const version = AFTER_SEPARATOR.exec(base)?.[1] ?? AFTER_LETTER.exec(base)?.[1];
  if (version) {
    return version;
  }
  const date = new Date(fileDate);
  return Number.isNaN(date.getTime())
    ? name.replace(ARCHIVE, "")
    : `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} release`;
}

/** The version after the addon's name, when the display name is that name, a separator and a version. */
function versionAfterName(displayName: string, addonName: string): string | undefined {
  if (!addonName || !displayName.toLowerCase().startsWith(addonName.toLowerCase())) {
    return undefined;
  }
  return AFTER_NAME.exec(displayName.slice(addonName.length))?.[1];
}
