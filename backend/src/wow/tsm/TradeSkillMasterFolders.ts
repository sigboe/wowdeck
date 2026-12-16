/**
 * TradeSkillMaster's folder rules (project-owned): which folders it owns
 * (its provider's ownedFolders, kept from other sources while it is usable
 * by folderOwnership.ts, as are its developer addons), which folders its
 * scan match keeps, and what removing its addons may take. The addon
 * service asks at its own checks and does every record and filesystem
 * change itself; these functions only decide.
 */
import { PROVIDER_ID } from "../../api/providers";
import type { OperationResult } from "../../api/contracts";
import type { AddonService } from "../addons/AddonService";
import { isDeveloperAddon } from "../addons/folderOwnership";
import { ValidationError } from "../errors";
import type { AddonFolder, WowInstallation } from "../models";
import type { ScanMatch } from "../providers/addon-provider";

/** The folders TradeSkillMaster owns. */
export const tradeSkillMasterFolders: readonly string[] = ["TradeSkillMaster", "TradeSkillMaster_AppHelper"];

/**
 * Whether removing TradeSkillMaster's addons stops at this folder: a
 * TradeSkillMaster developer addon, or a git checkout of any folder. The
 * git check covers every folder the removal would take, not only
 * TradeSkillMaster's own.
 */
export function blocksTradeSkillMasterRemoval(folder: AddonFolder): boolean {
  return folder.ignoreReason === "git_repo" || isDeveloperAddon(folder, tradeSkillMasterFolders);
}

/**
 * Remove TradeSkillMaster's addons (tradeskillmaster.removeAddons): each
 * listed addon whose main folder is one of tradeSkillMasterFolders, in one
 * turn of the addon gate (AddonService.removeEach), so the checks below and
 * the removals see the same folders. Grouped consent names exactly these
 * folders: an addon that also owns another folder, or that would take a
 * developer copy, is refused as a failed result and left in place.
 */
export function removeTradeSkillMasterAddons(
  addons: Pick<AddonService, "removeEach">,
  installation: WowInstallation,
): Promise<OperationResult[]> {
  return addons.removeEach(
    installation,
    (folderName) => tradeSkillMasterFolders.includes(folderName),
    (owned, onDisk) => {
      if (onDisk.some(blocksTradeSkillMasterRemoval)) {
        throw new ValidationError("Cannot remove a developer addon");
      }
      if (owned.some((name) => !tradeSkillMasterFolders.includes(name))) {
        throw new ValidationError("This addon also owns folders not named in the confirmation. Remove it from My Addons.");
      }
    },
  );
}

/**
 * Whether a record keeps `folderName` when `incoming` lands on it. A
 * TradeSkillMaster match drops only the folders matched to a different
 * TradeSkillMaster ID; any other match keeps them all.
 */
export function retainsFolder(incoming: ScanMatch, folderName: string, matches: ReadonlyMap<string, ScanMatch>): boolean {
  const owner = matches.get(folderName);
  return incoming.addon.providerName !== PROVIDER_ID.TradeSkillMaster || !owner ||
    owner.addon.externalId === incoming.addon.externalId;
}
