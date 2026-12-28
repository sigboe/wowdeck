/**
 * What a source's answer about an installed addon changes on its record:
 * the update check and Update both write it from here, so the two can't
 * read the same answer differently. An addon the source couldn't answer for
 * has no patch: its record, and any warning on it, stays as it was.
 */

import type { AddonSearchResult } from "../models";
import type { AddonPatch, AddonRecord } from "./AddonRecords";
import { needsUpdate } from "./addonStatus";
import { hasNewerPrerelease, updateCandidate } from "./releaseChannel";
import { WARNING_FOLDERS_MISSING, WARNING_NOT_ON_PROVIDER } from "./wire";

/** The source has the addon: its release as listed now, and no "not on" warning. */
export function foundPatch(addon: AddonRecord, result: AddonSearchResult): AddonPatch {
  const file = updateCandidate(result.files, addon);
  const patch: AddonPatch = {
    hasNewerPrerelease: hasNewerPrerelease(result.files),
    latestVersion: file?.version ?? addon.latestVersion,
    externalLatestReleaseId: file?.externalId ?? addon.externalLatestReleaseId,
    downloadUrl: file?.downloadUrl ?? addon.downloadUrl,
    releasedAt: file?.releaseDate ? new Date(file.releaseDate).getTime() : addon.releasedAt,
    summary: result.summary ?? addon.summary,
    thumbnailUrl: result.thumbnailUrl ?? addon.thumbnailUrl,
    ...(addon.warningType === WARNING_NOT_ON_PROVIDER ? { warningType: undefined } : {}),
  };
  if (file && addon.lastUpdatedAt !== undefined && needsUpdate({ ...addon, ...patch })) {
    patch.newlyUpdatedInvalidated = true;
  }
  return patch;
}

/** The source no longer has the addon. Missing folders stay the warning: the user can fix those here. */
export function gonePatch(addon: AddonRecord): AddonPatch {
  return addon.warningType === WARNING_FOLDERS_MISSING ? {} : { warningType: WARNING_NOT_ON_PROVIDER };
}
