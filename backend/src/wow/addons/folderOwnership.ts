/**
 * Folder ownership (project-owned): a source that owns addon folders
 * (AddonProvider.ownedFolders) keeps every other source off them while it is
 * usable, as TradeSkillMaster does for its two and ForeverWowCraft for its
 * scanner and Plans folders. The addon service asks at its own checks; this
 * only decides.
 */
import type { AddonProvider } from "../providers/addon-provider";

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
