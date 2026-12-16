/**
 * Folder ownership (project-owned): a source that owns addon folders
 * (AddonProvider.ownedFolders) keeps every other source off them while it is
 * usable, as TradeSkillMaster does for its two and ForeverWowCraft for its
 * scanner and Plans folders. A developer's copy of an owned folder is left
 * alone by every source, the owner included. A scan match of an owning
 * source takes the folder's record over from another source. The addon
 * service asks at its own checks; this only decides.
 */
import type { AddonFolder } from "../models";
import type { AddonProvider, ScanMatch } from "../providers/addon-provider";

/**
 * The usable source that keeps `providerId` off this folder: the first one
 * other than `providerId` that owns it. Undefined when none does.
 */
export function folderOwner(
  folderName: string,
  providerId: string | undefined,
  usable: readonly Pick<AddonProvider, "name" | "ownedFolders">[],
): Pick<AddonProvider, "name" | "ownedFolders"> | undefined {
  return usable.find((p) => p.name !== providerId && p.ownedFolders.includes(folderName));
}

/** A TOC version a release never carries: the packager's placeholder or a dev label. */
const DEVELOPMENT_VERSION = /@project-version@|^dev(?:elopment)?$/i;

/**
 * A developer's copy of an addon folder: a git checkout, or a TOC carrying
 * a development version.
 */
export function isDeveloperCopy(folder: AddonFolder): boolean {
  return folder.ignoreReason === "git_repo" || folder.tocs.some((toc) => DEVELOPMENT_VERSION.test(toc.version ?? ""));
}

/**
 * A developer addon (GLOSSARY): a developer's copy of a folder a source
 * owns (`ownedFolders`: every source's, on or off). The scan never matches
 * it, and installs over it are refused.
 */
export function isDeveloperAddon(folder: AddonFolder, ownedFolders: readonly string[]): boolean {
  return ownedFolders.includes(folder.name) && isDeveloperCopy(folder);
}

/**
 * Whether an incoming scan match takes a record over from another source:
 * a match of a source that owns folders, replacing a record that isn't its
 * own. The record keeps its ID and the user's choices; its source, release
 * and archive identity become the match's.
 */
export function takesOverRecord(
  incoming: ScanMatch,
  recordProvider: string | undefined,
  providers: readonly Pick<AddonProvider, "name" | "ownedFolders">[],
): boolean {
  const name = incoming.addon.providerName;
  return name !== recordProvider && providers.some((p) => p.name === name && p.ownedFolders.length > 0);
}
